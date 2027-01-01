"""Run with python -I -B -S. All application imports come from the extracted distribution."""
import ast
import hashlib
import importlib.util
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch


def setUpModule():
    global root, sdk, builder
    source = Path(__file__).resolve().with_name("build.py")
    spec = importlib.util.spec_from_file_location("kit_builder", source)
    builder = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(builder)
    temp = tempfile.TemporaryDirectory(prefix="standalone connector ")
    unittest.addModuleCleanup(temp.cleanup)
    root = Path(temp.name) / "unpacked"
    builder.archive(root.with_suffix(".zip"))
    with zipfile.ZipFile(root.with_suffix(".zip")) as package:
        package.extractall(root)
    sys.path.insert(0, str(root))
    unittest.addModuleCleanup(sys.path.remove, str(root))
    import soduwork_connector
    sdk = soduwork_connector


class Distribution(unittest.TestCase):
    def test_only_reviewed_sources_and_reproducible_archive(self):
        second = root.parent / "second.zip"
        builder.archive(second)
        self.assertEqual(second.read_bytes(), root.with_suffix(".zip").read_bytes())
        with self.assertRaises(FileExistsError):
            builder.archive(second)
        with self.assertRaises(FileExistsError):
            builder.build(root)
        directory = root.parent / "directory"
        builder.build(directory)
        names = set()
        for row in (root / "SHA256SUMS").read_text().splitlines():
            digest, name = row.split("  ", 1)
            names.add(name)
            data = (root / name).read_bytes()
            self.assertEqual(data, (directory / name).read_bytes())
            self.assertEqual(hashlib.sha256(data).hexdigest(), digest)
        self.assertEqual(names | {"SHA256SUMS"}, {
            f.relative_to(root).as_posix() for f in root.rglob("*") if f.is_file() and f.suffix != ".pyc"})
        self.assertTrue(Path(sdk.__file__).is_relative_to(root))
        self.assertFalse(any(name.split(".")[0] in {"app", "sqlalchemy", "fastapi"} for name in sys.modules))
        self.assertFalse(any(Path(name).name in {"skills.py", "mcp_servers.py", "connector_broker.py",
                                                "connector_host_database_policy.py", "connector_host_query.py",
                                                "connector_access.py", "connector_model_policy.py", "connector_database.py",
                                                "runner_main.py", ".env"} for name in names))

    def test_app_and_plugin_work_outside_repository(self):
        run = subprocess.run([sys.executable, "-I", "-S", "-B", str(root / "example.py")], cwd=root.parent,
                             capture_output=True, text=True, timeout=90, check=True)
        self.assertIn("cancel -> order 42 pending", run.stdout)
        self.assertIn("save -> order 42 shipped", run.stdout)
        self.assertIn("one event inserted, order deletion rejected", run.stdout)

    def test_offline_doctor_cli_accepts_only_a_driver_and_reports_no_settings(self):
        marker = "private_fixture_marker"
        for args in [[], ["sqlite"], ["postgres"], [marker], ["mysql", marker]]:
            result = subprocess.run([sys.executable, "-I", "-B", "-S", str(root / "doctor.py"), *args],
                                    env={**os.environ, "PG_PASSWORD": marker}, cwd=root.parent,
                                    input=marker, text=True, capture_output=True, timeout=10)
            self.assertFalse(result.stderr)
            self.assertNotIn(marker, result.stdout)
            self.assertNotIn(str(root), result.stdout)
            reply = json.loads(result.stdout)
            self.assertEqual(result.returncode, 0 if reply["ok"] else 1)
            if marker in args:
                self.assertEqual(reply, {"ok": False, "code": "INVALID_REQUEST"})
                continue
            self.assertEqual(set(reply["drivers"]), set(args or builder.REGISTRY))
            self.assertEqual(reply["minimumPython"], "3.11")
            self.assertTrue(reply["pythonSupported"])
            if args == ["sqlite"]:
                self.assertEqual(reply["code"], "OK")

    def test_doctor_distinguishes_optional_modules_and_hides_finder_errors(self):
        spec = importlib.util.spec_from_file_location("sdk_doctor", root / "doctor.py")
        doctor = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(doctor)
        with patch.object(doctor, "version_info", (3, 9)), patch.object(doctor, "find_spec") as lookup:
            self.assertEqual(doctor.diagnose(["sqlite"])["code"], "PYTHON_UNSUPPORTED")
            lookup.assert_not_called()
        with patch.object(doctor, "find_spec", side_effect=RuntimeError("private_fixture_marker")):
            failed = doctor.diagnose(["postgres"])
            self.assertEqual(failed["code"], "DISCOVERY_FAILED")
            self.assertNotIn("private_fixture_marker", repr(failed))
        missing = {"dns", "cryptography"}

        def find(name):
            return None if name in missing else object()

        with patch.object(doctor, "find_spec", side_effect=find) as lookup:
            report = doctor.diagnose([])
            self.assertTrue(report["ok"])
            self.assertTrue(all("." not in call.args[0] for call in lookup.call_args_list))
            self.assertEqual(report["drivers"]["mongodb"]["optional"], {"cryptography": False, "dns": False})
            self.assertEqual(report["drivers"]["mysql"]["optional"], {"cryptography": False})
            for driver, module in [("mongodb", "bson"), ("mongodb", "pymongo"), ("mysql", "pymysql"),
                                   ("postgres", "pg8000"), ("redis", "redis")]:
                missing.add(module)
                self.assertEqual(doctor.diagnose([driver])["code"], "MODULE_MISSING")
                self.assertEqual(doctor.diagnose(["sqlite"])["code"], "OK")
                missing.remove(module)
            missing.add("_ssl")
            self.assertEqual(doctor.diagnose(["clickhouse"])["code"], "MODULE_MISSING")

    def test_private_worker_rejects_ambiguous_envelopes_and_credentials_in_diagnostics(self):
        raw = '{"connection":{"env":{"PG_PASSWORD":"local-fixture"},"provider":"postgres"}'
        for suffix in (',"action":"health"}', ',"action":"list","action":"call"}',
                       ',"action":"list","confirmed":true}', ',"action":"health","caller":"agent"}'):
            result = subprocess.run([sys.executable, "-I", "-S", "-B", str(root / "worker.py")], cwd=root.parent,
                                    input=raw + suffix, capture_output=True, text=True, timeout=10, check=True)
            self.assertEqual(json.loads(result.stdout)["code"], "INVALID_REQUEST")
            self.assertNotIn("local-fixture", result.stdout)
            self.assertFalse(result.stderr)

    def test_no_dangling_platform_imports(self):
        package = root / "soduwork_connector"
        for file in package.glob("*.py"):
            for node in ast.walk(ast.parse(file.read_text(encoding="utf-8"))):
                if isinstance(node, ast.ImportFrom) and node.level:
                    targets = [node.module] if node.module else [alias.name for alias in node.names]
                    for target in targets:
                        self.assertTrue((package / f"{target}.py").is_file(), f"{file.name}: {target}")

    def test_extracted_tools_match_the_reviewed_schemas_and_direct_descriptions(self):
        used = set()
        for provider, profile in builder.REGISTRY.items():
            source = json.loads((builder.ROOT / "skills/mcp-tools/connectors/providers" /
                                 f"{provider}.json").read_bytes())
            package = json.loads((root / "soduwork_connector/providers" / f"{provider}.json").read_bytes())
            schema = {tool["name"]: tool for tool in source["tools"]
                      if tool["readOnly"] or tool["name"] == "database_change"}
            self.assertEqual([t["name"] for t in package["tools"]], list(schema))
            for tool in package["tools"]:
                name = tool["name"]
                used.add(name)
                self.assertEqual(tool["inputSchema"], schema[name]["inputSchema"])
                self.assertEqual(tool["readOnly"], schema[name]["readOnly"])
                description = builder.DESCRIPTIONS[name]
                if name == "database_change":
                    description = description["explicit" if profile["transactions"] else "native"]
                elif name == "query_sql":
                    description = description["sqlite" if provider == "sqlite" else "network"]
                self.assertIsInstance(description, str)
                self.assertTrue(description.strip())
                self.assertEqual(tool["description"], description)
        self.assertEqual(set(builder.DESCRIPTIONS), used)

    def test_host_copy_and_unrelated_fields_do_not_change_the_direct_manifest(self):
        provider = "skills/mcp-tools/connectors/providers/postgres.json"
        original = builder.driver_manifest("postgres")
        source = json.loads(builder.read(provider))
        source["fields"].append({"key": "NEW_HOST_SETTING", "required": True})
        for tool in source["tools"]:
            tool["description"] = "Host-only instructions"
            tool["hostFlow"] = "approval"
        with patch.object(builder, "read", return_value=json.dumps(source).encode()):
            self.assertEqual(builder.driver_manifest("postgres"), original)
        source["fields"] = [field for field in source["fields"] if field["key"] != "PG_HOST"]
        with patch.object(builder, "read", return_value=json.dumps(source).encode()), self.assertRaises(ValueError):
            builder.driver_manifest("postgres")

    def test_every_driver_exposes_the_protocol_not_a_permission_grant(self):
        settings = {
            "sqlite": {"SQLITE_PATH": "/unused.db"}, "redis": {"REDIS_HOST": "redis.invalid"},
            "mysql": {"MYSQL_HOST": "localhost", "MYSQL_DATABASE": "shop", "MYSQL_USER": "writer",
                      "MYSQL_PASSWORD": "fixture"},
            "postgres": {"PG_HOST": "localhost", "PG_DATABASE": "shop", "PG_USER": "writer", "PG_PASSWORD": "fixture"},
            "mongodb": {"MONGO_HOST": "mongo.invalid", "MONGO_DATABASE": "shop"},
            "clickhouse": {"CH_URL": "https://ch.invalid", "CH_DATABASE": "shop"},
            "elasticsearch": {"ES_URL": "https://es.invalid"},
        }
        self.assertEqual(set(settings), set(builder.PROVIDERS))
        for provider, env in settings.items():
            with self.subTest(provider=provider):
                connection = sdk.connect(provider, env=env)
                self.assertEqual(connection.driver, provider)
                self.assertEqual(connection.capabilities(), {
                    "driver": provider, "transactions": builder.REGISTRY[provider]["transactions"],
                    "querySql": builder.REGISTRY[provider]["querySql"],
                    "writes": "explicit" if provider in {"sqlite", "postgres", "mysql"} else "native"})
                tools = connection.list_tools()
                change, = [item for item in tools if item["name"] == "database_change"]
                actions = change["inputSchema"]["properties"]["operation"]["enum"]
                self.assertTrue({"insert", "update", "delete"}.issubset(actions))
                explicit = provider in {"mysql", "postgres", "sqlite"}
                operations = change["execution"]["operations"]
                self.assertEqual(set(operations), set(actions))
                for name, operation in operations.items():
                    expected = ["autocommit"] if explicit else ["call"]
                    if explicit and name in {"insert", "update", "delete"}:
                        expected.append("transaction")
                    self.assertEqual(operation["modes"], expected)
                    self.assertTrue(set(change["inputSchema"]["required"]) <= set(operation["required"]))
                    self.assertTrue(set(operation["required"]).isdisjoint(operation["optional"]))
                    self.assertTrue(set(operation["required"] + operation["optional"])
                                    <= set(change["inputSchema"]["properties"]))
                if provider == "redis":
                    self.assertEqual(operations["insert"]["optional"], ["ttl_seconds"])
                    self.assertEqual(operations["delete"]["required"], ["key", "operation"])
                if provider == "postgres":
                    self.assertEqual(operations["update"]["optional"], ["schema"])
                    self.assertEqual(operations["update"]["required"], ["operation", "table", "values", "where"])
                for tool in tools:
                    if tool["name"] == "database_change":
                        continue
                    execution = tool["execution"]
                    pending = explicit and tool["name"] in ("read_rows", "query_sql")
                    expected = ["call", "transaction"] if pending else ["call"]
                    self.assertEqual(execution["modes"], expected)
                    if tool["name"] == "query_sql":
                        sql = execution["query"]
                        self.assertEqual(sql["dialect"], provider)
                        self.assertEqual(sql["placeholder"], "?")
                        properties = tool["inputSchema"]["properties"]
                        self.assertEqual(sql["maxParams"], properties["params"]["maxItems"])
                        self.assertEqual(sql["maxRows"], properties["limit"]["maximum"])
                        self.assertEqual(sql["maxSqlChars"], properties["sql"]["maxLength"])
                        if provider != "sqlite":
                            self.assertEqual(sql["windowFunctions"], ["ROW_NUMBER"])
                            self.assertEqual(sql["maxSources"], 4)
                            self.assertEqual(sql["maxUnionBranches"], 2)
                            self.assertEqual(sql["maxCtes"], 1)
                actions.clear()
                operations["insert"]["modes"].clear()
                original = next(t for t in connection.list_tools() if t["name"] == "database_change")
                self.assertTrue(original["execution"]["operations"]["insert"]["modes"])
                self.assertTrue(original["inputSchema"]["properties"]["operation"]["enum"])
                self.assertNotIn("确认一项操作", change["description"])
                self.assertEqual("db.autocommit" in change["description"], provider in {"mysql", "postgres", "sqlite"})
                if provider not in {"mysql", "postgres", "sqlite"}:
                    for choose in (connection.begin, lambda db=connection: db.autocommit({})):
                        with self.assertRaises(sdk.ConnectorError) as error:
                            choose()
                        self.assertEqual(error.exception.code, "INVALID_REQUEST")
                source = json.loads((builder.ROOT / "skills/mcp-tools/connectors/providers" /
                                     f"{provider}.json").read_bytes())
                manifest = json.loads((root / "soduwork_connector/providers" / f"{provider}.json").read_bytes())
                keys = {field["key"] for field in manifest["fields"]}
                self.assertFalse(any(key.endswith(("_SCOPE", "_INSERT_TABLES")) or key in {
                    "ALLOW_WRITES", "READ_TABLES", "SQL_QUERY_TABLES", "MONGO_INSERT_COLLECTIONS",
                    "REDIS_INSERT_PREFIXES"} for key in keys))
                for removed in {field["key"] for field in source["fields"]} - keys | {"ALLOW_WRITES"}:
                    with self.assertRaises(sdk.ConnectorError) as error:
                        sdk.connect(provider, env={**env, removed: ""})
                    self.assertEqual(error.exception.code, "INVALID_REQUEST")


