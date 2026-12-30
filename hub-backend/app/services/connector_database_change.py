"""Structured database operations shared by all callers."""
from __future__ import annotations

import math
import sqlite3
from contextlib import closing, contextmanager, suppress
from datetime import date
from decimal import Decimal

from .connector_database_extra import (
    InputError,
    _identifier,
    _sqlite_connection,
)

ROW_CHANGES = frozenset({"insert", "update", "delete"})
TRANSACTIONAL = frozenset({"sqlite", "mysql", "postgres"})
SQL = TRANSACTIONAL | {"clickhouse"}
TARGET = {"redis": "key", "mongodb": "collection", "elasticsearch": "index",
          **dict.fromkeys(SQL, "table")}
TOOL = "database_change"
TYPES = {
    "postgres": {"integer": "BIGINT", "text": "TEXT", "real": "DOUBLE PRECISION", "date": "DATE"},
    "mysql": {"integer": "BIGINT", "text": "VARCHAR(255)", "real": "DOUBLE", "date": "DATE"},
    "sqlite": {"integer": "INT", "text": "TEXT", "real": "REAL", "date": "DATE"},
    "clickhouse": {"integer": "Int64", "text": "String", "real": "Float64", "date": "Date"},
    "elasticsearch": {"integer": "long", "text": "text", "real": "double", "date": "date"},
}


def scalar(value):
    if (value is None or isinstance(value, str) and "\x00" not in value or type(value) is bool
            or type(value) is int and abs(value) <= 2**53 - 1 or type(value) is float and math.isfinite(value)):
        return value
    raise InputError("请使用普通文本、布尔值或有限数字；大整数请用字符串")


def fields(data):
    if not isinstance(data, dict) or not 1 <= len(data) <= 64:
        raise InputError("请提供 1 到 64 个字段")
    return {_identifier(key): scalar(value) for key, value in data.items()}


def projection(args, quote):
    if "columns" not in args:
        return "*"
    names = args["columns"]
    if not isinstance(names, list) or not 1 <= len(names) <= 64:
        raise InputError("请指定 1 到 64 个查询字段")
    return ", ".join(quote + _identifier(key) + quote for key in names)


def predicate(args, quote, placeholder, *, exact_key=None):
    if "where" not in args:
        return "", ()
    parts, params = [], []
    for key, value in fields(args["where"]).items():
        column = quote + key + quote
        parts.append(column + (" IS NULL" if value is None else " = " + placeholder))
        if value is not None:
            params.append(value)
        if exact_key and isinstance(value, str):
            # Keep the indexed predicate, then reject collation aliases in the
            # same statement. The readback must use the identical key.
            if exact_key == "mysql":
                parts.append(f"CAST(CONVERT({column} USING utf8mb4) AS BINARY) = CAST({placeholder} AS BINARY)")
            elif exact_key == "postgres":
                # CHAR(n) arrives padded in pg8000. A cast to text removes its
                # padding, while concat preserves the driver's representation.
                rendered = f"pg_catalog.concat({column})" if value.endswith(" ") else f"CAST({column} AS text)"
                parts.append(f'{rendered} COLLATE "C" = {placeholder}')
            elif exact_key == "sqlite":
                parts.append(f"CAST({column} AS TEXT) COLLATE BINARY = {placeholder}")
            else:
                raise InputError("不支持该数据库的主键校验")
            params.append(value)
    return " WHERE " + " AND ".join(parts), tuple(params)


def change_fields(kind, op):
    """Use the same per-operation shape for validation and driver discovery."""
    required = {"operation", TARGET[kind]}
    optional = {"schema"} if kind == "postgres" else set()
    if kind == "redis":
        if op != "delete":
            required.add("text")
        if op == "insert":
            optional.add("ttl_seconds")
    elif op in ROW_CHANGES:
        if op != "delete":
            required.add("values")
        if kind == "elasticsearch":
            required.add("id")
        elif op != "insert":
            required.add("where")
    elif op == "create_table":
        required.update(("columns", "primary_key"))
    elif op == "add_column" or op == "create_index" and kind == "elasticsearch":
        required.add("columns")
    elif op == "drop_column" or kind == "mongodb" and op in ("create_index", "drop_index"):
        required.add("column")
    return required, optional


