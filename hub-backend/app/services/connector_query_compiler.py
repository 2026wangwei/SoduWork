"""Parse a limited SELECT grammar and emit a new, parameterized driver statement."""
from __future__ import annotations

import math
import re
from dataclasses import dataclass

from .connector_database_extra import InputError, _json

_SYNTAX = "仅支持受限 SELECT 查询，请显式指定列并用 ? 绑定参数"
_INVALID = "自定义查询参数无效或超过限制"
_NAME = re.compile(r"[a-zA-Z_][a-zA-Z_0-9]{0,62}")
_TOKEN = re.compile(r'[ \t\r\n]+|[a-zA-Z_][a-zA-Z_0-9]*|[0-9]+|"[a-zA-Z_0-9]+"|'
                    r'\x60[a-zA-Z_0-9]+\x60|<>|!=|<=|>=|[=?.,*()<>]')
_KEYWORDS = frozenset("""
    SELECT DISTINCT FROM WHERE AND OR NOT IS NULL TRUE FALSE IN LIKE BETWEEN
    JOIN ON AS INNER LEFT RIGHT OUTER FULL CROSS NATURAL USING GROUP BY HAVING
    ORDER ASC DESC LIMIT OFFSET UNION ALL INTERSECT EXCEPT WITH FOR INTO UPDATE
    INSERT DELETE CREATE DROP ALTER RETURNING VALUES SET CASE WHEN THEN ELSE END
    WINDOW OVER FILTER FETCH COLLATE LOCK TABLE ONLY PROCEDURE
    CURRENT_DATE CURRENT_TIME CURRENT_TIMESTAMP CURRENT_USER SESSION_USER SYSTEM_USER
""".split())
MAX_SQL = 4096
MAX_PARAMS = 32
MAX_ROWS = 100
MAX_SOURCES = 4
MAX_OUTPUTS = 16

_SYSTEM_COLUMNS = frozenset({"ctid", "tableoid", "xmin", "xmax", "cmin", "cmax", "_rowid"})


@dataclass(frozen=True, repr=False)
class Plan:
    sql: str
    bounded_sql: str
    params: tuple
    limit: int
    columns: dict[str, frozenset[str]]
    labels: tuple[str, ...]
    projection_names: frozenset[str]


@dataclass(frozen=True, repr=False)
class _Block:
    sql: str
    bounded_sql: str
    labels: tuple[str, ...]
    ordered: bool


@dataclass(frozen=True)
class _Expression:
    source: str
    column: str
    function: str = ""
    partition: tuple[_Expression, ...] = ()
    ordering: tuple[tuple[_Expression, str], ...] = ()


def _tokens(sql):
    tokens = []
    position = 0
    while position < len(sql):
        match = _TOKEN.match(sql, position)
        if not match or len(tokens) >= 384:
            raise InputError(_SYNTAX)
        position = match.end()
        if not match[0].isspace():
            tokens.append(match[0])
    return tokens


