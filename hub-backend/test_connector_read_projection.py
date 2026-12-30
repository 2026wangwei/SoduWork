"""Isolated device login and managed plans with only the remote providers replaced."""
import hashlib
import json
import os
import time
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch

from test_managed_bindings import ResourceFixture, gateway, models, protocol, verify_claims
from test_mcp_read_http import CALL, DISCOVER, DISCOVERY, FRESH, LIST, Script, error
from app.services import device_auth, mcp_company_write, mcp_http, mcp_read_http
from app.services.connector_read_projection import Approval, ManagedPage

FIXTURES = Path(__file__).resolve().parents[1] / "docs/superpowers/plans/connector-platform"


class ProjectionFixture(ResourceFixture):
    async def asyncSetUp(self):
        self.enterContext(patch("socket.socket.connect", side_effect=AssertionError("Network forbidden")))
        await super().asyncSetUp()
        data = json.loads((FIXTURES / "ppm.policy.example.json").read_text())
        self.item, = data["bindings"]
        self.issuer = data["authorizationServers"]["company"]
        base = self.issuer["issuer"]
        metadata = {"issuer": base, "authorization_endpoint": base + "/authorize", "token_endpoint": base + "/token",
                    "userinfo_endpoint": base + "/userinfo", "code_challenge_methods_supported": ["S256"],
                    "response_types_supported": ["code"], "authorization_response_iss_parameter_supported": True}
        self.enterContext(patch.object(protocol, "_request", return_value=metadata))
        self.enterContext(patch.object(protocol, "get_json", return_value={"sub": "fixture-subject"}))
        # Pin the reviewed upstream no-argument schema, in addition to the declaration.
        schema = {"type": "object", "properties": {}}
        self.item["tools"][0]["schemaDigest"] = hashlib.sha256(
            json.dumps(schema, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
        self.declaration = json.loads((FIXTURES / "ppm.product-only.connector.json").read_text())
        self.publish()
        self.discovery.return_value = [{"name": "product_list", "inputSchema": schema,
                                        "annotations": {"readOnlyHint": True}}]
        status = await self.callback(await self.begin(), base)
        self.assertEqual(status["state"], "connected")
        item = {"name": "one", "id": "one", "templateKey": "managed:demo", "oauth": status["oauth"],
                "type": "http", "url": self.item["url"], "approvedTarget": self.item["url"],
                "approved": True, "enabled": True, "enabledTools": [t["name"] for t in self.item["tools"]]}
        reply = await self.req("POST", "/mcp-servers/upsert", "alice", json={"server": item})
        self.assertEqual(reply.status_code, 200, reply.text)
        view = (await self.req("GET", "/mcp-servers?conversation=true", "alice")).json()
        row, = [row for row in view["personal"] if row["id"] == "one"]
        self.row = row
        self.product = {"id": 71, "name": "Atlas", "status": "ACTIVE", "unresolvedBugCount": 2,
                        "members": ["FixtureMember"], "owners": ["FixtureOwner"]}


class Projection(ProjectionFixture):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        row = self.row
        body = {"pluginIds": [], "personalMcpServers": ["one"], "conversationId": "fixture-chat",
                "connectorSelection": {"kind": "personal", "name": "one", "id": "one",
                                       "mode": "read", "revision": row["readRevision"]}}
        reply = await self.req("POST", "/plugins/conversation-grant", "alice", json=body)
        self.assertEqual(reply.status_code, 200)
        self.ticket = reply.json()["mcpGrant"]["ticket"]
        self.claims = verify_claims(self.ticket, token_type="plugin-mcp")
        async with self.sessions() as session:
            device = await session.get(models.Client, "device-alice")
            plan = await gateway.authorized_servers(session, device, self.claims)
        # Same digest as the client author CLI for the single-tool example.
        self.approval = Approval("review-1", "0191348be3fa75a89e80093c6b2c88c1b14378a1116c2e5f810fe57e56a1b4ad",
            plan["one"]["policyRevision"], mcp_company_write.revision(["managed:demo", "fixture-subject"]),
            "alice", "device-alice", "fixture-chat", self.claims["jti"], "one", row["readRevision"],
            "product_list", frozenset(["name", "status"]), frozenset([71, 91]), int(time.time()) + 180)
        self.invoked.return_value = {"products": [self.product]}

    def page(self, ticket=None):
        return ManagedPage(self.sessions, ticket or self.ticket, self.declaration, lambda: self.approval)

    async def test_projection_precedes_truncation_and_keeps_keys_in_hub(self):
        lease = self.page()
        self.invoked.return_value = {"content": [{"type": "text", "text": "private"}],
                                     "structuredContent": {"products": [self.product]}}
        with patch.object(gateway, "_bounded_result", side_effect=AssertionError("No preview")):
            page = await lease.call()
        self.invoked.assert_called_once()
        endpoint, tool, args, _ = self.invoked.call_args.args
        self.assertEqual(set(endpoint["headers"]), {"Authorization", "X-MCP-Key"})
        self.assertEqual((tool, args), ("product_list", {}))
        row, = page["rows"]
        self.assertEqual(set(row), {"data", "ref"})
        self.assertEqual(row["data"], {"name": "Atlas", "status": "ACTIVE"})
        self.assertEqual(lease._keys[row["ref"]], 71)
        self.assertNotIn("private", json.dumps(page))
        with self.assertRaises(TypeError):
            vars(lease)
        async with self.sessions() as session:
            for reference in (row["ref"], page["resultRef"]):
                with self.assertRaises(device_auth.DeviceAuthError):
                    await device_auth.principal_from_mcp_ticket(session, reference)
        row["data"]["name"] = "mutated"
        self.assertEqual((await lease.result(page["resultRef"]))["rows"][0]["data"]["name"], "Atlas")
        with self.assertRaises(ValueError):
            await lease.result(row["ref"])
        with self.assertRaises(ValueError):
            await lease.call()
        self.invoked.assert_called_once()
        self.approval = None
        with self.assertRaises(ValueError):
            await lease.result(page["resultRef"])
        self.assertFalse(lease._keys)
        self.invoked.assert_called_once()

    async def test_old_grant_cannot_supply_an_approval_or_change_target(self):
        original = self.approval
        for patch_args in ({"owner": "bob"}, {"ticket_id": "other"}, {"device": "device-bob"},
                           {"policy_revision": "old"}, {"subject_digest": "other"}, {"conversation": "another"},
                           {"tool": "bug_claim"}, {"fields": frozenset(["id"])}, {"resources": frozenset()},
                           {"expires": 1}, {"instance_revision": "old"}):
            self.approval = replace(original, **patch_args)
            with self.assertRaises(ValueError):
                await self.page().call()
        self.approval = original
        with self.assertRaises(ValueError):
            await self.page("invalid").call()
        with self.assertRaises(ValueError):
            await self.call(self.claims, name="product_list", review={"id": 71})
        self.declaration["tools"][0]["output"]["expose"].append("members")
        with self.assertRaises(ValueError):
            await self.page().call()
        self.invoked.assert_not_called()

    async def test_late_row_mismatch_or_oversize_never_publishes_a_preview(self):
        for extra in ({"id": 71}, {"id": 72}, {"id": True}, {"id": "91"},
                      {"id": 91, "name": "Bearer synthetic-access"},
                      {"id": 91, "status": "<script>fixture</script>"},
                      {"id": 91, "members": ["FixtureMember"] * 40000}):
            lease = self.page()
            self.invoked.return_value = {"products": [self.product, {**self.product, **extra}]}
            code = "LIMIT_EXCEEDED" if "members" in extra else "RESULT_MISMATCH"
            with self.assertRaisesRegex(ValueError, f"^{code}$"):
                await lease.call()
            self.assertFalse(lease._pages)
            self.assertFalse(lease._keys)
        self.assertEqual(self.invoked.call_count, 7)

    async def test_no_dispatch_after_policy_or_catalog_drift(self):
        self.discovery.return_value[0]["inputSchema"]["properties"]["extra"] = {"type": "integer"}
        with self.assertRaises(ValueError):
            await self.page().call()
        self.invoked.assert_not_called()
        self.discovery.return_value[0]["inputSchema"]["properties"].clear()
        self.item["version"] += 1
        self.publish()
        with self.assertRaises(ValueError):
            await self.page().call()
        self.invoked.assert_not_called()

    async def test_revocation_after_dispatch_discards_rows_without_retry(self):
        lease = self.page()

        def withdraw(*args, **kwargs):
            self.approval = None
            return {"products": [self.product]}

        self.invoked.side_effect = withdraw
        with self.assertRaises(ValueError):
            await lease.call()
        self.invoked.assert_called_once()
        self.assertFalse(lease._pages)
        self.assertFalse(lease._keys)

    async def test_policy_and_device_are_rechecked_at_cache_read(self):
        first, second = self.page(), self.page()
        a, b = await first.call(), await second.call()
        self.item["version"] += 1
        self.publish()
        with self.assertRaises(ValueError):
            await first.result(a["resultRef"])
        self.item["version"] -= 1
        self.publish()
        async with self.sessions() as session:
            client = await session.get(models.Client, "device-alice")
            client.auth_version = (client.auth_version or 1) + 1
            await session.commit()
        with self.assertRaises(ValueError):
            await second.result(b["resultRef"])
        self.assertEqual(self.invoked.call_count, 2)

    def wire(self, *responses):
        self.enterContext(patch.dict(os.environ, SODUWORK_CONNECTOR_MCP="1"))
        self.approval = replace(self.approval, wire="auto")
        self.invoked.reset_mock()
        self.discovery.reset_mock()
        self.exchange.reset_mock()
        peer = Script(*responses)
        self.enterContext(patch.object(mcp_http, "_opener", return_value=peer))
        return peer

    async def test_legacy_ppm_one_negotiation_with_dual_credentials_and_projected_cache(self):
        peer = self.wire(error(400), {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}}}, {},
                         {"tools": self.discovery.return_value},
                         {"content": [{"type": "text", "text": json.dumps({"products": [self.product]})}]})
        page = self.page()
        result = await page.call()
        self.assertEqual(await page.result(result["resultRef"]), result)
        with patch.dict(os.environ, SODUWORK_CONNECTOR_MCP="0"):
            with self.assertRaisesRegex(ValueError, "SCOPE_DENIED"):
                await page.result(result["resultRef"])
        with self.assertRaisesRegex(ValueError, "REF_EXPIRED"):
            await page.result(result["resultRef"])
        self.assertEqual(result["rows"][0]["data"], {"name": "Atlas", "status": "ACTIVE"})
        self.assertEqual(peer.methods, [DISCOVER, "initialize", "notifications/initialized", LIST, CALL])
        for fields in peer.fields:
            self.assertEqual(fields["authorization"], "Bearer synthetic-access")
            self.assertEqual(fields["x-mcp-key"], "fixture-app-key")
        self.assertEqual(peer.messages[-1]["params"], {"name": "product_list", "arguments": {}})
        self.invoked.assert_not_called()
        self.discovery.assert_not_called()

    async def test_modern_401_refresh_keeps_version_and_rechecks_catalog(self):
        listing = {**FRESH, "tools": self.discovery.return_value}
        peer = self.wire(DISCOVERY, listing, error(401), DISCOVERY, listing,
                         {"resultType": "complete", "structuredContent": {"products": [self.product]}})
        self.exchange.return_value.update(access_token="renewed-access", refresh_token="renewed-refresh")
        result = await self.page().call()
        self.assertEqual(result["rows"][0]["data"]["name"], "Atlas")
        self.exchange.assert_awaited_once()
        self.assertEqual(peer.methods, [DISCOVER, LIST, CALL] * 2)
        self.assertEqual([f["authorization"] for f in peer.fields],
                         ["Bearer synthetic-access"] * 3 + ["Bearer renewed-access"] * 3)

    async def test_legacy_401_on_notification_preserves_negotiated_revision(self):
        hello = {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}}}
        peer = self.wire(error(400), hello, error(401), hello, {}, {"tools": self.discovery.return_value},
                         {"structuredContent": {"products": [self.product]}})
        self.exchange.return_value.update(access_token="renewed-access", refresh_token="renewed-refresh")
        result = await self.page().call()
        self.assertEqual(result["rows"][0]["data"]["name"], "Atlas")
        self.exchange.assert_awaited_once()
        self.assertEqual(peer.methods, [DISCOVER, "initialize", "notifications/initialized",
                                        "initialize", "notifications/initialized", LIST, CALL])
        self.assertEqual(peer.fields[-1]["mcp-protocol-version"], "2025-06-18")

    async def test_refresh_cannot_downgrade_a_modern_server(self):
        peer = self.wire(DISCOVERY, {**FRESH, "tools": self.discovery.return_value}, error(401), error(400))
        self.exchange.return_value.update(access_token="renewed-access", refresh_token="renewed-refresh")
        with self.assertRaisesRegex(mcp_read_http.ReadError, "VERSION_UNSUPPORTED"):
            await self.page().call()
        self.exchange.assert_awaited_once()
        self.assertEqual(peer.methods, [DISCOVER, LIST, CALL, DISCOVER])

    async def test_403_no_refresh_and_no_retry_on_401_during_mismatch_relist(self):
        for fault in ([error(403)], [error(400, -32020), error(401)]):
            peer = self.wire(DISCOVERY, {**FRESH, "tools": self.discovery.return_value}, *fault)
            with self.assertRaises(ValueError):
                await self.page().call()
            self.assertEqual(peer.methods.count(CALL), 1)
            self.exchange.assert_not_awaited()
            self.invoked.assert_not_called()

    async def test_withdraw_approval_during_discovery_no_business_request(self):
        def withdraw():
            self.approval = None
            return {**FRESH, "tools": self.discovery.return_value}

        peer = self.wire(DISCOVERY, withdraw)
        with self.assertRaisesRegex(mcp_read_http.ReadError, "SCOPE_DENIED"):
            await self.page().call()
        self.assertEqual(peer.methods, [DISCOVER, LIST])

    async def test_disabled_read_does_not_use_the_old_gateway(self):
        peer = self.wire()
        with patch.dict(os.environ, SODUWORK_CONNECTOR_MCP="0"):
            with self.assertRaisesRegex(mcp_read_http.ReadError, "DISABLED"):
                await self.page().call()
        self.assertFalse(peer.methods)
        self.invoked.assert_not_called()
        self.discovery.assert_not_called()