def describe_changes(kind, operations):
    """Explain only the supplied operations. The caller chooses which to expose."""
    inputs = {"insert": "提供 values", "update": "提供 where 和 values", "delete": "提供 where",
              "create_table": "提供 columns 和 primary_key", "add_column": "提供单列 columns",
              "drop_column": "提供 column", "drop_table": "仅指定目标表"}
    notes = []
    if kind == "redis":
        inputs = {"insert": "提供 text 和可选 ttl_seconds（默认 86400）", "update": "提供 text 并保留过期时间",
                  "delete": "仅指定 key"}
        notes.append("仅支持字符串")
    elif kind == "elasticsearch":
        inputs = {"insert": "提供 id 和 values", "update": "提供 id 和 values", "delete": "仅提供 id",
                  "create_index": "提供 columns", "add_column": "提供单列 columns", "drop_index": "仅指定索引"}
    else:
        if kind == "mongodb":
            inputs.update(create_collection="仅指定集合", drop_collection="仅指定集合",
                          create_index="提供 column", drop_index="提供 column")
        if "update" in operations or "delete" in operations:
            notes.append({"mongodb": 'where 只允许 _id 等值，ObjectId 用 {"_id":{"$oid":"..."}}',
                          "clickhouse": "where 必须是完整排序键等值对象，影响全部匹配行，不能保证唯一"}
                         .get(kind, "where 必须是完整主键等值对象"))
    if {"create_table", "add_column", "create_index"}.intersection(operations) and kind != "mongodb":
        notes.append("columns 将列名映射到 integer、text、real 或 date")
    return "。".join([*(op + " " + inputs[op] for op in operations), *notes]) + "。"


def validate_change(kind, args):
    """Validate the operation shape independently of user or deployment policy."""
    op = args["operation"]
    key = TARGET[kind]
    target = args[key]
    schema = args.get("schema", "public")
    if kind == "postgres":
        _identifier(schema)
    if kind in SQL or kind == "mongodb":
        _identifier(target)
    if kind == "sqlite" and target.lower().startswith("sqlite_"):
        raise InputError("不能修改系统表")
    required, optional = change_fields(kind, op)
    if not required <= set(args) <= required | optional:
        raise InputError("此操作的参数不完整或包含多余字段")
    if "columns" in args:
        cols = fields(args["columns"])
        if any(value not in TYPES[kind] for value in cols.values()) or op == "add_column" and len(cols) != 1:
            raise InputError("字段类型仅支持 integer、real、text、date，每次只添加一列")
        if op == "create_table" and args["primary_key"] not in cols:
            raise InputError("建表必须指定已定义的主键列")
    if "column" in args:
        _identifier(args["column"])
    if "values" in args:
        fields(args["values"])
    if "where" in args and kind != "mongodb":
        where = fields(args["where"])
        if None in where.values() or set(k.lower() for k in where) & set(k.lower() for k in args.get("values", {})):
            raise InputError("请指定非空主键，不能修改主键")
    if kind == "mongodb" and "where" in args:
        where = args["where"]
        ref = where.get("_id")
        if (set(where) != {"_id"} or "_id" in args.get("values", {}) or
                not (type(ref) in (int, str) or isinstance(ref, dict) and set(ref) == {"$oid"}
                     and isinstance(ref["$oid"], str))):
            raise InputError("请按单一 _id 指定文档，不能修改 _id")
    if "id" in args and ("/" in args["id"] or args["id"] in {".", ".."}):
        raise InputError("文档 ID 无效")


def ddl(kind, target, args):
    q = chr(96) if kind in {"mysql", "clickhouse"} else '"'
    op = args["operation"]
    columns = [q + name + q + " " + TYPES[kind][value] +
               (" NOT NULL" if kind == "sqlite" and name == args.get("primary_key") else "")
               for name, value in args.get("columns", {}).items()]
    if op == "create_table":
        key = q + args["primary_key"] + q
        if kind == "clickhouse":
            return f"CREATE TABLE {target} ({', '.join(columns)}) ENGINE = MergeTree ORDER BY {key}"
        suffix = " ENGINE=InnoDB" if kind == "mysql" else ""
        return f"CREATE TABLE {target} ({', '.join(columns)}, PRIMARY KEY ({key})){suffix}"
    if op == "add_column":
        return f"ALTER TABLE {target} ADD COLUMN {columns[0]}"
    if op == "drop_column":
        return f"ALTER TABLE {target} DROP COLUMN {q}{args['column']}{q}"
    if op == "drop_table":
        return f"DROP TABLE {target}"
    raise InputError("未知结构操作")


