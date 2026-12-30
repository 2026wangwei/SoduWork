"""Connection tool selectors shared by Hub and standalone database adapters."""
from __future__ import annotations

import re

TOOL_MAX = 200


def tool_names(value) -> list[str]:
    """Normalize a bounded tool selector without accepting wildcard grants."""
    if isinstance(value, str):
        value = re.split(r"[\r\n,]+", value)
    if not isinstance(value, list):
        return []
    out: list[str] = []
    for raw in value:
        name = str(raw or "").strip()[:200]
        if name and name != "*" and name not in out:
            out.append(name)
        if len(out) >= TOOL_MAX:
            break
    return out


def tool_allowed(spec: dict, name: str) -> bool:
    """Apply connection policy.  Deny lists have final precedence."""
    tool = str(name or "")
    enabled = set(tool_names(spec.get("enabledTools")))
    disabled = set(tool_names(spec.get("disabledTools")))
    if (enabled and tool not in enabled) or tool in disabled:
        return False
    # An empty legacy tool list cannot grant a newly introduced SQL capability.
    # Apply this to discovery, probes and raw dispatch as well as conversations.
    if tool == "query_sql" and spec.get("command") == "soduwork-connector":
        from .connector_query_scope import provider, tables
        kind = provider(spec.get("args"))
        if not kind:
            return False
        env = spec.get("env")
        grants = spec.get("allowedTools")
        if not isinstance(env, dict) or ("allowedTools" in spec and
                                        (not isinstance(grants, list) or tool not in grants)):
            return False
        try:
            return bool(tables(kind, env))
        except ValueError:
            return False
    return True
