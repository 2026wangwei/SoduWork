"""Explicit SQL grants shared by the catalog, policy and database drivers."""
from __future__ import annotations

import re

from .connector_database_extra import InputError

PROVIDERS = frozenset({"sqlite", "mysql", "postgres"})
NETWORK = PROVIDERS - {"sqlite"}
_IDENTIFIER = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,62}")
_INVALID = "自定义查询须明确指定最多 64 个普通表名"
_DENIED = "自定义查询仅限已授权读取的普通表"


def provider(args):
    if isinstance(args, list) and len(args) == 1 and isinstance(args[0], str) and args[0] in PROVIDERS:
        return args[0]
    return None


def _names(kind, raw):
    if not isinstance(raw, str) or len(raw) > 16384 or raw != raw.strip(" ") or raw.count(",") >= 64:
        raise InputError(_INVALID)
    result = set()
    for item in raw.split(","):
        parts = item.strip(" ").split(".")
        if not all(_IDENTIFIER.fullmatch(part) for part in parts):
            raise InputError(_INVALID)
        if kind == "postgres" and len(parts) in (1, 2):
            result.add(".".join(parts) if len(parts) == 2 else "public." + parts[0])
        elif len(parts) == 1:
            result.add(parts[0])
        else:
            raise InputError(_INVALID)
    return frozenset(result)


def tables(kind, values):
    raw = values.get("SQL_QUERY_TABLES", "")
    if raw == "":
        return frozenset()
    if kind not in PROVIDERS:
        raise InputError(_DENIED)
    if kind in NETWORK and values.get("ALLOW_WRITES", "") not in ("", "false"):
        raise InputError("网络数据库自定义 SQL 需要使用单独的只读连接")
    names = _names(kind, raw)
    limit = values.get("READ_TABLES", "")
    if limit != "" and not names.issubset(_names(kind, limit)):
        raise InputError(_DENIED)
    if kind == "sqlite" and any(name.lower().startswith("sqlite_") for name in names):
        raise InputError(_DENIED)
    if kind == "postgres" and any(name.lower().startswith(("pg_", "information_schema.")) for name in names):
        raise InputError(_DENIED)
    if kind == "mysql" and str(values.get("MYSQL_DATABASE", "")).lower() in {
            "mysql", "sys", "information_schema", "performance_schema"}:
        raise InputError(_DENIED)
    return names