def _sqlite_guard(conn, table, operation):
    # DROP TABLE can run implicit foreign-key actions. Keep those and any
    # trigger writes from changing data outside the requested operation.
    def only_target(action, resource, field, database, source):
        if action in {sqlite3.SQLITE_INSERT, sqlite3.SQLITE_UPDATE, sqlite3.SQLITE_DELETE}:
            if source or database != "main":
                return sqlite3.SQLITE_DENY
            if operation == "drop_table" and resource == "sqlite_master":
                return sqlite3.SQLITE_OK
            if resource != table:
                return sqlite3.SQLITE_DENY
        return sqlite3.SQLITE_OK

    conn.set_authorizer(only_target)


def _begin(kind, cur, timeout, *, create=False):
    if kind == "sqlite":
        cur.execute("BEGIN IMMEDIATE")
    elif kind == "postgres":
        # With autocommit disabled pg8000 starts a transaction on the first statement.
        cur.execute("SET LOCAL search_path TO pg_catalog")
        cur.execute(f"SET LOCAL statement_timeout = {int(timeout) * 1000}")
    elif kind == "mysql":
        cur.execute("SET SESSION lock_wait_timeout = %s", (timeout,))
        cur.execute("SET SESSION innodb_lock_wait_timeout = %s", (timeout,))
        if not create:
            # MySQL implicitly commits the previous transaction on another START.
            cur.execute("START TRANSACTION READ WRITE")
    else:
        raise InputError("此数据库不支持显式事务")


def begin_sql(kind, conn, timeout):
    """Start one caller-owned transaction on a fresh driver connection."""
    with closing(conn.cursor()) as cur:
        _begin(kind, cur, timeout)


def mysql_lock_table(cur, table):
    # Acquire a transaction-duration metadata lock without reading rows
    # or requiring SELECT from a column-only INSERT account.
    cur.execute(f"SHOW COLUMNS FROM `{table}` WHERE FALSE")
    cur.execute("SELECT engine FROM information_schema.tables WHERE table_schema=CAST(DATABASE() AS BINARY) "
                "AND table_name=CAST(%s AS BINARY) AND table_type='BASE TABLE'", (table,))
    if cur.fetchone() != ("InnoDB",):
        raise InputError("只允许修改当前库中的 InnoDB 基础表")


def mysql_primary_key(cur, table):
    # COLUMNS hides ungranted columns. Start from the table's primary index
    # and retain missing components so a visible prefix is never a row key.
    cur.execute("SELECT c.column_name, c.data_type FROM information_schema.statistics AS s "
                "LEFT JOIN information_schema.columns AS c "
                "ON c.table_schema=CAST(s.table_schema AS BINARY) AND c.table_name=CAST(s.table_name AS BINARY) "
                "AND c.column_name=CAST(s.column_name AS BINARY) AND FIND_IN_SET('select', c.privileges) "
                "WHERE s.table_schema = CAST(DATABASE() AS BINARY) AND s.table_name = CAST(%s AS BINARY) "
                "AND s.index_name=CAST('PRIMARY' AS BINARY) AND s.non_unique=0 ORDER BY s.seq_in_index", (table,))
    rows = cur.fetchall()
    return dict(rows) if all(name and kind for name, kind in rows) else {}


def _postgres_foreign_keys(cur, relation, args):
    # Internal foreign-key triggers are not counted in the statement's rowcount.
    # Restrict updates only if a changed column belongs to the referenced key.
    op = args["operation"]
    if op not in ("update", "delete"):
        return
    params = (relation,)
    # NO ACTION ('a') and RESTRICT ('r') can block a write but cannot mutate child rows.
    condition = "k.confdeltype NOT IN ('a', 'r')"
    if op == "update":
        columns = tuple(args["values"])
        marks = ", ".join(["%s"] * len(columns))
        condition = ("k.confupdtype NOT IN ('a', 'r') AND EXISTS (SELECT FROM pg_attribute a "
                     "WHERE a.attrelid=k.confrelid AND a.attnum=ANY(k.confkey) "
                     f"AND a.attname IN ({marks}))")
        params += columns
    cur.execute("SELECT EXISTS (SELECT FROM pg_constraint k WHERE k.contype='f' "
                "AND k.confrelid=%s AND " + condition + ")", params)
    result = cur.fetchone()
    if not result or result[0] is not False:
        raise InputError("外键可能级联修改其他记录，已取消本次变更")


