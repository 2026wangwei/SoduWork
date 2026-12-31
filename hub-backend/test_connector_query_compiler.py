"""Offline grammar tests for the two network SQL drivers."""
import sqlite3
import unittest

from app.services import connector_network_query as network
from app.services.connector_database_extra import InputError
from app.services.connector_host_query import compile_query


class QueryCompiler(unittest.TestCase):
    def plan(self, sql, kind="mysql", **args):
        tables = frozenset(("public." if kind == "postgres" else "") + table
                           for table in ("records", "customers", "pg_business"))
        return compile_query(kind, {"sql": sql, **args}, tables)

    def reject(self, sql, **args):
        for kind in ("mysql", "postgres"):
            with self.subTest(kind=kind, sql=sql[:60]):
                with self.assertRaises(InputError) as failure:
                    self.plan(sql, kind, **args)
                for part in ("records", "customers", "private_marker"):
                    self.assertNotIn(part, str(failure.exception))

    def test_two_dialects_regenerate_a_parameterized_join(self):
        query = """
            SELECT c.name, SUM(r.amount) AS total
            FROM records r JOIN customers c ON r.customer_id = c.id
            WHERE r.amount > ? GROUP BY c.name ORDER BY total DESC
        """
        for kind in ("mysql", "postgres"):
            plan = self.plan(query, kind, params=[90])
            prefix = "public." if kind == "postgres" else ""
            self.assertEqual(plan.columns, {prefix + "records": {"amount", "customer_id"},
                                            prefix + "customers": {"name", "id"}})
            self.assertTrue(all(isinstance(names, frozenset) for names in plan.columns.values()))
            self.assertEqual(plan.params, (90,))
            self.assertEqual(plan.labels, ("name", "total"))
            self.assertEqual(plan.limit, 20)
            if kind == "mysql":
                self.assertEqual(plan.sql,
                    "SELECT `c`.`name` AS `name`, SUM(`r`.`amount`) AS `total` "
                    "FROM `records` AS `r` INNER JOIN `customers` AS `c` ON `r`.`customer_id` = `c`.`id` "
                    "WHERE `r`.`amount` > %s GROUP BY `c`.`name` ORDER BY SUM(`r`.`amount`) DESC LIMIT 21")
            else:
                self.assertEqual(plan.sql,
                    'SELECT "c"."name" AS "name", pg_catalog.sum("r"."amount") AS "total" '
                    'FROM ONLY "public"."records" AS "r" INNER JOIN ONLY "public"."customers" AS "c" '
                    'ON "r"."customer_id" = "c"."id" WHERE "r"."amount" > %s '
                    'GROUP BY "c"."name" ORDER BY pg_catalog.sum("r"."amount") DESC LIMIT 21')

    def test_bounded_projection_guards_every_value_without_changing_order_or_binding(self):
        query = ("SELECT name AS company, MAX(amount) AS total FROM records WHERE id > ? "
                 "GROUP BY name ORDER BY company, total DESC LIMIT 4")
        for kind in ("mysql", "postgres"):
            plan = self.plan(query, kind, params=[7])
            self.assertEqual(plan.labels, ("company", "total"))
            self.assertEqual(plan.bounded_sql.count("CASE WHEN "), 2)
            self.assertEqual(plan.bounded_sql.count(" > 4096 THEN NULL ELSE "), 2)
            self.assertEqual(plan.bounded_sql.count("COALESCE("), 2)
            self.assertIn(" > 4096 OR COALESCE(", plan.bounded_sql)
            self.assertEqual(plan.bounded_sql.count("__sw_oversize"), 1)
            self.assertNotIn("__sw_oversize", plan.sql)
            self.assertEqual(plan.bounded_sql.split(" FROM ")[1], plan.sql.split(" FROM ")[1])
            self.assertEqual(plan.bounded_sql.count("%s"), 1)
            self.assertEqual(plan.params, (7,))
            if kind == "postgres":
                self.assertIn('pg_catalog.octet_length(CAST("records"."name" AS pg_catalog.text))', plan.bounded_sql)
                self.assertTrue(plan.bounded_sql.endswith(
                    'ORDER BY "records"."name" ASC, pg_catalog.max("records"."amount") DESC LIMIT 5'))
            else:
                self.assertIn("OCTET_LENGTH(`records`.`name`)", plan.bounded_sql)
                self.assertTrue(plan.bounded_sql.endswith(
                    "ORDER BY `records`.`name` ASC, MAX(`records`.`amount`) DESC LIMIT 5"))
        self.reject("SELECT id AS __SW_OVERSIZE FROM records")
        self.reject("SELECT __sw_oversize FROM records")

    def test_bind_order_is_independent_of_client_values(self):
        params = ["private_marker' OR 1=1", None, True, 1.25, 6, "x%"]
        for kind in ("mysql", "postgres"):
            plan = self.plan(
                "SELECT id reference FROM records WHERE (name IN (?,?) OR active = ?) "
                "AND cost BETWEEN ? AND ? AND comment IS NOT NULL AND name LIKE ? ORDER BY created, reference DESC",
                kind, params=params)
            self.assertEqual(plan.params, tuple(params))
            self.assertNotIn("private_marker", plan.sql)
            self.assertEqual(plan.sql.count("%s"), 6)
            self.assertIn("ORDER BY", plan.sql)
            self.assertEqual(next(iter(plan.columns.values())), {"id", "name", "active", "cost", "comment", "created"})
            self.assertEqual(plan.labels, ("reference",))

    def test_aggregation_cannot_silently_pick_arbitrary_rows(self):
        for sql in ("SELECT id, SUM(amount) FROM records", "SELECT id FROM records GROUP BY name",
                    "SELECT COUNT(*) FROM records ORDER BY amount", "SELECT id FROM records HAVING COUNT(*) > ?"):
            self.reject(sql, params=[10] if "?" in sql else [])
        self.reject("SELECT CURRENT_USER FROM records")
        for kind in ("mysql", "postgres"):
            plan = self.plan("SELECT id, COUNT(*) n FROM records r GROUP BY r.id ORDER BY n", kind)
            self.assertEqual(plan.labels, ("id", "n"))
        with self.assertRaises(InputError):
            self.plan('SELECT id AS "Label" FROM records ORDER BY label', "postgres")

    def test_valid_maximums_and_compiler_diagnostics(self):
        for kind in ("mysql", "postgres"):
            fields = ",".join("a.col" + str(n) for n in range(16))
            joins = "".join(f" INNER JOIN records b{i} ON a.id = b{i}.id" for i in range(3))
            binds = ",".join(["?"] * 32)
            sql = f"SELECT {fields} FROM records a{joins} WHERE a.name IN ({binds})"
            plan = self.plan(sql, kind, params=["private_marker"] * 31 + ["x" * 4096])
            self.assertEqual(plan.bounded_sql.count("%s"), 32)
            self.assertEqual(plan.bounded_sql.count("CASE WHEN "), 16)
            self.assertNotIn("private_marker", repr(plan))
            self.assertNotIn("private_marker", plan.bounded_sql)
            self.assertNotIn("records", repr(plan))

    def test_projection_having_and_self_join_collect_all_sources(self):
        plan = self.plan(
            "SELECT MAX(a.amount), MIN(b.amount), AVG(a.amount), COUNT(*), COUNT(b.id) n "
            "FROM records AS a LEFT OUTER JOIN records b ON a.related = b.id AND b.team = a.team "
            "WHERE a.closed IS NULL HAVING SUM(b.cost) > ? ORDER BY n", params=[0])
        self.assertEqual(plan.labels, ("max", "min", "avg", "count", "n"))
        self.assertEqual(plan.columns, {"records": {"amount", "id", "team", "related", "closed", "cost"}})
        self.assertEqual(self.plan("SELECT COUNT(*) FROM records").columns, {"records": frozenset()})
        self.assertIn("LEFT JOIN", plan.sql)

    def test_postgres_schema_case_and_mysql_qualification(self):
        plan = compile_query("postgres", {"sql": 'SELECT "Item" FROM "Sales"."Records"'}, {"Sales.Records"})
        self.assertIn('FROM ONLY "Sales"."Records"', plan.sql)
        self.assertEqual(plan.columns, {"Sales.Records": {"Item"}})
        self.assertEqual(self.plan("SELECT ID FROM PUBLIC.RECORDS", "postgres").columns, {"public.records": {"id"}})
        self.assertIn("public.pg_business", self.plan("SELECT id FROM pg_business", "postgres").columns)
        with self.assertRaises(InputError):
            self.plan("SELECT id FROM public.records", "mysql")
        for schema in ("pg_catalog", "pg_temp", "pg_toast", "information_schema", "PG_INTERNAL"):
            with self.assertRaises(InputError):
                compile_query("postgres", {"sql": f'SELECT id FROM "{schema}".records'}, {schema + ".records"})
        for kind, scope in (("postgres", {"records"}), ("mysql", {"*"}), ("postgres", {"reporting.records"}),
                            ("sqlite", {"records"}), ("mysql", {"private_marker"})):
            with self.assertRaises(InputError):
                compile_query(kind, {"sql": "SELECT id FROM records"}, scope)

    def test_mysql_derived_columns_resolve_to_the_declared_spelling_only(self):
        ranked = ("WITH ranked AS (SELECT RecordID AS item, ROW_NUMBER() OVER (ORDER BY Score DESC) "
                  "AS RankNo FROM records) SELECT r.ITEM AS ref FROM ranked r WHERE r.rankno = ?")
        plan = self.plan(ranked, params=[1])
        self.assertEqual(plan.columns, {"records": {"RecordID", "Score"}})
        self.assertIn("`r`.`item` AS `ref`", plan.sql)
        self.assertIn("WHERE `r`.`RankNo` = %s", plan.bounded_sql)
        self.assertEqual(plan.params, (1,))
        self.reject(ranked.replace("r.rankno", "r.Score"), params=[1])
        union = ("SELECT id AS RecordID FROM records UNION ALL "
                 "SELECT customer_id AS CustomerID FROM customers ORDER BY recordid")
        combined = self.plan(union)
        self.assertEqual(combined.labels, ("RecordID",))
        self.assertEqual(combined.columns, {"records": {"id"}, "customers": {"customer_id"}})
        self.assertIn("ORDER BY `__sw_union`.`RecordID` ASC", combined.bounded_sql)
        self.reject(union.replace("BY recordid", "BY customerid"))

    def test_postgres_derived_columns_preserve_quoted_case(self):
        for query in ('WITH r AS (SELECT id AS "RecordID" FROM records) SELECT {} FROM r',
                      'SELECT id AS "RecordID" FROM records UNION SELECT id FROM customers ORDER BY {}'):
            self.assertEqual(self.plan(query.format('"RecordID"'), "postgres").labels, ("RecordID",))
            for name in ("recordid", "RecordID", '"recordid"'):
                with self.assertRaises(InputError):
                    self.plan(query.format(name), "postgres")

    def test_only_approved_identifiers_and_sources(self):
        for fields in ("*", "r.*", "id AS password", "COUNT(password)", "r.access_token AS label",
                       "r.ctid", "tableoid", "r._rowid", "id, id", "id AS n, id AS N", "COUNT(), id"):
            self.reject(f"SELECT {fields} FROM records r")
        for rest in ("WHERE token IS NULL", "ORDER BY secret", "GROUP BY secret",
                     "HAVING MAX(api_key) IS NULL", "WHERE r.password IS NOT NULL",
                     "JOIN customers c ON r.private_key=c.id", "JOIN private_marker c ON r.id=c.id",
                     "JOIN customers c ON r.id=r.id", "JOIN customers c ON c.id=unknown.id",
                     "JOIN customers r ON r.id=r.id", "JOIN customers c ON r.id=c.id ORDER BY secret",
                     "JOIN customers c ON r.id=c.id WHERE amount IS NULL", "JOIN customers c",
                     "JOIN customers c ON r.id=c.id JOIN customers d ON r.id=c.id"):
            self.reject("SELECT r.id FROM records r " + rest)
        self.reject("SELECT id FROM records r JOIN customers c ON r.id=c.id")
        self.reject("SELECT COUNT(*) FROM private_marker")
        self.reject("SELECT id FROM records r JOIN customers c ON r.id=c.id AND c.token=r.id")

    def test_scoped_rank_and_union_preserve_physical_columns_and_binding(self):
        ranking = (
            "WITH ranked AS (SELECT id, ROW_NUMBER() OVER (PARTITION BY region, team "
            "ORDER BY score DESC, id) AS rn FROM records WHERE status = ?) "
            "SELECT r.id, r.rn AS pos FROM ranked r WHERE r.rn <= ? ORDER BY pos LIMIT 4")
        combined = ("SELECT id AS ref FROM records WHERE score > ? UNION ALL "
                    "SELECT customer_id FROM customers WHERE region = ? ORDER BY ref DESC LIMIT 2")
        for kind, prefix in (("mysql", ""), ("postgres", "public.")):
            plan = self.plan(ranking, kind, params=["private_marker", 1])
            self.assertEqual(plan.columns, {prefix + "records": {"region", "team", "score", "id", "status"}})
            self.assertEqual(plan.params, ("private_marker", 1))
            self.assertEqual(plan.labels, ("id", "pos"))
            self.assertIn("pg_catalog.row_number()" if prefix else "ROW_NUMBER()", plan.sql)
            self.assertTrue(plan.sql.endswith(" ASC LIMIT 5"))
            self.assertNotIn("private_marker", plan.sql)
            self.assertEqual(plan.bounded_sql.count("CASE WHEN "), 2)
            self.assertEqual(plan.bounded_sql.count("%s"), 2)
            plan = self.plan(combined, kind, params=[10, "west"], limit=1)
            self.assertEqual(plan.columns, {prefix + "records": {"id", "score"},
                                            prefix + "customers": {"customer_id", "region"}})
            self.assertEqual(plan.params, (10, "west"))
            self.assertEqual(plan.labels, ("ref",))
            self.assertEqual(plan.bounded_sql.count("CASE WHEN "), 1)
            self.assertEqual(plan.bounded_sql.count("__sw_oversize"), 1)
            self.assertEqual(plan.bounded_sql.count("%s"), 2)
            self.assertIn(" UNION ALL ", plan.bounded_sql)
            self.assertTrue(plan.bounded_sql.endswith(" DESC LIMIT 2"))

    def test_compiled_results_on_offline_sql_fixture(self):
        # SQLite accepts this subset of the generated MySQL syntax. Adapt only
        # the driver placeholder and byte length function for the local fixture.
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.create_function("OCTET_LENGTH", 1, lambda v: len(str(v).encode()))
        db.executescript("""
            CREATE TABLE records(id INTEGER, team TEXT, score INTEGER);
            INSERT INTO records VALUES (3,'A',2),(4,'A',1),(5,'B',3);
            CREATE TABLE customers(id INTEGER);
            INSERT INTO customers VALUES (5),(6);
        """)

        def run(sql, params):
            plan = self.plan(sql, params=params)
            return db.execute(plan.bounded_sql.replace("%s", "?"), plan.params).fetchall()

        ranked = ("WITH r AS (SELECT id, ROW_NUMBER() OVER (PARTITION BY team ORDER BY score DESC) Rn "
                  "FROM records WHERE score > ?) SELECT id FROM r WHERE rn = ? ORDER BY id")
        self.assertEqual(run(ranked, [0, 1]), [(3, 0), (5, 0)])
        combined = ("SELECT id AS RecordID FROM records WHERE score > ? UNION "
                    "SELECT id FROM customers WHERE id < ? ORDER BY recordid")
        self.assertEqual(run(combined, [1, 7]), [(3, 0), (5, 0), (6, 0)])
        self.assertEqual(run(combined.replace("UNION", "UNION ALL"), [1, 7]),
                         [(3, 0), (5, 0), (5, 0), (6, 0)])
        db.execute("UPDATE records SET team = ? WHERE id = 3", ("x" * 4097,))
        self.assertEqual(run("SELECT team FROM records WHERE id = ? UNION ALL "
                             "SELECT team FROM records WHERE id = ?", [3, 5]), [(None, 1), ("B", 0)])

    def test_union_applies_one_limit_and_keeps_first_branch_labels_by_position(self):
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.create_function("OCTET_LENGTH", 1, lambda v: len(str(v).encode()))
        for table, start in (("records", 0), ("customers", 130)):
            db.execute(f"CREATE TABLE {table}(id INTEGER, name TEXT)")
            db.executemany(f"INSERT INTO {table} VALUES (?, ?)", [(i, str(i)) for i in range(start, start + 130)])
        for operator in ("UNION", "UNION ALL"):
            for inline, requested in ((100, 100), (3, 100), (100, 3)):
                # Opposite aliases in the second branch must never remap the values.
                sql = (f"SELECT id AS ref, name AS body FROM records {operator} "
                       f"SELECT id AS body, name AS ref FROM customers ORDER BY ref DESC LIMIT {inline}")
                plan = self.plan(sql, limit=requested)
                maximum = min(inline, requested)
                self.assertEqual(plan.bounded_sql.count(" LIMIT "), 1)
                self.assertEqual(len(db.execute(plan.bounded_sql).fetchall()), maximum + 1)
                result = network._result(db.cursor(), plan)
                self.assertTrue(result["truncated"])
                self.assertEqual(result["columns"], ["ref", "body"])
                self.assertEqual(result["rows"], [[i, str(i)] for i in range(259, 259 - maximum, -1)])

    def test_scopes_do_not_share_aliases_or_allow_undeclared_inputs(self):
        for sql in (
            "WITH t AS (SELECT id FROM t) SELECT id FROM t",
            "WITH t AS (SELECT id FROM private_marker) SELECT id FROM t",
            "WITH t AS (SELECT id FROM records) SELECT id FROM customers",
            "WITH t AS (SELECT id FROM records) SELECT missing FROM t",
            "WITH t AS (SELECT id FROM records) SELECT records.id FROM t",
            "WITH t AS (SELECT id FROM records) SELECT id FROM t WHERE missing IS NULL",
            "WITH t AS (SELECT id, access_token FROM records) SELECT id FROM t",
            "WITH t AS (SELECT id, name AS password FROM records) SELECT id FROM t",
            "WITH t AS (SELECT id FROM records ORDER BY id) SELECT id FROM t",
            "WITH RECURSIVE t AS (SELECT id FROM records) SELECT id FROM t",
            "WITH t AS (SELECT id FROM records) SELECT id FROM t UNION SELECT id FROM records",
            "SELECT id FROM records UNION ALL SELECT id FROM private_marker",
            "SELECT id FROM records UNION ALL SELECT token AS id FROM customers",
            "SELECT id FROM records UNION SELECT id AS token FROM customers",
            "SELECT id FROM records r UNION SELECT r.id FROM customers",
            "SELECT id FROM records UNION SELECT id, name FROM customers",
            "SELECT id FROM records UNION SELECT id FROM customers ORDER BY name",
            "SELECT id FROM records ORDER BY id UNION SELECT id FROM customers",
            "SELECT id FROM records UNION SELECT id FROM records UNION SELECT id FROM records",
            "SELECT a.id FROM records a JOIN records b ON a.id=b.id JOIN records c ON a.id=c.id "
            "UNION SELECT x.id FROM records x JOIN records y ON x.id=y.id",
            "SELECT id, COUNT(*) FROM records UNION SELECT id, name FROM records",
            "SELECT ROW_NUMBER() OVER () FROM records",
            "SELECT ROW_NUMBER() OVER (ORDER BY password) FROM records",
            "SELECT ROW_NUMBER() OVER (PARTITION BY token ORDER BY name) FROM records",
            "SELECT ROW_NUMBER() OVER (ORDER BY x.id) FROM records",
            "SELECT ROW_NUMBER() OVER (ORDER BY id), SUM(score) FROM records",
            "SELECT ROW_NUMBER() OVER (ORDER BY id ROWS UNBOUNDED PRECEDING) FROM records",
            "SELECT RANK() OVER (ORDER BY id) FROM records",
        ):
            self.reject(sql)
        self.reject("SELECT id FROM records WHERE id = ? UNION SELECT id FROM records WHERE id = ?", params=[1])

    def test_single_statement_and_closed_grammar(self):
        for sql in ("", "SELECT", "SELECT 1", "SELECT ? FROM records", "SELECT True FROM records",
                    "DELETE FROM records", "WITH t AS (DELETE FROM records) SELECT id FROM t",
                    "SELECT MAX((SELECT id FROM records)) FROM records", "SELECT (id) FROM records",
                    "SELECT NOW() FROM records", "SELECT user(id) FROM records",
                    "SELECT current_user() FROM records", "SELECT x.y(id) FROM records",
                    "SELECT 1+id FROM records", "SELECT 'private_marker' FROM records",
                    "SELECT id INTO private_marker FROM records", "SELECT id FROM (SELECT id FROM records) r"):
            self.reject(sql)
        for suffix in (";SELECT id FROM records", ";", " -- comment", " /* comment */", "# comment",
                       " UNION SELECT * FROM records", " FOR UPDATE", " INTO OUTFILE 'private_marker'",
                       " WHERE id=1", " WHERE id=:id", " WHERE id=%s", " WHERE id=@x", " WHERE id=$1",
                       " WHERE id=?", " WHERE NOT id", " WHERE 1=1", " ORDER BY 1", " OFFSET 1",
                       " LIMIT ?", "\x00", "\u200b", " WHERE id COLLATE x IS NULL"):
            self.reject("SELECT id FROM records" + suffix)

    def test_limits_bound_syntax_output_and_driver_payload(self):
        sql = "SELECT id FROM records"
        for literal, requested, expected in ((7, 15, 7), (30, 8, 8), (100, 100, 100)):
            plan = self.plan(f"{sql} LIMIT {literal}", limit=requested)
            self.assertEqual(plan.limit, expected)
            self.assertTrue(plan.sql.endswith(f" LIMIT {expected + 1}"))
        for invalid in ("0", "01", "101", "-1", "1,2", "1.0"):
            self.reject(sql + " LIMIT " + invalid)
        for bad in (True, 0, 101, "1", None):
            self.reject(sql, limit=bad)
        self.reject(sql, other="extra")
        self.reject(sql + " " * 4096)
        self.reject("SELECT " + ", ".join("col" + str(i) for i in range(17)) + " FROM records")
        self.reject("SELECT " + "a" * 64 + " FROM records")
        self.reject(sql + " WHERE " + "(" * 5 + "id IS NULL" + ")" * 5)
        self.reject(sql + " WHERE " + " OR ".join(["id IS NULL"] * 100))
        self.reject("SELECT x.id FROM records x" + "".join(
            f" JOIN records b{i} ON x.id = b{i}.id" for i in range(4)))
        for bad in (None, {}, [], [1, 2], [[]], [{}], ["\x00"], ["\ud800"], [1 << 63],
                    [float("inf")], [float("nan")], ["x" * 4097], ["界" * 1366]):
            self.reject(sql + " WHERE id = ?", params=bad)
        self.reject(sql + " WHERE id IN (" + ",".join(["?"] * 33) + ")", params=[0] * 33)
        self.reject(sql + " WHERE id IN (" + ",".join(["?"] * 8) + ")", params=["x" * 4096] * 8)