class OfflineValidation(unittest.TestCase):
    def test_srv_rejects_a_port_the_driver_would_ignore(self):
        env = {"MONGO_HOST": "cluster.invalid", "MONGO_DATABASE": "orders", "MONGO_SRV": "true"}
        with self.assertRaises(sdk.ConnectorError) as failure:
            sdk.connect("mongodb", env={**env, "MONGO_PORT": "28123"})
        self.assertEqual(failure.exception.code, "INVALID_REQUEST")
        for options in ({}, {"MONGO_PORT": ""}, {"MONGO_PORT": "27017"},
                        {"MONGO_PORT": "28123", "MONGO_SRV": "false"}):
            with sdk.connect("mongodb", env={**env, **options}) as db:
                self.assertFalse(db.capabilities()["querySql"])
                with self.assertRaises(sdk.ConnectorError) as failure:
                    db.validate_query({"sql": "SELECT id FROM orders"})
                self.assertEqual(failure.exception.code, "INVALID_REQUEST")

    def test_query_preflight_checks_parameters_and_dialect_without_opening_databases(self):
        query = {"sql": "SELECT id FROM private_marker WHERE id = ?", "params": ["private_value"]}
        targets = {"sqlite": {"SQLITE_PATH": str(root / "never-opened.db")}}
        for kind, prefix in (("mysql", "MYSQL_"), ("postgres", "PG_")):
            targets[kind] = {prefix + k: v for k, v in {
                "HOST": "db.invalid", "USER": "reader", "DATABASE": "orders", "PASSWORD": "fixture"}.items()}
        with patch.object(sqlite3, "connect") as opened, patch.object(sdk.database, "connect") as dial:
            for kind, env in targets.items():
                with self.subTest(kind=kind), sdk.connect(kind, env=env) as db:
                    scope = "parameters" if kind == "sqlite" else "compiled"
                    self.assertEqual(db.validate_query(query), {
                        "ok": True, "dialect": kind, "verificationScope": scope, "connectivityTested": False})
                    invalid = [{**query, "params": []}, {**query, "limit": 0}, {**query, "extra": True},
                               {"sql": "DELETE FROM private_marker"}, {**query, "params": [float("inf")]}]
                    if kind != "sqlite":
                        invalid.append({"sql": "SELECT * FROM private_marker"})
                    for args in invalid:
                        with self.assertRaises(sdk.ConnectorError) as failure:
                            db.validate_query(args)
                        self.assertEqual(failure.exception.code, "INVALID_REQUEST")
                        self.assertNotIn("private_", repr(failure.exception))
                with self.assertRaises(sdk.ConnectorError) as failure:
                    db.validate_query(query)
                self.assertEqual(failure.exception.code, "CLOSED")
            opened.assert_not_called()
            dial.assert_not_called()


