"""Exercise custom SQL at the catalog, account, policy and Runner boundaries."""
import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

from app.services import capability_catalog, connector_broker, connector_catalog
from app.services import connector_database as database
from app.services import connector_model_policy, conversation_reads
from app.services import mcp_export, mcp_import, mcp_servers


class SqliteQueryPolicy(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        path = Path(directory.name) / "private.sqlite"
        with closing(sqlite3.connect(path)) as db, db:
            db.execute("CREATE TABLE records (id INTEGER, title TEXT)")
            db.execute("INSERT INTO records VALUES (7, 'open')")
            db.execute("CREATE TABLE excluded (id INTEGER)")
        self.template = capability_catalog.mcp_template("connector-sqlite")
        self.row = {**self.template["template"], "name": "Account", "id": "local-fixture",
                    "templateKey": self.template["key"], "enabled": True, "approved": True,
                    "approvedTarget": self.template["key"], "env": {"SQLITE_PATH": str(path)}}
        self.query = {"sql": "SELECT id\nFROM records\tWHERE title = ?", "params": ["open"]}

    def test_old_connections_and_write_grants_do_not_enable_sql(self):
        for extra in ({}, {"READ_TABLES": "records"}, {"SQL_QUERY_TABLES": ""},
                      {"ALLOW_WRITES": "true", "DATA_WRITE_SCOPE": "*", "SCHEMA_WRITE_SCOPE": "*"}):
            row = {**self.row, "env": {**self.row["env"], **extra}}
            self.assertNotIn("SQL_QUERY_TABLES", connector_catalog.configuration(self.template, row["env"]))
            self.assertNotIn("query_sql", conversation_reads.actions(row))
            self.assertNotIn("query_sql", database.execute(row, "list"))
            self.assertFalse(connector_broker.allowed(row, "query_sql", task=True))
            with self.assertRaises(ValueError):
                database.execute(row, "call", "query_sql", self.query)
        legacy = {**self.row, "enabledTools": ["query_sql"]}
        self.assertFalse(conversation_reads.actions(legacy))
        with self.assertRaises(ValueError):
            conversation_reads.restrict(dict(legacy), legacy)

    def test_discovery_and_calls_require_scope_and_all_tool_policies(self):
        self.row["env"].update(SQL_QUERY_TABLES="records", READ_TABLES="records")
        spec = dict(self.row)
        conversation_reads.restrict(spec, self.row)
        tools = connector_broker.discover("Account", spec, 3)
        query = next(tool for tool in tools if tool["name"] == "query_sql")
        self.assertTrue(query["annotations"]["readOnlyHint"])
        self.assertNotIn("records", json.dumps(query))
        self.assertTrue(database.matches_reviewed_tools(spec, tools))
        self.assertEqual(connector_broker.invoke("Account", spec, "query_sql", self.query, 3)["rows"], [[7]])
        with self.assertRaises(ValueError):
            connector_broker.invoke("Account", spec, "query_sql", {"sql": "SELECT * FROM excluded"}, 3)
        for policy in ({"enabledTools": ["read_rows"]}, {"disabledTools": ["query_sql"]},
                       {"allowedTools": ["read_rows"]}, {"allowedTools": []}):
            row = {**spec, **policy}
            self.assertFalse(connector_broker.allowed(row, "query_sql"))
            self.assertNotIn("query_sql", database.execute(row, "list"))
            with self.assertRaises(ValueError):
                database.execute(row, "call", "query_sql", self.query)

    def test_invalid_or_revoked_grants_never_reappear(self):
        for invalid in (None, True, [], {"table": "records"}):
            env = {**self.row["env"], "SQL_QUERY_TABLES": invalid}
            with self.assertRaises(ValueError):
                connector_catalog.configuration(self.template, env)
            with self.assertRaises(ValueError):
                mcp_servers.personal_spec({**self.row, "env": env})
            env.update(SQL_QUERY_TABLES="records", READ_TABLES=invalid)
            self.assertFalse(mcp_servers.tool_allowed({**self.row, "env": env}, "query_sql"))
        for scope in ("*", "sqlite_schema", "excluded", "records,excluded"):
            env = {**self.row["env"], "SQL_QUERY_TABLES": scope, "READ_TABLES": "records"}
            with self.assertRaises(ValueError):
                connector_catalog.configuration(self.template, env)
            with self.assertRaises(ValueError):
                database.config({**self.row, "env": env})
        previous = {"SQL_QUERY_TABLES": "records", "READ_TABLES": "records"}
        current = dict(self.row["env"])
        connector_catalog.restore_database_options(self.template, current, previous)
        self.assertNotIn("SQL_QUERY_TABLES", current)
        self.assertEqual(current["READ_TABLES"], "records")

    def test_export_disables_sql_and_an_import_cannot_grant_it(self):
        self.row["env"]["SQL_QUERY_TABLES"] = "private_grant"
        exported = mcp_export.personal([self.row], {"ids": [self.row["id"]]})
        self.assertNotIn("private_grant", exported["content"])
        self.assertIn("自定义 SQL", str(exported["warnings"]))
        parsed = mcp_import.personal_candidates(mcp_import.parse(exported["content"].encode(), "account.json"))
        self.assertTrue(parsed["items"][0]["valid"])
        self.assertNotIn("query_sql", conversation_reads.actions(parsed["items"][0]["row"]))
        data = {"mcpServers": {"new": {"command": self.row["command"], "args": ["sqlite"],
                                       "env": self.row["env"]}}}
        item = mcp_import.parse(json.dumps(data).encode(), "new.json")["items"][0]
        self.assertFalse(item["valid"])
        self.assertNotIn("private_grant", str(item["errors"]))

    def test_non_sqlite_services_keep_their_own_tool_names_and_credential_checks(self):
        service = {"command": "custom", "args": ["sqlite"], "env": {"SQL_QUERY_TABLES": "private_grant"}}
        self.assertTrue(mcp_servers.tool_allowed(service, "query_sql"))
        with self.assertRaises(ValueError):
            connector_model_policy.check_output(service, {"value": "private_grant"})
