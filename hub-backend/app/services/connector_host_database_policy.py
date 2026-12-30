"""SoduWork caller policy. Interpret existing host settings without migrating or widening grants."""
from __future__ import annotations

from .connector_database_change import TARGET, TOOL, validate_change
from .connector_database_extra import InputError, _identifier

INSERT_LIST = {"mysql": "MYSQL_INSERT_TABLES", "postgres": "PG_INSERT_TABLES", "sqlite": "SQLITE_INSERT_TABLES"}


def insert_tables(kind, config):
    if config.get("ALLOW_WRITES") != "true":
        return set()
    names = {item.strip() for item in config.get(INSERT_LIST.get(kind), "").split(",") if item.strip()}
    if kind == "postgres":
        return {name if name == "*" or "." in name else "public." + name for name in names}
    return names


def check_postgres_scope(target, allowed):
    # Catalog objects may be shared across databases. Require an exact grant.
    schema = target.split(".", 1)[0]
    if "*" in allowed and target not in allowed and (schema.startswith("pg_") or schema == "information_schema"):
        raise InputError("通配授权不包含 PostgreSQL 系统表")


def authorize(kind, config, args):
    table = args["table"]
    target = args.get("schema", "public") + "." + table if kind == "postgres" else table
    allowed = insert_tables(kind, config)
    if kind == "postgres":
        check_postgres_scope(target, allowed)
    if "*" not in allowed and target not in allowed:
        raise InputError("此连接未授权向该表新增数据")
    if not 1 <= len(args["values"]) <= 100:
        raise InputError("新增一行须提供 1 至 100 个字段")


DATA = "DATA_WRITE_SCOPE"
RECORD_FIELDS = {"insert": "DATA_INSERT_SCOPE", "update": "DATA_UPDATE_SCOPE", "delete": "DATA_DELETE_SCOPE"}
LEGACY_INSERT = {**INSERT_LIST, "redis": "REDIS_INSERT_PREFIXES", "mongodb": "MONGO_INSERT_COLLECTIONS"}
STRUCTURE = "SCHEMA_WRITE_SCOPE"

HOST_FIELDS = frozenset({"ALLOW_WRITES", "READ_TABLES", "SQL_QUERY_TABLES", DATA, STRUCTURE,
                         *LEGACY_INSERT.values(), *RECORD_FIELDS.values()})


def connection_values(env):
    return {k: v for k, v in env.items() if k not in HOST_FIELDS}


def mysql_readable_columns(cursor, table, error):
    """The desktop can narrow an implicit wildcard to the same account's visible columns."""
    if not error.args or error.args[0] not in (1142, 1143):
        return []
    cursor.execute("SELECT column_name FROM information_schema.columns "
                   "WHERE table_schema=CAST(DATABASE() AS BINARY) AND table_name=CAST(%s AS BINARY) "
                   "AND FIND_IN_SET('select', privileges) AND NOT INSTR(UPPER(extra), 'INVISIBLE') "
                   "ORDER BY ordinal_position LIMIT 65", (table,))
    return [row[0] for row in cursor.fetchmany(65)]


def read_tables(kind, values, *, schema="public", table=None):
    """Return the exact per-schema read scope. Only unconfigured connections return None."""
    raw = values.get("READ_TABLES")
    if not raw:
        return None
    allowed = set()
    for item in raw.split(","):
        namespace, _, name = item.strip().rpartition(".")
        if kind == "postgres" and (namespace or "public") != schema:
            continue
        if namespace and kind != "postgres":
            raise InputError("此数据库只允许指定当前库中的表或视图")
        allowed.add(_identifier(name))
    if not allowed or (table is not None and table not in allowed):
        raise InputError("此连接未授权读取该表、视图或 schema")
    return tuple(sorted(allowed))


def _write_scope(key, values, *, validate=False):
    if values.get("ALLOW_WRITES") != "true":
        return set()
    raw = values.get(key, "").strip()
    if "*" in raw and raw != "*":
        if validate:
            raise InputError("全部资源请单独填写 *，不能和指定名称混用")
        return set()
    return {item.strip() for item in raw.split(",") if item.strip()}


