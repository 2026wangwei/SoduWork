"""Run compiled reads on a fresh read-only session or a caller-owned transaction."""
from __future__ import annotations

from contextlib import closing, contextmanager, suppress
from time import monotonic

from .connector_database_extra import (
    AuthenticationError,
    InputError,
    _auth_error,
    _json,
)
from .connector_query_compiler import compile_direct_query

_UNSUPPORTED = "自定义 SQL 仅支持可验证的只读事务、普通表和原生字段类型"
_PG_TYPES = frozenset("int2 int4 int8 numeric float4 float8 bool varchar text bpchar date time "
                      "timestamp timestamptz uuid".split())
_MY_TYPES = frozenset("tinyint smallint mediumint int bigint decimal float double char varchar "
                      "tinytext text mediumtext longtext year date time datetime timestamp".split())


class SessionError(InputError):
    """The server could not verify the required transaction state."""


def _postgres_session(cursor):
    cursor.execute("SET TRANSACTION READ ONLY")
    cursor.execute("SET LOCAL search_path = pg_catalog")
    cursor.execute("SET LOCAL statement_timeout = '2000ms'")
    cursor.execute("SET LOCAL lock_timeout = '1000ms'")
    cursor.execute("SET LOCAL row_security = on")
    cursor.execute("""
        SELECT pg_catalog.current_setting('transaction_read_only') = 'on'
          AND pg_catalog.current_setting('client_encoding') = 'UTF8'""")
    if list(cursor.fetchone() or ()) != [True]:
        raise SessionError(_UNSUPPORTED)


def _mysql_session(cursor):
    cursor.execute("SET SESSION TRANSACTION READ ONLY")
    cursor.execute("SET SESSION max_execution_time = 2000")
    cursor.execute("SET SESSION lock_wait_timeout = 1")
    cursor.execute("SET SESSION innodb_lock_wait_timeout = 1")
    cursor.execute("START TRANSACTION READ ONLY")
    cursor.execute("SELECT @@session.transaction_read_only, @@session.max_execution_time, @@character_set_client")
    if list(cursor.fetchone() or ()) != [1, 2000, "utf8mb4"]:
        raise SessionError(_UNSUPPORTED)


def _columns(cursor, sql, params, names, allowed):
    if not names:
        return
    placeholders = ", ".join(["%s"] * len(names))
    cursor.execute(sql + " IN (" + placeholders + ")", (*params, *sorted(names)))
    rows = cursor.fetchmany(len(names) + 1)
    if (len(rows) != len(names) or {name for name, _ in rows} != names
            or any(kind not in allowed for _, kind in rows)):
        raise InputError(_UNSUPPORTED)


def _postgres_table(cursor, target, names, check_table):
    # Only compiler-validated identifier parts go into lock statements. Keep
    # locks through execution so the checked object cannot be replaced.
    schema, table = target.split(".")
    cursor.execute(f'LOCK TABLE ONLY "{schema}"."{table}" IN ACCESS SHARE MODE')
    inspection = """
        SELECT c.oid FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = %s AND c.relname = %s AND c.relkind = 'r'
          AND c.relpersistence = 'p' AND NOT c.relispartition
          AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_inherits WHERE inhparent = c.oid OR inhrelid = c.oid)"""
    cursor.execute(inspection, (schema, table))
    row = cursor.fetchone()
    if not row:
        raise InputError(_UNSUPPORTED)
    if check_table is not None:
        check_table(cursor, row[0])
    _columns(cursor, """
        SELECT a.attname, t.typname FROM pg_catalog.pg_attribute a
        JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
        WHERE a.attrelid = %s AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
          AND t.typnamespace = 'pg_catalog'::regnamespace AND a.attname""", (row[0],), names, _PG_TYPES)


def _mysql_table(cursor, table, names):
    match = " WHERE table_schema = CAST(DATABASE() AS BINARY) AND table_name = CAST(%s AS BINARY)"
    check = ("SELECT 1 FROM information_schema.tables" + match +
             " AND table_type = 'BASE TABLE' AND engine = 'InnoDB'")
    cursor.execute(check, (table,))
    if not cursor.fetchone():
        raise InputError(_UNSUPPORTED)
    # Acquire a metadata lock without requesting any rows, then check again.
    cursor.execute(f"SELECT 1 FROM `{table}` LIMIT 0")
    if not cursor.description or cursor.fetchone() is not None:
        raise InputError(_UNSUPPORTED)
    cursor.execute(check, (table,))
    if not cursor.fetchone():
        raise InputError(_UNSUPPORTED)
    _columns(cursor, "SELECT column_name, data_type FROM information_schema.columns" + match +
             " AND generation_expression = '' AND column_name", (table,), names, _MY_TYPES)


