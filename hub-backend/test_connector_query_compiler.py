"""Offline grammar tests for the two network SQL drivers."""
import unittest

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

    def test_single_statement_and_closed_grammar(self):
        for sql in ("", "SELECT", "SELECT 1", "SELECT ? FROM records", "SELECT True FROM records",
                    "DELETE FROM records", "WITH t AS (SELECT id FROM records) SELECT id FROM t",
                    "SELECT MAX((SELECT id FROM records)) FROM records", "SELECT (id) FROM records",
                    "SELECT NOW() FROM records", "SELECT user(id) FROM records",
                    "SELECT current_user() FROM records", "SELECT x.y(id) FROM records",
                    "SELECT 1+id FROM records", "SELECT 'private_marker' FROM records",
                    "SELECT id INTO private_marker FROM records", "SELECT id FROM (SELECT id FROM records) r"):
            self.reject(sql)
        for suffix in (";SELECT id FROM records", ";", " -- comment", " /* comment */", "# comment",
                       " UNION SELECT id FROM records", " FOR UPDATE", " INTO OUTFILE 'private_marker'",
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