def write_scope(kind, key, values):
    """Return the explicitly configured resource scope."""
    return _write_scope(key, values)


def validate_scopes(kind, env):
    # A stale editor must never make a narrower grant additive to a previous one.
    if (kind in TARGET and any(env.get(field) for field in RECORD_FIELDS.values())
            and (env.get(DATA) or env.get(LEGACY_INSERT.get(kind)))):
        raise InputError("请先清空旧版记录写入和仅新增范围，再按操作分别授权")


def _scope(kind, env, op):
    if op not in RECORD_FIELDS:
        return write_scope(kind, STRUCTURE, env)
    scope = write_scope(kind, RECORD_FIELDS[op], env) or write_scope(kind, DATA, env)
    if op == "insert" and kind in LEGACY_INSERT:
        scope |= (insert_tables(kind, env) if kind in INSERT_LIST else write_scope(kind, LEGACY_INSERT[kind], env))
    return scope


def enabled(kind, env):
    if kind not in TARGET:
        return False
    validate_scopes(kind, env)
    # Legacy SQL insert-only grants still use insert_row. New grants always
    # require the interactive approval path, even for an insert-only profile.
    keys = [DATA, STRUCTURE, *RECORD_FIELDS.values()]
    if kind in LEGACY_INSERT and kind not in INSERT_LIST:
        keys.append(LEGACY_INSERT[kind])
    return any(write_scope(kind, key, env) for key in keys)


def advertised(kind, env, operations):
    """Only advertise actions with an active grant. Never publish private target lists."""
    validate_scopes(kind, env)
    return [op for op in operations if _scope(kind, env, op)]


def operation_help(kind, operations):
    """Describe the selected operations without suggesting unavailable writes."""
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
    return "。".join(["一次确认一项操作，不接受脚本", *(op + " " + inputs[op] for op in operations), *notes]) + "。"


def validate_proposal(spec, args):
    from .connector_database import definition
    from .connector_database_extra import _arguments
    kind = spec["args"][0]
    if kind not in TARGET or spec.get("_databasePreview") is not True:
        raise InputError("请在对话中选择已授权的数据库连接")
    authorize_change(kind, spec["env"], _arguments(kind, TOOL, args, tools=definition(kind)["tools"]))


def authorize_change(kind, env, args):
    validate_scopes(kind, env)
    op = args["operation"]
    target = args[TARGET[kind]]
    schema = args.get("schema", "public")
    scope = _scope(kind, env, op)
    if kind == "postgres":
        if "*" not in scope:
            scope = {s if "." in s else "public." + s for s in scope}
        target = schema + "." + target
        check_postgres_scope(target, scope)
    allowed = "*" in scope or (target.startswith(tuple(scope)) if kind == "redis" else target in scope)
    if not allowed:
        raise InputError("目标不在本次操作的授权范围内，请核对记录和结构权限")
    validate_change(kind, args)


def validate_legacy(kind, values):
    if kind == "redis":
        for item in _write_scope("REDIS_INSERT_PREFIXES", values, validate=True):
            if item != "*" and (len(item) > 256 or any(char in item for char in "*?[]")):
                raise InputError("可新增的键前缀请填写字面前缀，例如 handoff:")
    elif kind == "mongodb":
        for item in _write_scope("MONGO_INSERT_COLLECTIONS", values, validate=True):
            if item != "*":
                _identifier(item)


def legacy_scope(kind, env):
    if kind in INSERT_LIST:
        return insert_tables(kind, env)
    if kind in LEGACY_INSERT:
        return write_scope(kind, LEGACY_INSERT[kind], env)
    return set()


def check_legacy_insert(kind, env, args):
    if kind in INSERT_LIST:
        return authorize(kind, env, args)
    scope = legacy_scope(kind, env)
    if "*" in scope:
        return
    if kind == "redis" and args["key"].startswith(tuple(scope)):
        return
    if kind == "mongodb" and args["collection"] in scope:
        return
    raise InputError("此连接未授权向目标新增数据")
