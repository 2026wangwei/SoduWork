"""Offline wire and fault matrix for the Hub's reviewed read driver."""
import asyncio
import http.client
import io
import json
import os
import threading
import unittest
import urllib.error
from dataclasses import replace
from pathlib import Path
from unittest.mock import AsyncMock, patch

from app.services import mcp_http, mcp_param_headers as headers, mcp_read_http as driver, mcp_read_schema as schema

EXAMPLE = Path(__file__).resolve().parents[1] / "docs/superpowers/plans/connector-platform/mcp-http.examples.json"
DISCOVER, LIST, CALL = "server/discover", "tools/list", "tools/call"
FRESH = {"resultType": "complete", "ttlMs": 0, "cacheScope": "private"}
DISCOVERY = {**FRESH, "supportedVersions": [driver.VERSION], "capabilities": {"tools": {}}}


def error(status, code=None, **extra):
    raw = b"" if code is None else schema.encoded(
        {"jsonrpc": "2.0", "error": {"code": code, "message": "unsafe", "data": extra}})
    return urllib.error.HTTPError("https://example.invalid", status, "unsafe", {}, io.BytesIO(raw))


def truncated(status, body):
    class Socket:
        def makefile(self, mode):
            head = f"HTTP/1.1 {status} Reply\r\nContent-Length: {len(body) + 31}\r\nContent-Type: application/json\r\n\r\n"
            return io.BytesIO(head.encode() + body)

    reply = http.client.HTTPResponse(Socket())
    reply.begin()
    if status == 400:
        return urllib.error.HTTPError("https://example.invalid", 400, "unsafe", reply.headers, reply)
    return reply


def response(raw, status=200):
    stream = io.BytesIO(raw)
    stream.status = status
    stream.headers = {"Content-Type": "application/json"}
    return stream


class Script:
    def __init__(self, *responses):
        self.responses = list(responses)
        self.messages = []
        self.fields = []

    @property
    def methods(self):
        return [m["method"] for m in self.messages]

    def open(self, req, timeout):
        message = json.loads(req.data)
        self.messages.append(message)
        self.fields.append({k.lower(): v for k, v in req.header_items()})
        result = self.responses.pop(0)
        if callable(result):
            result = result()
        if isinstance(result, Exception):
            raise result
        if isinstance(result, dict):
            return response(schema.encoded({"jsonrpc": "2.0", "id": message.get("id"), "result": result}))
        return result


