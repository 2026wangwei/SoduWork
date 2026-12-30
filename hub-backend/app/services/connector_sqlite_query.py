"""Bounded SQLite queries over ordinary tables."""
from __future__ import annotations

import math
import re
import sqlite3
import time
from contextlib import ExitStack, closing

from .connector_database_extra import InputError, _json, _number, _sqlite_connection

MAX_SQL = 4096
MAX_PARAMS = 32
MAX_ROWS = 100
_MAX_BYTES = 64 * 1024
_MAX_STEPS = 500_000
_STEP_INTERVAL = 500
_MAX_SECONDS = 2
_FUNCTIONS = frozenset({
    "abs", "avg", "coalesce", "count", "date", "datetime", "dense_rank", "first_value",
    "group_concat", "ifnull", "instr", "lag", "last_value", "lead", "length", "like", "lower",
    "ltrim", "max", "min", "nullif", "rank", "round", "row_number", "rtrim", "strftime",
    "substr", "sum", "total", "trim", "upper",
})
# SQLite parses and authorizes the statement. This lexer only limits the
# parameter syntax outside quoted strings/identifiers, independent of Python's
# version-specific support for assigning a list to named placeholders.
_TOKENS = re.compile(r"""'[^']*'|"[^"]*"|`[^`]*`|\[[^]]*]|(?P<blocked>--|/\*|[$:@]|\?[0-9])|(?P<bind>\?)""")
_INVALID = "自定义查询仅支持单条 SELECT 或 WITH 查询，请使用 ? 和参数数组"
_DENIED = "请核对自定义查询使用的普通表、字段和函数"
_OVER = "自定义查询超出执行或结果限制，请缩小范围"


def prepare_query(args):
    """Validate the parameter envelope without opening the database file."""
    if not isinstance(args, dict) or set(args) - {"sql", "params", "limit"}:
        raise InputError(_INVALID)
    sql = args.get("sql")
    params = args.get("params", [])
    if (not isinstance(sql, str) or len(sql) > MAX_SQL
            or not re.match(r"\s*(select|with)\b", sql, re.ASCII | re.I)
            or re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", sql)
            or not isinstance(params, list) or len(params) > MAX_PARAMS):
        raise InputError(_INVALID)
    binds = 0
    for token in _TOKENS.finditer(sql):
        if token.lastgroup == "blocked":
            raise InputError(_INVALID)
        if token.lastgroup == "bind":
            binds += 1
    if binds != len(params):
        raise InputError(_INVALID)
    for value in params:
        if not (value is None or type(value) is bool
                or type(value) is str and len(value) <= 32768
                or type(value) is int and -(2 ** 63) <= value < 2 ** 63
                or type(value) is float and math.isfinite(value)):
            raise InputError(_INVALID)
    try:
        size = len(_json(args).encode("utf-8"))
    except UnicodeError:
        raise InputError(_INVALID) from None
    if size > 32768:
        raise InputError(_INVALID)
    return sql, params, _number(args.get("limit", 20), 1, MAX_ROWS)


def _budget(conn, deadline, *, restore=None):
    remaining = _MAX_STEPS

    def interrupt():
        nonlocal remaining
        remaining -= _STEP_INTERVAL
        return int(remaining <= 0 or time.monotonic() >= deadline)

    conn.set_progress_handler(interrupt, _STEP_INTERVAL)
    if (conn.execute("PRAGMA query_only").fetchone() != (1,)
            or conn.execute("PRAGMA trusted_schema").fetchone() != (0,)):
        raise InputError(_DENIED)
    # Keep limits local to this connection so concurrent queries are unaffected.
    if restore is None:
        conn.execute("PRAGMA cache_size=-1024")
    for category, limit in (
        (sqlite3.SQLITE_LIMIT_LENGTH, _MAX_BYTES),
        (sqlite3.SQLITE_LIMIT_SQL_LENGTH, 16384),
        (sqlite3.SQLITE_LIMIT_COLUMN, 64),
        (sqlite3.SQLITE_LIMIT_VARIABLE_NUMBER, MAX_PARAMS),
        (sqlite3.SQLITE_LIMIT_EXPR_DEPTH, 48),
        (sqlite3.SQLITE_LIMIT_COMPOUND_SELECT, 8),
        (sqlite3.SQLITE_LIMIT_FUNCTION_ARG, 12),
        (sqlite3.SQLITE_LIMIT_LIKE_PATTERN_LENGTH, 256),
        (sqlite3.SQLITE_LIMIT_VDBE_OP, 10000),
        (sqlite3.SQLITE_LIMIT_ATTACHED, 0),
        (sqlite3.SQLITE_LIMIT_WORKER_THREADS, 0),
    ):
        previous = conn.setlimit(category, limit)
        if restore is not None:
            restore.callback(conn.setlimit, category, previous)
        if conn.getlimit(category) != limit:
            raise InputError(_DENIED)


