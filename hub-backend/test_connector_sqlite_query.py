"""Real disposable SQLite files for opt-in, parameterized read queries."""
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from app.services import connector_sqlite_query as query
from app.services.connector_database_extra import InputError
from app.services.connector_host_query import run
from app.services.connector_query_scope import tables


class SQLiteQuery(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.file = Path(directory.name) / "private-path #01.db"
        with closing(sqlite3.connect(self.file)) as conn:
            conn.executescript("""
                CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT, api_key TEXT,
                                        derived TEXT GENERATED ALWAYS AS (lower(api_key)));
                INSERT INTO customers VALUES (1, 'Alice', 'private-marker'), (2, 'Bob', NULL);
                CREATE TABLE orders (customer INTEGER, amount INTEGER);
                INSERT INTO orders VALUES (1, 30), (1, 10), (2, 15);
                CREATE TABLE internal (marker TEXT);
                INSERT INTO internal VALUES ('private-marker');
                CREATE VIEW summary AS SELECT amount FROM orders;
                CREATE VIEW rollup AS SELECT count(*) AS n FROM orders;
                CREATE VIEW constant_row AS SELECT 42 AS n;
            """)
        self.values = {"SQLITE_PATH": str(self.file), "SQL_QUERY_TABLES": "orders, customers"}

    def run_sql(self, sql, **extra):
        return run("sqlite", self.values, {"sql": sql, **extra}, 30)

    def deny(self, sql, **extra):
        with self.assertRaises(InputError) as raised:
            self.run_sql(sql, **extra)
        for secret in ("private-marker", str(self.file), sql):
            if secret:
                self.assertNotIn(secret, str(raised.exception))

    def test_opt_in_only_and_bounded_by_existing_read_scope(self):
        self.assertFalse(tables("sqlite", {}))
        self.assertEqual(tables("sqlite", self.values), {"customers", "orders"})
        self.values.update(ALLOW_WRITES="true", DATA_WRITE_SCOPE="*", SCHEMA_WRITE_SCOPE="*")
        for scope in ("", "*", "orders,*", "orders, ", "main.orders", "SQLITE_master", "sqlite_sequence",
                      "a" * 64, ",".join(["orders"] * 65)):
            with self.subTest(scope=scope):
                self.values["SQL_QUERY_TABLES"] = scope
                self.deny("SELECT amount FROM orders")
        self.values.update(READ_TABLES="orders", SQL_QUERY_TABLES="orders,customers")
        self.deny("SELECT amount FROM orders")
        self.values.update(READ_TABLES="orders,customers", SQL_QUERY_TABLES="orders")
        self.assertEqual(self.run_sql("SELECT COUNT(*) AS n FROM orders")["rows"], [[3]])
        self.deny("SELECT id FROM customers")

    def test_join_window_and_cte_use_bound_values(self):
        result = self.run_sql("""
            WITH totals AS (
                SELECT customer, SUM(amount) AS total FROM orders
                WHERE amount >= ? GROUP BY customer
            )
            SELECT name, total, RANK() OVER (ORDER BY total DESC) AS place
            FROM customers c JOIN totals t ON c.id=t.customer ORDER BY place
        """, params=[10])
        self.assertEqual(result, {"columns": ["name", "total", "place"],
                                  "rows": [["Alice", 40, 1], ["Bob", 15, 2]], "truncated": False})
        self.assertEqual(self.run_sql("SELECT name FROM customers WHERE name = ?",
                                      params=["Alice' OR 1=1"])["rows"], [])
        self.assertEqual(self.run_sql("SELECT name FROM customers WHERE ? AND ? IS NULL AND id > ?",
                                      params=[True, None, 1.5])["rows"], [["Bob"]])
        self.assertEqual(self.run_sql("SELECT COUNT(*) FROM orders WHERE amount > 100"),
                         {"columns": ["column_1"], "rows": [[0]], "truncated": False})

    def test_table_scope_applies_to_indirect_and_column_free_reads(self):
        self.values["SQL_QUERY_TABLES"] = "orders,summary,rollup,constant_row"
        for sql in ("SELECT * FROM internal", "SELECT count(*) FROM internal",
                    "SELECT count(*) FROM orders, internal", "SELECT 1 FROM main.internal",
                    "WITH a AS (SELECT * FROM internal) SELECT * FROM a",
                    "SELECT amount FROM orders WHERE EXISTS(SELECT 1 FROM internal)",
                    "SELECT * FROM orders UNION ALL SELECT marker, 1 FROM internal",
                    "SELECT * FROM summary", "SELECT count(*) FROM summary", "SELECT n FROM rollup",
                    "SELECT n FROM constant_row, orders", "SELECT * FROM main.sqlite_schema",
                    "SELECT * FROM pragma_table_list", "SELECT name FROM pragma_table_info('orders')"):
            with self.subTest(sql=sql):
                self.deny(sql)

    def test_virtual_and_shadow_tables_do_not_count_as_ordinary_tables(self):
        with closing(sqlite3.connect(self.file)) as conn:
            try:
                conn.execute("CREATE VIRTUAL TABLE search USING fts5(text)")
            except sqlite3.OperationalError as exc:
                if "no such module" in str(exc):
                    self.skipTest("SQLite built without FTS5")
                raise
        self.values["SQL_QUERY_TABLES"] = "orders,search,search_data"
        self.deny("SELECT count(*) FROM search")
        self.deny("SELECT count(*) FROM search_data")

    def test_sensitive_columns_cannot_be_aliased_or_used_in_computations(self):
        for expr in ("*", "api_key AS value", "length(API_KEY)", "derived", "max(api_key)"):
            self.deny("SELECT " + expr + " FROM customers")
        self.deny("SELECT id FROM customers WHERE api_key IS NULL")
        self.deny("SELECT id FROM customers ORDER BY api_key")
        self.assertEqual(self.run_sql("SELECT length('private-marker') FROM customers LIMIT 1"),
                         {"columns": ["column_1"], "rows": [[14]], "truncated": False})

    def test_writes_scripts_extensions_and_diagnostics_are_rejected(self):
        self.values.update(ALLOW_WRITES="true", DATA_WRITE_SCOPE="*", SCHEMA_WRITE_SCOPE="*")
        before = self.file.read_bytes()
        for sql in ("DELETE FROM orders", "SELECT * FROM orders; DELETE FROM orders",
                    "WITH picked AS (SELECT amount FROM orders) DELETE FROM orders RETURNING amount",
                    "WITH picked AS (SELECT * FROM orders) UPDATE orders SET amount = 0",
                    "SELECT * FROM orders; SELECT * FROM orders", "PRAGMA query_only=OFF",
                    "ATTACH ':memory:' AS other", "EXPLAIN SELECT * FROM orders",
                    "SELECT load_extension('private-marker') FROM orders", "SELECT sqlite_version() FROM orders",
                    "SELECT randomblob(99999999) FROM orders", "SELECT * FROM [private-marker]",
                    "SELECT amount FROM orders -- comment", "SELECT amount FROM orders\x00",
                    "WITH RECURSIVE seq(n) AS (SELECT amount FROM orders UNION ALL SELECT n+1 FROM seq WHERE n<5)"
                    " SELECT n FROM seq", "SELECT 1"):
            with self.subTest(sql=sql):
                self.deny(sql)
        self.assertEqual(before, self.file.read_bytes())
        self.assertEqual(self.run_sql("SELECT sum(amount) AS n FROM orders")["rows"], [[55]])

    def test_parameters_limits_and_output_budgets(self):
        for args in ({"params": [float("nan")]}, {"params": [float("inf")]}, {"params": [2 ** 63]},
                     {"params": ["x" * 32768]}, {"params": {}}, {"params": [{}]}, {"params": [1] * 33},
                     {"params": [[1]]}, {"params": [1, 2]}, {"limit": 0}, {"limit": 101}, {"limit": True},
                     {"extra": True}):
            self.deny("SELECT amount FROM orders WHERE amount = ?", **args)
        for marker in (":value", "@value", "$value", "?1"):
            self.deny("SELECT amount FROM orders WHERE amount = " + marker, params=[10])
        self.deny("SELECT * FROM orders" + " " * 4096)
        self.deny("SELECT " + ",".join(["amount"] * 65) + " FROM orders")
        self.deny("SELECT " + "amount+" * 60 + "0 FROM orders")
        self.deny("SELECT ? AS txt FROM orders", params=["x" * 25000])
        self.deny("SELECT COUNT(*) FROM " + ",".join("orders AS o" + str(i) for i in range(14)))
        with patch.object(query, "_MAX_SECONDS", 0):
            self.deny("SELECT * FROM orders")
        statement = "SELECT amount FROM orders ORDER BY amount"
        self.assertEqual(self.run_sql(statement, limit=2),
                         {"columns": ["amount"], "rows": [[10], [15]], "truncated": True})
        self.assertFalse(self.run_sql(statement, limit=3)["truncated"])
        rows = self.run_sql("SELECT a.amount FROM orders a, orders b, orders c")
        self.assertTrue(rows["truncated"])
        self.assertEqual(len(rows["rows"]), 20)

    def test_missing_runtime_protection_fails_closed(self):
        with patch.object(query.sqlite3, "SQLITE_LIMIT_EXPR_DEPTH", None):
            self.deny("SELECT * FROM orders")