def _lock(kind, cur, target, args):
    table = args["table"]
    create = args["operation"] == "create_table"
    if kind == "sqlite":
        if create:
            return
        cur.execute("SELECT type FROM pragma_table_list WHERE schema='main' AND name=?", (table,))
        if cur.fetchone() != ("table",):
            raise InputError("仅支持普通 SQLite 表")
        cur.execute("SELECT name, pk FROM pragma_table_info(?, 'main')", (table,))
        columns = dict(cur.fetchall())
        if args["operation"] == "update":
            # Only declared, non-key columns may be changed. An implicit
            # rowid, _rowid_ or oid can alias an INTEGER PRIMARY KEY.
            editable = {name.lower() for name, pk in columns.items() if not pk}
            if any(name.lower() not in editable for name in args["values"]):
                raise InputError("只能修改已声明的非主键列")
        if args["operation"] in ("update", "delete", "drop_table"):
            _sqlite_guard(cur.connection, table, args["operation"])
        return {name for name, pk in columns.items() if pk}
    elif kind == "postgres":
        if create:
            return
        cur.execute(f"LOCK TABLE ONLY {target} IN ROW EXCLUSIVE MODE")
        cur.execute("SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace "
                    "WHERE n.nspname=%s AND c.relname=%s AND c.relkind='r' "
                    "AND NOT EXISTS (SELECT FROM pg_inherits WHERE inhparent=c.oid) "
                    "AND NOT EXISTS (SELECT FROM pg_rewrite WHERE ev_class=c.oid AND ev_enabled<>'D') "
                    "AND NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid=c.oid AND NOT tgisinternal "
                    "AND tgenabled<>'D')", (args.get("schema", "public"), table))
        row = cur.fetchone()
        if not row:
            raise InputError("仅支持不含自定义触发器、继承或重写规则的普通表")
        _postgres_foreign_keys(cur, row[0], args)
        cur.execute("SELECT a.attname FROM pg_constraint k JOIN pg_attribute a "
                    "ON a.attrelid=k.conrelid AND a.attnum=ANY(k.conkey) "
                    "WHERE k.contype='p' AND k.conrelid=%s", (row[0],))
    else:
        if create:
            return
        mysql_lock_table(cur, table)
        if "where" not in args:
            return
        keys = mysql_primary_key(cur, table)
        # Numeric comparisons in MySQL can coerce a nonnumeric text key to zero.
        for key, value in args["where"].items():
            if key not in keys:
                continue  # The caller rejects incomplete or unknown keys.
            if keys[key] in {"tinyint", "smallint", "mediumint", "int", "bigint"}:
                if type(value) is not int and not (isinstance(value, str) and value.removeprefix("-").isascii()
                                                  and value.removeprefix("-").isdigit()):
                    raise InputError("请使用整数主键")
            elif not isinstance(value, str):
                raise InputError("非整数主键请使用精确文本")
        return set(keys)
    return {row[0] for row in cur.fetchall()}


def readback(requested, check):
    """Compare only on caller request. Never replace a write receipt with a read error."""
    if not requested:
        return {"readback": "not_requested"}
    try:
        match = check()
    except Exception:
        # Read errors can contain provider diagnostics or stored field values.
        return {"readback": "unavailable"}
    if type(match) is not bool:
        return {"readback": "unavailable"}
    return {"readback": "verified" if match else "mismatch"}


def same_value(stored, expected):
    # BSON Int64 is an int subclass. Booleans must not match numeric fields.
    if type(expected) is int:
        return isinstance(stored, int) and not isinstance(stored, bool) and stored == expected
    return type(stored) is type(expected) and stored == expected


def _sql_value_matches(stored, expected):
    if isinstance(stored, Decimal) and type(expected) in (int, float):
        return stored == Decimal(str(expected))
    if isinstance(stored, (Decimal, date)):
        return str(stored) == expected
    if type(stored) in (float, int) and type(expected) in (float, int):
        return stored == expected
    return same_value(stored, expected)


@contextmanager
def write_connection(kind, env, timeout):
    """Keep rollback explicit even when a driver would roll back on close."""
    from .connector_database_io import connect

    manager = (_sqlite_connection(env, timeout, writable=True) if kind == "sqlite"
               else closing(connect(kind, env, timeout)))
    with manager as conn:
        try:
            yield conn
        except BaseException:
            # A lost connection can also fail rollback. Preserve the original
            # failure, especially an uncertain commit, and never retry the write.
            with suppress(Exception):
                conn.rollback()
            raise


