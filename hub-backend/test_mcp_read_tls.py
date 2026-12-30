"""Exercise the reviewed HTTP driver over pinned loopback TLS, with no external DNS."""
import json
import os
import socket
import ssl
import tempfile
import threading
import unittest
from copy import deepcopy
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest.mock import patch

from app.services import mcp_read_http as driver
from app.services.mcp_param_headers import Mirror
from app.services.mcp_read_schema import digest
from test_managed_agent_tls import make_certificates

FIXTURE = Path(__file__).resolve().parents[1] / "docs/superpowers/plans/connector-platform/mcp-http.examples.json"
HOST = "provider.example.invalid"
LOOPBACK = "127.0.0.1"
CREDS = {"Authorization": "Bearer fixture-user-access", "X-MCP-Key": "fixture-organization-key"}
PRODUCT = {"name": "product_list", "inputSchema": {"type": "object", "properties": {}}}
PRODUCTS = {"products": [{"id": 71, "name": "Atlas"}]}


class Peer(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, status, message=None, *, stream=False, **headers):
        body = b"" if message is None else json.dumps(message, ensure_ascii=False).encode()
        if stream:
            body = b": heartbeat\r\n\r\ndata: " + body + b"\r\n\r\n"
        self.send_response(status)
        self.send_header("Content-Type", "text/event-stream" if stream else "application/json")
        self.send_header("Content-Length", str(len(body)))
        for name, value in headers.items():
            self.send_header(name, value)
        self.end_headers()
        if body:
            self.wfile.write(body)

    def do_GET(self):
        self.server.seen.append(("GET", self.path, self.headers, {}))
        self.reply(404)

    def do_DELETE(self):
        self.server.seen.append(("DELETE", self.path, self.headers, {}))
        self.reply(204)

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        method = request["method"]
        self.server.seen.append((method, self.path, self.headers, request))
        if self.path != "/api/mcp":
            return self.reply(404)
        if self.server.redirect == method:
            return self.reply(302, Location="/unapproved")
        if self.server.legacy:
            if method == "server/discover":
                return self.reply(400)
            if method == "notifications/initialized":
                return self.reply(202)
            init = {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}},
                    "serverInfo": {"name": "fixture-ppm", "version": "1"}}
            result = {"initialize": init, "tools/list": {"tools": [PRODUCT]},
                      "tools/call": {"structuredContent": PRODUCTS}}[method]
            session = {"MCP-Session-Id": "fixture-lease"} if method == "initialize" else {}
            return self.reply(200, {"jsonrpc": "2.0", "id": request["id"], "result": result}, **session)
        if self.server.mismatch and method == "tools/call":
            return self.reply(400, {"jsonrpc": "2.0", "id": request["id"],
                                    "error": {"code": -32020, "message": "untrusted upstream detail"}})
        for item in self.server.examples["exchanges"]:
            if item["request"]["method"] == method:
                return self.reply(200, {**item["response"], "id": request["id"]}, stream=method == "tools/call")
        self.reply(405)


