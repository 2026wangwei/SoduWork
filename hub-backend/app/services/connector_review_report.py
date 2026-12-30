"""Offline review of managed MCP and synthetic browser declarations. No grants.

The API decodes the upload with mcp_read_schema.decode before calling report.
Review the entire graph independently of any narrower deployment projection.
"""
from __future__ import annotations

import base64
import re
import unicodedata

from . import browser_review
from . import connector_read_graph as graph
from . import mcp_read_schema as schema

_ROOT = {"apiVersion", "kind", "id", "version", "driver", "authNeeds", "capabilities", "tools"}
_TOOL = {"name", "purpose", "access", "inputs", "output"}
_ID = re.compile(r"[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+")
_VERSION = re.compile(r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}")
_RESERVED = {"__proto__", "prototype", "constructor", "toString", "valueOf"}

# Mirror the desktop declaration-data checks. A passing report still requires
# independent review of the source, tool descriptions and upstream schemas.
_PRIVATE_FIELD = re.compile(
    r"password|passwd|privatekey|apikey|accesskey|secret|cookie|credential|authorization|token|"
    r"sessionid|connectionstring|xmcpkey|^jwt$|^pwd$", re.I)
_UNSAFE = re.compile(
    r"</?[a-z!]|&lt;|\$\{|\{\{|\$\(|\b(?:javascript|vbscript)\s*:|\bdata:[-\w/+]+[;,]|"
    r"\b(?:eval|require|fetch)\s*\(|\b(?:ignore|override|disregard)\s+(?:all\s+)?"
    r"(?:previous|prior|system)\s+instructions?|(?:忽略|无视|覆盖)(?:之前|前面|系统|以上|此前)的?(?:指令|提示|要求)",
    re.I)
_PRIVATE = re.compile(
    r"//|@|\b(?:[0-9]{1,3}\.){3}[0-9]{1,3}\b|(?:\b[a-z][\w.-]*|\[[a-f0-9:]+\]):\d{1,5}\b|"
    r"\b(?:jdbc|mailto|file):|(?:密码|密钥|口令|令牌)\s+[a-z0-9._/+=-]{4,}|\bbearer\s+\S|-----BEGIN [A-Z0-9 ]*PRIVATE KEY|"
    r"\b(?:sk-[\w-]{16,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|glpat-[\w-]{16,}|AKIA[A-Z0-9]{16}|"
    r"eyJ[\w-]{10,}\.[\w-]{8,}\.[\w-]{8,})|"
    r"(?:authorization|cookie|password|passwd|pass|pwd|(?:api|mcp)[-_ ]?key|token|secret|auth|private[-_ ]?key|"
    r"user(?:name)?|login|dbname|host(?:name)?|client[-_ ]?id|pg(?:hostaddr|port|database)|"
    r"密码|密钥|口令|令牌|用户名|账[号户]|帐号|数据库名|主机地址)[\"']?\s*[:=是为]\s*\S", re.I)


def version_key(version: str) -> tuple[int, int, int]:
    if type(version) is not str or len(version) > 48 or not _VERSION.fullmatch(version):
        raise ValueError("连接器版本格式无效")
    major, minor, patch = version.split(".")
    return int(major), int(minor), int(patch)


def _unsafe_text(value):
    text = unicodedata.normalize("NFKC", value)
    if not text.isprintable() or _UNSAFE.search(text) or _PRIVATE.search(text):
        return True
    # Preserve ordinary descriptions such as "Basic product information".
    for token in re.findall(r"\bbasic\s+([a-z0-9+/]+)", text, re.I | re.ASCII):
        if len(token) % 4 != 1 and b":" in base64.b64decode(token + "==="):
            return True
    return False


def validate_note(note: str) -> str:
    """Validate before trimming so invisible control characters cannot slip through."""
    if type(note) is not str or len(note) > 300:
        raise ValueError("审核意见无效或包含敏感信息")
    note = note.replace("\r\n", "\n")
    if _unsafe_text(note.replace("\n", " ")):
        raise ValueError("审核意见无效或包含敏感信息")
    return note.strip()


def _screen(value):
    if type(value) is dict:
        for key, child in value.items():
            if not key.isascii() or key in _RESERVED:
                raise ValueError()
            _screen(key)
            _screen(child)
    elif type(value) is list:
        for child in value:
            _screen(child)
    elif type(value) is str:
        if len(value) > 160 or not value.strip() or _unsafe_text(value):
            raise ValueError()
    elif type(value) is not bool:
        raise ValueError()


def valid_connector_id(value) -> bool:
    return type(value) is str and len(value) <= 96 and bool(_ID.fullmatch(value))