def _authorize(conn, inspect):
    # Keep inspection and the statement in a single read snapshot. Direct
    # PRAGMAs avoid looking up user objects named like metadata functions.
    conn.execute("SELECT 1 FROM main.sqlite_schema LIMIT 1").fetchone()
    ordinary, views = set(), set()
    for index, (schema, table, kind, *_) in enumerate(conn.execute("PRAGMA main.table_list")):
        if index >= 4096:
            raise InputError(_OVER)
        if schema == "main" and kind == "table" and not table.lower().startswith("sqlite_"):
            ordinary.add(table)
        elif kind == "view":
            views.add(table.casefold())
    if not ordinary:
        raise InputError(_DENIED)
    check = inspect(conn, ordinary) if inspect is not None else None
    if inspect is not None and not callable(check):
        raise InputError(_DENIED)
    reads = set()

    def authorize(action, table, field, database, source):
        if source and source.casefold() in views:
            return sqlite3.SQLITE_DENY
        if action == sqlite3.SQLITE_SELECT:
            return sqlite3.SQLITE_OK
        if action == sqlite3.SQLITE_FUNCTION and field and field.lower() in _FUNCTIONS:
            return sqlite3.SQLITE_OK
        # SQLite can omit the database for a column-free read (COUNT(*)).
        # Require the same inspected ordinary table even in that case.
        if (action == sqlite3.SQLITE_READ and table in ordinary
                and (database == "main" or database is None and field == "")
                and (check is None or check(table, field))):
            reads.add(table)
            return sqlite3.SQLITE_OK
        return sqlite3.SQLITE_DENY

    conn.set_authorizer(authorize)
    return reads


def _result(cursor, limit, deadline):
    # Unaliased expressions may contain the SQL source, including literals.
    columns = [name if re.fullmatch(r"\w{1,128}", name) else f"column_{i}"
               for i, (name, *_) in enumerate(cursor.description, 1)]
    result = {"columns": columns, "rows": [], "truncated": False}
    remaining = _MAX_BYTES - len(_json(result).encode("utf-8"))
    for index, row in enumerate(cursor):
        if index == limit:
            result["truncated"] = True
            break
        remaining -= len(_json(row).encode("utf-8")) + 2
        if remaining < 0 or time.monotonic() >= deadline:
            raise InputError(_OVER)
        result["rows"].append(list(row))
    if time.monotonic() >= deadline:
        raise InputError(_OVER)
    return result


def execute_direct(values, args, timeout):
    """Standalone callers rely on the selected file's native read access."""
    return execute_read(values, args, timeout)


def execute_read(values, args, timeout, *, inspect=None):
    """A caller may supply a column predicate factory using this read snapshot."""
    return execute_plan(values, prepare_query(args), timeout, inspect=inspect)


def _query(conn, plan, deadline, inspect=None):
    sql, params, limit = plan
    reads = _authorize(conn, inspect)
    with closing(conn.execute(sql, params)) as cursor:
        if not reads or not cursor.description:
            raise InputError(_DENIED)
        return _result(cursor, limit, deadline)


def execute_pending(conn, plan, timeout):
    """Read pending writes without taking ownership of the caller's transaction."""
    if not conn.in_transaction or conn.execute("PRAGMA query_only").fetchone() != (0,):
        raise InputError(_DENIED)
    # Restore write access and connection limits before the next operation.
    # Clear the statement authorizer first so even failed queries can roll back.
    with ExitStack() as restore:
        conn.execute("PRAGMA query_only=ON")
        restore.callback(conn.execute, "PRAGMA query_only=OFF")
        restore.callback(conn.set_progress_handler, None, 0)
        deadline = time.monotonic() + min(timeout, _MAX_SECONDS)
        _budget(conn, deadline, restore=restore)
        restore.callback(conn.set_authorizer, None)
        result = _query(conn, plan, deadline)
    if not conn.in_transaction or conn.execute("PRAGMA query_only").fetchone() != (0,):
        raise InputError(_DENIED)
    return result


def execute_plan(values, plan, timeout, *, inspect=None):
    """Execute the output of prepare_query within a bounded read snapshot."""
    try:
        seconds = min(timeout, _MAX_SECONDS)
        deadline = time.monotonic() + seconds
        with _sqlite_connection(values, seconds) as conn:
            _budget(conn, deadline)
            conn.execute("BEGIN")
            return _query(conn, plan, deadline, inspect)
    except InputError:
        raise
    except (sqlite3.DataError, MemoryError):
        raise InputError(_OVER) from None
    except sqlite3.Error as exc:
        code = getattr(exc, "sqlite_errorcode", None)
        if code == sqlite3.SQLITE_INTERRUPT:
            raise InputError(_OVER) from None
        raise InputError(_DENIED if code == sqlite3.SQLITE_AUTH else _INVALID) from None
    except (ValueError, OverflowError, TypeError, AttributeError, OSError, KeyError):
        raise InputError(_INVALID) from None
