"""Reviewed argument mirrors for modern MCP Streamable HTTP tool calls.

The driver pins the endpoint, tool and schema digest, validates the final
arguments and excludes credentials and private bindings before calling here.
Discovery cannot authorize disclosure. Only a separate review can do that.
"""
from __future__ import annotations

import base64
import re
from collections.abc import Mapping
from dataclasses import dataclass

_MAX_FIELDS = 32
_MAX_VALUE = 4096
_MAX_TOTAL = 8192
_TOKEN = re.compile(r"[!#$%&'*+.^_`|~0-9A-Za-z-]+")
_TYPES = {"string": str, "integer": int, "boolean": bool}
_SECRET = re.compile(r"password|passwd|privatekey|apikey|accesskey|secret|cookie|credential|"
                     r"authorization|token|sessionid|connectionstring|mcpkey|^jwt$|^pwd$")
_LITERAL = re.compile(r"\b(?:bearer|basic)\s+\S|(?:authorization|cookie|password|(?:api|mcp)[-_ ]?key|"
                      r"token|secret)\s*[:=]\s*\S", re.I)


class HeaderError(ValueError):
    """Only the stable reason code may leave the driver."""

    def __init__(self, code: str):
        self.code = code
        super().__init__(code)


@dataclass(frozen=True, slots=True, repr=False)
class Mirror:
    path: tuple[str, ...]
    type: str
    suffix: str


def _private(key: str) -> bool:
    return bool(_SECRET.search(re.sub("[^a-z0-9]", "", key.lower())))


def inspect_mirrors(schema: dict) -> tuple[Mirror, ...]:
    """Reject the tool if even one annotation has no unambiguous supported path."""
    if type(schema) is not dict or schema.get("type") != "object":
        raise HeaderError("INVALID_HEADER_SCHEMA")
    mirrors: list[Mirror] = []
    names = set()
    remaining = 8192

    def visit(node, path, depth):
        nonlocal remaining
        remaining -= 1
        if remaining < 0 or depth > 48:
            raise HeaderError("HEADER_BUDGET_EXCEEDED")
        if type(node) is list:
            for item in node:
                visit(item, None, depth + 1)
            return
        if type(node) is not dict:
            return
        if (any(k in node for k in ("$ref", "$dynamicRef", "$recursiveRef"))
                or node.get("writeOnly") or node.get("format") == "password"
                or node.get("x-private") or node.get("x-secret")):
            path = None
        if "x-mcp-header" in node:
            kind, suffix = node.get("type"), node["x-mcp-header"]
            if not path or type(kind) is not str or kind not in _TYPES or type(suffix) is not str:
                raise HeaderError("INVALID_HEADER_SCHEMA")
            if len(suffix) > 128 or len(mirrors) >= _MAX_FIELDS:
                raise HeaderError("HEADER_BUDGET_EXCEEDED")
            if not _TOKEN.fullmatch(suffix) or suffix.lower() in names or _private(suffix):
                raise HeaderError("INVALID_HEADER_SCHEMA")
            names.add(suffix.lower())
            mirrors.append(Mirror(path, kind, suffix))

        # Scan unsupported branches too, but never derive a path through them.
        for key, child in node.items():
            if key == "properties" and path is not None and node.get("type") == "object":
                if type(child) is not dict:
                    raise HeaderError("INVALID_HEADER_SCHEMA")
                for name, prop in child.items():
                    if type(name) is not str:
                        raise HeaderError("INVALID_HEADER_SCHEMA")
                    visit(prop, None if _private(name) else (*path, name), depth + 1)
            else:
                visit(child, None, depth + 1)

    visit(schema, (), 0)
    return tuple(mirrors)


def review_mirrors(schema: dict, approved=()) -> tuple[Mirror, ...]:
    """Bind the exact path, scalar type and spelling, regardless of order."""
    found = inspect_mirrors(schema)
    if type(approved) not in (tuple, list) or len(approved) != len(found):
        raise HeaderError("HEADER_REVIEW_REQUIRED")
    missing = set(found)
    for item in approved:
        if type(item) is dict and item.keys() == {"path", "type", "suffix"}:
            item = Mirror(item["path"], item["type"], item["suffix"])
        if (type(item) is not Mirror or type(item.path) not in (list, tuple)
                or not all(type(part) is str for part in item.path)
                or type(item.type) is not str or type(item.suffix) is not str):
            raise HeaderError("HEADER_REVIEW_REQUIRED")
        key = Mirror(tuple(item.path), item.type, item.suffix)
        if key not in missing:
            raise HeaderError("HEADER_REVIEW_REQUIRED")
        missing.remove(key)
    return found


def _encode(value: str) -> str:
    if len(value) > _MAX_VALUE:
        raise HeaderError("HEADER_BUDGET_EXCEEDED")
    if _LITERAL.search(value) or re.search(r"[\ud800-\udfff]", value):
        raise HeaderError("INVALID_HEADER_VALUE")
    if (re.search(r"[^\x20-\x7e]|^ | $", value)
            or (value.startswith("=?base64?") and value.endswith("?="))):
        value = "=?base64?" + base64.b64encode(value.encode()).decode("ascii") + "?="
        if len(value) > _MAX_VALUE:
            raise HeaderError("HEADER_BUDGET_EXCEEDED")
    return value


def call_headers(name: str, schema: dict, arguments: dict, approved=()) -> dict[str, str]:
    """Read only reviewed fields from the same arguments used on the wire."""
    mirrors = review_mirrors(schema, approved)
    if type(name) is not str or not name or type(arguments) is not dict:
        raise HeaderError("INVALID_HEADER_VALUE")
    result = {"Mcp-Name": _encode(name)}
    for mirror in mirrors:
        value: object = arguments
        for segment in mirror.path:
            if value is None:
                break
            if type(value) is not dict:
                raise HeaderError("INVALID_HEADER_VALUE")
            value = value.get(segment)
        if value is None:
            continue
        if type(value) is not _TYPES[mirror.type] or (type(value) is int and abs(value) >= 2**53):
            raise HeaderError("INVALID_HEADER_VALUE")
        text = value if type(value) is str else str(value).lower()
        result["Mcp-Param-" + mirror.suffix] = _encode(text)
    # All names and encoded values are ASCII. Include ": " and CRLF per field.
    if sum(len(k) + len(v) + 4 for k, v in result.items()) > _MAX_TOTAL:
        raise HeaderError("HEADER_BUDGET_EXCEEDED")
    return result


def verify_call_headers(headers: Mapping, name: str, schema: dict, arguments: dict, approved=()) -> None:
    """Detect stale, missing, duplicate and forged mirrors before dispatch."""
    expected = {k.lower(): v for k, v in call_headers(name, schema, arguments, approved).items()}
    if not isinstance(headers, Mapping):
        raise HeaderError("HEADER_MISMATCH")
    for key, value in headers.items():
        if type(key) is not str or not _TOKEN.fullmatch(key):
            raise HeaderError("HEADER_MISMATCH")
        key = key.lower()
        if key == "mcp-name" or key.startswith("mcp-param-"):
            if type(value) is not str or expected.pop(key, None) != value:
                raise HeaderError("HEADER_MISMATCH")
    if expected:
        raise HeaderError("HEADER_MISMATCH")
