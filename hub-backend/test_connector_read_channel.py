"""Device-authenticated ASGI reads from a synthetic OIDC and MCP tenant.

With --peer or --peer-graph a trusted Node test can drive the same isolated ASGI transport via
JSON lines. No HTTP credentials, browser sessions or database handles leave it.
"""
import asyncio
import json
import os
import secrets
import sys
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from sqlalchemy.exc import SQLAlchemyError

if __name__ == "__main__" and sys.argv[1:] in (["--peer"], ["--peer-graph"]):
    os.environ.update(DATABASE_URL="sqlite+aiosqlite:///:memory:", AUTH_SECRET=secrets.token_hex(32))

from test_connector_read_projection import FIXTURES, ProjectionFixture
from test_mcp_read_http import CALL, DISCOVER, DISCOVERY, FRESH, LIST, Script, error
from app import deps, models
from app.api import connector_reads
from app.services import (connector_read_graph, connector_read_policy, connector_read_projection, connector_reviews,
                          device_auth, managed_bindings, managed_grants, managed_oauth, mcp_company_write,
                          mcp_http, mcp_read_http, mcp_read_schema)

BASE = "/connector-reads/"
INSTALL = "e2786f32-f83e-4e51-92e5-40a57d65896b"
TURN = {"sessionId": "chat-1", "turnId": "turn-1"}


class ChannelFixture(ProjectionFixture):
    def publish(self):
        if not hasattr(self, "declaration"):
            return super().publish()
        self.review = {
            "provider": "managed:demo", "slot": "ppm", "reviewer": "test-review",
            "expiresAt": int(time.time() + 3600) * 1000, "stableSubject": True,
            "definition": mcp_read_schema.digest(["definition-alpha1", self.declaration]),
            "declaration": self.declaration, "fields": ["name", "status"], "wire": "auto",
            "subjects": [{"owner": "alice", "account": "fixture-subject", "resources": [71, 91]}],
        }
        self.publish_review()

    def publish_review(self, *existing):
        self.policy = {"schemaVersion": 2, "authorizationServers": {"company": self.issuer},
                       "bindings": [*existing, self.item]}
        self.item["readMapping"] = connector_read_policy.seal(
            managed_bindings.Deployment.model_validate(self.policy), self.review)
        self.save()

    def save(self):
        Path(self.cfg.connector_bindings_file).write_text(json.dumps(self.policy))

    async def asyncSetUp(self):
        self.enterContext(patch.dict(os.environ, SODUWORK_CONNECTOR_READS="1", SODUWORK_CONNECTOR_MCP="1",
                                     SODUWORK_CONNECTOR_CATALOG_REQUIRED="0"))
        await super().asyncSetUp()
        self.device_key = secrets.token_urlsafe(32)
        async with self.sessions() as session:
            client = await session.get(models.Client, "device-alice")
            client.secret_hash = device_auth.hash_secret(self.device_key)
            await session.commit()
        self.app.include_router(connector_reads.router)
        self.base = {"definition": self.review["definition"], "installationId": INSTALL}
        self.server = Script(error(400), {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}}},
                             {}, {"tools": self.discovery.return_value}, {"structuredContent": {"products": [self.product]}})
        self.enterContext(patch.object(mcp_http, "_opener", return_value=self.server))

    def stats(self):
        calls = [m for m in self.server.messages if m["method"] == CALL]
        expected = {"authorization": "Bearer synthetic-access", "x-mcp-key": "fixture-app-key"}
        return {"calls": len(calls), "tool": calls[0]["params"]["name"] if calls else None,
                "dual": bool(self.server.fields) and all(expected.items() <= row.items() for row in self.server.fields)}

    async def post(self, action, body, who="alice"):
        headers = {"Authorization": "Device " + self.tokens[who]}
        if action in {"open", "catalog", "declaration"}:
            headers["X-Device-Key"] = self.device_key
        reply = await self.http.post("/api/v1" + BASE + action, headers=headers, json=body)
        self.assertNotIn(self.device_key, reply.text)
        self.assertEqual(reply.status_code, 200)
        self.assertEqual(reply.headers.get("Cache-Control"), "no-store")
        self.assertNotRegex(reply.text, "fixture-(subject|app-key)|synthetic-access|Bearer|X-MCP-Key|/api/mcp")
        return reply.json()

    async def request(self):
        found = await self.post("resolve", self.base)
        self.assertTrue(found["ok"], found)
        item, = found["items"]
        self.assertEqual(item["slot"], "ppm")
        self.assertEqual(item["fields"], self.review["fields"])
        grant = {k: item[k] for k in ("instanceId", "revision", "policyRevision", "reviewRevision", "fields")}
        related = {name: spec["fields"] for name, spec in self.review.get("related", {}).items()}
        if related:
            self.assertEqual(item["related"], related)
            grant["related"] = related
        else:
            self.assertNotIn("related", item)
        return {**self.base, **TURN, **grant}

    async def lease(self, **changes):
        response = await self.post("open", {**await self.request(), **changes})
        self.assertTrue(response["ok"], response)
        self.assertLessEqual(response["expiresAt"], int(time.time() + 120) * 1000)
        self.assertGreater(response["expiresAt"], time.time() * 1000)
        return {**{key: changes.get(key, default) for key, default in TURN.items()}, "ticket": response["ticket"]}

    async def submit_catalog(self):
        """Exercise the same two-actor review service as the Hub management API."""
        async with self.sessions() as session:
            author = await session.get(models.User, "admin")
            session.add(models.User(id="release-admin", username="release-admin", display_name="Reviewer", is_super=True))
            item = await connector_reviews.prepare(session, author, self.declaration, submit=True)
            await session.commit()
            return item["id"]

    async def catalog_decide(self, row_id, action):
        # Another Hub worker commits independently of the active device request.
        async with self.sessions() as session:
            reviewer = await session.get(models.User, "release-admin")
            detail = await connector_reviews.detail(session, reviewer, row_id)
            decision = {"action": action, "revision": detail["revision"], "note": "Fixture review"}
            if action == "publish":
                target, = detail["targets"]
                decision["targetId"] = target["targetId"]
            item = await connector_reviews.decide(session, reviewer, row_id, decision)
            await session.commit()
            return item["status"]

    async def publish_catalog(self):
        row = await self.submit_catalog()
        await self.catalog_decide(row, "approve")
        self.assertEqual(await self.catalog_decide(row, "publish"), "published")
        return row

    async def update_release(self, row_id, **changes):
        # Deliberately simulate catalog and operator files that disagree.
        async with self.sessions() as session:
            row = await session.get(models.ConnectorReview, row_id)
            for key, value in changes.items():
                setattr(row, key, value)
            await session.commit()


