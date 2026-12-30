"""Native SQL authorization, transaction, metadata, and output boundaries."""
import json
import unittest
from unittest.mock import Mock, patch

from app.services import connector_database_io as database_io
from app.services import capability_catalog, connector_broker, connector_catalog
from app.services import connector_database as database, connector_network_query as network
from app.services import conversation_reads, mcp_export, mcp_import, mcp_servers
from app.services.connector_database_extra import InputError
from app.services.connector_query_scope import tables

KINDS = ("mysql", "postgres")
QUERY = {"sql": "SELECT id\nFROM records WHERE id > ?", "params": [0], "limit": 1}


def fixture(kind, **overrides):
    template = capability_catalog.mcp_template("connector-" + kind)
    prefix = "PG_" if kind == "postgres" else "MYSQL_"
    env = {prefix + "HOST": "db.example.invalid", prefix + "USER": "reporter",
           prefix + "PASSWORD": "fixture-pass", prefix + "DATABASE": "fixture",
           "ALLOW_WRITES": "false", "SQL_QUERY_TABLES": "records", **overrides}
    return {**template["template"], "name": "Account", "id": "local-fixture",
            "templateKey": template["key"], "enabled": True, "approved": True,
            "approvedTarget": template["key"], "env": env}


def connection(kind, *, writer=False, visible=True, columns=None, rows=None, table_writer=False, verify_table=False):
    db = Mock()
    cursor = db.cursor.return_value
    identity = "reporter" if kind == "postgres" else "reporter@localhost"
    account = (1, "fixture", identity, identity)
    result = [(1, False), (2, False)] if rows is None else rows
    if kind == "postgres":
        check = [(True,)] if verify_table else []
        cursor.fetchone.side_effect = [(True,), (not writer,), account, *check,
                                       (42,) if visible else None, (not table_writer,)]
        cursor.fetchmany.side_effect = [[("id", "int4")] if columns is None else columns, result]
    else:
        role = "SELECT, UPDATE" if writer else "SELECT"
        grants = [("GRANT USAGE ON *.* TO 'reporter'@'localhost'",),
                  (f"GRANT {role} ON `fixture`.* TO 'reporter'@'localhost'",)]
        check = [(1,), None] if verify_table else []
        cursor.fetchone.side_effect = [(1, 2000, "utf8mb4"), ("NONE",), account, *check,
                                       (1,) if visible else None, None, (1,)]
        cursor.fetchmany.side_effect = [grants, [("id", "int")] if columns is None else columns, result]
    return db


