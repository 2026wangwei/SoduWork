"""Closed relation subset for one reviewed list, linked lists and keyed details."""
from __future__ import annotations

import re
from dataclasses import dataclass

from . import mcp_read_schema as schema

MAX_CALLS = 8
MAX_OPERATIONS = 48
MAX_PUBLISHED_BYTES = 256 * 1024


@dataclass(frozen=True, slots=True, repr=False)
class Scope:
    tool: str
    fields: frozenset[str]
    resources: frozenset[int]
    output_digest: str


def _name(value):
    return isinstance(value, str) and re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{0,63}", value)


def _selector(field):
    if (field.keys() != {"type", "required", "selection"} or field["type"] != "string"
            or type(field["required"]) is not bool):
        raise ValueError()
    selection = field["selection"]
    choices = selection["values"]
    if (selection.keys() != {"encoding", "values"} or selection["encoding"] != "commaSeparated"
            or type(choices) is not list or not 1 <= len(choices) <= 32
            or any(item.keys() != {"value", "label"} or not re.fullmatch("[A-Za-z0-9_-]{1,48}", item["value"])
                   or not item["label"].strip() for item in choices)
            or len({c["value"] for c in choices}) != len(choices)):
        raise ValueError()


def _checks(tool, parent):
    # Each supplied input must have one verifiable response constraint.
    inputs, output = tool["inputs"], tool["output"]
    checks = output.get("checks", [])
    if (type(inputs) is not dict or type(checks) is not list or len(inputs) > 16
            or len(checks) != len(inputs) or {c["input"] for c in checks} != inputs.keys()
            or len({(c["scope"], c["field"]) for c in checks}) != len(checks)):
        raise ValueError()
    for check in checks:
        name, field = check["input"], check["field"]
        if check.keys() != {"input", "field", "scope", "op"} or not _name(name) or not _name(field):
            raise ValueError()
        spec = inputs[name]
        if name == parent:
            if (spec.keys() != {"type", "required", "fromRef"} or spec["required"] is not True
                    or spec["fromRef"] is not True or spec["type"] not in ("integer", "number", "numberOrString")
                    or check["op"] != "equals" or check["scope"] != "root"):
                raise ValueError()
            if field in output["expose"]:
                raise ValueError()
            if "items" not in output and output["fields"][field] != {"type": "integer", "required": True}:
                raise ValueError()
        else:
            _selector(spec)
            if (check["op"] != "inSelection" or check["scope"] != "row" or "items" not in output
                    or output["fields"][field]["type"] != "string"):
                raise ValueError()


def _output(output, scope):
    fields, expose = output["fields"], output["expose"]
    if (set(output) - {"fields", "expose", "items", "key", "links", "checks"}
            or type(fields) is not dict or not 1 <= len(fields) <= 48 or type(expose) is not list
            or not 1 <= len(expose) <= 32 or len(set(expose)) != len(expose) or not set(expose) <= fields.keys()
            or not scope.fields or not scope.fields <= set(expose) or not scope.resources
            or any(type(k) is not int or abs(k) > 2**53 - 1 for k in scope.resources)
            or any(not _name(key) or field.keys() != {"type", "required"} or field["required"] is not True
                   or field["type"] not in ("integer", "string", "boolean") for key, field in fields.items())):
        raise ValueError()
    if "items" in output:
        if (not _name(output["items"]) or output["key"] in expose
                or fields[output["key"]] != {"type": "integer", "required": True}):
            raise ValueError()
    elif "key" in output or "links" in output:
        raise ValueError()


def validate(declaration, definition, scopes):
    """Validate all paths at review and again at issuance, independently of the desktop."""
    try:
        return _validate(declaration, definition, scopes)
    except (KeyError, TypeError, AttributeError, IndexError):
        raise ValueError() from None


def _validate(declaration, definition, scopes):
    root = scopes[0].tool
    tools = {tool["name"]: tool for tool in declaration["tools"]}
    if (schema.digest(["definition-alpha1", declaration]) != definition
            or declaration["apiVersion"] != "soduwork.connector/v1alpha1" or declaration["kind"] != "Connector"
            or declaration["driver"] != "mcp.http/1"
            or sorted(declaration["authNeeds"]) != ["organizationHeader", "userOAuth"]
            or not 1 <= len(tools) <= MAX_CALLS or len(tools) != len(declaration["tools"])
            or declaration["tools"][0]["name"] != root or len(tools) != len(scopes)
            or tools.keys() != {scope.tool for scope in scopes} or tools[root]["inputs"] != {}
            or "items" not in tools[root]["output"]):
        raise ValueError()
    # With a single root and one input reference per operation, each edge
    # unambiguously identifies a source tool and target parameter.
    pending = [(root, None)]
    seen = set()
    while pending:
        name, parameter = pending.pop()
        if name in seen or name not in tools or not _name(name):
            raise ValueError()
        seen.add(name)
        tool = tools[name]
        output = tool["output"]
        if (tool["access"] != "read" or (parameter is not None and parameter not in tool["inputs"])
                or (name == root and "checks" in output)):
            raise ValueError()
        _checks(tool, parameter)
        links = output.get("links", [])
        if type(links) is not list or len(links) > 16 or ("links" in output and not links):
            raise ValueError()
        for edge in links:
            if edge.keys() != {"tool", "parameter"} or not _name(edge["parameter"]):
                raise ValueError()
            pending.append((edge["tool"], edge["parameter"]))
    if seen != tools.keys():
        raise ValueError()
    for scope in scopes:
        _output(tools[scope.tool]["output"], scope)
    return tools


def arguments(source, target, key, args):
    """Resolve a parent key privately. Only reviewed selection arrays cross the API."""
    links = source["output"].get("links", [])
    parameter = next((link["parameter"] for link in links if link["tool"] == target["name"]), None)
    if not parameter or parameter in args:
        raise ValueError("REF_CONFLICT")
    values = {parameter: key}
    if args.keys() - target["inputs"].keys():
        raise ValueError("INVALID_ARGUMENT")
    for name, spec in target["inputs"].items():
        if name == parameter:
            continue
        if name not in args and not spec["required"]:
            continue
        requested = args.get(name)
        allowed = {item["value"] for item in spec["selection"]["values"]}
        if (type(requested) is not list or not 1 <= len(requested) <= len(allowed)
                or any(type(item) is not str or item not in allowed for item in requested)
                or len(set(requested)) != len(requested)):
            raise ValueError("INVALID_ARGUMENT")
        values[name] = ",".join(requested)
    return values
