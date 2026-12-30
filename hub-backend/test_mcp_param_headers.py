"""Offline checks of the MCP HTTP argument-disclosure boundary."""
import json
import unittest
from pathlib import Path

from app.services.mcp_param_headers import (
    HeaderError, Mirror, call_headers, inspect_mirrors, review_mirrors, verify_call_headers,
)

EXAMPLE = Path(__file__).resolve().parents[1] / "docs/superpowers/plans/connector-platform/mcp-http.examples.json"


def field(kind="string", suffix="Region", **extra):
    return {"type": kind, "x-mcp-header": suffix, **extra}


def schema(**properties):
    return {"type": "object", "properties": properties}


class Headers(unittest.TestCase):
    def setUp(self):
        self.fixture = json.loads(EXAMPLE.read_text(encoding="utf-8"))
        _, listing, self.call = self.fixture["exchanges"]
        tool, = listing["response"]["result"]["tools"]
        self.args = self.call["request"]["params"]["arguments"]
        self.schema = tool["inputSchema"]
        self.approval = self.fixture["reviewedMirrors"]
        self.call_data = (tool["name"], self.schema, self.args, self.approval)

    def test_http_fixture_and_case_insensitive_field_names(self):
        expected = {"Mcp-Name": "list_orders", "Mcp-Param-Limit": "1", "Mcp-Param-Region": "=?base64?5Y2O5Lic?="}
        self.assertEqual(call_headers(*self.call_data), expected)
        headers = self.call["headers"]
        verify_call_headers(headers, *self.call_data)
        verify_call_headers({k.swapcase(): v for k, v in headers.items()}, *self.call_data)
        self.assertEqual(review_mirrors(self.schema, self.approval[::-1]), (
            Mirror(("limit",), "integer", "Limit"), Mirror(("region",), "string", "Region")))

    def test_plain_arguments_cannot_request_headers(self):
        inputs = schema(region={"type": "string"})
        arguments = {"region": "west", "Mcp-Param-Region": "west"}
        self.assertEqual(call_headers("list", inputs, arguments), {"Mcp-Name": "list"})
        with self.assertRaisesRegex(HeaderError, "^HEADER_MISMATCH$"):
            verify_call_headers({"Mcp-Name": "list", "Mcp-Param-Region": "west"}, "list", inputs, arguments)
        with self.assertRaisesRegex(HeaderError, "^HEADER_REVIEW_REQUIRED$"):
            call_headers("list", inputs, arguments, [self.approval[1]])

    def test_encoder_covers_name_values_and_omissions(self):
        for vector in self.fixture["encodingVectors"] + [
            {"value": "trail ", "expected": "=?base64?dHJhaWwg?="},
            {"value": "a b", "expected": "a b"}, {"value": "\x7f", "expected": "=?base64?fw==?="},
            {"value": "\t", "expected": "=?base64?CQ==?="},
            {"value": "\r\n", "expected": "=?base64?DQo=?="},
            {"value": True, "expected": "true"}, {"value": -(2**53 - 1), "expected": "-9007199254740991"},
        ]:
            value, expected = vector["value"], vector["expected"]
            kind = {int: "integer", bool: "boolean"}.get(type(value), "string")
            name = value if type(value) is str and value else "list"
            with self.subTest(value=value):
                actual = call_headers(name, schema(q=field(kind)), {"q": value}, [Mirror(("q",), kind, "Region")])
                self.assertEqual(actual.pop("Mcp-Name"), expected if name != "list" else "list")
                self.assertEqual(actual, {} if value is None else {"Mcp-Param-Region": expected})

    def test_exact_nested_path_only(self):
        nested = schema(filters=schema(**{"a.b": field("boolean", "Active")}))
        approved = (Mirror(("filters", "a.b"), "boolean", "Active"),)
        for values in ({}, {"filters": None}, {"filters": {"a.b": None}},
                       {"filters": {"a": {"b": True}}}, {"filters.a.b": True}):
            self.assertEqual(call_headers("list", nested, values, approved), {"Mcp-Name": "list"})
        actual = call_headers("list", nested, {"a.b": True, "filters": {"a.b": False}}, approved)
        self.assertEqual(actual, {"Mcp-Name": "list", "Mcp-Param-Active": "false"})
        with self.assertRaisesRegex(HeaderError, "^INVALID_HEADER_VALUE$"):
            call_headers("list", nested, {"filters": [True]}, approved)

    def test_invalid_annotation_excludes_whole_tool(self):
        for invalid in (None, {}, field(), {**schema(), "x-mcp-header": "Root"},
                        schema(q=field("number")), schema(q=field(["string", "null"])),
                        schema(q=field(), other=field(suffix="rEgION")),
                        schema(q=field(), other={"type": "array", "items": field(suffix="Item")}),
                        schema(q={"type": "object", "allOf": [schema(q=field())]}),
                        schema(q={"if": {}, "then": field()}),
                        {**schema(q={"$ref": "#/$defs/q"}), "$defs": {"q": field()}},
                        schema(q={**field(), "$ref": "#/properties/x"}),
                        schema(q={"properties": {"s": field()}})):
            with self.subTest(invalid=invalid), self.assertRaisesRegex(HeaderError, "^INVALID_HEADER_SCHEMA$"):
                inspect_mirrors(invalid)
        self.assertEqual(review_mirrors(schema(q={"type": "string"})), ())

    def test_field_token_alphabet(self):
        suffix = "!#$%&'*+-.^_`|~Az09"
        self.assertEqual(inspect_mirrors(schema(q=field(suffix=suffix))), (Mirror(("q",), "string", suffix),))
        for value in ("", "\n", "Region\n", "Bad\rName", "名", "X:1", "A B", "A/", "A\x7f", True, None, {}, []):
            with self.subTest(value=value), self.assertRaisesRegex(HeaderError, "^INVALID_HEADER_SCHEMA$"):
                inspect_mirrors(schema(q=field(suffix=value)))

    def test_independent_approval_even_when_an_optional_argument_is_absent(self):
        limit, region = self.approval
        for approval in ((), None, {}, [limit], [limit, limit], [region, limit, limit],
                         [limit, {**region, "suffix": "region"}], [limit, {**region, "path": ["outer", "region"]}],
                         [limit, {**region, "type": "integer"}], [limit, {**region, "path": [[]]}],
                         [limit, {**region, "extra": True}], [limit, region["path"]]):
            with self.subTest(approval=approval), self.assertRaisesRegex(HeaderError, "^HEADER_REVIEW_REQUIRED$"):
                call_headers("list_orders", self.schema, {"limit": 1}, approval)

    def test_recheck_after_header_or_argument_mutation(self):
        headers = self.call["headers"]
        for changed in ({"Mcp-Name": "list_Orders"}, {"Mcp-Param-Region": "east"},
                        {"mcp-param-limit": "1"}, {"MCP-NAME": "list_orders"},
                        {"Mcp-Param-Other": ""}, {"Mcp-Param-Limit ": "1"}, {"Mcp-Param-Limit": 1}):
            with self.subTest(changed=changed), self.assertRaisesRegex(HeaderError, "^HEADER_MISMATCH$"):
                verify_call_headers({**headers, **changed}, *self.call_data)
        for omit in ("Mcp-Name", "Mcp-Param-Limit", "Mcp-Param-Region"):
            with self.assertRaisesRegex(HeaderError, "^HEADER_MISMATCH$"):
                verify_call_headers({k: v for k, v in headers.items() if k != omit}, *self.call_data)
        self.args["limit"] += 1
        with self.assertRaisesRegex(HeaderError, "^HEADER_MISMATCH$"):
            verify_call_headers(headers, *self.call_data)

    def test_credential_fields_and_diagnostics(self):
        for rejected in (schema(api_key=field()), schema(accessToken=schema(id=field())),
                         schema(q=field(suffix="Authorization")), schema(q=field(writeOnly=True)),
                         schema(q=field(format="password")), schema(q={**schema(id=field()), "x-private": True})):
            with self.assertRaisesRegex(HeaderError, "^INVALID_HEADER_SCHEMA$"):
                inspect_mirrors(rejected)
        for raw in ("Bearer confidential", "password=confidential", "confidential\ud800"):
            self.args["region"] = raw
            with self.assertRaises(HeaderError) as caught:
                call_headers(*self.call_data)
            self.assertEqual(caught.exception.code, "INVALID_HEADER_VALUE")
            self.assertNotIn("confidential", repr(caught.exception))
            self.assertIsNone(caught.exception.__context__)

    def test_no_type_coercion_or_unsafe_integer(self):
        for kind, values in (("integer", [True, 1.0, "1", 2**53, -(2**53)]),
                             ("boolean", [0, 1, "true"]), ("string", [{}, [], 0, False])):
            for value in values:
                with self.subTest(kind=kind, value=value), self.assertRaisesRegex(HeaderError, "^INVALID_HEADER_VALUE$"):
                    call_headers("list", schema(q=field(kind)), {"q": value}, (Mirror(("q",), kind, "Region"),))

    def test_bounded_scan_and_encoded_wire_budget(self):
        deep = schema(q=field())
        for _ in range(49):
            deep = schema(q=deep)
        many = schema(**{str(n): field(suffix=f"A{n}") for n in range(33)})
        for large in (many, deep, schema(q=field(suffix="a"*129)), {**schema(), "enum": [0]*8193}):
            with self.assertRaisesRegex(HeaderError, "^HEADER_BUDGET_EXCEEDED$"):
                inspect_mirrors(large)
        for name, region in (("list", "x"*4097), ("list", "界"*1024), ("x"*4096, "y"*4096)):
            with self.assertRaisesRegex(HeaderError, "^HEADER_BUDGET_EXCEEDED$"):
                call_headers(name, self.schema, {"limit": 1, "region": region}, self.approval)


if __name__ == "__main__":
    unittest.main()