class SQLite(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        path = Path(self.tmp.name) / "orders.db"
        self.data = sqlite3.connect(path)
        self.addCleanup(self.data.close)
        self.data.executescript("""
            CREATE TABLE orders (id INTEGER PRIMARY KEY, title TEXT NOT NULL UNIQUE);
            INSERT INTO orders VALUES (1,'open');
            CREATE TABLE private_orders (id INTEGER PRIMARY KEY, title TEXT NOT NULL);
            INSERT INTO private_orders VALUES (2,'internal');
        """)
        self.env = {"SQLITE_PATH": str(path)}
        self.change = {"operation": "update", "table": "orders", "where": {"id": 1}, "values": {"title": "sent"}}

    def test_close_is_local_and_discards_uncommitted_operations(self):
        with sdk.connect("sqlite", env=self.env) as db:
            tx = db.begin()
            tx.call("database_change", self.change)
        db.close()
        for operation in (db.health, db.list_tools, db.capabilities, db.begin, lambda: db.autocommit(self.change)):
            with self.assertRaises(sdk.ConnectorError) as closed:
                operation()
            self.assertEqual(closed.exception.code, "CLOSED")
        with self.assertRaises(sdk.ConnectorError):
            tx.commit()
        with sdk.connect("sqlite", env=self.env) as second:
            self.assertEqual(second.call("read_rows", {"table": "orders"})["rows"], [[1, "open"]])
            self.assertTrue(second.autocommit(self.change)["completed"])

    def test_close_cannot_race_an_opening_transaction_or_take_over_its_thread(self):
        from concurrent.futures import ThreadPoolExecutor
        from threading import Event

        db = sdk.connect("sqlite", env=self.env)
        opening, resume = Event(), Event()
        original = sdk.changes.begin_sql

        def paused(*args):
            opening.set()
            self.assertTrue(resume.wait(5))
            original(*args)

        with ThreadPoolExecutor(max_workers=1) as pool, patch.object(sdk.changes, "begin_sql", paused):
            pending = pool.submit(db.begin)
            self.assertTrue(opening.wait(5))
            try:
                with self.assertRaises(sdk.ConnectorError) as busy:
                    db.close()
                self.assertEqual(busy.exception.code, "INVALID_REQUEST")
            finally:
                resume.set()
            tx = pending.result(timeout=5)
            with self.assertRaises(sdk.ConnectorError):
                db.close()
            pool.submit(tx.rollback).result(timeout=5)
        db.close()
        with self.assertRaises(sdk.ConnectorError) as closed:
            db.begin()
        self.assertEqual(closed.exception.code, "CLOSED")

    def test_business_policy_lives_in_the_plugin(self):
        source = importlib.util.spec_from_file_location("fixture_plugin", root / "example.py")
        example = importlib.util.module_from_spec(source)
        original_path = list(sys.path)
        try:
            source.loader.exec_module(example)
        finally:
            sys.path[:] = original_path
        with patch.object(example, "connect") as connection:
            handler = example.shipping_plugin(self.env["SQLITE_PATH"])
            with self.assertRaises(PermissionError):
                handler("delete_order", 1)
            connection.return_value.autocommit.assert_not_called()
            handler("record_shipment", 1)
            connection.return_value.autocommit.assert_called_once_with({
                "operation": "insert", "table": "events", "values": {"order_id": 1, "kind": "shipped"}})

    def test_plain_connection_can_use_both_tables_and_schema_without_grant_switches(self):
        db = sdk.connect("sqlite", env=self.env)
        self.env["SQLITE_PATH"] = "/different.db"
        for request in ({**self.change, "confirmed": True}, {**self.change, "permit": True},
                        {**self.change, "where": {"id": float("nan")}},
                        {**self.change, "where": {}}, {**self.change, "operation": "sql"}):
            with self.assertRaises(sdk.ConnectorError) as invalid:
                db.autocommit(request)
            self.assertEqual(invalid.exception.code, "INVALID_REQUEST")
        self.assertEqual(db.call("read_rows", {"table": "orders"})["rows"], [[1, "open"]])
        self.assertEqual(db.call("read_rows", {"table": "private_orders"})["rows"], [[2, "internal"]])
        self.assertTrue(db.autocommit({**self.change, "table": "private_orders",
                                                   "where": {"id": 2}})["completed"])
        self.assertEqual(self.data.execute("SELECT title FROM private_orders").fetchone(), ("sent",))
        self.assertTrue(db.autocommit({"operation": "create_table", "table": "extra",
                        "columns": {"id": "integer", "label": "text"}, "primary_key": "id"})["completed"])
        self.assertTrue(db.autocommit({"operation": "drop_table", "table": "extra"})["completed"])

    def test_filesystem_denial_is_not_retried(self):
        path = Path(self.env["SQLITE_PATH"])
        self.data.close()
        self.addCleanup(path.chmod, path.stat().st_mode)
        path.chmod(0o444)
        if os.access(path, os.W_OK):
            self.skipTest("This account can write mode 0444 files")
        db = sdk.connect("sqlite", env=self.env)
        self.assertTrue(db.health()["ok"])
        with patch.object(sqlite3, "connect", wraps=sqlite3.connect) as dial:
            for args in [self.change, {"operation": "insert", "table": "orders", "values": {"title": "second"}}]:
                with self.assertRaises(sdk.ConnectorError) as denial:
                    db.autocommit(args)
                self.assertEqual(denial.exception.code, "NOT_ALLOWED")
                dial.assert_called_once()
                dial.reset_mock()
        self.assertEqual(db.call("read_rows", {"table": "orders"})["rows"], [[1, "open"]])

    def test_native_sql_denials_keep_account_and_do_not_replay(self):
        for provider, prefix, code in [("postgres", "PG_", {"C": "42501"}), ("mysql", "MYSQL_", 1142)]:
            settings = {prefix + key: value for key, value in {
                "HOST": "localhost", "USER": "reader", "DATABASE": "shop", "PASSWORD": "fixture"}.items()}
            db = sdk.connect(provider, env=settings)
            for tool, args in (("database_change", self.change), ("read_rows", {"table": "orders"}),
                               ("query_sql", {"sql": "SELECT id FROM orders"})):
                with patch.object(sdk.database, "connect", side_effect=RuntimeError(code)) as dial:
                    with self.assertRaises(sdk.ConnectorError) as denial:
                        if tool == "database_change":
                            db.autocommit(args)
                        else:
                            db.call(tool, args)
                    self.assertEqual(denial.exception.code, "NOT_ALLOWED")
                    dial.assert_called_once()
                    self.assertEqual(dial.call_args.args[1][prefix + "USER"], "reader")

    def test_mysql_column_denial_does_not_select_a_different_projection(self):
        db = sdk.connect("mysql", env={"MYSQL_HOST": "localhost", "MYSQL_USER": "reader",
                                      "MYSQL_PASSWORD": "fixture", "MYSQL_DATABASE": "shop"})
        with patch.object(sdk.database, "connect") as dial:
            cursor = dial.return_value.cursor.return_value
            cursor.execute.side_effect = [None, None, PermissionError(1143, "column denied")]
            with self.assertRaises(sdk.ConnectorError) as denial:
                db.call("read_rows", {"table": "orders"})
            self.assertEqual(denial.exception.code, "NOT_ALLOWED")
            self.assertEqual(cursor.execute.call_count, 3)
            dial.return_value.rollback.assert_called_once()

    def test_insert_update_delete_and_conflict_rollback(self):
        db = sdk.connect("sqlite", env=self.env)
        self.assertTrue(db.health()["ok"])
        insert = {"operation": "insert", "table": "orders", "values": {"title": "new"}}
        self.assertEqual(db.autocommit(insert)["inserted"], 1)
        with self.assertRaises(sdk.ConnectorError):
            db.autocommit({**self.change, "values": {"title": "new"}})
        self.assertEqual(self.data.execute("SELECT title FROM orders ORDER BY id").fetchall(), [("open",), ("new",)])
        self.assertEqual(db.autocommit(self.change)["readback"], "not_requested")
        receipt = db.autocommit({"operation": "delete", "table": "orders", "where": {"id": 2}})
        self.assertTrue(receipt["completed"])
        self.assertEqual(self.data.execute("SELECT * FROM orders").fetchall(), [(1, "sent")])

    def test_no_implicit_sql_commit_or_transaction_control_from_tool_arguments(self):
        for kind, env in (("sqlite", self.env),
                          ("postgres", {"PG_HOST": "localhost", "PG_DATABASE": "shop",
                                        "PG_USER": "writer", "PG_PASSWORD": "fixture"}),
                          ("mysql", {"MYSQL_HOST": "localhost", "MYSQL_DATABASE": "shop",
                                     "MYSQL_USER": "writer", "MYSQL_PASSWORD": "fixture"})):
            db = sdk.connect(kind, env=env)
            with self.subTest(kind=kind), patch.object(sdk.database, "connect") as dial:
                for extra in ({}, {"autocommit": True}, {"commit": True}, {"transaction": "local"}):
                    with self.assertRaises(sdk.ConnectorError) as invalid:
                        db.call("database_change", {**self.change, **extra})
                    self.assertEqual(invalid.exception.code, "INVALID_REQUEST")
                dial.assert_not_called()
        self.assertEqual(self.data.execute("SELECT title FROM orders").fetchone(), ("open",))

    def test_one_transaction_sees_its_own_changes_until_the_caller_publishes_them(self):
        db = sdk.connect("sqlite", env=self.env)
        with db.begin() as tx:
            receipt = tx.call("database_change", self.change)
            self.assertTrue(receipt["pending"])
            self.assertNotIn("completed", receipt)
            removed = tx.call("database_change", {"operation": "delete", "table": "private_orders",
                                                   "where": {"id": 2}})
            self.assertTrue(removed["pending"])
            added = tx.call("database_change", {"operation": "insert", "table": "orders",
                                                 "values": {"title": "another"}})
            self.assertEqual(added["insertId"], 2)
            tx.call("database_change", {**self.change, "where": {"id": 2}, "values": {"title": "confirmed"}})
            self.assertEqual(tx.call("read_rows", {"table": "orders", "order_by": "id"})["rows"],
                             [[1, "sent"], [2, "confirmed"]])
            self.assertEqual(db.call("read_rows", {"table": "orders"})["rows"], [[1, "open"]])
            self.assertEqual(self.data.execute("SELECT COUNT(*) FROM private_orders").fetchone(), (1,))
            tx.commit()
        tx.rollback()
        with self.assertRaises(sdk.ConnectorError):
            tx.commit()
        with self.assertRaises(sdk.ConnectorError):
            tx.call("database_change", self.change)
        self.assertEqual(self.data.execute("SELECT * FROM orders ORDER BY id").fetchall(),
                         [(1, "sent"), (2, "confirmed")])
        self.assertEqual(self.data.execute("SELECT COUNT(*) FROM private_orders").fetchone(), (0,))

    def test_pending_sql_uses_one_connection_and_restores_write_settings(self):
        args = {"sql": "WITH r AS (SELECT id, title FROM orders WHERE id >= ?) SELECT title FROM r ORDER BY id",
                "params": [1], "limit": 1}
        with sdk.connect("sqlite", env=self.env) as db:
            for end in ("rollback", "commit"):
                with self.subTest(end=end), db.begin() as tx, patch.object(sqlite3, "connect") as dial:
                    def settings():
                        return (tx._conn.execute("PRAGMA query_only").fetchone(),
                                tx._conn.getlimit(sqlite3.SQLITE_LIMIT_LENGTH),
                                tx._conn.getlimit(sqlite3.SQLITE_LIMIT_COLUMN))

                    initial = settings()
                    tx.call("database_change", self.change)
                    self.assertEqual(tx.call("query_sql", args), {
                        "columns": ["title"], "rows": [["sent"]], "truncated": False})
                    self.assertEqual(settings(), initial)
                    tx.call("database_change", {"operation": "insert", "table": "orders",
                                                "values": {"title": "second"}})
                    self.assertTrue(tx.call("query_sql", args)["truncated"])
                    self.assertEqual(settings(), initial)
                    self.assertTrue(tx._conn.in_transaction)
                    dial.assert_not_called()
                    self.assertEqual(self.data.execute("SELECT title FROM orders").fetchall(), [("open",)])
                    if end == "commit":
                        tx.commit()
                    else:
                        tx.rollback()
                expected = [("sent",), ("second",)] if end == "commit" else [("open",)]
                self.assertEqual(self.data.execute("SELECT title FROM orders ORDER BY id").fetchall(), expected)

    def test_pending_sql_errors_roll_back_pending_writes_and_do_not_echo_input(self):
        with sdk.connect("sqlite", env=self.env) as db:
            for sql, params, code in [
                ("SELECT title FROM orders WHERE id=?", [1, "private_marker"], "INVALID_REQUEST"),
                ("SELECT title FROM missing_private_marker", [], "FAILED"),
                ("WITH r AS (SELECT id FROM orders) DELETE FROM orders WHERE id IN (SELECT id FROM r)", [], "FAILED"),
            ]:
                with self.subTest(code=code), db.begin() as tx:
                    tx.call("database_change", self.change)
                    with self.assertRaises(sdk.ConnectorError) as failed:
                        tx.call("query_sql", {"sql": sql, "params": params})
                    self.assertEqual(failed.exception.code, code)
                    self.assertNotIn("private_marker", repr(failed.exception))
                    with self.assertRaises(sdk.ConnectorError):
                        tx.commit()
                    self.assertEqual(self.data.execute("SELECT title FROM orders").fetchall(), [("open",)])

    def test_explicit_rollback_and_both_context_exits_discard_every_operation(self):
        db = sdk.connect("sqlite", env=self.env)
        for end in ("rollback", "return", "exception"):
            with self.subTest(end=end):
                try:
                    with db.begin() as tx:
                        tx.call("database_change", self.change)
                        tx.call("database_change", {"operation": "insert", "table": "orders",
                                                    "values": {"title": "another"}})
                        if end == "rollback":
                            tx.rollback()
                        if end == "exception":
                            raise LookupError("caller changed its mind")
                except LookupError:
                    self.assertEqual(end, "exception")
                with self.assertRaises(sdk.ConnectorError):
                    tx.commit()
                self.assertEqual(self.data.execute("SELECT * FROM orders").fetchall(), [(1, "open")])

    def test_statement_error_prevents_partial_commit_even_when_caught_by_caller(self):
        db = sdk.connect("sqlite", env=self.env)
        self.data.execute("CREATE VIEW existing_view AS SELECT * FROM orders")
        for tool, args in (("database_change", {"operation": "drop_table", "table": "orders"}),
                           ("database_change", {"operation": "insert", "table": "orders", "values": {"title": "sent"}}),
                           ("database_change", {**self.change, "where": {"id": 123}}),
                           ("database_change", {**self.change, "commit": True}),
                           ("query_sql", {"sql": "SELECT title FROM existing_view"}),
                           ("read_rows", {"table": "existing_view"}),
                           ("commit", {})):
            with self.subTest(tool=tool, args=args), db.begin() as tx:
                tx.call("database_change", self.change)
                with self.assertRaises(sdk.ConnectorError) as failure:
                    tx.call(tool, args)
                self.assertIn(failure.exception.code, ("INVALID_REQUEST", "FAILED"))
                with self.assertRaises(sdk.ConnectorError):
                    tx.commit()
                self.assertEqual(self.data.execute("SELECT * FROM orders").fetchall(), [(1, "open")])

    def test_commit_reply_loss_and_cleanup_failure_do_not_trigger_replay(self):
        db = sdk.connect("postgres", env={"PG_HOST": "localhost", "PG_DATABASE": "shop",
                                         "PG_USER": "writer", "PG_PASSWORD": "fixture"})
        for lost in (False, True):
            with self.subTest(lost=lost), patch.object(sdk.database, "connect") as dial:
                conn = dial.return_value
                conn.close.side_effect = RuntimeError("synthetic close failure")
                if lost:
                    conn.commit.side_effect = RuntimeError("synthetic lost reply")
                with db.begin() as tx:
                    if lost:
                        with self.assertRaises(sdk.ConnectorError) as failure:
                            tx.commit()
                        self.assertEqual(failure.exception.code, "OUTCOME_UNKNOWN")
                    else:
                        tx.commit()
                    with self.assertRaises(sdk.ConnectorError):
                        tx.commit()
                conn.commit.assert_called_once()
                conn.close.assert_called_once()
                dial.assert_called_once()

    def test_mysql_transaction_starts_once_and_never_restarts_on_another_table(self):
        db = sdk.connect("mysql", env={"MYSQL_HOST": "localhost", "MYSQL_DATABASE": "shop",
                                      "MYSQL_USER": "writer", "MYSQL_PASSWORD": "fixture"})
        with patch.object(sdk.database, "connect") as dial:
            conn = dial.return_value
            cursor = conn.cursor.return_value
            cursor.rowcount = 1
            cursor.fetchall.return_value = [("id", "int")]
            cursor.fetchone.side_effect = [("InnoDB",), (0,), ("InnoDB",), (0,)]
            with db.begin() as tx:
                tx.call("database_change", self.change)
                tx.call("database_change", {"operation": "delete", "table": "private_orders", "where": {"id": 2}})
                conn.commit.assert_not_called()
                tx.rollback()
            commands = [call.args[0] for call in cursor.execute.call_args_list]
            self.assertEqual(commands.count("START TRANSACTION READ WRITE"), 1)
            self.assertEqual(sum("SELECT engine" in command for command in commands), 2)
            conn.commit.assert_not_called()
            conn.rollback.assert_called_once()
            conn.close.assert_called_once()

    def test_network_pending_query_restores_session_limits_without_restarting(self):
        for provider, prefix, state, identity, checks, kind in [
            ("mysql", "MYSQL_", (5000, 25, 30, "utf8mb4"), "reader@localhost", [(1,), None, (1,)], "int"),
            ("postgres", "PG_", ("30s", "0", "UTF8", "pg_catalog"), "reader", [(12,), (True,)], "int4"),
        ]:
            settings = {prefix + key: value for key, value in {
                "HOST": "localhost", "USER": "reader", "DATABASE": "shop", "PASSWORD": "fixture"}.items()}
            with self.subTest(provider=provider), sdk.connect(provider, env=settings) as db, \
                    patch.object(sdk.database, "connect") as dial:
                conn = dial.return_value
                cursor = conn.cursor.return_value
                cursor.fetchone.side_effect = [state, (1, "shop", identity, identity), *checks]
                cursor.fetchmany.side_effect = [[("id", kind)], [(42, 0)]]
                with db.begin() as tx:
                    cursor.execute.reset_mock()
                    result = tx.call("query_sql", {"sql": "SELECT id FROM orders WHERE id = ?", "params": [42]})
                    self.assertEqual(result["rows"], [[42]])
                    dial.assert_called_once()
                    conn.commit.assert_not_called()
                    conn.rollback.assert_not_called()
                    conn.close.assert_not_called()
                    statements = [c.args[0].strip().upper() for c in cursor.execute.call_args_list]
                    self.assertFalse(any("TRANSACTION" in sql or sql.startswith("BEGIN") for sql in statements))
                    expected = state[:3] if provider == "mysql" else state[:2]
                    self.assertEqual(cursor.execute.call_args.args[1], expected)
                conn.rollback.assert_called_once()

    def test_read_only_sql_is_independent_of_scope(self):
        query = sdk.connect("sqlite", env=self.env)
        results = query.call("query_sql", {"sql": "SELECT title FROM orders WHERE id=?", "params": [1]})
        self.assertEqual(results["rows"], [["open"]])
        self.assertEqual(query.call("query_sql", {"sql": "SELECT * FROM private_orders"})["rows"], [[2, "internal"]])
        with self.assertRaises(sdk.ConnectorError) as invalid:
            query.call("query_sql", {"sql": "DELETE FROM orders", "params": []})
        self.assertEqual(invalid.exception.code, "INVALID_REQUEST")
        self.assertEqual(self.data.execute("SELECT COUNT(*) FROM orders").fetchone(), (1,))

    def test_sqlite_only_local_query_validation_is_invalid_request(self):
        with sdk.connect("sqlite", env=self.env) as db:
            with patch.object(sqlite3, "connect", wraps=sqlite3.connect) as dial:
                for token, params in [(":private_marker", ["private_marker"]), ("?", []),
                                      ("?", ["private_marker", 1])]:
                    with self.assertRaises(sdk.ConnectorError) as invalid:
                        db.call("query_sql", {"sql": "SELECT title FROM orders WHERE id=" + token,
                                              "params": params})
                    self.assertEqual(invalid.exception.code, "INVALID_REQUEST")
                    self.assertNotIn("private_marker", repr(invalid.exception))
                dial.assert_not_called()
                with self.assertRaises(sdk.ConnectorError) as failed:
                    db.call("query_sql", {"sql": "SELECT title FROM missing_private_marker"})
                self.assertEqual(failed.exception.code, "FAILED")
                self.assertNotIn("private_marker", repr(failed.exception))
                dial.assert_called_once()
            result = db.call("query_sql", {"sql": """SELECT title AS "?", 'it''s ?' FROM orders WHERE id = ?""",
                                           "params": [1]})
            self.assertEqual(result["rows"], [["open", "it's ?"]])

    def test_network_query_validation_stops_before_connect_and_preserves_driver_errors(self):
        for provider, prefix in [("postgres", "PG_"), ("mysql", "MYSQL_")]:
            settings = {prefix + key: value for key, value in {
                "HOST": "localhost", "USER": "reader", "DATABASE": "shop", "PASSWORD": "fixture"}.items()}
            with self.subTest(provider=provider), sdk.connect(provider, env=settings) as db:
                queries = [{"sql": "SELECT id FROM orders WHERE id = ?"},
                           {"sql": "SELECT id FROM orders", "params": ["private_marker"]}]
                if provider == "postgres":
                    queries.extend([
                        {"sql": 'WITH r AS (SELECT id AS "RecordID" FROM orders) SELECT recordid FROM r'},
                        {"sql": 'SELECT id AS "OrderID" FROM orders UNION SELECT id FROM customers ORDER BY orderid'},
                    ])
                server_error = sdk.validation.InputError("private_marker")
                with patch.object(sdk.database, "connect", side_effect=server_error) as dial:
                    for query in queries:
                        with self.assertRaises(sdk.ConnectorError) as invalid:
                            db.call("query_sql", query)
                        self.assertEqual(invalid.exception.code, "INVALID_REQUEST")
                        self.assertNotIn("private_marker", repr(invalid.exception))
                    dial.assert_not_called()
                    with self.assertRaises(sdk.ConnectorError) as failed:
                        db.call("query_sql", {"sql": "SELECT id FROM orders WHERE id = ?", "params": [1]})
                    self.assertEqual(failed.exception.code, "FAILED")
                    self.assertNotIn("private_marker", repr(failed.exception))
                    dial.assert_called_once()

    def test_unexpected_compiler_error_is_not_a_request_error(self):
        with sdk.connect("sqlite", env=self.env) as db, patch.object(sqlite3, "connect") as dial:
            with patch("soduwork_connector.connector_sqlite_query.prepare_query",
                       side_effect=RuntimeError("private_marker")):
                with self.assertRaises(sdk.ConnectorError) as failed:
                    db.call("query_sql", {"sql": "SELECT title FROM orders"})
            self.assertEqual(failed.exception.code, "FAILED")
            self.assertNotIn("private_marker", repr(failed.exception))
            dial.assert_not_called()

    def test_legacy_config_must_be_migrated_never_silently_ignored(self):
        with self.assertRaises(TypeError):
            sdk.connect("sqlite", env=self.env, tools=["read_rows"])
        for key in ("_databaseApproved", "confirmed", "direct", "caller", "tools",
                    "ALLOW_WRITES", "DATA_DELETE_SCOPE", "READ_TABLES", "SQL_QUERY_TABLES", "SCHEMA_WRITE_SCOPE"):
            with self.assertRaises(sdk.ConnectorError) as error:
                sdk.connect("sqlite", env={**self.env, key: "false"})
            self.assertEqual(error.exception.code, "INVALID_REQUEST")
        db = sdk.connect("sqlite", env=self.env)
        with self.assertRaises(sdk.ConnectorError) as error:
            db.call("unknown", {})
        self.assertEqual(error.exception.code, "INVALID_REQUEST")


if __name__ == "__main__":
    unittest.main()
