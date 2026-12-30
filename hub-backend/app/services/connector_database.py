"""SoduWork Runner adapter. Resolve host policy before invoking shared database I/O."""
from __future__ import annotations

import json
from contextlib import contextmanager

from . import connector_database_change as changes
from . import connector_database_drivers as drivers
from . import connector_database_extra as extra
from . import connector_database_io as io
from . import connector_host_database_policy as policy
from .connector_access import tool_allowed
from .connector_database_drivers import definition
from .connector_database_extra import InputError
from .connector_database_io import connect as connect
from .connector_host_database_policy import read_tables
from .connector_host_query import run as _host_query


def _provider(spec: dict) -> str:
    args = spec.get("args")
    if (spec.get("command") == "soduwork-connector" and isinstance(args, list)
            and len(args) == 1 and isinstance(args[0], str)):
        return args[0]
    return ""


def handles(spec: dict) -> bool:
    return drivers.registered(_provider(spec))


def routes_database(spec: dict) -> bool:
    """Do not fall back to the Node bridge for database providers without a loaded driver."""
    kind = _provider(spec)
    return bool(kind) and drivers.owns(kind)


def register_driver(kind, *, probe, read, validate=None, api_version=1):
    """Register trusted code for one bundled read-only provider and return its unload callback."""
    if type(api_version) is not int or api_version != 1:
        raise ValueError("数据库驱动接口版本不受支持")
    return drivers._register_readonly(kind, probe=probe, read=read, validate=validate)


def _configuration(provider, values):
    from .connector_catalog import connection_fields
    values = io.configuration(connection_fields(provider), values)
    policy.validate_scopes(provider["id"], values)
    policy.validate_legacy(provider["id"], values)
    if values.get("SQL_QUERY_TABLES"):
        from .connector_query_scope import tables
        tables(provider["id"], values)
    return values


@contextmanager
def _configured(spec):
    kind = _provider(spec)
    with drivers.use(kind) as driver:
        provider = definition(kind)
        values = _configuration(provider, spec.get("env", {}))
        if driver.validate:
            try:
                driver.validate(policy.connection_values(values))
            except InputError:
                raise
            except Exception:
                raise InputError("数据库字段格式无效") from None
        yield kind, driver, provider["tools"], values


def config(spec: dict) -> tuple[str, dict]:
    with _configured(spec) as (kind, _, _, values):
        return kind, values


def statement(kind, name, args, *, values=None):
    target = args if isinstance(args, dict) else {}
    selection = read_tables(kind, values or {}, schema=target.get("schema", "public"), table=target.get("table"))
    return io.statement(kind, name, args, table_filter=selection)


def _tool_metadata(tool, kind, env):
    schema = tool["inputSchema"]
    description = tool["description"]
    if kind in changes.TARGET and tool["name"] == changes.TOOL:
        properties = schema["properties"]
        operation = properties["operation"]
        enum = policy.advertised(kind, env, operation["enum"])
        schema = {**schema, "properties": {**properties, "operation": {**operation, "enum": enum}}}
        if enum and enum != operation["enum"]:
            description = policy.operation_help(kind, enum)
    return {"name": tool["name"], "description": description,
            "inputSchema": schema, "annotations": {"readOnlyHint": tool["readOnly"]}}


def matches_reviewed_tools(spec, tools):
    """Match the entire public metadata, including schemas, against the local manifest."""
    if spec.get("type", "stdio") != "stdio" or not handles(spec):
        return False
    kind = _provider(spec)
    reviewed = {tool["name"]: _tool_metadata(tool, kind, spec.get("env") or {})
                for tool in definition(kind)["tools"]
                if tool["readOnly"] is True or (tool["name"] == changes.TOOL and spec.get("_databasePreview") is True)}
    return all(tool == reviewed.get(tool["name"]) for tool in tools)


def _list(driver, spec, tools, values):
    scope = policy.legacy_scope(_provider(spec), values)
    listed = []
    for tool in tools:
        if not tool_allowed(spec, tool["name"]):
            continue
        metadata = _tool_metadata(tool, _provider(spec), values)
        if tool["name"] == changes.TOOL:
            if spec.get("_databasePreview") is not True or not policy.enabled(_provider(spec), values):
                continue
        elif tool["readOnly"] is not True:
            if not scope or tool["name"] != driver.write_tool:
                continue
        listed.append(metadata)
    return json.dumps({"tools": listed}, ensure_ascii=False)