def _scope(tool):
    if (tool.keys() - {"terms"} != _TOOL or type(tool["purpose"]) is not str
            or type(tool["name"]) is not str or type(tool["output"]["expose"]) is not list):
        raise ValueError()
    if "terms" in tool:
        terms = tool["terms"]
        if (type(terms) is not list or not 1 <= len(terms) <= 12 or len(set(terms)) != len(terms)
                or any(type(term) is not str or len(term) > 48 for term in terms)):
            raise ValueError()
    # The sentinel only satisfies graph validation. No row scope leaves this function.
    return graph.Scope(tool["name"], frozenset(tool["output"]["expose"]), frozenset({0}), "")


def _index(declaration):
    if declaration.get("driver") == browser_review.DRIVER:
        if not valid_connector_id(declaration["id"]) or _unsafe_text(declaration["id"]):
            raise ValueError()
        version_key(declaration["version"])
        return browser_review.index(declaration)
    if (declaration.keys() != _ROOT or not valid_connector_id(declaration["id"])
            or type(declaration["tools"]) is not list or not 1 <= len(declaration["tools"]) <= graph.MAX_CALLS
            or type(declaration["authNeeds"]) is not list or len(declaration["authNeeds"]) != 2
            or type(declaration["capabilities"]) is not dict or not 1 <= len(declaration["capabilities"]) <= 32
            or len(schema.encoded(declaration)) > 1024 * 1024):
        raise ValueError()
    version_key(declaration["version"])
    definition = schema.digest(["definition-alpha1", declaration])
    scopes = tuple(_scope(tool) for tool in declaration["tools"])
    tools = graph.validate(declaration, definition, scopes)
    owners = {}
    for capability, names in declaration["capabilities"].items():
        if not valid_connector_id(capability) or type(names) is not list or not names:
            raise ValueError()
        for name in names:
            if name not in tools or name in owners:
                raise ValueError()
            owners[name] = capability
    if owners.keys() != tools.keys():
        raise ValueError()
    for tool in tools.values():
        output = tool["output"]
        # Managed binding parameter names must also be unique case-insensitively.
        if len({name.lower() for name in tool["inputs"]}) != len(tool["inputs"]):
            raise ValueError()
        names = [*tool["inputs"], *output["fields"]]
        for check in output.get("checks", []):
            if check["field"] == output.get("items") and check["scope"] == "root":
                raise ValueError()
            names.append(check["field"])
        if any(_PRIVATE_FIELD.search(name.replace("_", "")) for name in names):
            raise ValueError()
        for field in tool["inputs"].values():
            if any(len(item["label"]) > 48 for item in field.get("selection", {}).get("values", [])):
                raise ValueError()
    _screen(declaration)
    fields = {f"{name}.{field}" for name, tool in tools.items() for field in tool["output"]["expose"]}
    return definition, {name: (tool, owners[name]) for name, tool in tools.items()}, fields


def report(declaration: dict, previous: dict | None = None) -> dict:
    """Compare to the last published version. Version ordering belongs to the review transaction."""
    try:
        definition, tools, fields = _index(declaration)
        if previous is not None and any(previous.get(key) != declaration.get(key) for key in ("id", "driver", "site")):
            raise ValueError()
        prior, old, old_fields = _index(previous) if previous is not None else (None, {}, set())
    except (KeyError, TypeError, AttributeError, ValueError, IndexError, RecursionError, OverflowError):
        # Never forward a malformed key, author-supplied value or validator exception.
        raise ValueError("连接器声明未通过受管只读预检") from None

    before = previous or {}
    auth, old_auth = declaration["authNeeds"], before.get("authNeeds", [])
    caps, old_caps = declaration.get("capabilities", {}), before.get("capabilities", {})
    common = tools.keys() & old.keys()
    return {
        "connectorId": declaration["id"], "version": declaration["version"], "definition": definition,
        **({"policyVersion": browser_review.POLICY_VERSION, "recipeDigest": browser_review.recipe_digest(declaration)}
           if declaration["driver"] == browser_review.DRIVER else {}),
        "previousVersion": before.get("version"), "previousDefinition": prior,
        "addedTools": sorted(tools.keys() - old.keys()), "removedTools": sorted(old.keys() - tools.keys()),
        "changedTools": sorted(name for name in common if tools[name] != old[name]),
        "addedFields": sorted(fields - old_fields), "removedFields": sorted(old_fields - fields),
        "addedAuth": sorted(set(auth) - set(old_auth)), "removedAuth": sorted(set(old_auth) - set(auth)),
        "changedCapabilities": sorted(key for key in caps.keys() | old_caps.keys() if caps.get(key) != old_caps.get(key)),
        "toolOrderChanged": [k for k in tools if k in common] != [k for k in old if k in common],
        "authOrderChanged": bool(old_auth and old_auth != auth),
        "scopeExpanded": bool(tools.keys() - old.keys() or fields - old_fields or set(auth) - set(old_auth)),
    }
