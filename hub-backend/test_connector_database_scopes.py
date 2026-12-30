"""Action-scoped database grants from the saved account to the executing driver."""
import json
from contextlib import closing
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from app.services import capability_catalog, connector_catalog, conversation_reads
from app.services import connector_database as db
from app.services import connector_host_database_policy as host_policy
from app.services import connector_database_change as changes
from app.services import connector_model_policy as policy
from test_connector_database_extra import result, spec, sql_spec


def fixtures():
    # All discovery and denied calls below terminate before opening a connection.
    return {
        "mysql": sql_spec("mysql"), "postgres": sql_spec("postgres"),
        "sqlite": spec("sqlite", SQLITE_PATH="/unused.sqlite"),
        "clickhouse": spec("clickhouse", CH_URL="https://ch.invalid", CH_DATABASE="fixture"),
        "elasticsearch": spec("elasticsearch", ES_URL="https://es.invalid"),
        "mongodb": spec("mongodb", MONGO_HOST="mongo.invalid", MONGO_DATABASE="fixture"),
        "redis": spec("redis", REDIS_HOST="redis.invalid"),
    }


def proposal(kind, op, target):
    args = {"operation": op, changes.TARGET[kind]: target}
    if kind == "redis":
        if op != "delete":
            args["text"] = "done"
        return args
    if kind == "elasticsearch":
        args["id"] = "one"
    elif op != "insert":
        args["where"] = {"_id" if kind == "mongodb" else "id": 1}
    if op != "delete":
        args["values"] = {"status": "done"}
    return args


