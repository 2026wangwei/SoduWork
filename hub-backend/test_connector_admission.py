"""A disabled catalog entry stops new instances without revoking stored accounts."""
import base64
import json
import os
import tempfile
import unittest
from unittest.mock import AsyncMock, patch

import httpx

os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
from skill_test_support import fixture
from app.api import admin
from app.services import capability_catalog, connector_oauth_registry, conversation_reads, mcp_export, mcp_servers, personal_connector


def withdrawn(key="github"):
    rows = tuple({**row, "quality": {"status": "disabled", "listed": False}}
                 if row.get("providerId") == key else row for row in capability_catalog.MCP_TEMPLATES)
    return patch.object(capability_catalog, "MCP_TEMPLATES", rows)


def personal(key="github", identity="work"):
    return {"id": identity, "name": identity, "type": "stdio", "approved": True, "enabled": False,
            "templateKey": "connector-" + key, "approvedTarget": "connector-" + key}


def provider(key="github"):
    return {"command": "soduwork-connector", "args": [key]}


def upload():
    return json.dumps({"mcpServers": {"off": provider(), "other": provider("gitlab")}}).encode()


class LocalAdmission(unittest.TestCase):
    def test_desktop_prepare_uses_trusted_old_instance_and_preserves_old_reads(self):
        raw = {**personal(), "enabled": True}
        old = personal_connector.dispatch({"action": "prepare", "spec": raw})["spec"]
        with withdrawn():
            for previous in (None, {**old, "id": "different"}, {**old, "args": ["gitlab"]}):
                with self.assertRaisesRegex(ValueError, "停用"):
                    personal_connector.dispatch({"action": "prepare", "old": previous, "spec": {
                        **raw, "quality": {"status": "verified"}, **provider("gitlab")}})
            saved = personal_connector.dispatch({"action": "prepare", "old": old, "spec": {**raw, "name": "renamed"}})
            self.assertTrue(saved["summary"]["readAvailable"])
            self.assertIn("get_repository", conversation_reads.actions({**saved["spec"], "_personal": True}))
            self.assertTrue(mcp_export.personal([old], {"ids": [old["id"]]})["ok"])
            with patch.object(mcp_servers, "probe_sync", return_value={"ok": True}) as probe:
                personal_connector.dispatch({"action": "probe", "spec": old})
                probe.assert_called_once()

    def test_mixed_offline_import_only_skips_the_withdrawn_entry(self):
        request = {"rows": [], "filename": "test.json", "data": base64.b64encode(upload()).decode()}
        with withdrawn():
            preview = personal_connector.dispatch({**request, "action": "preview"})
            self.assertEqual(preview["summary"]["importable"], 1)
            self.assertIn("停用", preview["servers"][0]["errors"][0])
            imported = personal_connector.dispatch({**request, "action": "import"})
            self.assertEqual([item["spec"]["name"] for item in imported["entries"]], ["other"])
            self.assertFalse(imported["entries"][0]["spec"]["enabled"])