class PinnedTLS(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        ca, leaf, key = make_certificates(root, hostname=HOST)
        self.enterContext(patch.dict(os.environ, {"SSL_CERT_FILE": str(ca), "SODUWORK_CONNECTOR_MCP": "1"}))
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(leaf, key)
        key.unlink()
        self.sni = []
        tls.set_servername_callback(lambda sock, host, ctx: self.sni.append(host))
        self.peer = peer = HTTPServer((LOOPBACK, 0), Peer)
        self.addCleanup(peer.server_close)
        peer.socket = tls.wrap_socket(peer.socket, server_side=True)
        peer.examples = json.loads(FIXTURE.read_text(encoding="utf-8"))
        peer.seen = []
        peer.legacy = peer.mismatch = False
        peer.redirect = None
        thread = threading.Thread(target=peer.serve_forever, args=(0.01,), daemon=True)
        thread.start()
        self.addCleanup(thread.join, 2)
        self.addCleanup(peer.shutdown)
        self.enterContext(patch.object(socket, "getaddrinfo", side_effect=AssertionError("No DNS after pinning")))
        self.rechecks = []

    def methods(self):
        return [method for method, *_ in self.peer.seen]

    async def read(self, host=HOST):
        async def recheck():
            self.rechecks.append(self.methods())

        url = f"https://{host}:{self.peer.server_port}/api/mcp"
        if self.peer.legacy:
            review = driver.Review(url, PRODUCT["name"], digest(PRODUCT["inputSchema"]))
            arguments = {}
        else:
            _, catalog, call = self.peer.examples["exchanges"]
            tool, = catalog["response"]["result"]["tools"]
            mirrors = tuple(Mirror(tuple(m["path"]), m["type"], m["suffix"])
                            for m in self.peer.examples["reviewedMirrors"])
            review = driver.Review(url, tool["name"], digest(tool["inputSchema"]), digest(tool["outputSchema"]), mirrors)
            arguments = call["request"]["params"]["arguments"]
        return await driver.read(review, CREDS, arguments, pinned_ips=(LOOPBACK,), timeout=5, recheck=recheck)

    def assert_target(self):
        self.assertEqual(self.sni, [HOST] * len(self.peer.seen))
        for _, path, headers, _ in self.peer.seen:
            self.assertEqual(path, "/api/mcp")
            self.assertEqual(headers.get_all("Host"), [f"{HOST}:{self.peer.server_port}"])
            for name, value in CREDS.items():
                self.assertEqual(headers.get_all(name), [value])

    async def test_modern_json_and_sse_with_exact_argument_mirrors(self):
        exchanges = self.peer.examples["exchanges"]
        result = await self.read()
        self.assertEqual(result, {"structuredContent": exchanges[2]["response"]["result"]["structuredContent"]})
        self.assertEqual(self.methods(), ["server/discover", "tools/list", "tools/call"])
        self.assertEqual(self.rechecks, [self.methods()[:-1]])
        self.assert_target()
        for (_, _, headers, body), item in zip(self.peer.seen, exchanges, strict=True):
            for name, value in item["headers"].items():
                self.assertEqual(headers.get_all(name), [value])
            self.assertEqual({k.lower() for k in headers if k.lower().startswith("mcp-")},
                             {k.lower() for k in item["headers"] if k.lower().startswith("mcp-")})
            expected = deepcopy(item["request"])
            expected["params"]["_meta"]["io.modelcontextprotocol/clientInfo"] = {
                "name": "soduwork-hub", "version": "1"}
            self.assertEqual(body, expected)

    async def test_ppm_empty_400_one_legacy_handshake_and_authenticated_delete(self):
        self.peer.legacy = True
        self.assertEqual(await self.read(), {"structuredContent": PRODUCTS})
        self.assertEqual(self.methods(), ["server/discover", "initialize", "notifications/initialized",
                                          "tools/list", "tools/call", "DELETE"])
        self.assertEqual(self.rechecks, [self.methods()[:-2]])
        self.assert_target()
        self.assertEqual(self.peer.seen[0][2].get_all("MCP-Protocol-Version"), [self.peer.examples["protocolVersion"]])
        self.assertEqual(self.peer.seen[1][3]["params"]["protocolVersion"], "2025-11-25")
        self.assertEqual(self.peer.seen[4][3]["params"], {"name": "product_list", "arguments": {}})
        for method, _, headers, body in self.peer.seen[1:]:
            self.assertNotIn("_meta", body.get("params", {}))
            self.assertFalse(any(k.lower().startswith(("mcp-method", "mcp-name", "mcp-param-")) for k in headers))
            if method == "initialize":
                self.assertNotIn("MCP-Session-Id", headers)
                self.assertNotIn("MCP-Protocol-Version", headers)
            else:
                self.assertEqual(headers.get_all("MCP-Protocol-Version"), ["2025-06-18"])
                self.assertEqual(headers.get_all("MCP-Session-Id"), ["fixture-lease"])

    async def test_header_error_rechecks_catalog_once_and_never_replays_read(self):
        self.peer.mismatch = True
        with self.assertRaises(driver.ReadError) as caught:
            await self.read()
        self.assertEqual(str(caught.exception), "HEADER_MISMATCH")
        self.assertTrue(caught.exception.dispatched)
        self.assertEqual(self.methods(), ["server/discover", "tools/list", "tools/call", "tools/list"])
        self.assert_target()

    async def test_discovery_redirect_cannot_change_path_or_downgrade(self):
        self.peer.redirect = "server/discover"
        with self.assertRaises(driver.ReadError) as caught:
            await self.read()
        self.assertFalse(caught.exception.dispatched)
        self.assertEqual(self.methods(), ["server/discover"])
        self.assert_target()

    async def test_call_redirect_is_not_followed_or_replayed(self):
        self.peer.redirect = "tools/call"
        with self.assertRaises(driver.ReadError) as caught:
            await self.read()
        self.assertTrue(caught.exception.dispatched)
        self.assertEqual(self.methods(), ["server/discover", "tools/list", "tools/call"])
        self.assert_target()

    async def test_pin_does_not_replace_certificate_hostname_verification(self):
        with self.assertRaises(driver.ReadError) as caught:
            await self.read("other.example.invalid")
        self.assertFalse(caught.exception.dispatched)
        self.assertEqual(self.sni, ["other.example.invalid"])
        self.assertEqual(self.peer.seen, [])


if __name__ == "__main__":
    unittest.main()
