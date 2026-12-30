"""Admin review of offline browser adapters. Never creates a read binding.

The two synthetic profiles are the Hub's own allow-list. The author cannot
supply a host, selectors, actions, credentials, or their own replay evidence.
"""
from __future__ import annotations

import os
import re
import stat
from datetime import datetime, timezone
from pathlib import Path

from . import mcp_read_schema as schema

DRIVER = "browser.read/1"
POLICY_VERSION = 1
_VIEWS = {
    "ppm": {
        "role": "table", "label": "缺陷列表",
        "headers": ["缺陷编号", "状态", "发现日期", "负责人", "标题", None],
        "columns": {"id": "缺陷编号", "status": "状态", "date": "发现日期"},
        "idPrefix": "BUG-", "statuses": ["待处理", "处理中", "待验证", "已关闭", "已驳回"],
    },
    "erp": {
        "role": "grid", "label": "采购订单",
        "headers": ["供应商", "订单编号", "申请日期", "审批状态", "摘要", None],
        "columns": {"id": "订单编号", "status": "审批状态", "date": "申请日期"},
        "idPrefix": "PO-", "statuses": ["待审批", "已批准", "已驳回"],
    },
}
_DIGEST = re.compile(r"[0-9a-f]{64}")


def index(declaration):
    """Called after shared ID and version validation. Pin the entire shape."""
    connector_id, site, fields = declaration["id"], declaration["site"], declaration["fields"]
    if (not connector_id.endswith(".browser") or connector_id.count(".") < 2
            or site not in _VIEWS or fields not in (["status"], ["status", "date"])
            or declaration != {
                "apiVersion": "soduwork.connector/v1alpha1", "kind": "Connector",
                "id": connector_id, "version": declaration["version"], "driver": DRIVER,
                "authNeeds": ["browserSession"], "site": site, "view": _VIEWS[site],
                "fields": fields, "tool": "view_summary", "coverage": "selection", "actions": [],
            }):
        raise ValueError()
    definition = schema.digest(["definition-alpha1", declaration])
    return definition, {"view_summary": (_VIEWS[site], fields)}, {"view_summary." + field for field in fields}


def recipe_digest(declaration):
    return schema.digest(["browser-recipe-v1", declaration["site"], declaration["view"], declaration["fields"]])


def _entries():
    # A read-only mount under operator control is the trust boundary. Validate
    # every entry before returning any of them, including duplicate definitions.
    path = Path(os.getenv("SODUWORK_BROWSER_REVIEW_FILE", ""))
    if not path.is_absolute():
        return {}
    # Recheck the opened file rather than relying on metadata before open.
    # A mistaken FIFO mount must not block an administrative request.
    flags = os.O_RDONLY | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_BINARY", 0)
    with os.fdopen(os.open(path, flags), "rb") as source:
        info = os.fstat(source.fileno())
        if not stat.S_ISREG(info.st_mode) or (os.name == "posix" and info.st_mode & 0o022):
            return {}
        raw = source.read(65537)
    if len(raw) > 65536:
        raise ValueError()
    data = schema.decode(raw)
    if (type(data) is not dict or data.keys() != {"version", "entries"}
            or type(data["version"]) is not int or data["version"] != POLICY_VERSION
            or type(data["entries"]) is not list):
        raise ValueError()
    result = {}
    for item in data["entries"]:
        if (type(item) is not dict or item.keys() != {"site", "definition", "replayDigest", "expiresAt"}
                or item["site"] not in _VIEWS or not _DIGEST.fullmatch(item["definition"])
                or item["definition"] in result or not _DIGEST.fullmatch(item["replayDigest"])
                or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z", item["expiresAt"])):
            raise ValueError()
        expires = datetime.strptime(item["expiresAt"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
        result[item["definition"]] = (item, expires)
    return result


def snapshot(target):
    """Keep the non-secret evidence associated with this publication only."""
    return {"version": POLICY_VERSION, "site": target["site"], "replayDigest": target["replayDigest"],
            "expiresAt": target["expiresAt"]}


def targets(review):
    """Publication of synthetic metadata requires independent replay evidence."""
    try:
        item, expires = _entries()[review.definition]
        if (item["site"] != review.site or expires <= datetime.now(timezone.utc)
                or review.site != review.declaration["site"] or review.connector_id != review.declaration["id"]
                or review.version != review.declaration["version"] or index(review.declaration)[0] != review.definition
                or review.report.get("policyVersion") != POLICY_VERSION
                or review.report.get("recipeDigest") != recipe_digest(review.declaration)):
            return []
    except (AttributeError, KeyError, TypeError, ValueError, RuntimeError, OSError, OverflowError):
        return []
    evidence = snapshot(item)
    target_id = schema.digest(["browser-publication", review.definition, evidence])
    provider = "browser:" + review.site
    active = (review.status == "published" and review.lane == "release" and review.provider == provider
              and review.target_id == target_id and review.browser_policy == evidence)
    return [{"targetId": target_id, "provider": provider, "site": review.site, "environment": "synthetic",
             "replayDigest": item["replayDigest"], "expiresAt": item["expiresAt"], "active": active}]