class Wire(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, SODUWORK_CONNECTOR_MCP="1"))
        self.enterContext(patch("socket.socket.connect", side_effect=AssertionError("offline only")))
        fixture = json.loads(EXAMPLE.read_text(encoding="utf-8"))
        self.discover, self.catalog, self.result = [e["response"]["result"] for e in fixture["exchanges"]]
        self.tool, = self.catalog["tools"]
        self.arguments = fixture["exchanges"][2]["request"]["params"]["arguments"]
        approved = tuple(headers.Mirror(tuple(m["path"]), m["type"], m["suffix"]) for m in fixture["reviewedMirrors"])
        self.review = driver.Review("https://orders.example.invalid/api", self.tool["name"],
                                    schema.digest(self.tool["inputSchema"]), schema.digest(self.tool["outputSchema"]),
                                    approved)
        self.credentials = {"Authorization": "Bearer synthetic-credential"}
        self.recheck = AsyncMock()
        self.opener = self.enterContext(patch.object(mcp_http, "_opener"))

    def script(self, *responses):
        self.server = self.opener.return_value = Script(*responses)
        return self.server

    async def read(self, **kwargs):
        return await driver.read(self.review, self.credentials, self.arguments, pinned_ips=("192.0.2.1",),
                                 recheck=self.recheck, timeout=kwargs.get("timeout", 10))

    async def rejects(self, code, sent=False):
        with self.assertRaises(driver.ReadError) as cm:
            await self.read()
        self.assertEqual((str(cm.exception), cm.exception.dispatched), (code, sent))
        self.assertEqual(self.server.methods.count(CALL), int(sent))

    def linked(self, prop, kind="numberOrString"):
        def tool(name, properties):
            return {"name": name, "annotations": {"readOnlyHint": True},
                    "inputSchema": {"type": "object", "properties": properties,
                                    "required": list(properties), "additionalProperties": False}}

        self.parent = tool("catalog", {})
        self.child = tool("detail", {"key": prop})
        self.catalog = {**FRESH, "tools": [self.parent, self.child]}
        root = driver.Review(self.review.url, "catalog", schema.digest(self.parent["inputSchema"]), parameters={})
        child = driver.Review(self.review.url, "detail", schema.digest(self.child["inputSchema"]),
                              parameters={"key": kind}, required=("key",))
        self.review = replace(child, related=(root,))
        self.probe = replace(root, related=(child,))

    async def test_multi_tool_probe_checks_all_pages_without_invoking_any_tool(self):
        self.linked({"anyOf": [{"type": "string"}, {"type": "number"}]})
        self.script(DISCOVERY, {**FRESH, "tools": [self.parent], "nextCursor": "next"},
                    {**FRESH, "tools": [self.child]})
        await driver.probe(self.probe, self.credentials, pinned_ips=("192.0.2.1",), timeout=10)
        self.assertEqual(self.server.methods, [DISCOVER, LIST, LIST])
        self.recheck.assert_not_awaited()
        for tools in ([self.parent], [self.child], [self.parent, {**self.child, "annotations": {}}],
                      [self.parent, {**self.child, "inputSchema": {"type": "object"}}]):
            self.script(DISCOVERY, {**FRESH, "tools": tools})
            with self.assertRaisesRegex(driver.ReadError, "REVIEW_REQUIRED"):
                await driver.probe(self.probe, self.credentials, pinned_ips=("192.0.2.1",), timeout=10)
            self.assertEqual(self.server.methods, [DISCOVER, LIST])

    async def test_union_branches_preserve_bounds_enums_and_numeric_identity(self):
        self.linked({"anyOf": [{"type": "string", "minLength": 2, "maxLength": 4, "enum": ["A", "71", "large"]},
                               {"type": "number", "minimum": 0.1, "maximum": 71, "enum": [0, 0.5, 71, 72]}]})
        for value in (71, "71", 0.5):
            self.arguments = {"key": value}
            self.script(DISCOVERY, self.catalog, self.result)
            await self.read()
            self.assertEqual(self.server.methods, [DISCOVER, LIST, CALL])
            params = self.server.messages[-1]["params"]
            self.assertEqual(params["name"], "detail")
            self.assertEqual(params["arguments"], self.arguments)
            self.assertIs(type(params["arguments"]["key"]), type(value))
        for value in (0, 0.2, 72, -1, "A", "AB", "large", None, True, [], {"key": 71}):
            self.arguments = {"key": value}
            self.script(DISCOVERY, self.catalog)
            await self.rejects("INVALID_ARGUMENTS")

    async def test_final_body_rejects_numeric_type_changes_on_both_transports(self):
        self.linked({"type": "number"}, "number")
        self.arguments = {"key": 1}
        request = urllib.request.Request

        def altered(*args, **kwargs):
            req = request(*args, **kwargs)
            body = json.loads(req.data)
            if body["method"] == CALL:
                body["params"]["arguments"]["key"] = True
                req.data = schema.encoded(body)
            return req

        with patch.object(urllib.request, "Request", altered):
            self.script(DISCOVERY, self.catalog)
            await self.rejects("HEADER_MISMATCH")
            self.script(error(400), {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}}}, {}, self.catalog)
            await self.rejects("INVALID_ARGUMENTS")

    async def test_number_and_anyof_require_review_and_no_coercion(self):
        self.linked({"type": "number"}, kind="number")
        self.arguments = {"key": 71}
        self.script(DISCOVERY, self.catalog, self.result)
        await self.read()
        self.assertEqual(self.server.messages[-1]["params"]["arguments"], self.arguments)
        for value in ("71", True, -0.0, None, 1e20, 2**53, -(2**53), float("inf"), float("nan")):
            self.arguments = {"key": value}
            self.script(DISCOVERY, self.catalog)
            await self.rejects("INVALID_ARGUMENTS")
        for prop in ({"type": "number"}, {"anyOf": [{"type": "number"}, {"type": "string"}]}):
            self.linked(prop)
            self.review = replace(self.review, parameters=None)
            self.arguments = {"key": 71}
            self.script(DISCOVERY, self.catalog)
            await self.rejects("UNSUPPORTED_SCHEMA")

    async def test_reject_unproven_union_or_unreviewed_constraints_even_with_matching_digest(self):
        number, string = {"type": "number"}, {"type": "string"}
        for prop in (number, string, {"anyOf": [number, number]}, {"anyOf": [number, string, {"type": "null"}]},
                     {"anyOf": [string, {"type": "integer"}]}, {"anyOf": [string, {"anyOf": [number, string]}]},
                     {"anyOf": [number, string], "enum": [1]}, {"oneOf": [number, string]},
                     {"anyOf": [number, {**string, "pattern": "."}]},
                     {"anyOf": [{**number, "minimum": True}, string]},
                     {"anyOf": [{**number, "enum": [1, 1.0]}, string]},
                     {"anyOf": [{**number, "minimum": 2, "maximum": 1}, string]}):
            self.linked(prop)
            self.arguments = {"key": 71}
            self.script(DISCOVERY, self.catalog)
            await self.rejects("UNSUPPORTED_SCHEMA")

    async def test_related_dispatch_requires_full_reviewed_catalog_and_exact_properties(self):
        for override in ({"required": []}, {"required": ["key", "key"]},
                         {"properties": {"key": {"type": "number"}, "extra": {"type": "string"}}},
                         {"properties": {"key": {"type": "integer"}}}):
            self.linked({"type": "number"}, "number")
            self.child["inputSchema"].update(override)
            self.review = replace(self.review, input_digest=schema.digest(self.child["inputSchema"]))
            self.arguments = {"key": 71}
            self.script(DISCOVERY, self.catalog)
            await self.rejects("UNSUPPORTED_SCHEMA")
        self.linked({"type": "number"}, "number")
        self.parent["annotations"]["destructiveHint"] = True
        self.script(DISCOVERY, self.catalog)
        await self.rejects("REVIEW_REQUIRED")
        self.recheck.assert_not_awaited()

    async def test_lossy_wire_numbers_are_rejected_before_digest_or_projection(self):
        for token in (b"1e400", b"1e-400", b"9007199254740990.1", b"0.1234567890123456789", b"-0", b"9007199254740992"):
            with self.assertRaises(ValueError):
                schema.decode(token)
        self.assertEqual(schema.decode(b"1.25e-1"), 0.125)

    async def test_two_pages_skip_invalid_sibling_and_require_a_fresh_discovery_per_read(self):
        invalid = {"name": "other", "inputSchema": {"x-mcp-header": "hidden"}}
        for _ in range(2):
            server = self.script({**self.discover, "ttlMs": 5000, "cacheScope": "public"},
                                 {**FRESH, "tools": [invalid], "nextCursor": "second"}, self.catalog, self.result)
            self.assertEqual(await self.read(), {"structuredContent": self.result["structuredContent"]})
            self.assertEqual(server.methods, [DISCOVER, LIST, LIST, CALL])
            self.assertEqual(server.messages[2]["params"]["cursor"], "second")
            for fields, message in zip(server.fields, server.messages, strict=True):
                self.assertNotIn("mcp-session-id", fields)
                self.assertEqual(fields["mcp-method"], message["method"])
                meta = message["params"]["_meta"]
                self.assertEqual(meta["io.modelcontextprotocol/protocolVersion"], fields["mcp-protocol-version"])
                self.assertEqual(meta["io.modelcontextprotocol/clientCapabilities"], {})
            self.assertEqual(server.fields[-1]["mcp-param-region"], "=?base64?5Y2O5Lic?=")
        self.assertEqual(self.recheck.await_count, 2)

    async def test_only_unrecognized_bad_request_can_fall_back_once(self):
        for probe in (error(400), error(400, -32601)):
            server = self.script(probe, {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}}}, {}, {"tools": [self.tool]},
                                 {"structuredContent": self.result["structuredContent"]})
            await self.read()
            self.assertEqual(server.methods, [DISCOVER, "initialize", "notifications/initialized", LIST, CALL])
            self.assertEqual(server.fields[-1]["mcp-protocol-version"], "2025-06-18")
            self.assertFalse(any(k.startswith("mcp-param") for k in server.fields[-1]))
            self.assertNotIn("_meta", server.messages[-1]["params"])
        self.review = replace(self.review, modern_only=True)
        self.script(error(400))
        await self.rejects("VERSION_UNSUPPORTED")

    async def test_legacy_handshake_must_negotiate_a_known_revision(self):
        self.script(error(400), {"protocolVersion": "2024-11-05"})
        await self.rejects("VERSION_UNSUPPORTED")
        self.assertEqual(self.server.methods, [DISCOVER, "initialize"])
        self.script(error(400), {"protocolVersion": "2025-06-18", "capabilities": {}})
        await self.rejects("CAPABILITY_REQUIRED")
        self.assertEqual(self.server.methods, [DISCOVER, "initialize"])

    async def test_no_downgrade_after_modern_error_no_version_intersection_or_missing_capability(self):
        for probe, code in [(error(400, -32020), "HEADER_MISMATCH"), (error(400, -32021), "CAPABILITY_REQUIRED"),
                            (error(400, -32022, supported=["2025-06-18"]), "VERSION_UNSUPPORTED"),
                            (error(400, -32022, supported=[driver.VERSION]), "VERSION_UNSUPPORTED"),
                            ({**DISCOVERY, "supportedVersions": ["2025-11-25"]}, "VERSION_UNSUPPORTED"),
                            ({**DISCOVERY, "capabilities": {}}, "CAPABILITY_REQUIRED"),
                            (error(404), "TRANSPORT_ERROR"), (error(405), "TRANSPORT_ERROR"),
                            (TimeoutError(), "TRANSPORT_ERROR")]:
            self.script(probe)
            await self.rejects(code)
            self.assertEqual(self.server.methods, [DISCOVER])

    async def test_bad_catalogs_and_unsupported_schema_do_not_turn_into_empty_inputs(self):
        for listing in ({"tools": [self.tool], "resultType": "complete"},
                        {**self.catalog, "cacheScope": "other"}, {**self.catalog, "ttlMs": False},
                        {**self.catalog, "resultType": None}):
            self.script(DISCOVERY, listing)
            await self.rejects("INVALID_RESULT")
        for second in ([self.tool], []):
            self.script(DISCOVERY, {**self.catalog, "nextCursor": "loop"},
                        {**FRESH, "tools": second, "nextCursor": "loop"})
            await self.rejects("INVALID_CATALOG")
        self.tool["inputSchema"]["$ref"] = "https://example.invalid"
        self.review = replace(self.review, input_digest=schema.digest(self.tool["inputSchema"]))
        self.script(DISCOVERY, self.catalog)
        await self.rejects("INVALID_HEADER_SCHEMA")
        del self.tool["inputSchema"]["$ref"]
        self.tool["inputSchema"]["unknownKeyword"] = True
        self.review = replace(self.review, input_digest=schema.digest(self.tool["inputSchema"]))
        self.script(DISCOVERY, self.catalog)
        await self.rejects("UNSUPPORTED_SCHEMA")

    async def test_review_change_foreign_headers_or_deactivated_driver_cannot_dispatch(self):
        original = self.review
        for override, code in [({"input_digest": "old"}, "REVIEW_REQUIRED"),
                               ({"output_digest": ""}, "REVIEW_REQUIRED"), ({"mirrors": ()}, "HEADER_REVIEW_REQUIRED")]:
            self.review = replace(original, **override)
            self.script(DISCOVERY, self.catalog)
            await self.rejects(code)
        self.review = original
        for key in ("mcP-MethoD", "Mcp-Name", "Mcp-Param-Region", "Host", "Content-Length"):
            with patch.dict(self.credentials, {key: "injected"}):
                self.script()
                await self.rejects("INVALID_BINDING")
        with patch.dict(os.environ, SODUWORK_CONNECTOR_MCP="0"):
            self.script()
            await self.rejects("DISABLED")
            self.assertFalse(self.server.methods)

    async def test_final_headers_are_compared_to_the_wire_body(self):
        request = urllib.request.Request

        def altered(*args, **kwargs):
            req = request(*args, **kwargs)
            if json.loads(req.data)["method"] == CALL:
                req.add_header("Mcp-Param-Region", "other")
            return req

        self.script(DISCOVERY, self.catalog)
        with patch.object(urllib.request, "Request", altered):
            await self.rejects("HEADER_MISMATCH")
        self.assertEqual(self.server.methods, [DISCOVER, LIST])

    async def test_invalid_args_and_actual_secret_cannot_be_mirrored(self):
        for args in ({"limit": False}, {"limit": 11}, {"limit": 2, "other": 1}, {}):
            self.arguments = args
            self.script(DISCOVERY, self.catalog)
            await self.rejects("INVALID_ARGUMENTS")
        self.arguments = {"limit": 1, "region": "synthetic-credential"}
        self.script()
        await self.rejects("PRIVATE_ARGUMENT")

    async def test_header_error_allows_one_relist_but_no_repeat_even_if_relist_refuses_credentials(self):
        for listing, code in [(self.catalog, "HEADER_MISMATCH"), (error(401), "HEADER_MISMATCH"),
                              ({**FRESH, "tools": []}, "REVIEW_REQUIRED")]:
            server = self.script(DISCOVERY, self.catalog, error(400, -32020), listing)
            await self.rejects(code, True)
            self.assertEqual(server.methods, [DISCOVER, LIST, CALL, LIST])

    async def test_no_success_for_text_input_or_malformed_structured_content(self):
        for result, code in [({"content": []}, "INVALID_RESULT"), ({"resultType": "other"}, "INVALID_RESULT"),
                             ({"resultType": "input_required"}, "INPUT_REQUIRED"),
                             ({**self.result, "isError": True}, "TOOL_ERROR"),
                             ({"resultType": "complete", "content": []}, "RESULT_MISMATCH"),
                             ({**self.result, "structuredContent": {"orders": [{"id": True}]}}, "RESULT_MISMATCH"),
                             ({**self.result, "structuredContent": {"orders": [], "extra": 1}}, "RESULT_MISMATCH")]:
            self.script(DISCOVERY, self.catalog, result)
            await self.rejects(code, True)

    async def test_incomplete_http_framing_neither_selects_legacy_nor_publishes_valid_json_prefix(self):
        self.script(truncated(400, b""))
        await self.rejects("TRANSPORT_ERROR")
        self.assertEqual(self.server.methods, [DISCOVER])
        prefix = schema.encoded({"jsonrpc": "2.0", "id": 3, "result": self.result})
        self.script(DISCOVERY, self.catalog, truncated(200, prefix))
        await self.rejects("RESULT_UNKNOWN", True)

    async def test_unsupported_output_root_rejected_before_dispatch(self):
        self.tool["outputSchema"] = {"type": "array", "items": {"type": "string"}}
        self.review = replace(self.review, output_digest=schema.digest(self.tool["outputSchema"]))
        self.script(DISCOVERY, self.catalog)
        await self.rejects("UNSUPPORTED_SCHEMA")

    async def test_lost_or_unmatched_reply_reports_uncertainty_without_replay(self):
        for result in (response(b"", 202), ConnectionResetError(), response(b"{"),
                       response(b'{"jsonrpc":"2.0","id":3,"id":3,"result":{}}'),
                       response(b'{"jsonrpc":"2.0","id":1,"result":{}}')):
            self.script(DISCOVERY, self.catalog, result)
            await self.rejects("RESULT_UNKNOWN", True)
        self.script(DISCOVERY, self.catalog, response(b" " * 1_048_577))
        await self.rejects("LIMIT_EXCEEDED", True)

    async def test_final_guard_runs_on_transport_thread_after_recheck_on_both_protocols(self):
        owner = threading.get_ident()
        for legacy in (False, True):
            events = []

            async def recheck():
                events.append(("async", threading.get_ident() == owner))

            def guard():
                events.append(("guard", threading.get_ident() != owner))
                if legacy:
                    raise ValueError("must stay private")
                return False

            if legacy:
                self.script(error(400), {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}}}, {}, self.catalog)
            else:
                self.script(DISCOVERY, self.catalog)
            with self.assertRaises(driver.ReadError) as cm:
                await driver.read(self.review, self.credentials, self.arguments, pinned_ips=("192.0.2.1",),
                                  timeout=10, recheck=recheck, dispatch_guard=guard)
            self.assertEqual(events, [("async", True), ("guard", True)])
            self.assertEqual((str(cm.exception), cm.exception.dispatched), ("SCOPE_DENIED", False))
            self.assertNotIn(CALL, self.server.methods)

    async def test_revocation_after_listing_prevents_dispatch(self):
        self.recheck.side_effect = ValueError("unsafe")
        self.script(DISCOVERY, self.catalog)
        await self.rejects("SCOPE_DENIED")
        self.assertEqual(self.server.methods, [DISCOVER, LIST])

    async def test_cancel_while_listing_cannot_dispatch_from_background_thread(self):
        entered, finish = threading.Event(), threading.Event()

        def delayed():
            entered.set()
            finish.wait(3)
            return self.catalog

        self.script(DISCOVERY, delayed)
        task = asyncio.create_task(self.read())
        self.assertTrue(await asyncio.to_thread(entered.wait, 2))
        task.cancel()
        finish.set()
        with self.assertRaises(asyncio.CancelledError):
            await task
        self.assertEqual(self.server.methods, [DISCOVER, LIST])
        self.recheck.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()