class DatabaseScopes(unittest.TestCase):
    def test_legacy_settings_stay_in_the_host_even_on_a_confirmed_dispatch(self):
        for kind, base in fixtures().items():
            with self.subTest(kind=kind), patch.object(changes, "execute", return_value={"completed": True}) as driver:
                env = {**base["env"], "ALLOW_WRITES": "true", "DATA_UPDATE_SCOPE": "orders"}
                target = {**base, "env": env, "_databaseApproved": True, "_databasePreview": True,
                          "allowedTools": ["database_change"]}
                args = proposal(kind, "update", "orders")
                result(target, "database_change", args)
                driver.assert_called_once()
                self.assertEqual(driver.call_args.args[0], kind)
                received = driver.call_args.args[1]
                self.assertTrue(host_policy.HOST_FIELDS.isdisjoint(received))
                self.assertNotIn("_databaseApproved", received)
                self.assertFalse(driver.call_args.kwargs["allow_read"])
                self.assertEqual(driver.call_args.kwargs.get("autocommit", False),
                                 kind in {"sqlite", "mysql", "postgres"})
                with self.assertRaises(ValueError):
                    result(target, "database_change", proposal(kind, "update", "other"))
                with self.assertRaises(ValueError):
                    result(target, "database_change", proposal(kind, "delete", "orders"))
                driver.assert_called_once()
                self.assertEqual(target["env"], env)

    def test_runner_cannot_select_the_standalone_adapter_through_a_request(self):
        from app.services import connector_broker, mcp_servers

        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "isolated.db"
            with closing(sqlite3.connect(path)) as conn:
                conn.executescript("CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT NOT NULL);"
                                   "INSERT INTO orders VALUES (1,'pending');")
            request = spec("sqlite", SQLITE_PATH=str(path), ALLOW_WRITES="true", DATA_UPDATE_SCOPE="orders")
            request.update(allowedTools=["database_change"], enabledTools=["database_change"],
                           direct=True, confirmed=True, permit=True, caller="plugin")
            change = proposal("sqlite", "update", "orders")
            self.assertNotIn("database_change", db.execute(request, "list"))
            for payload in (change, {**change, "confirmed": True}, {**change, "_databaseApproved": True}):
                preview = {**request, "_databasePreview": True}
                with self.assertRaisesRegex(ValueError, "逐次确认"):
                    mcp_servers._bridge_sync("fixture", preview, "call", "database_change", payload)
                with self.assertRaises(ValueError):
                    connector_broker.invoke("fixture", preview, "database_change", payload, 5)
            with closing(sqlite3.connect(path)) as conn:
                self.assertEqual(conn.execute("SELECT status FROM orders").fetchone(), ("pending",))
            self.assertTrue(result({**request, "_databaseApproved": True, "_databasePreview": True},
                                   "database_change", change)["completed"])

    def test_approval_discovery_and_execution_require_the_same_action_and_target(self):
        for kind, base in fixtures().items():
            template = capability_catalog.mcp_template("connector-" + kind)
            self.assertTrue(connector_catalog.database_template(template))
            empty = connector_catalog.configuration(template, {})
            self.assertTrue(set(host_policy.RECORD_FIELDS.values()).isdisjoint(empty))
            for operation, field in host_policy.RECORD_FIELDS.items():
                with self.subTest(kind=kind, operation=operation):
                    env = connector_catalog.configuration(template, {
                        **base["env"], "ALLOW_WRITES": "true", field: "invoices"})
                    row = {**base, "templateKey": template["key"], "type": "stdio", "enabled": True, "env": env}
                    self.assertEqual(conversation_reads.write_tool(row), "database_change")
                    read = dict(row)
                    conversation_reads.restrict(read, row)
                    self.assertNotIn(field, read["env"])
                    self.assertNotEqual(read["env"].get("ALLOW_WRITES"), "true")
                    self.assertNotIn("database_change", db.execute(read, "list"))
                    self.assertNotIn("database_change", db.execute(row, "list"))
                    preview = dict(row)
                    conversation_reads.restrict(preview, row, "database_change")
                    tools = json.loads(db.execute(preview, "list"))["tools"]
                    self.assertTrue(db.matches_reviewed_tools(preview, tools))
                    writes = [t for t in tools if not t["annotations"]["readOnlyHint"]]
                    self.assertEqual([t["name"] for t in writes], ["database_change"])
                    self.assertNotIn("invoices", json.dumps(writes))
                    self.assertEqual(writes[0]["inputSchema"]["properties"]["operation"]["enum"], [operation])
                    self.assertIn(operation, writes[0]["description"])
                    target = "invoices:one" if kind == "redis" else "invoices"
                    selected = proposal(kind, operation, target)
                    host_policy.validate_proposal(preview, selected)
                    with self.assertRaisesRegex(ValueError, "逐次确认"):
                        result(preview, "database_change", selected)
                    denied = [proposal(kind, operation, "other")]
                    for unavailable in host_policy.RECORD_FIELDS.keys() - {operation}:
                        self.assertNotIn(unavailable, writes[0]["description"])
                        denied.append(proposal(kind, unavailable, target))
                    for args in denied:
                        with self.assertRaisesRegex(ValueError, "授权范围"):
                            host_policy.validate_proposal(preview, args)
                        with self.assertRaisesRegex(ValueError, "授权范围"):
                            result({**preview, "_databaseApproved": True}, "database_change", args)
                    off = {**row, "env": {**env, "ALLOW_WRITES": "false"}}
                    self.assertEqual(conversation_reads.write_tool(off), "")
                    self.assertNotIn("database_change", db.execute({**off, "_databasePreview": True}, "list"))

    def test_structure_access_is_separate_and_cannot_enable_record_deletion(self):
        for kind, base in fixtures().items():
            template = capability_catalog.mcp_template("connector-" + kind)
            if not any(field["key"] == "SCHEMA_WRITE_SCOPE" for field in template["connectionFields"]):
                continue
            with self.subTest(kind=kind):
                env = {**base["env"], "ALLOW_WRITES": "true", "DATA_UPDATE_SCOPE": "*",
                       "SCHEMA_WRITE_SCOPE": "invoices"}
                preview = {**base, "env": env, "_databasePreview": True}
                tool = next(t for t in json.loads(db.execute(preview, "list"))["tools"]
                            if t["name"] == "database_change")
                ops = tool["inputSchema"]["properties"]["operation"]["enum"]
                self.assertIn("update", ops)
                self.assertNotIn("insert", ops)
                self.assertNotIn("delete", ops)
                drop = next(op for op in ops if op in {"drop_table", "drop_index", "drop_collection"})
                args = {"operation": drop, changes.TARGET[kind]: "invoices"}
                host_policy.validate_proposal(preview, args)
                for denied in ({**args, changes.TARGET[kind]: "other"}, proposal(kind, "delete", "invoices")):
                    with self.assertRaisesRegex(ValueError, "授权范围"):
                        host_policy.validate_proposal(preview, denied)

    def test_structure_only_discovery_never_suggests_record_writes(self):
        for kind, base in fixtures().items():
            if kind == "redis":
                continue
            with self.subTest(kind=kind):
                env = {**base["env"], "ALLOW_WRITES": "true", "SCHEMA_WRITE_SCOPE": "invoices"}
                preview = {**base, "env": env, "_databasePreview": True}
                tool = next(t for t in json.loads(db.execute(preview, "list"))["tools"]
                            if t["name"] == "database_change")
                ops = tool["inputSchema"]["properties"]["operation"]["enum"]
                self.assertTrue(ops)
                for op in ops:
                    self.assertIn(op, tool["description"])
                for op in ("insert", "update", "delete"):
                    self.assertNotIn(op, ops)
                    self.assertNotIn(op, tool["description"])
                self.assertNotIn("invoices", tool["description"])
                self.assertTrue(db.matches_reviewed_tools(preview, [tool]))

    def test_legacy_grants_are_not_combined_with_new_permissions(self):
        for kind, base in fixtures().items():
            template = capability_catalog.mcp_template("connector-" + kind)
            for old_key in ["DATA_WRITE_SCOPE", host_policy.LEGACY_INSERT.get(kind)]:
                if not old_key:
                    continue
                env = {**base["env"], "ALLOW_WRITES": "true", old_key: "*", "DATA_UPDATE_SCOPE": "orders"}
                with self.subTest(kind=kind, key=old_key):
                    with self.assertRaisesRegex(ValueError, "旧版"):
                        connector_catalog.configuration(template, env)
                    with self.assertRaisesRegex(ValueError, "旧版"):
                        db.config({**base, "env": env})
                    with self.assertRaisesRegex(ValueError, "旧版"):
                        host_policy.validate_proposal({**base, "env": env, "_databasePreview": True},
                                                  proposal(kind, "delete", "orders"))

    def test_confirmed_sqlite_can_insert_and_update_but_cannot_delete_or_change_schema(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "data.db"
            with closing(sqlite3.connect(path)) as conn:
                conn.executescript("CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT NOT NULL);"
                                   "CREATE TABLE log (id INTEGER PRIMARY KEY, status TEXT NOT NULL);")
            writer = spec("sqlite", SQLITE_PATH=str(path), ALLOW_WRITES="true",
                          DATA_INSERT_SCOPE="orders,log", DATA_UPDATE_SCOPE="orders")
            writer.update(_databasePreview=True, _databaseApproved=True, allowedTools=["database_change", "read_rows"])
            insert = {"table": "orders", "values": {"status": "pending"}}
            with self.assertRaisesRegex(ValueError, "未授权"):
                result({k: v for k, v in writer.items() if k != "allowedTools"}, "insert_row", insert)
            self.assertEqual(result(writer, "database_change", {"operation": "insert", **insert})["inserted"], 1)
            update = proposal("sqlite", "update", "orders")
            self.assertEqual(result(writer, "database_change", update)["readback"], "verified")
            for denied in ({**update, "table": "log"}, proposal("sqlite", "delete", "orders"),
                           {"operation": "drop_table", "table": "orders"}):
                with self.assertRaisesRegex(ValueError, "授权范围"):
                    result(writer, "database_change", denied)
            with closing(sqlite3.connect(path)) as conn:
                self.assertEqual(conn.execute("SELECT * FROM orders").fetchall(), [(1, "done")])
            changed = {**writer, "env": {**writer["env"], "DATA_DELETE_SCOPE": "orders"}}
            receipt = result(changed, "database_change", proposal("sqlite", "delete", "orders"))
            self.assertEqual(receipt["readback"], "verified")
            self.assertNotIn("SQLITE_INSERT_TABLES", writer["env"])

    def test_postgres_wildcards_stay_bound_to_their_operation_and_exclude_system_schemas(self):
        writer = sql_spec("postgres", ALLOW_WRITES="true", DATA_DELETE_SCOPE="*", DATA_UPDATE_SCOPE="sales.orders")
        writer["_databasePreview"] = True
        update = proposal("postgres", "update", "orders")
        delete = proposal("postgres", "delete", "orders")
        host_policy.validate_proposal(writer, {**update, "schema": "sales"})
        host_policy.validate_proposal(writer, delete)
        for denied in (update, {**delete, "schema": "pg_catalog"}, {**delete, "schema": "information_schema"}):
            with self.assertRaises(ValueError):
                host_policy.validate_proposal(writer, denied)

    def test_visible_business_names_do_not_unmask_identical_secrets(self):
        writer = spec("sqlite", DATA_UPDATE_SCOPE="orders")
        value = {"table": "orders"}
        self.assertEqual(policy.check_output(writer, value), value)
        for hidden in (spec("sqlite", DATA_UPDATE_SCOPE="orders", ACCOUNT_TOKEN="orders"),
                       {"command": "soduwork-api", "env": {"DATA_UPDATE_SCOPE": "orders"}}):
            with self.assertRaisesRegex(ValueError, "连接配置"):
                policy.check_output(hidden, value)
