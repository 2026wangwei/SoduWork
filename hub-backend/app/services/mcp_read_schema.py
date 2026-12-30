"""Bounded, closed subset for reviewed MCP reads. Never resolve external schemas."""
from __future__ import annotations

import hashlib
import json
import math
from decimal import Decimal, InvalidOperation


def _object(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError()
    return result


def _check(value, depth=0):
    if depth > 32:
        raise ValueError()
    if isinstance(value, dict):
        for k, v in value.items():
            k.encode()
            _check(v, depth + 1)
    elif isinstance(value, list):
        for v in value:
            _check(v, depth + 1)
    elif isinstance(value, str):
        value.encode()
    elif type(value) is int and abs(value) > 2**53 - 1:
        raise ValueError()
    elif type(value) is float and not math.isfinite(value):
        raise ValueError()


def _float(token):
    # A lossy bound must not hash or compare as a nearby representable value.
    value = float(token)
    try:
        if not math.isfinite(value) or Decimal(str(value)) != Decimal(token):
            raise ValueError()
    except InvalidOperation:
        raise ValueError() from None
    return value


def _integer(token):
    if token == "-0":
        raise ValueError()
    return int(token)


def decode(raw):
    value = json.loads(raw.decode("utf-8"), object_pairs_hook=_object, parse_float=_float, parse_int=_integer)
    _check(value)
    return value


def encoded(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, sort_keys=True, separators=(",", ":")).encode()


def digest(schema):
    return hashlib.sha256(encoded(schema)).hexdigest()


_TYPES = {"object": dict, "array": list, "string": str, "integer": int, "boolean": bool}
_RULES = {"object": {"properties", "required", "additionalProperties"},
          "array": {"items", "minItems", "maxItems"},
          "string": {"minLength", "maxLength"}, "integer": {"minimum", "maximum"}, "boolean": set()}
_BOUNDS = {"array": ("minItems", "maxItems"), "string": ("minLength", "maxLength"),
           "integer": ("minimum", "maximum")}


def safe_number(value):
    return (type(value) in (int, float) and abs(value) <= 2**53 - 1
            and not (type(value) is float and value == 0 and math.copysign(1, value) < 0))


def _number_schema(prop):
    if prop.keys() - {"type", "title", "description", "minimum", "maximum", "enum"}:
        return False
    lo, hi = prop.get("minimum", -(2**53 - 1)), prop.get("maximum", 2**53 - 1)
    if not safe_number(lo) or not safe_number(hi) or lo > hi:
        return False
    if "enum" in prop:
        values = prop["enum"]
        if (type(values) is not list or not 1 <= len(values) <= 256
                or not all(safe_number(v) for v in values) or len(set(values)) != len(values)):
            return False
    return True


def _scalar(prop, expected):
    if type(prop) is not dict:
        return False
    if expected == "numberOrString":
        # Only disjoint scalar branches. Keep each branch's own constraints.
        branches = prop.get("anyOf")
        return (not prop.keys() - {"title", "description", "anyOf"}
                and type(branches) is list and len(branches) == 2
                and all(type(p) is dict and p.get("type") in ("number", "string") for p in branches)
                and branches[0]["type"] != branches[1]["type"]
                and all(_scalar(p, p["type"]) for p in branches))
    if prop.get("type") != expected:
        return False
    if expected == "number":
        return _number_schema(prop)
    return expected in ("integer", "string", "boolean") and supported(prop, 1)


def supported(schema, depth=0, *, parameters=None, required_names=()):
    if depth > 12 or type(schema) is not dict:
        return False
    kind = schema.get("type")
    if type(kind) is not str or kind not in _TYPES:
        return False
    allowed = {"title", "description", "type", "x-mcp-header"}
    if depth == 0:
        if schema.get("$schema", "https://json-schema.org/draft/2020-12/schema") != "https://json-schema.org/draft/2020-12/schema":
            return False
        allowed.add("$schema")
    if kind in ("string", "boolean", "integer"):
        allowed.add("enum")
        if "enum" in schema:
            choices = schema["enum"]
            if (type(choices) is not list or not choices or len(choices) > 256
                    or any(type(x) is not _TYPES[kind] for x in choices)
                    or len(set(choices)) != len(choices)):
                return False
    if schema.keys() - allowed - _RULES[kind]:
        return False
    if kind == "object":
        props, required = schema.get("properties", {}), schema.get("required", [])
        if (type(props) is not dict or type(schema.get("additionalProperties", True)) is not bool
                or type(required) is not list or not all(type(k) is str and k in props for k in required)
                or len(required) != len(set(required))):
            return False
        if parameters is not None:
            # Linked inputs are flat. Check every approved field, including
            # optional ones not supplied in the current call.
            return (props.keys() == parameters.keys() and set(required) == set(required_names)
                    and all(_scalar(prop, parameters[k]) for k, prop in props.items()))
        return all(supported(v, depth + 1) for v in props.values())
    if kind in _BOUNDS:
        low, high = _BOUNDS[kind]
        minimum = -(2**53 - 1) if kind == "integer" else 0
        a, b = schema.get(low, minimum), schema.get(high, 2**53 - 1)
        if type(a) is not int or type(b) is not int or not minimum <= a <= b <= 2**53 - 1:
            return False
    return kind != "array" or supported(schema.get("items"), depth + 1)


def matches(schema, value, *, arguments=False):
    """Arguments stay within reviewed properties even when the server accepts extras."""
    if arguments and "anyOf" in schema:
        return any(matches(p, value, arguments=True) for p in schema["anyOf"])
    kind = schema["type"]
    if arguments and kind == "number":
        return (safe_number(value) and schema.get("minimum", value) <= value <= schema.get("maximum", value)
                and ("enum" not in schema or value in schema["enum"]))
    if type(value) is not _TYPES[kind] or ("enum" in schema and value not in schema["enum"]):
        return False
    if kind == "object":
        props = schema.get("properties", {})
        return (not (set(schema.get("required", [])) - value.keys())
                and (not (value.keys() - props.keys()) or (not arguments and schema.get("additionalProperties", True)))
                and all(matches(props[k], value[k], arguments=arguments) for k in value.keys() & props.keys()))
    if kind in _BOUNDS:
        low, high = _BOUNDS[kind]
        size = value if kind == "integer" else len(value)
        if not schema.get(low, size) <= size <= schema.get(high, size):
            return False
    return kind != "array" or all(matches(schema["items"], item, arguments=arguments) for item in value)