class HubAdmission(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        folder = tempfile.TemporaryDirectory(prefix="catalog-admission-")
        self.addCleanup(folder.cleanup)
        app, self.tokens, _, cleanup = await fixture(folder.name)
        self.addAsyncCleanup(cleanup)
        app.include_router(admin.router)
        self.http = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.addAsyncCleanup(self.http.aclose)

    async def request(self, route, method="POST", **kwargs):
        who, prefix = ("admin", "Bearer ") if route.startswith("/admin/") else ("alice", "Device ")
        return await self.http.request(method, "/api/v1" + route,
                                       headers={"Authorization": prefix + self.tokens[who]}, **kwargs)

    async def test_personal_preflight_probe_upsert_and_atomic_bulk_save(self):
        path = "/mcp-servers"
        raw = personal()
        created = await self.request(path + "/upsert", json={"server": raw})
        self.assertEqual(created.status_code, 200, created.text)
        copy = {**personal(identity="copy"), "quality": {"status": "verified"}}
        with withdrawn():
            blocked = await self.request(path + "/preflight", json=copy)
            self.assertEqual(blocked.status_code, 400)
            with patch.object(mcp_servers, "probe_managed", AsyncMock()) as probe:
                result = await self.request(path + "/probe", json=copy)
                self.assertIn("停用", result.json()["error"])
                probe.assert_not_awaited()
            self.assertEqual((await self.request(path + "/upsert", json={"server": copy})).status_code, 400)
            renamed = {**raw, "name": "renamed"}
            rejected = await self.request(path, "PUT", json={"servers": [renamed, copy]})
            self.assertEqual(rejected.status_code, 400)
            unchanged = (await self.request(path, "GET")).json()["personal"]
            self.assertEqual([row["name"] for row in unchanged], ["work"])
            edited = await self.request(path + "/upsert", json={"server": renamed, "original": unchanged[0]})
            self.assertEqual(edited.status_code, 200, edited.text)
            sibling = personal("gitlab", "other")
            saved = await self.request(path, "PUT", json={"servers": [renamed, sibling]})
            self.assertEqual(saved.status_code, 200, saved.text)
            self.assertEqual((await self.request(path + "/preflight", json=renamed)).status_code, 200)
            switch = await self.request(path, "PUT", json={"servers": [renamed, personal(identity="other")]})
            self.assertEqual(switch.status_code, 400)

    async def test_oauth_rejects_new_instances_before_issuing_a_login_url(self):
        created = await self.request("/mcp-servers/upsert", json={"server": personal("gmail")})
        self.assertEqual(created.status_code, 200, created.text)
        with withdrawn("gmail"), patch.object(connector_oauth_registry, "application",
                                               side_effect=ValueError("offline fixture")) as application:
            path = "/mcp-servers/oauth/start"
            new = await self.request(path, json={"provider": "gmail", "connectorId": "new"})
            self.assertEqual(new.status_code, 400)
            self.assertIn("停用", new.json()["detail"])
            application.assert_not_called()
            old = await self.request(path, json={"provider": "gmail", "connectorId": "work"})
            self.assertEqual(old.json()["detail"], "offline fixture")
            application.assert_called_once_with("gmail")

    async def test_company_command_without_template_and_legacy_edit(self):
        path = "/admin/mcp-servers"
        raw = {"id": "company", "name": "shared", **provider(), "enabled": False}
        created = await self.request(path + "/upsert", json={"server": raw})
        self.assertEqual(created.status_code, 200, created.text)
        original = created.json()["servers"][0]
        copy = {**raw, "id": "copy", "name": "copy", "args": "github", "templateKey": "connector-gitlab"}
        with withdrawn():
            with patch.object(mcp_servers, "probe_managed", AsyncMock(return_value={"ok": True})) as probe:
                self.assertFalse((await self.request(path + "/probe", json=copy)).json()["ok"])
                probe.assert_not_awaited()
                self.assertTrue((await self.request(path + "/probe", json=original)).json()["ok"])
                probe.assert_awaited_once()
            blocked = await self.request(path + "/upsert", json={"server": copy})
            self.assertEqual(blocked.status_code, 409)
            result = await self.request(path + "/upsert", json={"server": {**raw, "name": "changed"},
                                                                  "original": original})
            self.assertEqual(result.status_code, 200, result.text)
            custom = {"id": "custom", "name": "custom", "command": "custom-mcp", "args": ["github"],
                      "templateKey": "connector-github", "enabled": False}
            self.assertEqual((await self.request(path + "/upsert", json={"server": custom})).status_code, 200)

    async def test_company_import_preview_and_publish_agree(self):
        path = "/admin/capabilities/mcp/"
        files = {"file": ("batch.json", upload())}
        with withdrawn():
            preview = await self.request(path + "preflight", files=files)
            self.assertEqual(preview.json()["summary"]["importable"], 1)
            imported = await self.request(path + "import", files=files)
            self.assertEqual(imported.status_code, 200, imported.text)
            rows = (await self.request("/admin/mcp-servers", "GET")).json()["servers"]
            self.assertEqual([row["name"] for row in rows], ["other"])


if __name__ == "__main__":
    unittest.main()
