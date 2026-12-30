"""Exercise native query access independently of host-managed grants."""
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import Mock

from app.services import connector_network_query as network
from app.services import connector_sqlite_query as sqlite
from app.services.connector_database_extra import InputError
from app.services.connector_host_query import compile_query, run
from app.services.connector_query_compiler import compile_direct_query


class DirectSQLiteQuery(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "direct.db"
        self.values = {"SQLITE_PATH": str(self.path)}
        with closing(sqlite3.connect(self.path)) as db:
            db.executescript("""
                CREATE TABLE orders (id INTEGER PRIMARY KEY, token TEXT);
                INSERT INTO orders VALUES (1,'first'), (2,'second');
                CREATE TABLE lines (ref INTEGER, amount INTEGER);
                INSERT INTO lines VALUES (1,3), (2,4);
                CREATE VIEW unsupported AS SELECT * FROM orders;
            """)

    def test_native_file_access_without_host_column_or_table_rules(self):
        args = {"sql": "SELECT token, amount FROM orders JOIN lines ON id=ref WHERE amount>? ORDER BY id",
                "params": [1], "limit": 1}
        expected = {"columns": ["token", "amount"], "rows": [["first", 3]], "truncated": True}
        self.assertEqual(sqlite.execute_direct(self.values, args, 5), expected)
        with self.assertRaises(InputError):
            run("sqlite", self.values, args, 5)
        with self.assertRaises(InputError):
            run("sqlite", {**self.values, "SQL_QUERY_TABLES": "orders,lines"}, args, 5)
        self.assertEqual(sqlite.execute_direct(self.values, {
            "sql": "SELECT id FROM orders WHERE token=?", "params": ["first' OR 1=1"]}, 5)["rows"], [])

    def test_native_file_access_is_still_a_bounded_read(self):
        original = self.path.read_bytes()
        for statement in ("SELECT * FROM unsupported", "SELECT * FROM sqlite_schema",
                          "DELETE FROM lines", "SELECT token FROM orders; DELETE FROM orders",
                          "WITH t AS (SELECT id FROM orders) UPDATE orders SET token='third'",
                          "SELECT load_extension(?) FROM lines"):
            with self.subTest(statement=statement), self.assertRaises(InputError):
                sqlite.execute_direct(self.values, {"sql": statement}, 5)
        for extra in ({"host": False}, {"direct": True}, {"limit": 101}):
            with self.assertRaises(InputError):
                sqlite.execute_direct(self.values, {"sql": "SELECT id FROM orders", **extra}, 5)
        self.assertEqual(original, self.path.read_bytes())


class DirectNetworkQuery(unittest.TestCase):
    def test_compiler_derives_sources_and_host_retains_its_filters(self):
        for kind in ("postgres", "mysql"):
            args = {"sql": "SELECT o.token FROM orders o JOIN lines l ON o.id=l.ref WHERE l.amount>?",
                    "params": [20]}
            plan = compile_direct_query(kind, args)
            prefix = "public." if kind == "postgres" else ""
            self.assertEqual(plan.columns, {prefix + "orders": {"id", "token"},
                                            prefix + "lines": {"ref", "amount"}})
            self.assertEqual(plan.params, (20,))
            with self.assertRaises(InputError):
                compile_query(kind, args, set(plan.columns))
            with self.assertRaises(InputError):
                compile_query(kind, {"sql": "SELECT id FROM orders"}, {prefix + "lines"})
            for extra in ({"host": False}, {"direct": True}, {"sql": "DELETE FROM orders"},
                          {"sql": "SELECT id FROM orders; SELECT id FROM orders"}, {"limit": 101}):
                with self.assertRaises(InputError):
                    compile_direct_query(kind, {**args, **extra})

    def test_direct_union_checks_each_physical_source_and_bounds_the_combined_result(self):
        args = {"sql": "SELECT id FROM orders WHERE amount > ? UNION ALL "
                       "SELECT ref AS token FROM lines WHERE price > ? ORDER BY id", "params": [10, 20], "limit": 1}
        for kind in ("postgres", "mysql"):
            plan = compile_direct_query(kind, args)
            prefix = "public." if kind == "postgres" else ""
            self.assertEqual(plan.columns, {prefix + "lines": {"ref", "price"},
                                            prefix + "orders": {"id", "amount"}})
            # The host rejects the intermediate alias. Direct execution uses the account.
            with self.assertRaises(InputError):
                compile_query(kind, args, set(plan.columns))
            db = Mock()
            cursor = db.cursor.return_value
            cursor.fetchone.side_effect = ([(True,), (42,), (43,)] if kind == "postgres"
                                           else [(1, 2000, "utf8mb4"), (1,), None, (1,), (1,), None, (1,)])
            integer = "int4" if kind == "postgres" else "int"
            cursor.fetchmany.side_effect = [[("ref", integer), ("price", integer)],
                                            [("id", integer), ("amount", integer)],
                                            [(1, False), (2, False)]]
            result = network.run_direct(kind, {}, args, 5, Mock(return_value=db), Mock())
            self.assertEqual(result, {"columns": ["id"], "rows": [[1]], "truncated": True})
            cursor.execute.assert_called_with(plan.bounded_sql, (10, 20))
            cursor.fetchmany.assert_called_with(2)
            db.rollback.assert_called_once()
            db.commit.assert_not_called()

    def test_writer_sessions_use_read_only_transactions_and_native_access(self):
        for kind in ("postgres", "mysql"):
            db, verify = Mock(), Mock()
            cursor = db.cursor.return_value
            cursor.fetchone.side_effect = ([(True,), (42,)] if kind == "postgres"
                                           else [(1, 2000, "utf8mb4"), (1,), None, (1,)])
            cursor.fetchmany.side_effect = [[("token", "text")], [("first", False), ("second", False)]]
            args = {"sql": "SELECT token FROM orders WHERE token<>?", "params": ["skip"], "limit": 1}
            result = network.run_direct(kind, {}, args, 5, Mock(return_value=db), verify)
            verify.assert_called_once_with(cursor, kind, {}, probe=False)
            self.assertEqual(result, {"columns": ["token"], "rows": [["first"]], "truncated": True})
            self.assertEqual(cursor.execute.call_args.args[1], ("skip",))
            statements = " ".join(call.args[0] for call in cursor.execute.call_args_list)
            self.assertIn("TRANSACTION READ ONLY", statements)
            self.assertNotIn("SHOW GRANTS", statements)
            self.assertNotIn("CURRENT_ROLE", statements)
            self.assertNotIn("has_table_privilege", statements)
            self.assertNotIn("pg_roles", statements)
            db.rollback.assert_called_once()
            db.commit.assert_not_called()
            db.close.assert_called_once()

    def test_unverified_read_only_transaction_aborts_before_query(self):
        for kind in ("postgres", "mysql"):
            db, verify = Mock(), Mock()
            db.cursor.return_value.fetchone.return_value = (False,) if kind == "postgres" else (0, 2000, "utf8mb4")
            with self.assertRaises(InputError):
                network.run_direct(kind, {}, {"sql": "SELECT id FROM orders"}, 5, Mock(return_value=db), verify)
            verify.assert_not_called()
            db.rollback.assert_called_once()
            db.commit.assert_not_called()
            db.close.assert_called_once()