def _probe(driver, spec, kind, values, timeout):
    from .connector_health import result
    options = {}
    if values.get("VERIFY_TABLE"):
        namespace, _, target = values["VERIFY_TABLE"].rpartition(".")
        try:
            options["table_filter"] = read_tables(kind, values, schema=namespace or "public", table=target)
            permitted = tool_allowed(spec, "read_rows")
        except InputError:
            permitted = False
        if not permitted:
            return result("needs_auth")
    # A probe restricted to ordinary reads must not inspect custom query tables.
    if values.get("SQL_QUERY_TABLES") and not tool_allowed(spec, "query_sql"):
        values = {key: value for key, value in values.items() if key != "SQL_QUERY_TABLES"}
    try:
        if kind in {"mysql", "postgres"} and values.get("SQL_QUERY_TABLES"):
            response = _host_query(kind, values, None, timeout)
        else:
            response = driver.probe(policy.connection_values(values), timeout, **options)
        if not isinstance(response, tuple) or len(response) != 2:
            return result("error")
        authenticated, scope = response
        if type(authenticated) is not bool or scope not in (None, "database", "file", "table_read"):
            return result("error")
        return result("verified" if authenticated else "configured", authenticated,
                      connectivity_tested=True, scope=scope)
    except Exception as exc:
        return result("needs_auth" if extra._auth_error(exc) else "error")


def _can_read_back(spec, kind, values, tools, args):
    """A confirmed write never supplies an implicit read grant."""
    from .connector_model_policy import allowed
    read = {"sqlite": "read_rows", "postgres": "read_rows", "mysql": "read_rows",
            "mongodb": "find_documents", "redis": "get_value", "elasticsearch": "get_document"}.get(kind)
    if (not read or "allowedTools" not in spec or not allowed(spec, read)
            or not any(t["name"] == read and t["readOnly"] is True for t in tools)):
        return False
    if read == "read_rows":
        try:
            read_tables(kind, values, schema=args.get("schema", "public"), table=args.get("table"))
        except InputError:
            return False
    return True


def _call(driver, spec, kind, values, tools, name, args, timeout):
    if name == changes.TOOL and spec.get("_databaseApproved") is not True:
        raise InputError("数据库变更需在对话中逐次确认")
    if not tool_allowed(spec, name):
        raise InputError("此连接未授权使用该工具")
    args = extra._arguments(kind, name, {} if args is None else args, tools=tools)
    tool = next(t for t in tools if t["name"] == name)
    writing = tool["readOnly"] is not True
    connection = policy.connection_values(values)
    options = {}
    if name == changes.TOOL:
        if not writing or not policy.enabled(kind, values):
            raise InputError("此连接未授权数据库变更")
        policy.authorize_change(kind, values, args)
    elif writing:
        if name != driver.write_tool or not policy.legacy_scope(kind, values):
            raise InputError("此连接未授权新增数据")
        policy.check_legacy_insert(kind, values, args)
        if driver.write_result:
            return driver.write_result(connection, args, max(3, timeout))
    elif kind in changes.SQL and name != "query_sql" and values.get("READ_TABLES"):
        options["table_filter"] = read_tables(kind, values, schema=args.get("schema", "public"),
                                              table=args.get("table"))
    if kind == "mysql" and name == "read_rows" and "columns" not in args:
        options["fallback_columns"] = policy.mysql_readable_columns
    if writing:
        options["allow_read"] = _can_read_back(spec, kind, values, tools, args)
    elif (name == "read_rows" and kind in ("sqlite", "mysql", "postgres")
          and "describe_table" in (spec.get("allowedTools") or []) and tool_allowed(spec, "describe_table")):
        options["include_keys"] = True
    try:
        if name == changes.TOOL:
            # SoduWork chooses one commit per approved operation. A tool cannot
            # supply a transaction handle or set this choice in its arguments.
            if kind in changes.TRANSACTIONAL:
                options["autocommit"] = True
            data = changes.execute(kind, connection, args, timeout, **options)
            if isinstance(data, str):
                return data
            if data.get("readback") == "not_requested":
                data["readback"] = "not_authorized"
        elif name == "query_sql" and kind in {"mysql", "postgres", "sqlite"}:
            data = _host_query(kind, values, args, timeout)
        else:
            data = driver.call(connection, name, args, timeout, **options)
        return extra._json({"content": [{"type": "text", "text": extra._bounded(data)}], "isError": False})
    except InputError:
        raise
    except ImportError:
        raise InputError("此执行机缺少数据库驱动，请升级执行机后重试") from None
    except Exception as exc:
        if name == changes.TOOL:
            raise InputError("数据库变更未确认，请先核对结果，勿自动重试") from None
        if writing:
            if extra._auth_error(exc):
                raise InputError("新增授权失败，请检查账号与目标的写入权限") from None
            raise InputError("新增操作出错，请核对目标记录和连接状态后再决定是否重试") from None
        if extra._auth_error(exc):
            raise InputError("数据库授权失败，请检查账号与只读权限") from None
        raise InputError("数据库读取失败，请检查网络、证书、资源名称及只读权限") from None


def execute(spec: dict, action: str, name: str = "", args: dict | None = None, timeout: int = 30) -> str:
    """Runner entry point. A tool request cannot switch to the standalone SDK."""
    with _configured(spec) as (kind, driver, tools, values):
        timeout = max(1, min(30, timeout))
        if action == "list":
            return _list(driver, spec, tools, values)
        if action == "health":
            return extra._json(_probe(driver, spec, kind, values, timeout))
        if action == "call":
            return _call(driver, spec, kind, values, tools, name, args, timeout)
        raise ValueError("数据库工具操作无效")