class CatalogChannel(ChannelFixture):
    async def test_first_review_preserves_existing_target_until_explicit_revocation(self):
        request = await self.request()
        ticket = await self.lease()
        row = await self.submit_catalog()
        for state in ("pending", "approved"):
            if state == "approved":
                await self.catalog_decide(row, "approve")
            self.assertEqual(await self.request(), request)
            self.assertTrue((await self.post("open", {**request, "turnId": state}))["ok"])
            with patch.dict(os.environ, SODUWORK_CONNECTOR_CATALOG_REQUIRED="1"):
                self.assertEqual((await self.post("resolve", self.base))["code"], "AUTH_POLICY_REQUIRED")
        await self.catalog_decide(row, "revoke")
        for action, body in (("resolve", self.base), ("open", request)):
            self.assertEqual(await self.post(action, body), {"ok": False, "code": "AUTH_POLICY_REQUIRED"})
        self.assertEqual((await self.post("call", {**ticket, "tool": "product_list"}))["code"], "SCOPE_DENIED")
        self.assertFalse(self.server.messages)

    async def test_first_review_rejects_resealed_legacy_target_even_for_identical_content(self):
        original = self.item["readMapping"]
        await self.submit_catalog()
        await self.request()
        self.publish_review()
        self.assertNotEqual(self.item["readMapping"], original)
        self.assertEqual(await self.post("resolve", self.base), {"ok": False, "code": "AUTH_POLICY_REQUIRED"})
        self.assertFalse(self.server.messages)

    async def test_bad_or_absent_id_never_selects_legacy_mode(self):
        for invalid in (None, "", True, "example", "Example.ppm", "example." + "a" * 90, ["example.ppm"]):
            if invalid is None:
                del self.declaration["id"]
            else:
                self.declaration["id"] = invalid
            self.publish()
            bad = {**self.base, "definition": self.review["definition"]}
            self.assertEqual(await self.post("resolve", bad), {"ok": False, "code": "AUTH_POLICY_REQUIRED"})

    async def test_strict_mode_and_unavailable_catalog_fail_closed(self):
        with patch.object(connector_reviews, "publication", side_effect=SQLAlchemyError("not available")):
            self.assertEqual(await self.post("resolve", self.base), {"ok": False, "code": "SCOPE_DENIED"})
        with patch.dict(os.environ, SODUWORK_CONNECTOR_CATALOG_REQUIRED="1"):
            self.assertEqual((await self.post("resolve", self.base))["code"], "AUTH_POLICY_REQUIRED")
            row = await self.publish_catalog()
            await self.request()
            await self.update_release(row, provider="managed:other")
            self.assertEqual((await self.post("resolve", self.base))["code"], "AUTH_POLICY_REQUIRED")
            await self.update_release(row, provider=self.review["provider"], definition="a" * 64)
            self.assertEqual((await self.post("resolve", self.base))["code"], "AUTH_POLICY_REQUIRED")
            await self.update_release(row, definition=self.review["definition"], target_id="b" * 64)
            self.assertEqual((await self.post("resolve", self.base))["code"], "AUTH_POLICY_REQUIRED")
        self.assertFalse(self.server.messages)

    async def test_republishing_identical_target_never_restores_cached_rows_or_consent(self):
        legacy = await self.request()
        row = await self.publish_catalog()
        request = await self.request()
        self.assertNotEqual(legacy["reviewRevision"], request["reviewRevision"])
        self.assertEqual((await self.post("open", legacy))["code"], "STALE_BINDING")
        ticket = await self.lease()
        products = await self.post("call", {**ticket, "tool": "product_list"})
        cache = {**ticket, "resultRef": products["value"]["resultRef"]}
        await self.catalog_decide(row, "offline")
        self.assertEqual((await self.post("resolve", self.base))["code"], "AUTH_POLICY_REQUIRED")
        await self.catalog_decide(row, "publish")
        self.assertEqual((await self.post("result", cache))["code"], "SCOPE_DENIED")
        self.assertEqual((await self.post("result", cache))["code"], "REF_EXPIRED")
        self.assertEqual((await self.post("open", {**request, "turnId": "next"}))["code"], "STALE_BINDING")
        self.assertNotEqual((await self.request())["reviewRevision"], request["reviewRevision"])
        self.assertEqual(self.stats()["calls"], 1)

    async def test_withdrawal_during_identity_resolution_cannot_issue_ticket(self):
        row = await self.publish_catalog()
        request = await self.request()
        original = managed_grants.validate

        async def withdraw(*args):
            grant = await original(*args)
            await self.catalog_decide(row, "offline")
            return grant

        with patch.object(managed_grants, "validate", withdraw):
            self.assertEqual(await self.post("open", request), {"ok": False, "code": "SCOPE_DENIED"})
        self.assertFalse(self.app.state.connector_reads._leases)
        self.assertFalse(self.server.messages)


class MetadataChannel(ChannelFixture):
    def publish(self):
        if hasattr(self, "declaration"):
            self.item.pop("clientId")
            self.item["clientRegistration"] = "metadata"
            self.issuer["discovery"] = "mcp"
            metadata = {**managed_oauth._request.return_value, "client_id_metadata_document_supported": True,
                        "token_endpoint_auth_methods_supported": ["none"]}
            resource = {"resource": self.item["url"], "authorization_servers": [self.issuer["issuer"]]}
            managed_oauth._request.side_effect = lambda url, **kwargs: (
                resource if url in managed_oauth.resource_metadata_urls(self.item["url"]) else metadata)
        super().publish()

    async def test_registration_is_sealed_and_does_not_replace_gateway_credential(self):
        self.assertEqual(managed_bindings.check_deployment(), 1)
        ticket = await self.lease()
        result = await self.post("call", {**ticket, "tool": "product_list"})
        self.assertTrue(result["ok"], result)
        self.assertEqual(self.stats(), {"calls": 1, "tool": "product_list", "dual": True})
        await self.post("close", ticket)
        data = managed_bindings.deployment()
        binding, = data.bindings
        changed = binding.model_copy(update={"clientRegistration": "registered", "clientId": "public-app"})
        with self.assertRaises(ValueError):
            connector_read_policy.unseal(data, changed)
        self.cfg.hub_public_url = "https://other.example"
        with self.assertRaises(ValueError):
            connector_read_policy.unseal(data, binding)


