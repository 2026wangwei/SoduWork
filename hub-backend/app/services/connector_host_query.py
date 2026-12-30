"""SoduWork's additional rules for model-authored SQL and connection probes."""
from __future__ import annotations

import re
from functools import partial

from . import connector_database_io as io
from . import connector_network_query as network
from . import connector_sqlite_query as sqlite
from .connector_database_extra import InputError
from .connector_host_database_policy import connection_values
from .connector_model_policy import _sensitive
from .connector_query_compiler import compile_direct_query
from .connector_query_scope import NETWORK, tables

_DENIED = "自定义查询未获授权，请核对表范围、字段和来源"
_ACCOUNT_ERROR = "自定义 SQL 需要独立只读账号及授权范围内的普通表和字段"
# Only direct table/schema grants can be validated by the host.
_ACCOUNT = r"""(?:'[^']+'@'[^']+'|`[^`]+`@`[^`]+`)"""
_IDENTIFIER = r"`(?:[^`]|``)+`"
_MY_GRANT = re.compile(rf"GRANT (?:USAGE ON \*\.\*|SELECT ON {_IDENTIFIER}\.(?:{_IDENTIFIER}|\*)) TO {_ACCOUNT}")


def compile_query(kind, args, tables):
    """Check projections, aliases, joins, predicates and column-free reads."""
    if not isinstance(tables, (set, frozenset)) or not tables:
        raise InputError(_DENIED)
    plan = compile_direct_query(kind, args)
    if (not tables.issuperset(plan.columns) or any(_sensitive(name) for name in plan.projection_names)
            or any(_sensitive(name) for names in plan.columns.values() for name in names)):
        raise InputError(_DENIED)
    return plan


def _sqlite_filter(names, conn, ordinary):
    # Inspect only the validated, named tables in the query's snapshot.
    # A generated column can otherwise hide a sensitive source field.
    selected = names.intersection(ordinary)
    if not selected:
        raise InputError(_DENIED)
    blocked = {(table, column[1]) for table in selected
               for column in conn.execute(f'PRAGMA main.table_xinfo("{table}")')
               if column[6] or _sensitive(column[1])}
    return lambda table, field: table in selected and (table, field) not in blocked


def _postgres_reader(cursor):
    cursor.execute("""
        SELECT NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
          AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members WHERE member = r.oid)
          AND NOT pg_catalog.has_database_privilege(pg_catalog.current_database(), 'CREATE')
        FROM pg_catalog.pg_roles r WHERE r.rolname = CURRENT_USER""")
    if list(cursor.fetchone() or ()) != [True]:
        raise InputError(_ACCOUNT_ERROR)


def _postgres_table(cursor, oid):
    # The query executor holds an ACCESS SHARE lock on this exact relation.
    cursor.execute("""
        SELECT NOT c.relrowsecurity
          AND NOT pg_catalog.has_schema_privilege(n.oid, 'CREATE')
          AND pg_catalog.has_schema_privilege(n.oid, 'USAGE')
          AND pg_catalog.has_table_privilege(c.oid, 'SELECT')
          AND NOT pg_catalog.has_table_privilege(c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
          AND NOT pg_catalog.has_any_column_privilege(c.oid, 'INSERT, UPDATE, REFERENCES')
          AND c.relowner <> (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = CURRENT_USER)
        FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE c.oid = %s""", (oid,))
    if list(cursor.fetchone() or ()) != [True]:
        raise InputError(_ACCOUNT_ERROR)


def _mysql_reader(cursor):
    cursor.execute("SELECT CURRENT_ROLE()")
    if list(cursor.fetchone() or ()) != ["NONE"]:
        raise InputError(_ACCOUNT_ERROR)
    cursor.execute("SHOW GRANTS FOR CURRENT_USER()")
    grants = cursor.fetchmany(257)
    if not grants or len(grants) > 256 or any(not _MY_GRANT.fullmatch(row[0]) for row in grants):
        raise InputError(_ACCOUNT_ERROR)


def _verify_reader(cursor, kind, values, *, probe, include_views):
    if kind == "postgres":
        _postgres_reader(cursor)
    else:
        _mysql_reader(cursor)
    io._verify_target(cursor, kind, values, probe=probe, include_views=include_views)


def run(kind, values, args, timeout):
    """Apply host grants before each operation, including metadata-only probes."""
    if not isinstance(values, dict) or not (scope := tables(kind, values)):
        raise InputError(_DENIED)
    connection = connection_values(values)
    if kind == "sqlite":
        return sqlite.execute_read(connection, args, timeout, inspect=partial(_sqlite_filter, scope))
    if kind not in NETWORK:
        raise InputError(_DENIED)
    plan = compile_query(kind, args, scope) if args is not None else None
    targets = plan.columns if plan else dict.fromkeys(scope, frozenset())
    verify = partial(_verify_reader, include_views=bool(values.get("READ_TABLES")))
    try:
        return network.execute_plan(kind, connection, plan, targets, timeout, io.connect, verify,
                                    check_postgres_table=_postgres_table)
    except network.SessionError:
        raise InputError(_ACCOUNT_ERROR) from None