def _result(cursor, plan):
    cursor.execute(plan.bounded_sql, plan.params)
    data = cursor.fetchmany(plan.limit + 1)
    rows = []
    # The extra row only signals truncation. Its bounded fields are never returned.
    for row in data[:plan.limit]:
        if len(row) != len(plan.labels) + 1 or row[-1] != 0:
            raise InputError("查询结果字段过大，请缩小范围")
        rows.append(list(row[:-1]))
    result = {"columns": list(plan.labels), "rows": rows, "truncated": len(data) > plan.limit}
    if len(_json(result).encode("utf-8")) > 65536:
        raise InputError("查询结果超过 64 KiB，请缩小范围")
    return result


def run_direct(kind, values, args, timeout, connect, verify_target):
    """Use the database account directly, but always in a read-only transaction."""
    plan = compile_direct_query(kind, args)
    return execute_plan(kind, values, plan, plan.columns, timeout, connect, verify_target)


def _run(cursor, kind, plan, targets, deadline, check_postgres_table):

    def time_check():
        if monotonic() >= deadline:
            raise InputError("自定义查询超时，请缩小范围")

    for target in sorted(targets):
        time_check()
        if kind == "postgres":
            _postgres_table(cursor, target, targets[target], check_postgres_table)
        else:
            _mysql_table(cursor, target, targets[target])
    time_check()
    response = _result(cursor, plan) if plan else (True, "table_read")
    time_check()
    return response


def _plain_postgres_table(cursor, oid):
    # Policy expressions can invoke functions with side effects when the
    # surrounding transaction is writable. Never disable a table policy.
    cursor.execute("SELECT NOT relrowsecurity FROM pg_catalog.pg_class WHERE oid = %s", (oid,))
    if list(cursor.fetchone() or ()) != [True]:
        raise InputError(_UNSUPPORTED)


@contextmanager
def _pending_limits(cursor, kind):
    # On failure the SDK rolls back and closes the connection. Restoring a
    # setting in an aborted PostgreSQL transaction would hide the root error.
    if kind == "postgres":
        cursor.execute("""
            SELECT pg_catalog.current_setting('statement_timeout'), pg_catalog.current_setting('lock_timeout'),
                   pg_catalog.current_setting('client_encoding'), pg_catalog.current_setting('search_path')""")
        statement, lock, encoding, path = cursor.fetchone()
        if encoding != "UTF8" or path != "pg_catalog":
            raise SessionError(_UNSUPPORTED)
        cursor.execute("SET LOCAL statement_timeout = '2000ms'")
        cursor.execute("SET LOCAL lock_timeout = '1000ms'")
        yield
        cursor.execute("""
            SELECT pg_catalog.set_config('statement_timeout', %s, true),
                   pg_catalog.set_config('lock_timeout', %s, true)""", (statement, lock))
    else:
        cursor.execute("""
            SELECT @@session.max_execution_time, @@session.lock_wait_timeout,
                   @@session.innodb_lock_wait_timeout, @@character_set_client""")
        statement, lock, innodb, encoding = cursor.fetchone()
        if encoding != "utf8mb4":
            raise SessionError(_UNSUPPORTED)
        limits = ("SET SESSION max_execution_time = %s, SESSION lock_wait_timeout = %s, "
                  "SESSION innodb_lock_wait_timeout = %s")
        cursor.execute(limits, (2000, 1, 1))
        yield
        cursor.execute(limits, (statement, lock, innodb))


def execute_pending(kind, connection, values, plan, verify_target):
    """Read the caller's changes without starting or ending a transaction."""
    deadline = monotonic() + 5
    with closing(connection.cursor()) as cursor, _pending_limits(cursor, kind):
        verify_target(cursor, kind, values, probe=False)
        return _run(cursor, kind, plan, plan.columns, deadline, _plain_postgres_table)


def execute_plan(kind, values, plan, targets, timeout, connect, verify_target, *, check_postgres_table=None):
    """Inspect a compiled plan or probe declared targets in a fresh read-only session."""
    session = _postgres_session if kind == "postgres" else _mysql_session
    budget = max(1, min(timeout, 5))
    deadline = monotonic() + budget
    connection = cursor = None
    try:
        connection = connect(kind, values, budget)
        cursor = connection.cursor()
        session(cursor)
        verify_target(cursor, kind, values, probe=plan is None)
        return _run(cursor, kind, plan, targets, deadline, check_postgres_table)
    except (InputError, AuthenticationError, ImportError):
        raise
    except Exception as exc:
        if _auth_error(exc):
            raise AuthenticationError() from None
        raise InputError("自定义查询失败，请检查读取权限、表和字段类型") from None
    finally:
        if connection is not None:
            with suppress(Exception):
                connection.rollback()
            with suppress(Exception):
                cursor.close()
            with suppress(Exception):
                connection.close()