class Channel(ChannelFixture):
    async def test_registered_grants_and_sealed_mapping_keep_original_digests(self):
        data = managed_bindings.deployment()
        binding, = data.bindings
        old = binding.model_dump(exclude={"clientRegistration"})
        original = mcp_read_schema.digest([{k: v for k, v in old.items() if k != "readMapping"},
                                           data.authorizationServers[binding.issuerRef].model_dump()])
        self.assertEqual(connector_read_policy._target(data, binding), original)
        app = await managed_bindings.resolve_application(data, binding)
        revision = app.pop("revision")
        self.assertNotIn("clientRegistration", app)
        self.assertEqual(revision, mcp_company_write.revision([
            {k: v for k, v in old.items() if k not in {"label", "identitySource"}}, app]))

    async def test_ppm_one_dispatch_cache_and_private_grant(self):
        ticket = await self.lease()
        call = {**ticket, "tool": "product_list"}
        first = await self.post("call", call)
        self.assertTrue(first["ok"], first)
        row, = first["value"]["rows"]
        self.assertEqual(row["data"], {"name": "Atlas", "status": "ACTIVE"})
        self.assertEqual(row.keys(), {"ref", "data"})
        query = {**ticket, "resultRef": first["value"]["resultRef"]}
        self.assertEqual(await self.post("result", query), first)
        self.assertEqual((await self.post("call", call))["code"], "SCOPE_DENIED")
        self.assertEqual(self.server.methods, [DISCOVER, "initialize", "notifications/initialized", LIST, CALL])
        self.assertEqual(self.stats(), {"calls": 1, "tool": "product_list", "dual": True})
        self.assertTrue((await self.post("close", ticket))["ok"])
        self.assertEqual((await self.post("result", query))["code"], "REF_EXPIRED")
        self.assertEqual((await self.post("open", await self.request()))["code"], "SCOPE_DENIED")
        self.invoked.assert_not_called()

    async def test_role_scope_and_unauthenticated_requests(self):
        route = "/api/v1" + BASE + "resolve"
        unauthorized = await self.http.post(route, json=self.base)
        self.assertEqual(unauthorized.status_code, 401)
        self.assertEqual(await self.post("resolve", self.base, "bob"), {"ok": False, "code": "AUTH_POLICY_REQUIRED"})
        self.assertEqual((await self.post("resolve", {**self.base, "definition": "0" * 64}))["code"],
                         "AUTH_POLICY_REQUIRED")
        self.assertFalse(self.server.messages)

    async def test_open_requires_both_device_session_and_native_key(self):
        request = await self.request()
        session = {"Authorization": "Device " + self.tokens["alice"]}
        proof = {"X-Device-Key": self.device_key}
        legacy = {"X-Soduwork-Device": "device-alice", "X-Soduwork-Secret": self.device_key}
        duplicate = list(session.items()) + list(proof.items()) * 2
        with patch.object(deps.settings, "device_auth_compat", True):
            for headers in (session, proof, {**session, "X-Device-Key": secrets.token_urlsafe(32)}, duplicate,
                            {**proof, **legacy}, {**proof, "Authorization": "Device expired"},
                            {**proof, "Authorization": "Device " + self.tokens["bob"]}):
                rejected = await self.http.post("/api/v1" + BASE + "open", headers=headers, json=request)
                self.assertEqual(rejected.status_code, 401)
                self.assertNotIn(self.device_key, rejected.text)
                self.assertNotIn(self.tokens["alice"], rejected.text)
        self.assertFalse(self.app.state.connector_reads._leases)
        self.assertFalse(self.server.messages)
        self.assertTrue((await self.post("open", request))["ok"])

    async def test_unavailable_login_only_reveals_eligible_provider(self):
        response = await self.req("DELETE", "/mcp-servers/one", "alice")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(await self.post("resolve", self.base), {"ok": False, "code": "AUTH_REQUIRED",
            "providers": [{"provider": "managed:demo", "label": "PPM fixture", "environment": "test", "slot": "ppm"}]})
        self.key.unlink()
        self.assertEqual((await self.post("resolve", self.base))["code"], "AUTH_POLICY_REQUIRED")
        self.assertFalse(self.server.messages)

    async def another_login(self):
        started = await self.begin("second")
        status = await self.callback(started, self.issuer["issuer"])
        self.assertEqual(status["state"], "connected")
        return {"name": "PPM (2)", "id": "second", "templateKey": "managed:demo", "oauth": status["oauth"],
                "type": "http", "url": self.item["url"], "approvedTarget": self.item["url"],
                "approved": True, "enabled": True, "enabledTools": ["product_list"]}

    async def test_modern_oauth_probe_and_save_never_dispatch_a_business_method(self):
        item = await self.another_login()
        self.server.responses = [DISCOVERY, {**FRESH, "tools": self.discovery.return_value}]
        for route, body in (("preflight", item), ("probe", item), ("upsert", {"server": item})):
            reply = await self.req("POST", "/mcp-servers/" + route, "alice", json=body)
            self.assertEqual(reply.status_code, 200)
            self.assertTrue(reply.json()["ok"])
            self.assertNotRegex(reply.text, "fixture-(subject|app-key)|synthetic-access|Bearer")
        self.assertEqual(self.server.methods, [DISCOVER, LIST])
        self.assertEqual(self.stats(), {"calls": 0, "tool": None, "dual": True})
        self.discovery.assert_not_called()
        rows = (await self.post("resolve", self.base))["items"]
        self.assertEqual({row.get("connectionName") for row in rows}, {"one", "PPM (2)"})

    async def test_disabled_and_changed_schema_cannot_pass_authorization_probe(self):
        item = await self.another_login()
        with patch.dict(os.environ, SODUWORK_CONNECTOR_READS="0"):
            reply = await self.req("POST", "/mcp-servers/probe", "alice", json=item)
            self.assertFalse(reply.json()["ok"])
        self.assertFalse(self.server.messages)
        self.server.responses = [DISCOVERY, {**FRESH, "tools": []}]
        reply = await self.req("POST", "/mcp-servers/probe", "alice", json=item)
        self.assertFalse(reply.json()["ok"])
        self.assertEqual(self.server.methods, [DISCOVER, LIST])
        self.discovery.assert_not_called()

    async def test_reject_raw_mcp_grant_and_ticket_reuse(self):
        body = {"pluginIds": [], "personalMcpServers": ["one"], "conversationId": "chat-1",
                "connectorSelection": {"kind": "personal", "name": "one", "id": "one",
                                       "mode": "read", "revision": self.row["readRevision"]}}
        response = await self.req("POST", "/plugins/conversation-grant", "alice", json=body)
        self.assertEqual(response.status_code, 409)
        lease = await self.lease()
        private = self.app.state.connector_reads._leases[lease["ticket"]].page._ticket
        async with self.sessions() as session:
            for token in (private, lease["ticket"]):
                with self.assertRaises(device_auth.DeviceAuthError):
                    await device_auth.principal_from_mcp_ticket(session, token)
        self.assertFalse(self.server.messages)

    async def test_closed_api_does_not_accept_overrides_or_echo_values(self):
        for extra in ({"slot": "new"}, {"provider": "managed:demo"}, {"declaration": self.declaration},
                      {"fields": ["owners"]}, {"headers": {"Authorization": "secret-value"}},
                      {"pluginId": "other"}, {"caller": "chat"}):
            self.assertEqual(await self.post("resolve", {**self.base, **extra}),
                             {"ok": False, "code": "INVALID_ARGUMENT"})
        for raw in (b'{"definition":"test","definition":"other"}', b'{"authorization":"secret-value"}', b"x" * 8193):
            reply = await self.http.post("/api/v1" + BASE + "resolve", headers={
                "Authorization": "Device " + self.tokens["alice"], "Content-Type": "application/json"}, content=raw)
            self.assertEqual(reply.json(), {"ok": False, "code": "INVALID_ARGUMENT"})
        self.assertFalse(self.server.messages)

    async def test_installation_revision_instance_and_grant_scope(self):
        grant = await self.request()
        for change in ({"revision": "a" * 64}, {"policyRevision": "b" * 64},
                       {"reviewRevision": "c" * 64}, {"instanceId": "other"},
                       {"installationId": "a" + INSTALL[1:]}, {"fields": ["id"]}, {"fields": ["owners"]}):
            self.assertEqual((await self.post("open", {**grant, **change}))["code"], "STALE_BINDING")
        ticket = await self.lease(fields=["status"])
        call = {**ticket, "tool": "product_list"}
        for override in ({"turnId": "turn-2"}, {"sessionId": "chat-2"}, {"tool": "other"}):
            self.assertEqual((await self.post("call", {**call, **override}))["code"], "SCOPE_DENIED")
        self.assertEqual((await self.post("call", call, "bob"))["code"], "SCOPE_DENIED")
        self.assertEqual((await self.post("call", {**call, "args": {}}))["code"], "INVALID_ARGUMENT")
        self.assertFalse(self.server.messages)
        result = await self.post("call", call)
        self.assertEqual(result["value"]["rows"][0]["data"], {"status": "ACTIVE"})

    async def test_only_one_parallel_call_can_dispatch(self):
        body = {**await self.lease(), "tool": "product_list"}
        replies = await asyncio.gather(self.post("call", body), self.post("call", body))
        self.assertEqual(sum(reply["ok"] for reply in replies), 1)
        self.assertEqual(self.stats()["calls"], 1)

    async def test_modern_profile_same_projection_and_one_business_call(self):
        self.server.responses = [DISCOVERY, {**FRESH, "tools": self.discovery.return_value},
                                 {"resultType": "complete", "structuredContent": {"products": [self.product]}}]
        result = await self.post("call", {**await self.lease(), "tool": "product_list"})
        self.assertEqual(result["value"]["rows"][0]["data"], {"name": "Atlas", "status": "ACTIVE"})
        self.assertEqual(self.server.methods, [DISCOVER, LIST, CALL])
        self.assertTrue(self.stats()["dual"])

    async def test_no_legacy_text_without_separate_approval(self):
        self.server.responses[-1] = {"content": [{"type": "text", "text": json.dumps({"products": [self.product]})}]}
        result = await self.post("call", {**await self.lease(), "tool": "product_list"})
        self.assertEqual(result, {"ok": False, "code": "RESULT_MISMATCH"})
        self.assertEqual(self.stats()["calls"], 1)

    async def test_pinned_account_change_prevents_business_call(self):
        ticket = await self.lease()
        with patch.object(managed_oauth, "get_json", return_value={"sub": "other"}):
            result = await self.post("call", {**ticket, "tool": "product_list"})
        self.assertEqual(result, {"ok": False, "code": "AUTH_REQUIRED"})
        self.assertFalse(self.server.messages)

    async def test_remote_subject_changed_during_catalog_blocks_dispatch(self):
        with patch.object(managed_oauth, "get_json", return_value={"sub": "fixture-subject"}) as identity:
            def change():
                identity.return_value = {"sub": "other"}
                return {"tools": self.discovery.return_value}

            self.server.responses[3] = change
            result = await self.post("call", {**await self.lease(), "tool": "product_list"})
        self.assertEqual(result, {"ok": False, "code": "SCOPE_DENIED"})
        self.assertEqual(self.stats()["calls"], 0)

    async def test_remote_subject_changed_during_call_discards_result(self):
        with patch.object(managed_oauth, "get_json", return_value={"sub": "fixture-subject"}) as identity:
            def change():
                identity.return_value = {"sub": "other"}
                return {"structuredContent": {"products": [self.product]}}

            self.server.responses[-1] = change
            result = await self.post("call", {**await self.lease(), "tool": "product_list"})
        self.assertEqual(result, {"ok": False, "code": "SCOPE_DENIED"})
        self.assertEqual(self.stats()["calls"], 1)

    async def test_wrong_resource_is_not_a_partial_success(self):
        self.server.responses[-1] = {"structuredContent": {"products": [self.product, {**self.product, "id": 92}]}}
        result = await self.post("call", {**await self.lease(), "tool": "product_list"})
        self.assertEqual(result, {"ok": False, "code": "RESULT_MISMATCH"})
        self.assertEqual(self.stats()["calls"], 1)

    async def test_admin_withdrawal_between_discovery_and_call(self):
        ticket = await self.lease()

        def remove():
            self.item.pop("readMapping")
            self.save()
            return {"tools": self.discovery.return_value}

        self.server.responses[3] = remove
        response = await self.post("call", {**ticket, "tool": "product_list"})
        self.assertEqual(response, {"ok": False, "code": "SCOPE_DENIED"})
        self.assertEqual(self.stats()["calls"], 0)
        self.assertEqual((await self.post("resolve", self.base))["code"], "AUTH_POLICY_REQUIRED")

    async def test_unpublished_approval_and_signed_target_changes_invalidate_cache(self):
        ticket = await self.lease()
        page = await self.post("call", {**ticket, "tool": "product_list"})
        reference = {**ticket, "resultRef": page["value"]["resultRef"]}
        self.item["url"] = "https://other.example.invalid/api/mcp"
        self.save()
        self.assertEqual((await self.post("result", reference))["code"], "SCOPE_DENIED")
        self.assertEqual((await self.post("resolve", self.base))["code"], "AUTH_POLICY_REQUIRED")
        self.assertEqual(self.stats()["calls"], 1)

    async def test_result_requires_a_live_account_and_receives_only_a_user_bearer(self):
        ticket = await self.lease()
        page = await self.post("call", {**ticket, "tool": "product_list"})
        reference = {**ticket, "resultRef": page["value"]["resultRef"]}
        with patch.object(managed_oauth, "get_json", return_value={"sub": "other"}) as changed:
            self.assertEqual((await self.post("result", reference))["code"], "SCOPE_DENIED")
        self.assertEqual(changed.call_args.args[1], {"Authorization": "Bearer synthetic-access"})
        self.assertEqual(self.stats()["calls"], 1)

    async def test_switch_off_and_lease_expiry_leave_no_reusable_handle(self):
        ticket = await self.lease()
        with patch.dict(os.environ, SODUWORK_CONNECTOR_READS="0"):
            self.assertEqual((await self.post("call", {**ticket, "tool": "product_list"}))["code"], "UNSUPPORTED")
        self.assertEqual((await self.post("call", {**ticket, "tool": "product_list"}))["code"], "REF_EXPIRED")
        another = await self.post("open", {**await self.request(), "turnId": "turn-2"})
        self.app.state.connector_reads._expire(another["ticket"])
        body = {**TURN, "turnId": "turn-2", "ticket": another["ticket"], "tool": "product_list"}
        self.assertEqual((await self.post("call", body))["code"], "REF_EXPIRED")
        self.assertFalse(self.server.messages)

    async def test_operator_cli_seals_locally_without_echoing_subject_or_declaration(self):
        env = {"PATH": os.environ.get("PATH", ""), "PYTHONDONTWRITEBYTECODE": "1",
               "AUTH_SECRET": secrets.token_hex(32), "DATABASE_URL": "sqlite+aiosqlite:///:memory:",
               "CONNECTOR_BINDINGS_FILE": self.cfg.connector_bindings_file,
               "CONNECTOR_OAUTH_KEY": self.cfg.connector_oauth_key}
        process = await asyncio.create_subprocess_exec(
            sys.executable, "-B", "-m", "app.services.connector_read_policy", env=env,
            cwd=Path(__file__).parent, stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
        out, err = await asyncio.wait_for(process.communicate(json.dumps(self.review).encode()), timeout=15)
        self.assertEqual(process.returncode, 0)
        self.assertNotIn(b"fixture-subject", out + err)
        self.assertNotIn(b"product_list", out + err)
        self.item["readMapping"] = out.decode().strip()
        self.save()
        self.assertEqual(managed_bindings.check_deployment(), 1)

    async def test_operator_mapping_is_encrypted_bound_to_target_and_versioned(self):
        self.assertNotIn("fixture-subject", Path(self.cfg.connector_bindings_file).read_text())
        self.assertEqual(managed_bindings.check_deployment(), 1)
        for override in ({"definition": "0" * 64}, {"stableSubject": False}, {"fields": ["id"]},
                         {"expiresAt": 1}, {"subjects": []}, {"fields": ["status", "status"]}):
            with self.assertRaises(ValueError):
                connector_read_policy.seal(managed_bindings.deployment(), {**self.review, **override})
        self.policy["schemaVersion"] = 1
        self.save()
        with self.assertRaises(ValueError):
            managed_bindings.deployment()
        self.policy["schemaVersion"] = 2
        self.item["readMapping"] = self.item["readMapping"][:-10] + "invalid"
        self.save()
        with self.assertRaises(ValueError):
            managed_bindings.check_deployment()
        self.assertEqual((await self.post("resolve", self.base))["code"], "AUTH_POLICY_REQUIRED")


class GraphFixture(ChannelFixture):
    manifest = "ppm.connector.json"

    def publish(self):
        if not hasattr(self, "declaration"):
            return super().publish()
        self.prepare_graph(self.manifest)
        self.publish_review()

    def prepare_graph(self, manifest):
        self.declaration = json.loads((FIXTURES / manifest).read_text(encoding="utf-8"))
        examples = json.loads((FIXTURES / "agent-read.examples.json").read_text(encoding="utf-8"))
        steps = [step for step in examples["steps"] if step["op"] == "call"] + [examples["extension"]["step"]]
        self.business = {step["expectUpstream"]["name"]: step["fixtureResponse"] for step in steps}
        self.catalog = []
        operations, related, resources = [], {}, {}
        for tool in self.declaration["tools"]:
            name, inputs, output = tool["name"], tool["inputs"], tool["output"]
            parameters = {key: field["type"] for key, field in inputs.items()}
            required = [key for key, field in inputs.items() if field["required"]]
            schema = {"type": "object", "properties": {
                key: {"type": kind} if kind != "numberOrString" else {"anyOf": [{"type": "number"}, {"type": "string"}]}
                for key, kind in parameters.items()}}
            if required:
                schema["required"] = required
            self.catalog.append({"name": name, "inputSchema": schema, "annotations": {"readOnlyHint": True}})
            operations.append({"name": name, "parameters": parameters, "required": required,
                               "scope": "resource", "readOnly": True, "schemaDigest": mcp_read_schema.digest(schema)})
            if inputs:
                related[name] = {"fields": output["expose"]}
                resources[name] = [310] if name == "todo_list" else [903]
        self.item["tools"] = operations
        self.review = {
            "provider": "managed:" + self.item["id"], "slot": "ppm", "reviewer": "test-review",
            "expiresAt": int(time.time() + 3600) * 1000, "stableSubject": True,
            "definition": mcp_read_schema.digest(["definition-alpha1", self.declaration]),
            "declaration": self.declaration, "fields": self.declaration["tools"][0]["output"]["expose"],
            "wire": "auto", "related": related,
            "subjects": [{"owner": "alice", "account": "fixture-subject", "resources": [9, 71],
                          "relatedResources": resources}],
        }

    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.server.responses = [self.respond] * 128

    def respond(self):
        message = self.server.messages[-1]
        if message["method"] == DISCOVER:
            return DISCOVERY
        if message["method"] == LIST:
            return {**FRESH, "tools": self.catalog}
        self.assertEqual(message["method"], CALL)
        return {"resultType": "complete", "structuredContent": self.business[message["params"]["name"]]}

    def stats(self):
        calls = [m["params"] for m in self.server.messages if m["method"] == CALL]
        return {"calls": len(calls), "dual": super().stats()["dual"], "tools": [m["name"] for m in calls],
                "arguments": [m["arguments"] for m in calls]}

    async def root(self, **changes):
        ticket = await self.lease(**changes)
        page = await self.post("call", {**ticket, "tool": "product_list"})
        self.assertTrue(page["ok"], page)
        return ticket, page["value"]

    async def linked(self, ticket, parent, tool="bug_list", args=None):
        return await self.post("call", {**ticket, "tool": tool, "ref": parent["rows"][-1]["ref"],
                                        "args": args if args is not None else {}})


class Graph(GraphFixture):
    async def test_parallel_ppm_mappings_and_withdrawal_are_isolated_by_provider(self):
        previous, old_base = self.item, self.base
        old = await self.post("resolve", old_base)
        old_ticket = await self.lease()

        # Same account, endpoint and slot. Keep the previous sealed mapping byte-for-byte.
        self.item = {**previous, "id": "extended"}
        self.item.pop("readMapping")
        self.prepare_graph("ppm.extended.connector.json")
        self.publish_review(previous)
        self.assertEqual(managed_bindings.check_deployment(), 2)
        self.base = {"definition": self.review["definition"], "installationId": "30ed915d-74a7-46d8-8f05-40b01a456cf0"}
        pending = await self.post("resolve", self.base)
        self.assertEqual(pending["code"], "AUTH_REQUIRED")
        self.assertEqual([p["provider"] for p in pending["providers"]], ["managed:extended"])
        status = await self.callback(await self.begin("two", index=1), self.issuer["issuer"])
        self.assertEqual(status["state"], "connected")
        server = {"name": "two", "id": "two", "templateKey": "managed:extended", "oauth": status["oauth"],
                  "type": "http", "url": self.item["url"], "approvedTarget": self.item["url"],
                  "approved": True, "enabled": True, "enabledTools": [tool["name"] for tool in self.catalog]}
        saved = await self.req("POST", "/mcp-servers/upsert", "alice", json={"server": server})
        self.assertEqual(saved.status_code, 200)
        self.assertEqual(await self.post("resolve", old_base), old)
        current = await self.request()
        first, = old["items"]
        for key in ("instanceId", "policyRevision", "reviewRevision"):
            self.assertNotEqual(first[key], current[key], key)
        self.assertEqual(set(first["related"]), {"bug_list", "bug_detail"})
        self.assertEqual(set(current["related"]), {"bug_list", "bug_detail", "todo_list"})
        new_ticket = await self.lease(turnId="turn-2")
        self.assertEqual(self.stats()["calls"], 0)
        old_page = await self.post("call", {**old_ticket, "tool": "product_list"})
        self.assertTrue(old_page["ok"], old_page)

        self.policy["bindings"] = [self.item]
        self.save()
        self.assertEqual((await self.post("resolve", old_base))["code"], "AUTH_POLICY_REQUIRED")
        cache = {**old_ticket, "resultRef": old_page["value"]["resultRef"]}
        self.assertEqual((await self.post("result", cache))["code"], "SCOPE_DENIED")
        self.assertEqual(await self.request(), current)
        products = await self.post("call", {**new_ticket, "tool": "product_list"})
        self.assertTrue(products["ok"], products)
        todos = await self.linked(new_ticket, products["value"], "todo_list")
        self.assertTrue(todos["ok"], todos)
        self.assertEqual(todos["value"]["rows"][0]["data"], {"target": "Review export", "status": "OPEN"})
        self.assertEqual(self.stats(), {"calls": 3, "tools": ["product_list", "product_list", "todo_list"],
                                       "arguments": [{}, {}, {"productId": 71}], "dual": True})

    async def test_linked_deployment_example_seals_against_the_reviewed_catalog(self):
        example = mcp_read_schema.decode((FIXTURES / "ppm.linked-policy.example.json").read_bytes())
        deployment = managed_bindings.Deployment.model_validate(example["deployment"])
        binding, = deployment.bindings
        self.assertEqual(binding.names, [tool["name"] for tool in self.catalog])
        for tool, upstream in zip(binding.tools, self.catalog, strict=True):
            self.assertEqual(tool.schemaDigest, mcp_read_schema.digest(upstream["inputSchema"]))
        body = {**example["review"], "declaration": self.declaration}
        # Exercise the example without coupling the test to a calendar date.
        body["expiresAt"] = self.review["expiresAt"]
        binding.readMapping = connector_read_policy.seal(deployment, body)
        mapping = connector_read_policy.unseal(deployment, binding)
        self.assertEqual(mapping.definition, self.base["definition"])
        self.assertEqual(mapping.related["bug_detail"].fields, self.review["related"]["bug_detail"]["fields"])
        self.assertEqual(mapping.subjects[0].relatedResources, self.review["subjects"][0]["relatedResources"])

    async def test_product_selection_and_detail_use_private_keys(self):
        ticket, products = await self.root()
        self.assertEqual([r["data"]["name"] for r in products["rows"]], ["Atlas", "River"])
        bugs = await self.linked(ticket, products, args={"status": ["OPEN", "PROCESSING"]})
        self.assertTrue(bugs["ok"], bugs)
        detail = await self.linked(ticket, bugs["value"], "bug_detail")
        self.assertTrue(detail["ok"], detail)
        self.assertEqual(len(detail["value"]["rows"]), 1)
        row, = detail["value"]["rows"]
        self.assertEqual(row.keys(), {"data"})
        self.assertEqual(row["data"]["priority"], "P1")
        for page in (products, bugs["value"], detail["value"]):
            for r in page["rows"]:
                if "ref" in r:
                    self.assertRegex(r["anchor"], "^[a-f0-9]{64}$")
                self.assertNotIn("id", r["data"])
            self.assertNotRegex(json.dumps(page), "owners|members|attachments|commentsCount|productId")
            self.assertEqual(await self.post("result", {**ticket, "resultRef": page["resultRef"]}),
                             {"ok": True, "value": page})
        self.assertEqual(self.stats(), {"calls": 3, "tools": ["product_list", "bug_list", "bug_detail"],
                                        "arguments": [{}, {"productId": 71, "status": "OPEN,PROCESSING"}, {"bug": 903}],
                                        "dual": True})
        self.assertTrue((await self.post("close", ticket))["ok"])
        self.assertEqual((await self.linked(ticket, products))["code"], "REF_EXPIRED")

    async def test_fields_must_be_consented_to_for_each_named_tool(self):
        grant = await self.request()
        related = grant.pop("related")
        for extra in ({}, {"related": {"bug_list": ["code"]}},
                      {"related": {**related, "bug_list": ["owners"]}},
                      {"related": {**related, "bug_detail": ["id"]}},
                      {"related": {**related, "delete": ["title"]}}):
            self.assertEqual((await self.post("open", {**grant, **extra}))["code"], "STALE_BINDING")
        self.assertFalse(self.server.messages)

    async def test_foreign_refs_and_double_filled_keys_do_not_dispatch(self):
        ticket, products = await self.root()
        row = products["rows"][-1]
        valid = {**ticket, "ref": row["ref"], "args": {}, "tool": "bug_list"}
        for extra, code in (({"ref": row["anchor"]}, "REF_EXPIRED"), ({"ref": products["resultRef"]}, "REF_EXPIRED"),
                            ({"ref": "71"}, "REF_EXPIRED"), ({"tool": "bug_detail"}, "REF_CONFLICT"),
                            ({"args": {"productId": 71}}, "REF_CONFLICT"), ({"args": {"id": 1}}, "INVALID_ARGUMENT"),
                            ({"tool": "todo_list"}, "SCOPE_DENIED"), ({"tool": "product_list"}, "REF_CONFLICT"),
                            ({"turnId": "stale-turn"}, "SCOPE_DENIED"), ({"sessionId": "other"}, "SCOPE_DENIED")):
            self.assertEqual(await self.post("call", {**valid, **extra}), {"ok": False, "code": code})
        self.assertEqual((await self.post("call", {**ticket, "tool": "bug_list"}))["code"], "REF_REQUIRED")
        self.assertEqual((await self.post("call", valid, "bob"))["code"], "SCOPE_DENIED")
        self.assertEqual(self.stats()["calls"], 1)
        self.assertTrue((await self.post("call", valid))["ok"])

    async def test_unreviewed_or_repeated_status_is_rejected_locally(self):
        ticket, products = await self.root()
        for status in ("OPEN", "OPEN,PROCESSING", 1, None, [], [False], ["OPEN,CLOSED"],
                       ["OPEN", "OPEN"], ["open"], ["UNKNOWN"], [["OPEN"]], ["OPEN", {}]):
            reply = await self.linked(ticket, products, args={"status": status})
            self.assertEqual(reply, {"ok": False, "code": "INVALID_ARGUMENT"})
        self.assertEqual(self.stats()["calls"], 1)

    async def test_reordered_products_and_new_turn_only_accept_new_refs(self):
        ticket, products = await self.root()
        old = products["rows"][-1]
        self.business["product_list"]["products"].reverse()
        other, new = await self.root(turnId="turn-2")
        fresh = new["rows"][0]
        self.assertNotEqual(fresh["ref"], old["ref"])
        self.assertEqual(fresh["anchor"], old["anchor"])
        self.assertNotEqual(new["rows"][-1]["anchor"], old["anchor"])
        self.assertEqual((await self.linked(other, products))["code"], "REF_EXPIRED")
        self.assertEqual((await self.post("result", {**other, "resultRef": products["resultRef"]}))["code"],
                         "REF_EXPIRED")
        self.assertTrue((await self.linked(other, {"rows": [fresh]}))["ok"])
        self.assertEqual(self.stats()["arguments"], [{}, {}, {"productId": 71}])
        _, separate = await self.root(sessionId="other")
        self.assertNotEqual(separate["rows"][0]["anchor"], fresh["anchor"])
        self.assertTrue((await self.post("close", ticket))["ok"])

    async def test_parent_and_status_checked_before_publishing_any_rows(self):
        valid = self.business["bug_list"]
        bug, = valid["bugs"]
        for i, response in enumerate([
            {**valid, "productId": 9}, {**valid, "productId": True}, {**valid, "productId": "71"},
            {"bugs": [bug]}, {**valid, "bugs": [bug, {**bug, "id": 901}]},
            {**valid, "bugs": [{**bug, "status": "CLOSED"}]}, {**valid, "bugs": [bug, bug]},
        ]):
            ticket, products = await self.root(turnId="turn-" + str(i))
            self.business["bug_list"] = response
            reply = await self.linked(ticket, products, args={"status": ["OPEN"]})
            self.assertEqual(reply, {"ok": False, "code": "RESULT_MISMATCH"})
            self.assertEqual((await self.post("result", {**ticket, "resultRef": products["resultRef"]}))["code"],
                             "REF_EXPIRED")
            self.assertEqual((await self.linked(ticket, products))["code"], "REF_EXPIRED")
        self.assertEqual(self.stats()["calls"], 14)

    async def test_wrong_detail_key_or_changed_filtered_status_ends_lease(self):
        for i, change in enumerate([{"id": 1}, {"id": "903"}, {"status": "CLOSED"}]):
            ticket, products = await self.root(turnId="turn-" + str(i))
            bugs = await self.linked(ticket, products, args={"status": ["OPEN", "PROCESSING"]})
            self.assertTrue(bugs["ok"])
            self.business["bug_detail"].update(id=903, status="OPEN")
            self.business["bug_detail"].update(change)
            result = await self.linked(ticket, bugs["value"], "bug_detail")
            self.assertEqual(result, {"ok": False, "code": "RESULT_MISMATCH"})
            self.assertEqual((await self.post("result", {**ticket, "resultRef": bugs["value"]["resultRef"]}))["code"],
                             "REF_EXPIRED")
        self.assertEqual(self.stats()["calls"], 9)

    async def test_empty_list_has_no_detail_ref(self):
        self.business["bug_list"]["bugs"] = []
        ticket, products = await self.root()
        result = await self.linked(ticket, products)
        self.assertEqual(result["value"]["rows"], [])
        self.assertEqual((await self.linked(ticket, products, "bug_detail"))["code"], "REF_CONFLICT")
        self.assertEqual(self.stats()["calls"], 2)

    async def test_parallel_and_equivalent_repeated_filters_cannot_dispatch_twice(self):
        ticket, products = await self.root()
        replies = await asyncio.gather(*(self.linked(ticket, products, args={"status": selection})
                                         for selection in (["OPEN", "PROCESSING"], ["PROCESSING", "OPEN"])))
        self.assertEqual(sum(reply["ok"] for reply in replies), 1)
        success = next(reply for reply in replies if reply["ok"])
        duplicate = await self.linked(ticket, products, args={"status": ["PROCESSING", "OPEN"]})
        self.assertEqual(duplicate, {"ok": False, "code": "LIMIT_EXCEEDED"})
        self.assertEqual((await self.post("call", {**ticket, "tool": "product_list"}))["code"], "LIMIT_EXCEEDED")
        self.assertEqual(await self.post("result", {**ticket, "resultRef": success["value"]["resultRef"]}), success)
        self.assertEqual(self.stats()["calls"], 2)

    async def test_independent_turn_budget_stops_after_eight_distinct_calls(self):
        ticket, products = await self.root()
        self.business["bug_list"]["bugs"] = []
        for selection in ([], ["OPEN"], ["CLOSED"], ["PROCESSING"], ["PENDING_VERIFY"], ["REJECTED"],
                          ["OPEN", "PROCESSING"]):
            result = await self.linked(ticket, products, args={"status": selection} if selection else {})
            self.assertTrue(result["ok"], result)
        result = await self.linked(ticket, products, args={"status": ["OPEN", "REJECTED"]})
        self.assertEqual(result, {"ok": False, "code": "LIMIT_EXCEEDED"})
        self.assertEqual(self.stats()["calls"], 8)

    async def queued_child(self, revoke):
        ticket, products = await self.root()
        loop = asyncio.get_running_loop()
        entered, resume = asyncio.Event(), threading.Event()
        original = mcp_read_http._ReadSession._dispatch_timeout

        # Stall after the asynchronous authority check but before the transport
        # commits to sending anything. Discovery has already finished.
        def paused(session, method):
            if method == CALL:
                loop.call_soon_threadsafe(entered.set)
                if not resume.wait(8):
                    raise AssertionError("test dispatch barrier timed out")
            return original(session, method)

        with patch.object(mcp_read_http._ReadSession, "_dispatch_timeout", paused):
            task = asyncio.create_task(self.linked(ticket, products))
            try:
                await asyncio.wait_for(entered.wait(), timeout=5)
                self.assertEqual(self.stats()["tools"], ["product_list"])
                await revoke(ticket)
            finally:
                resume.set()
                reply = await task
        self.assertEqual(reply, {"ok": False, "code": "SCOPE_DENIED"})
        self.assertEqual(self.stats()["tools"], ["product_list"])
        self.assertEqual((await self.post("result", {**ticket, "resultRef": products["resultRef"]}))["code"],
                         "REF_EXPIRED")

    async def test_close_before_transport_stops_a_queued_child(self):
        async def close(ticket):
            self.assertTrue((await self.post("close", ticket))["ok"])

        await self.queued_child(close)

    async def test_policy_removal_before_transport_stops_a_queued_child(self):
        async def withdraw(_):
            self.policy["bindings"] = []
            self.save()

        await self.queued_child(withdraw)

    async def test_hub_withdrawal_before_transport_stops_a_queued_child(self):
        row = await self.publish_catalog()

        async def withdraw(_):
            await self.catalog_decide(row, "offline")

        await self.queued_child(withdraw)

    async def test_hub_revocation_in_flight_discards_all_rows(self):
        row = await self.publish_catalog()
        ticket, products = await self.root()
        loop = asyncio.get_running_loop()

        def revoke():
            # The upstream received the business request. Revoke in a separate
            # transaction before the fixture returns the otherwise valid page.
            action = self.catalog_decide(row, "revoke")
            asyncio.run_coroutine_threadsafe(action, loop).result(timeout=5)
            return self.respond()

        self.server.responses[2] = revoke
        self.assertEqual(await self.linked(ticket, products), {"ok": False, "code": "SCOPE_DENIED"})
        cache = {**ticket, "resultRef": products["resultRef"]}
        self.assertEqual((await self.post("result", cache))["code"], "REF_EXPIRED")
        self.assertEqual((await self.post("resolve", self.base))["code"], "AUTH_POLICY_REQUIRED")
        self.assertEqual(self.stats()["tools"], ["product_list", "bug_list"])

    async def test_lease_deadline_before_transport_stops_a_queued_child(self):
        async def expire(ticket):
            lease = self.app.state.connector_reads._leases[ticket["ticket"]]
            clock = self.enterContext(patch.object(connector_read_projection, "time"))
            clock.time.return_value = lease.expires

        await self.queued_child(expire)

    async def test_withdrawal_while_reading_a_child_clears_all_pages(self):
        ticket, products = await self.root()

        def withdraw():
            self.policy["bindings"] = []
            self.save()
            return self.respond()

        self.server.responses[2] = withdraw
        self.assertEqual((await self.linked(ticket, products))["code"], "SCOPE_DENIED")
        self.assertEqual((await self.post("result", {**ticket, "resultRef": products["resultRef"]}))["code"],
                         "REF_EXPIRED")
        self.assertEqual(self.stats()["calls"], 2)

    async def test_schema_drift_in_another_reviewed_tool_blocks_the_call(self):
        ticket, products = await self.root()
        self.catalog[-1]["inputSchema"]["properties"]["bug"] = {"type": "string"}
        self.assertEqual((await self.linked(ticket, products))["code"], "SCHEMA_CHANGED")
        self.assertEqual(self.stats()["calls"], 1)
        self.assertEqual((await self.linked(ticket, products))["code"], "REF_EXPIRED")

    async def test_cached_retrieval_counts_against_both_lease_limits(self):
        ticket, products = await self.root()
        request = {**ticket, "resultRef": products["resultRef"]}
        with patch.object(connector_read_graph, "MAX_OPERATIONS", 2):
            self.assertTrue((await self.post("result", request))["ok"])
            self.assertEqual((await self.post("result", request))["code"], "LIMIT_EXCEEDED")
        self.assertEqual((await self.post("result", request))["code"], "REF_EXPIRED")
        ticket, products = await self.root(turnId="turn-2")
        request = {**ticket, "resultRef": products["resultRef"]}
        with patch.object(connector_read_graph, "MAX_PUBLISHED_BYTES", len(json.dumps(products).encode()) * 2 - 1):
            self.assertEqual((await self.post("result", request))["code"], "LIMIT_EXCEEDED")
        self.assertEqual((await self.post("result", request))["code"], "REF_EXPIRED")
        self.assertEqual(self.stats()["calls"], 2)

    async def test_invalid_approval_cannot_be_sealed(self):
        data = managed_bindings.deployment()
        related = self.review["related"]
        subject, = self.review["subjects"]
        resources = subject["relatedResources"]
        for override in (
                {"related": {}}, {"related": {**related, "bug_detail": {"fields": ["id"]}}},
                {"related": {**related, "bug_list": {"fields": ["code", "code"]}}},
                {"subjects": [{**subject, "relatedResources": {"bug_list": [903]}}]},
                {"subjects": [{**subject, "relatedResources": {**resources, "bug_list": []}}]},
                {"subjects": [{**subject, "relatedResources": {**resources, "bug_detail": [True]}}]},
                {"subjects": [{**subject, "relatedResources": {**resources, "bug_detail": [903, 903]}}]},
                {"allowLegacyText": True}):
            with self.assertRaises(ValueError):
                connector_read_policy.seal(data, {**self.review, **override})
        with self.assertRaises(ValueError):
            connector_read_policy.seal(data.model_copy(update={"schemaVersion": 1}), self.review)

    async def test_declared_edges_and_checks_must_match_approved_inputs(self):
        data = managed_bindings.deployment()
        mutations = [
            lambda t: t.reverse(),
            lambda t: t[0]["output"].pop("links"),
            lambda t: t[0]["output"]["links"][0].update(parameter="status"),
            lambda t: t[1]["output"].pop("checks"),
            lambda t: t[1]["output"]["checks"][1].update(op="equals"),
            lambda t: t[1]["inputs"]["productId"].update(type="integer"),
            lambda t: t[1]["inputs"]["status"]["selection"]["values"][0].update(value="OPEN,ALL"),
            lambda t: t[1]["inputs"]["status"]["selection"]["values"][0].update(value="CLOSED"),
            lambda t: t[2]["inputs"]["bug"].pop("fromRef"),
            lambda t: t[2]["output"]["checks"][0].update(field="code"),
            lambda t: t[2]["output"]["expose"].append("id"),
            lambda t: t[2]["output"].update(links=[{"tool": "product_list", "parameter": "id"}]),
        ]
        for mutate in mutations:
            declaration = json.loads(json.dumps(self.declaration))
            mutate(declaration["tools"])
            definition = mcp_read_schema.digest(["definition-alpha1", declaration])
            with self.assertRaises(ValueError):
                connector_read_policy.seal(data, {**self.review, "declaration": declaration, "definition": definition})


class RestrictedGraph(GraphFixture):
    def publish_review(self):
        self.review["subjects"][0]["relatedResources"]["bug_detail"] = [902]
        super().publish_review()

    async def test_detail_permission_is_distinct_from_visible_list_keys(self):
        ticket, products = await self.root()
        bugs = await self.linked(ticket, products)
        self.assertTrue(bugs["ok"])
        self.assertEqual((await self.linked(ticket, bugs["value"], "bug_detail"))["code"], "SCOPE_DENIED")
        self.assertEqual(self.stats()["calls"], 2)


class Branch(GraphFixture):
    manifest = "ppm.extended.connector.json"

    def publish_review(self):
        self.review["subjects"][0]["relatedResources"]["todo_list"].append(903)
        super().publish_review()

    async def test_same_private_key_has_distinct_anchors_across_tools(self):
        self.business["todo_list"]["todos"][0]["id"] = 903
        ticket, products = await self.root()
        bugs = await self.linked(ticket, products)
        todos = await self.linked(ticket, products, "todo_list")
        self.assertNotEqual(bugs["value"]["rows"][0]["anchor"], todos["value"]["rows"][0]["anchor"])
        self.assertEqual((await self.linked(ticket, todos["value"], "bug_detail"))["code"], "REF_CONFLICT")
        self.assertEqual(self.stats()["calls"], 3)

    async def test_independent_branch_from_original_parent(self):
        ticket, products = await self.root()
        bugs = await self.linked(ticket, products)
        self.assertTrue(bugs["ok"])
        self.assertTrue((await self.linked(ticket, bugs["value"], "bug_detail"))["ok"])
        self.assertEqual((await self.linked(ticket, bugs["value"], "todo_list"))["code"], "REF_CONFLICT")
        todos = await self.linked(ticket, products, "todo_list")
        self.assertTrue(todos["ok"], todos)
        self.assertEqual(todos["value"]["rows"][0]["data"], {"target": "Review export", "status": "OPEN"})
        self.assertEqual(self.stats()["arguments"], [{}, {"productId": 71}, {"bug": 903}, {"productId": 71}])
        self.assertEqual(self.stats()["tools"], ["product_list", "bug_list", "bug_detail", "todo_list"])


async def peer(fixture, *, withdraw=None):
    try:
        await fixture.asyncSetUp()
        await fixture.publish_catalog()
        print(json.dumps({"ready": True, "definition": fixture.base["definition"], "tool": "product_list",
                          "fields": fixture.review["fields"]}), flush=True)
        while line := await asyncio.to_thread(sys.stdin.readline):
            query = json.loads(line)
            path = query["path"]
            if path == "stats":
                result = fixture.stats()
            elif path == "withdraw" and withdraw:
                result = await withdraw()
            else:
                if not path.startswith("/api/v1" + BASE):
                    raise ValueError("Unknown fixture route")
                result = await fixture.post(path.removeprefix("/api/v1" + BASE), query["body"])
            print(json.dumps(result), flush=True)
    finally:
        if hasattr(fixture, "http"):
            await fixture.asyncTearDown()
        fixture.doCleanups()


if __name__ == "__main__":
    if sys.argv[1:] in (["--peer"], ["--peer-graph"]):
        asyncio.run(peer(GraphFixture() if sys.argv[1] == "--peer-graph" else Channel()))
    else:
        unittest.main()