class _Select:
    def __init__(self, kind, sql):
        self.postgres = kind == "postgres"
        self.quote = '"' if self.postgres else chr(96)
        self.tokens = _tokens(sql)
        self.pos = 0
        self.columns = {}
        self.projection_names = set()
        self.binds = 0
        self.source_count = 0

    def reset_scope(self):
        # Aliases and aggregation are local. Bind order, physical dependencies
        # and complexity limits apply to the complete statement.
        self.sources = {}
        self.derived_labels = {}
        self.labels = {}
        self.aggregated = False
        self.windowed = False
        self.ungrouped = set()

    def derived_source(self, alias, labels):
        # Resolve MySQL aliases without changing the spelling of physical
        # columns or folding quoted PostgreSQL identifiers.
        self.sources[alias] = None
        self.derived_labels = {(label if self.postgres else label.lower()): label for label in labels}

    def peek(self):
        return self.tokens[self.pos] if self.pos < len(self.tokens) else ""

    def take(self, *options):
        token = self.peek().upper()
        if token in options:
            self.pos += 1
            return token
        return ""

    def require(self, *options):
        token = self.take(*options)
        if not token:
            raise InputError(_SYNTAX)
        return token

    def name(self):
        token = self.peek()
        if token.startswith(self.quote):
            token = token[1:-1]
        elif token.upper() in _KEYWORDS:
            raise InputError(_SYNTAX)
        elif self.postgres:
            token = token.lower()
        if not _NAME.fullmatch(token):
            raise InputError(_SYNTAX)
        self.pos += 1
        return token

    def quoted(self, name):
        # Every identifier must be a validated, single ASCII component.
        if not _NAME.fullmatch(name):
            raise InputError(_SYNTAX)
        return self.quote + name + self.quote

    def alias(self, default):
        token = self.peek()
        bare = _NAME.fullmatch(token) and token.upper() not in _KEYWORDS
        if self.take("AS") or token.startswith(self.quote) or bare:
            return self.name()
        return default

    def table(self):
        self.source_count += 1
        if self.source_count > MAX_SOURCES:
            raise InputError(_INVALID)
        table = self.name()
        if self.postgres:
            schema = "public"
            if self.take("."):
                schema, table = table, self.name()
            if schema.lower().startswith("pg_") or schema.lower() == "information_schema":
                raise InputError(_SYNTAX)
            target = schema + "." + table
            # Read the inspected table alone, without inherited children.
            sql = "ONLY " + self.quoted(schema) + "." + self.quoted(table)
        else:
            target = table
            sql = self.quoted(table)
        alias = self.alias(table)
        if any(key.lower() == alias.lower() for key in self.sources):
            raise InputError(_SYNTAX)
        self.sources[alias] = target
        self.columns.setdefault(target, set())
        return sql + " AS " + self.quoted(alias), alias

    def expression(self, aggregate=True):
        name = self.name()
        if aggregate and self.take("("):
            fn = name.upper()
            if fn not in {"COUNT", "SUM", "AVG", "MIN", "MAX"}:
                raise InputError(_SYNTAX)
            arg = _Expression("", "*") if fn == "COUNT" and self.take("*") else self.expression(False)
            self.require(")")
            return _Expression(arg.source, arg.column, fn)
        if self.take("."):
            return _Expression(name, self.name())
        return _Expression("", name)

    def row_number(self):
        self.require("ROW_NUMBER")
        self.require("(")
        self.require(")")
        self.require("OVER")
        self.require("(")
        partition = ()
        if self.take("PARTITION"):
            self.require("BY")
            partition = tuple(self.series(lambda: self.expression(False)))
        self.require("ORDER")
        self.require("BY")
        ordering = self.series(lambda: (self.expression(False), self.take("ASC", "DESC") or "ASC"))
        self.require(")")
        return _Expression("", "", "ROW_NUMBER", partition, tuple(ordering))

    def emit(self, expr, *, output=False):
        if expr.function == "ROW_NUMBER":
            self.windowed = True
            fn = "pg_catalog.row_number" if self.postgres else "ROW_NUMBER"
            partition = ""
            if expr.partition:
                partition = "PARTITION BY " + ", ".join(self.emit(c) for c in expr.partition) + " "
            order = ", ".join(self.emit(c) + " " + direction for c, direction in expr.ordering)
            return fn + "() OVER (" + partition + "ORDER BY " + order + ")"
        if expr.column == "*":
            sql = "*"
        else:
            source = expr.source or (next(iter(self.sources)) if len(self.sources) == 1 else "")
            if source not in self.sources or expr.column.lower() in _SYSTEM_COLUMNS:
                raise InputError(_SYNTAX)
            target = self.sources[source]
            column = expr.column
            if target is None:
                column = self.derived_labels.get(column if self.postgres else column.lower())
                if column is None:
                    raise InputError(_SYNTAX)
            else:
                self.columns[target].add(column)
            sql = self.quoted(source) + "." + self.quoted(column)
        if expr.function:
            self.aggregated = True
            fn = "pg_catalog." + expr.function.lower() if self.postgres else expr.function
            sql = fn + "(" + sql + ")"
        elif output:
            self.ungrouped.add(sql)
        return sql

    def sources_sql(self):
        sql, _ = self.table()
        while self.peek().upper() in {"JOIN", "INNER", "LEFT"}:
            mode = self.take("INNER", "LEFT") or "INNER"
            if mode == "LEFT":
                self.take("OUTER")
            self.require("JOIN")
            target, added = self.table()
            self.require("ON")
            clauses = []
            while True:
                left = self.expression(False)
                self.require("=")
                right = self.expression(False)
                # Every join must link the new source to an earlier one.
                if (left.source == added) == (right.source == added):
                    raise InputError(_SYNTAX)
                clauses.append(self.emit(left) + " = " + self.emit(right))
                if not self.take("AND"):
                    break
            sql += " " + mode + " JOIN " + target + " ON " + " AND ".join(clauses)
        return sql

    def bind(self):
        self.require("?")
        self.binds += 1
        return "%s"

    def conditions(self, having=False, depth=0):
        if depth > 4:
            raise InputError(_INVALID)
        parts = []
        while True:
            if self.take("("):
                parts.append("(" + self.conditions(having, depth + 1) + ")")
                self.require(")")
            else:
                expr = self.expression(having)
                if having and not expr.function:
                    raise InputError(_SYNTAX)
                parts.append(self.emit(expr))
                op = self.require("=", "<", ">", "<=", ">=", "<>", "!=", "LIKE", "IS", "IN", "BETWEEN")
                parts.append(op)
                if op == "IS":
                    if self.take("NOT"):
                        parts.append("NOT")
                    parts.append(self.require("NULL"))
                elif op == "IN":
                    self.require("(")
                    parts.append("(" + ", ".join(self.series(self.bind)) + ")")
                    self.require(")")
                elif op == "BETWEEN":
                    parts.extend([self.bind(), self.require("AND"), self.bind()])
                else:
                    parts.append(self.bind())
            conjunction = self.take("AND", "OR")
            if not conjunction:
                return " ".join(parts)
            parts.append(conjunction)

    def series(self, parse):
        result = [parse()]
        while self.take(","):
            result.append(parse())
        return result

    def projection(self):
        window = self.peek().upper() == "ROW_NUMBER" and self.tokens[self.pos + 1:self.pos + 2] == ["("]
        expr = self.row_number() if window else self.expression()
        label = self.alias(expr.function.lower() or expr.column)
        if label.lower() == "__sw_oversize" or label.lower() in self.labels or len(self.labels) >= MAX_OUTPUTS:
            raise InputError(_SYNTAX)
        self.labels[label.lower()] = (label, expr)
        self.projection_names.add(label)
        return expr, label

    def order(self):
        expr = self.expression()
        # Sort by the original value even when its bounded projection is NULL.
        if not expr.source and not expr.function and expr.column.lower() in self.labels:
            label, projected = self.labels[expr.column.lower()]
            if self.postgres and expr.column != label:
                raise InputError(_SYNTAX)
            expr = projected
        return self.emit(expr, output=True) + " " + (self.take("ASC", "DESC") or "ASC")

    def outputs(self, projections):
        plain, bounded, flags = [], [], []
        for expr, label in projections:
            value = self.emit(expr, output=True)
            alias = " AS " + self.quoted(label)
            plain.append(value + alias)
            size = (f"pg_catalog.octet_length(CAST({value} AS pg_catalog.text))" if self.postgres
                    else f"OCTET_LENGTH({value})")
            bounded.append(f"CASE WHEN {size} > 4096 THEN NULL ELSE {value} END" + alias)
            flags.append(f"COALESCE({size}, 0) > 4096")
        # Clients may buffer the entire result. Never return an unbounded
        # value to the driver, and distinguish overflow from a genuine NULL.
        bounded.append("(" + " OR ".join(flags) + ") AS " + self.quoted("__sw_oversize"))
        return ", ".join(plain), ", ".join(bounded)

    def block(self, *, derived=None, allow_order=True):
        self.reset_scope()
        self.require("SELECT")
        projections = self.series(self.projection)
        self.require("FROM")
        if derived is None:
            sources = self.sources_sql()
        else:
            name, inner = derived
            if self.name() != name:
                raise InputError(_SYNTAX)
            alias = self.alias(name)
            self.derived_source(alias, inner.labels)
            sources = "(" + inner.sql + ") AS " + self.quoted(alias)
        plain, bounded = self.outputs(projections)
        sql = " FROM " + sources
        if self.take("WHERE"):
            sql += " WHERE " + self.conditions()
        groups = []
        if self.take("GROUP"):
            self.require("BY")
            groups = self.series(lambda: self.emit(self.expression(False)))
            sql += " GROUP BY " + ", ".join(groups)
        if self.take("HAVING"):
            sql += " HAVING " + self.conditions(having=True)
        ordered = allow_order and bool(self.take("ORDER"))
        if ordered:
            self.require("BY")
            terms = self.series(self.order)
            if self.windowed and len(terms) > MAX_OUTPUTS:
                raise InputError(_INVALID)
            sql += " ORDER BY " + ", ".join(terms)
        # Do not depend on MySQL's session mode to reject ambiguous aggregates.
        if (groups or self.aggregated) and (self.windowed or self.ungrouped.difference(groups)):
            raise InputError(_SYNTAX)
        return _Block("SELECT " + plain + sql, "SELECT " + bounded + sql,
                      tuple(label for _, label in projections), ordered)

    def union(self, left):
        operator = " UNION ALL " if self.take("ALL") else " UNION "
        right = self.block(allow_order=False)
        if left.ordered or len(left.labels) != len(right.labels):
            raise InputError(_SYNTAX)
        # Bound the final values after type coercion and duplicate elimination.
        # Only names from the first projection exist in the combined result.
        self.reset_scope()
        alias = "__sw_union"
        self.derived_source(alias, left.labels)
        plain, bounded = self.outputs([(_Expression(alias, name), name) for name in left.labels])
        sql = " FROM (" + left.sql + operator + right.sql + ") AS " + self.quoted(alias)
        if self.take("ORDER"):
            self.require("BY")

            def output_order():
                value = self.emit(_Expression(alias, self.name()))
                return value + " " + (self.take("ASC", "DESC") or "ASC")

            sql += " ORDER BY " + ", ".join(self.series(output_order))
        return _Block("SELECT " + plain + sql, "SELECT " + bounded + sql, left.labels, False)

    def compile(self, params, limit):
        if self.take("WITH"):
            name = self.name()
            self.require("AS")
            self.require("(")
            inner = self.block(allow_order=False)
            self.require(")")
            # Lower a single nonrecursive, single-use CTE to a derived table.
            if any(t.rsplit(".", 1)[-1].lower() == name.lower() for t in self.columns):
                raise InputError(_SYNTAX)
            result = self.block(derived=(name, inner))
        else:
            result = self.block()
            if self.take("UNION"):
                result = self.union(result)
        if self.take("LIMIT"):
            if not re.fullmatch(r"[1-9][0-9]{0,2}", self.peek()) or int(self.peek()) > MAX_ROWS:
                raise InputError(_INVALID)
            limit = min(limit, int(self.peek()))
            self.pos += 1
        if self.peek() or self.binds != len(params):
            raise InputError(_SYNTAX)
        suffix = " LIMIT " + str(limit + 1)
        return Plan(result.sql + suffix, result.bounded_sql + suffix, tuple(params), limit,
                    {name: frozenset(cols) for name, cols in self.columns.items()},
                    result.labels, frozenset(self.projection_names))


def compile_direct_query(kind, args):
    """Derive all source tables and columns from one bounded, read-only statement."""
    if (kind not in ("mysql", "postgres")
            or not isinstance(args, dict) or set(args) - {"sql", "params", "limit"}):
        raise InputError(_INVALID)
    sql, params, limit = args.get("sql"), args.get("params", []), args.get("limit", 20)
    if (not isinstance(sql, str) or not 1 <= len(sql) <= MAX_SQL or not isinstance(params, list)
            or len(params) > MAX_PARAMS or type(limit) is not int or not 1 <= limit <= MAX_ROWS):
        raise InputError(_INVALID)
    try:
        for item in params:
            if not (item is None or type(item) is bool
                    or type(item) is str and "\x00" not in item and len(item.encode("utf-8")) <= 4096
                    or type(item) is int and -(2 ** 63) <= item < 2 ** 63
                    or type(item) is float and math.isfinite(item)):
                raise InputError(_INVALID)
        if len(_json(args).encode("utf-8")) > 32768:
            raise InputError(_INVALID)
    except UnicodeError:
        raise InputError(_INVALID) from None
    return _Select(kind, sql).compile(params, limit)
