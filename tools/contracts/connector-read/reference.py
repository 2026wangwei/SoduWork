"""Independent offline oracle for synthetic connector-read test vectors."""

import base64
from collections import Counter
import hashlib
import json
from pathlib import Path
import sys

from jsonschema import Draft202012Validator
from referencing import Registry


SCHEMAS = Path(__file__).resolve().parents[3] / "client/main/connector-platform"
FORBIDDEN = {"__proto__", "constructor", "prototype", "toString", "valueOf"}
KEY_TYPES = {
    "integer": {"integer", "number", "numberOrString"},
    "string": {"string", "numberOrString"},
}


def schema_patterns(node):
    # Match ECMAScript whitespace and strict end-of-input in these two schemas.
    pattern = node.get("pattern", "")
    if pattern == r"\S":
        node["pattern"] = (
            r"[^\t-\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]"
        )
    elif pattern.endswith("$"):
        node["pattern"] = pattern[:-1] + r"\Z"
    return node


def validator(driver):
    data = (SCHEMAS / f"{driver}-read.schema.json").read_text(encoding="utf-8")
    # An empty registry permits local fragments without fetching resources.
    return Draft202012Validator(json.loads(data, object_hook=schema_patterns), registry=Registry())


SHAPES = {f"{name}.http/1": validator(name) for name in ("mcp", "rest")}


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if not key.isascii() or key in result or key in FORBIDDEN:
            raise ValueError
        result[key] = value
    return result


def reject_number(_):
    raise ValueError


def check_values(value, depth=0):
    if isinstance(value, (dict, list)):
        if depth >= 32:
            raise ValueError
        for child in value.values() if isinstance(value, dict) else value:
            check_values(child, depth + 1)
    elif isinstance(value, str):
        value.encode("utf-8")  # Reject unpaired surrogates decoded from JSON escapes.
    elif isinstance(value, int) and abs(value) >= 2**53:
        raise ValueError


def parse(raw):
    if len(raw) > 1_048_576:
        raise ValueError
    value = json.loads(
        raw.decode("utf-8"), object_pairs_hook=unique_object,
        parse_float=reject_number, parse_constant=reject_number,
    )
    check_values(value)
    return value


def valid_query(tool):
    inputs = tool["inputs"]
    query = tool["http"]["query"]
    bound = tool["output"]["maxItemsFrom"]
    return (
        inputs.keys() == query.keys()
        and len(set(query.values())) == len(query)
        and all(arg["minimum"] <= arg["maximum"] for arg in inputs.values())
        and bound in inputs and inputs[bound]["minimum"] >= 1
    )


def valid_checks(tool, source_type):
    out = tool["output"]
    checks = out.get("checks", [])
    expected = {k for k, arg in tool["inputs"].items() if "fromRef" in arg or "selection" in arg}
    if Counter(c["input"] for c in checks) != Counter(expected):
        return False
    for check in checks:
        arg = tool["inputs"][check["input"]]
        field = check["field"]
        scalar = out["fields"].get(field, {})
        if "selection" in arg:
            choices = arg["selection"]["values"]
            if len({item["value"] for item in choices}) != len(choices):
                return False
            if (check["scope"], check["op"], scalar.get("type")) != ("row", "inSelection", "string"):
                return False
        else:
            if (check["scope"], check["op"]) != ("root", "equals"):
                return False
            if "items" in out:
                if field == out["items"]:
                    return False
            elif (not scalar.get("required") or field in out["expose"]
                  or scalar["type"] not in KEY_TYPES[source_type]):
                return False
    return True


def valid_semantics(spec):
    tools = {tool["name"]: tool for tool in spec["tools"]}
    assigned = Counter(name for names in spec["capabilities"].values() for name in names)
    if len(tools) != len(spec["tools"]) or assigned != Counter(tools.keys()):
        return False

    # Track the source type at each destination independently of tool order.
    incoming = {}
    for tool in tools.values():
        if "http" in tool and not valid_query(tool):
            return False
        out = tool["output"]
        if not set(out["expose"]) <= out["fields"].keys():
            return False
        if "key" not in out:
            continue
        key = out["fields"].get(out["key"], {})
        if not key.get("required") or key["type"] not in KEY_TYPES or out["key"] in out["expose"]:
            return False
        for edge in out.get("links", []):
            target = edge["tool"]
            if target in incoming or target not in tools:
                return False
            arg = tools[target]["inputs"].get(edge["parameter"], {})
            if not arg.get("fromRef") or arg["type"] not in KEY_TYPES[key["type"]]:
                return False
            incoming[target] = key["type"]

    for name, tool in tools.items():
        references = sum("fromRef" in arg for arg in tool["inputs"].values())
        if references != int(name in incoming) or not valid_checks(tool, incoming.get(name)):
            return False

    # Every component must have a starting point that needs no reference.
    pending = list(tools.keys() - incoming.keys())
    reached = set()
    while pending:
        name = pending.pop()
        if name not in reached:
            reached.add(name)
            pending.extend(edge["tool"] for edge in tools[name]["output"].get("links", []))
    return reached == tools.keys()


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")


def evaluate(vector):
    try:
        spec = parse(base64.b64decode(vector["raw"], validate=True))
    except (ValueError, RecursionError):
        return {"stage": "parse"}
    driver = spec.get("driver") if isinstance(spec, dict) else None
    shape = SHAPES.get(driver) if isinstance(driver, str) else None
    if shape is None or not shape.is_valid(spec):
        return {"stage": "shape"}
    if not valid_semantics(spec):
        return {"stage": "semantics"}

    data = canonical(["definition-alpha1", spec])
    definition = hashlib.sha256(data).hexdigest()
    result = {
        "stage": "disabled",
        "definition": definition,
        "canonical": base64.b64encode(data).decode("ascii"),
    }
    if "binding" in vector:
        # Only the test harness supplies this pre-normalized synthetic tuple.
        binding = canonical(["binding-alpha1", definition, *vector["binding"]])
        result["instance"] = hashlib.sha256(binding).hexdigest()
    return result


if __name__ == "__main__":
    json.dump([evaluate(vector) for vector in json.load(sys.stdin.buffer)], sys.stdout)