class NetworkQueryPolicy(unittest.TestCase):
    def test_no_implicit_scope_or_unscoped_tool(self):
        for kind in KINDS:
            spec = fixture(kind)
            self.assertIn("query_sql", conversation_reads.actions(spec))
            found = connector_broker.discover("Account", spec, 3)
            self.assertTrue(database.matches_reviewed_tools(spec, found))
            self.assertNotIn("records", json.dumps(next(t for t in found if t["name"] == "query_sql")))
            for restricted in (fixture(kind, SQL_QUERY_TABLES="", READ_TABLES="records"),
                               {**spec, "disabledTools": ["query_sql"]}, {**spec, "allowedTools": []},
                               {**spec, "enabledTools": ["read_rows"]}):
                self.assertFalse(connector_broker.allowed(restricted, "query_sql", task=True))
                self.assertNotIn("query_sql", database.execute(restricted, "list"))
                with self.assertRaises(ValueError):
                    database.execute(restricted, "call", "query_sql", QUERY)

    def test_catalog_and_runtime_reject_invalid_scopes(self):
        for kind in KINDS:
            template = capability_catalog.mcp_template("connector-" + kind)
            for changes in ({"ALLOW_WRITES": "true"}, {"READ_TABLES": "excluded"},
                            {"SQL_QUERY_TABLES": "*"}, {"SQL_QUERY_TABLES": None},
                            {"SQL_QUERY_TABLES": "x," * 64 + "y"}, {"SQL_QUERY_TABLES": "a.b.c"}):
                spec = fixture(kind, **changes)
                with self.assertRaises(ValueError):
                    connector_catalog.configuration(template, spec["env"])
                with self.assertRaises(ValueError):
                    mcp_servers.validate_size(spec)
                self.assertFalse(mcp_servers.tool_allowed(spec, "query_sql"))
        self.assertEqual(tables("postgres", {"SQL_QUERY_TABLES": "records,lab.extra",
                                             "READ_TABLES": "public.records,lab.extra"}),
                         {"public.records", "lab.extra"})
        for spec in (fixture("postgres", SQL_QUERY_TABLES="pg_catalog.users"),
                     fixture("mysql", SQL_QUERY_TABLES="other.records"),
                     fixture("mysql", MYSQL_DATABASE="information_schema")):
            with self.assertRaises(ValueError):
                database.config(spec)

    def test_import_export_require_new_grant(self):
        for kind in KINDS:
            spec = fixture(kind, SQL_QUERY_TABLES="private_grant")
            export = mcp_export.personal([spec], {"ids": [spec["id"]]})
            self.assertNotIn("private_grant", export["content"])
            self.assertIn("自定义 SQL", str(export["warnings"]))
            data = {"mcpServers": {"new": {"command": spec["command"], "args": [kind], "env": spec["env"]}}}
            item = mcp_import.parse(json.dumps(data).encode(), "new.json")["items"][0]
            self.assertFalse(item["valid"])
            self.assertNotIn("private_grant", str(item["errors"]))

    def test_raw_grants_checked_before_normalizing_personal_templates(self):
        for kind in (*KINDS, "sqlite"):
            for raw in (False, True, None):
                env = {"SQL_QUERY_TABLES": raw}
                for source in ({"templateKey": " connector-" + kind + " "},
                               {"command": " soduwork-connector ", "args": [kind]}):
                    with self.assertRaises(ValueError):
                        mcp_servers.validate_size({**source, "env": env})

    @patch.object(database_io, "connect")
    def test_disabled_custom_tool_does_not_probe_sql_tables(self, connect):
        for kind in KINDS:
            for filters in ({"disabledTools": ["query_sql"]}, {"allowedTools": []}):
                db = Mock()
                connect.return_value = db
                user = "reporter" if kind == "postgres" else "reporter@localhost"
                db.cursor.return_value.fetchone.return_value = (1, "fixture", user, user)
                spec = {**fixture(kind), **filters}
                checked = json.loads(database.execute(spec, "health"))
                self.assertEqual(checked["verificationScope"], "database")
                self.assertNotIn("records", str(db.cursor.return_value.execute.call_args_list))
                self.assertEqual(spec["env"]["SQL_QUERY_TABLES"], "records")

    @patch.object(database_io, "connect")
    def test_view_probe_respects_read_scope_without_widening_custom_queries(self, connect):
        for kind in KINDS:
            for scope in ("records,ProbeView", ""):
                with self.subTest(kind=kind, scope=scope):
                    db = connection(kind, verify_table=True)
                    connect.return_value = db
                    spec = fixture(kind, VERIFY_TABLE="ProbeView", READ_TABLES=scope)
                    checked = json.loads(database.execute(spec, "health"))
                    self.assertEqual(checked["verificationScope"], "table_read")
                    passed = connect.call_args.args[1]
                    self.assertFalse({"SQL_QUERY_TABLES", "READ_TABLES", "ALLOW_WRITES"}.intersection(passed))
                    calls = db.cursor.return_value.execute.call_args_list
                    query, = [c.args[0] for c in calls if len(c.args) == 2 and "ProbeView" in c.args[1]]
                    if kind == "postgres":
                        self.assertIn("c.relkind IN " + ("('r', 'p', 'v')" if scope else "('r', 'p')"), query)
                        self.assertNotIn('LOCK TABLE ONLY "public"."ProbeView"', str(calls))
                    elif scope:
                        self.assertIn("table_schema = CAST(DATABASE() AS BINARY)", query)
                        self.assertIn("table_name = CAST(%s AS BINARY)", query)
                        self.assertIn("table_type IN ('BASE TABLE', 'VIEW')", query)
                    else:
                        self.assertIn("table_type = 'BASE TABLE'", query)
            connect.reset_mock()
            restricted = fixture(kind, VERIFY_TABLE="ProbeView", READ_TABLES="records")
            self.assertFalse(json.loads(database.execute(restricted, "health"))["ok"])
            connect.assert_not_called()

    @patch.object(database_io, "connect")
    def test_runtime_checks_identity_and_query_tables_only(self, connect):
        for kind in KINDS:
            spec = fixture(kind, VERIFY_TABLE="probe_table")
            db = connection(kind)
            connect.return_value = db
            data = connector_broker.invoke("Account", spec, "query_sql", QUERY, 3)
            self.assertEqual(data["rows"], [[1]])
            calls = str(db.cursor.return_value.execute.call_args_list)
            self.assertIn("CURRENT_USER", calls)
            self.assertNotIn("probe_table", calls)
            self.assertEqual(spec["env"]["VERIFY_TABLE"], "probe_table")

    @patch.object(database_io, "connect")
    def test_denied_before_connect(self, connect):
        for kind in KINDS:
            for raw in ("SELECT id FROM excluded", "SELECT token FROM records", "DELETE FROM records"):
                with self.assertRaises(ValueError):
                    database.execute(fixture(kind), "call", "query_sql", {"sql": raw})
        connect.assert_not_called()


