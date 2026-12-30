"""Reviewed connector health status; expose metadata only across remote boundaries, without
business data.
"""
import json

from .connector_health_result import STATES as STATES
from .connector_health_result import result as _result

MESSAGES = {
    "configured": "配置与工具清单就绪；账号授权尚未验证",
    "verified": "账号授权已验证；具体资源与写入权限以实际操作为准",
    "needs_auth": "授权已失效或权限不足，请重新连接平台账号",
    "offline": "执行机不在线，请启动对应客户端或云端电脑",
    "error": "连接暂时无法验证，请检查配置、网络及执行机",
}


def result(state="configured", tested=False, *, connectivity_tested=False, scope=None):
    return _result(state, tested, connectivity_tested=connectivity_tested, scope=scope, messages=MESSAGES)


def metadata(payload):
    if not isinstance(payload, dict):
        return result("error")
    state = payload.get("connectionState", "configured")
    if state in ("error", "needs_auth", "offline"):
        return result(state)
    if payload.get("missingEnabledTools") or payload.get("error"):
        return result("error")
    # Legacy Runners may return a tool list only. This never proves connectivity.
    if "ok" not in payload and isinstance(payload.get("tools"), list):
        return result()
    if payload.get("ok") is not True:
        return result("error")
    authenticated = payload.get("authenticationTested") is True
    if "connectionState" not in payload or (state == "verified" and not authenticated):
        return result()
    return result(state, authenticated, connectivity_tested=payload.get("connectivityTested") is True,
                  scope=payload.get("verificationScope"))


def probe(spec, timeout):
    from . import mcp_servers
    if spec.get("command") not in {"soduwork-connector", "soduwork-api"}:
        return result()
    try:
        data = json.loads(mcp_servers._bridge_sync(spec["name"], spec, "health", timeout=timeout))
        return metadata(data if isinstance(data, dict) else {"ok": False})
    except Exception:
        # Do not forward subprocess output, tokens, or identity responses to callers.
        return result("error")
