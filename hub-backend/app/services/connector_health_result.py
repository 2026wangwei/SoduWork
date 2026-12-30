"""Shared, metadata-only connectivity results for database drivers and hosts."""
from datetime import datetime, timezone

STATES = {"configured", "verified", "needs_auth", "offline", "error"}
MESSAGES = {
    "configured": "配置与工具清单就绪；账号授权尚未验证",
    "verified": "账号授权已验证；具体资源与写入权限以实际操作为准",
    "needs_auth": "授权已失效或权限不足，请核对账号或文件访问权限",
    "offline": "数据库连接不可用",
    "error": "连接暂时无法验证，请检查配置、驱动及网络",
}


def result(state="configured", tested=False, *, connectivity_tested=False, scope=None, messages=None):
    state = state if isinstance(state, str) and state in STATES else "error"
    ok = state in {"configured", "verified"}
    authenticated = tested is True and state == "verified"
    connected = ok and connectivity_tested is True
    message = (messages or MESSAGES)[state]
    verification = "identity" if authenticated else "configuration"
    if connected:
        message = "只读连接检查通过；具体资源与写入权限以实际操作为准" if authenticated else "连接可用；账号授权尚未验证"
        if scope == "database" and authenticated:
            verification, message = scope, "已核对数据库和账号，未验证表权限"
        elif scope == "file" and not authenticated:
            verification, message = scope, "已只读打开数据库文件"
        elif scope == "table_read":
            verification, message = scope, "目标表只读检查通过，未验证写入权限"
    return {"ok": ok, "connectionState": state,
            "authenticationTested": authenticated,
            "connectivityTested": connected,
            "checkedAt": datetime.now(timezone.utc).isoformat(), "message": message,
            "verificationScope": verification}