class NetworkQuerySession(unittest.TestCase):
    def execute(self, kind, db, query=QUERY):
        try:
            with patch.object(database_io, "connect", return_value=db):
                if query is None:
                    return json.loads(database.execute(fixture(kind), "health"))
                return connector_broker.invoke("Account", fixture(kind), "query_sql", query, 30)
        finally:
            db.rollback.assert_called_once()
            db.cursor.return_value.close.assert_called_once()
            db.close.assert_called_once()
            db.commit.assert_not_called()

    def statements(self, db):
        return [" ".join(call.args[0].split()) for call in db.cursor.return_value.execute.call_args_list]

    def test_metadata_only_probe_then_fresh_restricted_session(self):
        for kind in KINDS:
            probe = connection(kind)
            result = self.execute(kind, probe, None)
            self.assertEqual((result["connectionState"], result["verificationScope"]), ("verified", "table_read"))
            self.assertNotIn("__sw_oversize", str(self.statements(probe)))
            db = connection(kind)
            self.assertEqual(self.execute(kind, db), {"rows": [[1]], "columns": ["id"], "truncated": True})
            statements = self.statements(db)
            self.assertIn("has_table_privilege" if kind == "postgres" else "SHOW GRANTS", str(statements))
            self.assertIn("pg_auth_members" if kind == "postgres" else "CURRENT_ROLE()", str(statements))
            self.assertIn("TRANSACTION READ ONLY", statements[0])
            self.assertIn("2000", str(statements))
            self.assertIn("LOCK TABLE ONLY" if kind == "postgres" else "LIMIT 0", str(statements))
            self.assertIn("LIMIT 2", statements[-1])
            self.assertIn("__sw_oversize", statements[-1])
            self.assertNotIn("?", statements[-1])
            self.assertEqual(db.cursor.return_value.execute.call_args.args[1], (0,))

    def test_privilege_and_object_checks_repeat_on_every_call(self):
        for kind in KINDS:
            for changes in ({"writer": True}, {"visible": False}):
                self.assertFalse(self.execute(kind, connection(kind, **changes), None)["ok"])
            for changes in ({"writer": True}, {"visible": False}, {"columns": []},
                            {"columns": [("id", "custom")]}, {"columns": [("ID", "int")]}):
                db = connection(kind, **changes)
                with self.assertRaises(ValueError):
                    self.execute(kind, db)
                self.assertNotIn("__sw_oversize", str(self.statements(db)))

    def test_unverified_session_or_role_denied(self):
        for kind, states in (("postgres", [(False,)]), ("mysql", [(1, 2000, "utf8mb4"), ("reader",)]),
                             ("mysql", [(0, 2000, "utf8mb4")])):
            db = connection(kind)
            db.cursor.return_value.fetchone.side_effect = states
            with self.assertRaisesRegex(ValueError, "只读账号"):
                self.execute(kind, db)

    def test_postgres_table_privileges_checked_for_locked_object(self):
        db = connection("postgres", table_writer=True)
        with self.assertRaisesRegex(ValueError, "只读账号"):
            self.execute("postgres", db)
        cursor = db.cursor.return_value
        self.assertIn("has_any_column_privilege", cursor.execute.call_args.args[0])
        self.assertEqual(cursor.execute.call_args.args[1], (42,))
        self.assertNotIn("__sw_oversize", str(self.statements(db)))

    def test_oversize_null_and_aggregate_limits(self):
        for kind in KINDS:
            db = connection(kind, rows=[(None, False)])
            self.assertEqual(self.execute(kind, db)["rows"], [[None]])
            for rows in ([(None, True)], [(1,)], [("a" * 4096, False)] * 20):
                with self.assertRaises(ValueError):
                    self.execute(kind, connection(kind, rows=rows), {**QUERY, "limit": 20})

    def test_errors_and_timeout_do_not_leak_or_commit(self):
        for kind in KINDS:
            db = connection(kind)
            db.cursor.return_value.execute.side_effect = RuntimeError("private_driver_error")
            with self.assertRaises(ValueError) as exc:
                self.execute(kind, db)
            self.assertNotIn("private_driver_error", str(exc.exception))
            with patch.object(network, "monotonic", side_effect=[0, 6]):
                with self.assertRaisesRegex(InputError, "超时"):
                    self.execute(kind, connection(kind))