def _run_statement(kind, conn, cur, args):
    """Apply one change and retain the exact key predicate for optional post-commit verification."""
    op = args["operation"]
    quote = chr(96) if kind == "mysql" else '"'
    marker = "?" if kind == "sqlite" else "%s"
    prefix = {"sqlite": "main.", "postgres": '"' + args.get("schema", "public") + '".', "mysql": ""}[kind]
    target = prefix + quote + args["table"] + quote
    try:
        keys = _lock(kind, cur, target, args)
        if op in ("update", "delete"):
            if not keys or keys != set(args["where"]):
                raise InputError("仅支持按完整主键修改或删除一行")
            clause, key_params = predicate(args, quote, marker, exact_key=kind)
            params = key_params
            if op == "update":
                values = args["values"]
                assignments = ", ".join(quote + key + quote + " = " + marker for key in values)
                # SQLite's ON CONFLICT REPLACE silently deletes the conflicting
                # row without including that deletion in total_changes.
                update = "UPDATE OR ABORT" if kind == "sqlite" else "UPDATE"
                query = f"{update} {target} SET {assignments}"
                params = (*values.values(), *params)
            else:
                query = f"DELETE FROM {target}"
            before = conn.total_changes if kind == "sqlite" else 0
            cur.execute(query + clause, params)
            if cur.rowcount != 1 or kind == "sqlite" and conn.total_changes - before != 1:
                raise InputError("未能精确变更一行，已取消")
            if kind == "mysql":
                cur.execute("SHOW COUNT(*) WARNINGS")
                if cur.fetchone()[0]:
                    raise InputError("数据库返回转换警告，已取消")
            return quote, target, clause, key_params
        # Never chain DDL with data writes. MySQL may commit DDL implicitly.
        cur.execute(ddl(kind, target, args))
    finally:
        if kind == "sqlite":
            conn.set_authorizer(None)


def execute_pending(kind, conn, args, timeout):
    """Apply validated DML without starting, finishing or reading back a transaction."""
    op = args["operation"]
    if kind not in TRANSACTIONAL or op not in ROW_CHANGES:
        raise InputError("显式事务仅支持新增、修改和删除记录")
    result = {"pending": True, "operation": op, "table": args["table"]}
    if op == "insert":
        if kind == "mysql":
            from .connector_mysql_insert import mysql_insert
            with closing(conn.cursor()) as cur:
                identifier = mysql_insert(cur, args)
        else:
            from .connector_sql_insert import postgres_insert, sqlite_insert
            identifier = sqlite_insert(conn, args) if kind == "sqlite" else postgres_insert(conn, args, timeout)
        result.update(inserted=1, insertId=identifier)
    else:
        with closing(conn.cursor()) as cur:
            _run_statement(kind, conn, cur, args)
    return result


def _sql_change(kind, env, args, timeout, *, allow_read):
    op = args["operation"]
    with write_connection(kind, env, timeout) as conn, closing(conn.cursor()) as cur:
        _begin(kind, cur, timeout, create=op == "create_table")
        verification = _run_statement(kind, conn, cur, args)
        conn.commit()
        if verification is None:
            return {}
        quote, target, clause, key_params = verification

        def check():
            if kind == "postgres":
                cur.execute("SET TRANSACTION READ ONLY")
                cur.execute("SET LOCAL search_path TO pg_catalog")
                cur.execute(f"SET LOCAL statement_timeout = {int(timeout) * 1000}")
            elif kind == "mysql":
                cur.execute("START TRANSACTION READ ONLY")
            else:
                cur.execute("PRAGMA query_only=ON")
            # Qualify columns so SQLite cannot interpret missing names as string literals.
            expected = args.get("values", {})
            columns = ", ".join("t." + quote + key + quote for key in expected) or "1"
            cur.execute(f"SELECT {columns} FROM {target} AS t{clause} LIMIT 2", key_params)
            row = cur.fetchone()
            if op == "delete":
                return row is None
            return (row is not None and cur.fetchone() is None and len(row) == len(expected)
                    and all(_sql_value_matches(value, wanted) for value, wanted in zip(row, expected.values())))

        return readback(allow_read, check)


def execute(kind, env, args, timeout, *, allow_read=False, autocommit=False):
    from . import connector_document_change
    from .connector_database_io import insert_row

    validate_change(kind, args)
    op = args["operation"]
    if kind in TRANSACTIONAL:
        if autocommit is not True:
            raise InputError("调用方未选择单次提交")
        if op == "insert":
            return insert_row(kind, env, args, timeout)
        detail = _sql_change(kind, env, args, timeout, allow_read=allow_read)
    else:
        detail = connector_document_change.execute(kind, env, args, timeout, allow_read=allow_read) or {}
    return {"operation": op, TARGET[kind]: args[TARGET[kind]], "completed": True, **detail}
