"""Hub review through the ASGI admin API and an actual device lease against synthetic PPM."""
import asyncio
import json
import os
import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

if __name__ == "__main__" and sys.argv[1:] in (["--browser"], ["--peer-release"]):
    import secrets
    os.environ.update(AUTH_SECRET=secrets.token_hex(32), DATABASE_URL="sqlite+aiosqlite:///:memory:")

from sqlalchemy import select

from test_connector_read_channel import FIXTURES, GraphFixture, peer
from app import models
from app.api import connector_reviews
from app.auth import sign_token
from app.services import connector_reviews as review_service, mcp_read_schema

ROOT = "/api/v1/admin/connector-reviews"


class Reviews(GraphFixture):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.enterContext(patch.dict(os.environ, SODUWORK_CONNECTOR_CATALOG_REQUIRED="1"))
        self.app.include_router(connector_reviews.router)
        async with self.sessions() as session:
            session.add(models.Role(id="author-role", name="author", permissions=["integration.manage"]))
            for name in ("reviewer", "author", "other"):
                session.add(models.User(id=name, username=name, display_name=name,
                                        is_super=name == "reviewer", role_id="author-role"))
                self.tokens[name] = sign_token(name)
            await session.commit()
        self.body = {"source": json.dumps(self.declaration, ensure_ascii=False)}

    def browser_fixture(self, site="ppm"):
        self.browser_source = (FIXTURES / (site + ".browser.json")).read_text(encoding="utf-8")
        self.browser = json.loads(self.browser_source)
        self.body = {"source": self.browser_source}
        self.evidence = Path(self.temp.name) / "browser-replays.json"
        self.enterContext(patch.dict(os.environ, SODUWORK_BROWSER_REVIEW_FILE=str(self.evidence)))
        self.entry = {"site": site, "definition": mcp_read_schema.digest(["definition-alpha1", self.browser]),
                      "replayDigest": "e" * 64, "expiresAt": "2099-01-01T00:00:00Z"}
        self.deploy_evidence(self.entry)

    def deploy_evidence(self, *entries):
        self.evidence.write_text(json.dumps({"version": 1, "entries": entries}), encoding="utf-8")
        self.evidence.chmod(0o600)

    async def api(self, path="", body=None, who="admin", status=200):
        headers = {"Authorization": "Bearer " + self.tokens[who]} if who else {}
        response = await self.http.request("GET" if body is None else "POST", ROOT + path,
                                           headers=headers, json=body)
        self.assertEqual(response.status_code, status, response.text[:500])
        if status == 200:
            self.assertEqual(response.headers.get("cache-control"), "no-store")
        self.assertNotRegex(response.text, r"fixture-(subject|app-key)|synthetic-access|X-MCP-Key|/api/mcp|readMapping")
        return response.json()

    async def submit(self, who="admin"):
        return await self.api("/submit", self.body, who)

    async def decide(self, row, action, *, who="reviewer", note="", status=200, **extra):
        return await self.api("/" + row["id"] + "/decision",
                              {"revision": row["revision"], "action": action, "note": note, **extra}, who, status)

    async def release(self, row):
        checked = await self.decide(row, "approve")
        full = await self.api("/" + checked["id"])
        target, = full["targets"]
        return await self.decide(checked, "publish", targetId=target["targetId"])

    async def blocked(self):
        self.assertEqual((await self.post("resolve", self.base))["code"], "AUTH_POLICY_REQUIRED")

    async def test_device_catalog_pins_the_current_release_and_never_uses_legacy_fallback(self):
        with patch.dict(os.environ, SODUWORK_CONNECTOR_CATALOG_REQUIRED="0"):
            self.assertEqual(await self.post("catalog", {}), {"ok": True, "items": []})
        pending = await self.submit()
        self.assertEqual((await self.post("catalog", {}))["items"], [])
        published = await self.release(pending)
        row, = (await self.post("catalog", {}))["items"]
        self.assertEqual(set(row), {"id", "version", "definition", "revision"})
        self.assertEqual(row["id"], self.declaration["id"])
        self.assertEqual(row["definition"], self.base["definition"])
        pin = {key: row[key] for key in ("definition", "revision")}
        self.assertEqual(await self.post("declaration", pin), {"ok": True, "declaration": self.declaration})
        self.assertEqual((await self.post("catalog", pin))["code"], "INVALID_ARGUMENT")
        self.assertEqual((await self.post("declaration", row))["code"], "INVALID_ARGUMENT")
        self.assertEqual((await self.post("declaration", dict(pin, revision="a" * 64)))["code"], "STALE_BINDING")
        reply = await self.http.post("/api/v1/connector-reads/catalog", json={},
                                     headers={"Authorization": "Device " + self.tokens["alice"]})
        self.assertEqual(reply.status_code, 401)
        offline = await self.decide(published, "offline", note="暂停")
        self.assertEqual((await self.post("catalog", {}))["items"], [])
        self.assertEqual((await self.post("declaration", pin))["code"], "STALE_BINDING")
        target, = (await self.api("/" + published["id"]))["targets"]
        await self.decide(offline, "publish", targetId=target["targetId"])
        revised, = (await self.post("catalog", {}))["items"]
        self.assertNotEqual(row["revision"], revised["revision"])
        self.assertEqual((await self.post("declaration", pin))["code"], "STALE_BINDING")
        self.publish_review()
        self.assertEqual((await self.post("catalog", {}))["items"], [])
        self.assertEqual(self.server.messages, [])

    async def test_device_catalog_requires_the_current_account_to_be_a_mapping_subject(self):
        self.review["subjects"][0]["owner"] = "bob"
        self.publish_review()
        await self.release(await self.submit())
        self.assertEqual((await self.post("catalog", {}))["items"], [])
        self.assertEqual((await self.post("declaration", {"definition": self.base["definition"],
                                                         "revision": "a" * 64}))["code"], "STALE_BINDING")

    async def test_browser_metadata_only_publication_and_revocation(self):
        self.browser_fixture()
        for changed in ({"site": "unknown"}, {"fields": ["status", "id"]}, {"actions": ["submit"]},
                        {"replayDigest": "e" * 64}, {"url": "https://fixture.invalid"}):
            await self.api("/submit", {"source": json.dumps({**self.browser, **changed})}, status=400)
        checked = await self.api("/preflight", self.body)
        self.assertEqual(checked["report"]["definition"], self.entry["definition"])
        self.assertEqual((await self.api())["items"], [])
        with patch.dict(os.environ, SODUWORK_CONNECTOR_READS="0", SODUWORK_CONNECTOR_MCP="0"):
            pending = await self.submit("author")
            path = "/" + pending["id"]
            self.assertEqual((pending["driver"], pending["site"]), ("browser.read/1", "ppm"))
            self.assertEqual((await self.api())["items"][0]["site"], "ppm")
            await self.decide(pending, "approve", who="author", status=403)
            approved = await self.decide(pending, "approve")
            target, = (await self.api(path))["targets"]
            self.assertEqual(target["replayDigest"], self.entry["replayDigest"])
            self.assertEqual(target["environment"], "synthetic")
            self.assertNotIn("subjectCount", target)
            self.assertFalse(target["active"])
            await self.decide(approved, "publish", targetId=target["targetId"], who="author", status=403)
            published = await self.decide(approved, "publish", targetId=target["targetId"])
            self.assertTrue((await self.api(path))["targets"][0]["active"])
        async with self.sessions() as session:
            row = await session.get(models.ConnectorReview, published["id"])
            self.assertIsNone(row.legacy_targets)
            self.assertEqual(row.browser_policy["version"], 1)
            self.assertEqual(row.browser_policy["replayDigest"], target["replayDigest"])
            for required in ("0", "1"):
                with patch.dict(os.environ, SODUWORK_CONNECTOR_CATALOG_REQUIRED=required):
                    self.assertIsNone(await review_service.publication(
                        session, row.connector_id, row.definition, row.provider, bytes.fromhex(row.target_id)))
        self.assertFalse((await self.post("resolve", {**self.base, "definition": published["definition"]}))["ok"])
        await self.blocked()
        offline = await self.decide(published, "offline", note="停用")
        self.assertFalse((await self.api(path))["targets"][0]["active"])
        await self.decide(published, "revoke", status=409, note="旧版本")
        published = await self.decide(offline, "publish", targetId=target["targetId"])
        revoked = await self.decide(published, "revoke", note="紧急停止")
        await self.decide(revoked, "publish", targetId=target["targetId"], status=409)
        await self.api("/submit", self.body, status=409)
        self.assertEqual([entry["action"] for entry in (await self.api(path))["events"]],
                         ["submit", "approve", "publish", "offline", "publish", "revoke"])
        async with self.sessions() as session:
            events = (await session.scalars(select(models.AuditLog).where(
                models.AuditLog.target_id == pending["id"]))).all()
            self.assertEqual(len(events), 6)
            for event in events:
                self.assertEqual(event.detail["driver"], "browser.read/1")
                self.assertNotRegex(json.dumps(event.detail), "replayDigest|declaration|expiresAt|https?://")
        self.assertEqual(self.stats()["calls"], 0)

    async def test_browser_replay_must_match_current_operator_evidence(self):
        self.browser_fixture("erp")
        approved = await self.decide(await self.submit("author"), "approve")
        path = "/" + approved["id"]
        target, = (await self.api(path))["targets"]
        self.assertNotIn(target["replayDigest"], json.dumps(await self.api(path, who="author")))
        if os.name == "posix":
            self.evidence.chmod(0o620)
            self.assertEqual((await self.api(path))["targets"], [])
        self.evidence.unlink()
        await self.decide(approved, "publish", targetId=target["targetId"], status=409)
        for raw in ("", "{", " " * 65537, '{"version":1,"entries":[],"entries":[]}',
                    json.dumps({"version": True, "entries": [self.entry]}),
                    json.dumps({"version": 1, "entries": [self.entry, self.entry]})):
            self.evidence.write_text(raw, encoding="utf-8")
            self.assertEqual((await self.api(path))["targets"], [])
        for change in ({"site": "ppm"}, {"definition": "b" * 64}, {"expiresAt": "2020-01-01T00:00:00Z"},
                       {"expiresAt": "2099-02-29T00:00:00Z"}, {"expiresAt": 1}, {"replayDigest": "x" * 64},
                       {"replayDigest": {}}, {"extra": "unexpected"}):
            self.deploy_evidence({**self.entry, **change})
            self.assertEqual((await self.api(path))["targets"], [])
            await self.decide(approved, "publish", targetId=target["targetId"], status=409)
        self.deploy_evidence({**self.entry, "replayDigest": "d" * 64})
        await self.decide(approved, "publish", targetId=target["targetId"], status=409)
        current, = (await self.api(path))["targets"]
        self.assertNotEqual(target["targetId"], current["targetId"])
        published = await self.decide(approved, "publish", targetId=current["targetId"])
        self.assertTrue((await self.api(path))["targets"][0]["active"])
        self.deploy_evidence(self.entry)
        self.assertFalse((await self.api(path))["targets"][0]["active"])
        self.evidence.unlink()
        self.assertEqual((await self.api(path))["targets"], [])
        await self.decide(published, "revoke", note="证据失效")
        self.assertEqual(self.stats()["calls"], 0)

    async def test_browser_preflight_rejects_a_colliding_legacy_mcp_deployment(self):
        self.browser_fixture()
        self.declaration["id"] = self.browser["id"]
        self.review["definition"] = mcp_read_schema.digest(["definition-alpha1", self.declaration])
        self.publish_review()
        with patch.dict(os.environ, SODUWORK_CONNECTOR_CATALOG_REQUIRED="0"):
            await self.api("/preflight", self.body, status=409)
            await self.api("/submit", self.body, status=409)
        self.assertEqual((await self.api())["items"], [])

    async def test_browser_recheck_rejects_a_stale_recipe(self):
        self.browser_fixture()
        approved = await self.decide(await self.submit(), "approve")
        path = "/" + approved["id"]
        target, = (await self.api(path))["targets"]
        async with self.sessions() as session:
            row = await session.get(models.ConnectorReview, approved["id"])
            row.report = {**row.report, "recipeDigest": "f" * 64}
            await session.commit()
        changed = await self.api(path)
        self.assertFalse(changed["targets"])
        await self.decide(changed, "publish", targetId=target["targetId"], status=409)
        await self.decide(changed, "revoke", note="适配指纹不匹配")

    async def test_unpublished_history_pins_browser_site_for_preflight_and_submission(self):
        self.browser_fixture()
        erp = json.loads((FIXTURES / "erp.browser.json").read_text(encoding="utf-8"))
        for action in ("reject", "withdraw"):
            connector_id = "example." + action + ".browser"
            self.body = {"source": json.dumps({**self.browser, "id": connector_id})}
            pending = await self.submit("author")
            actor = "reviewer" if action == "reject" else "author"
            await self.decide(pending, action, who=actor, note="调整范围")
            for alternate in (erp, self.declaration):
                data = {"source": json.dumps({**alternate, "id": connector_id})}
                await self.api("/preflight", data, who="other", status=409)
                await self.api("/submit", data, who="other", status=409)
            again = await self.api("/preflight", self.body, who="author")
            self.assertFalse(again["firstSubmission"])
            self.assertEqual((await self.submit("author"))["site"], "ppm")

    async def test_browser_scope_upgrade_cannot_change_driver_or_site(self):
        self.browser_fixture()
        narrow = {**self.browser, "fields": ["status"]}
        self.body = {"source": json.dumps(narrow)}
        self.deploy_evidence({**self.entry, "definition": mcp_read_schema.digest(["definition-alpha1", narrow])})
        first = await self.release(await self.submit("author"))
        for other in (self.declaration, json.loads((FIXTURES / "erp.browser.json").read_text(encoding="utf-8"))):
            changed = {**other, "id": narrow["id"], "version": "0.2.0"}
            await self.api("/submit", {"source": json.dumps(changed)}, status=409)
        broader = {**self.browser, "version": "0.2.0"}
        self.body = {"source": json.dumps(broader)}
        second = await self.submit("author")
        path = "/" + second["id"]
        detail = await self.api(path)
        self.assertEqual(detail["report"]["previousDefinition"], first["definition"])
        self.assertTrue(detail["report"]["scopeExpanded"])
        self.assertEqual(detail["report"]["addedFields"], ["view_summary.date"])
        self.assertEqual(detail["targets"], [])
        self.assertTrue((await self.api(path, who="author"))["report"]["comparisonHidden"])
        self.deploy_evidence({**self.entry, "definition": second["definition"]})
        await self.release(second)
        self.assertEqual((await self.api("/" + first["id"]))["status"], "superseded")
        self.assertEqual(self.stats()["calls"], 0)

    async def test_evidence_removed_while_waiting_for_release_lock_keeps_previous_active(self):
        self.browser_fixture()
        first = await self.release(await self.submit("author"))
        self.body = {"source": json.dumps({**self.browser, "version": "0.2.0"})}
        second = await self.decide(await self.submit("author"), "approve")
        self.deploy_evidence(self.entry, {**self.entry, "definition": second["definition"]})
        target, = (await self.api("/" + second["id"]))["targets"]
        async with self.sessions() as session:
            reviewer = await session.get(models.User, "reviewer")
            scalar = session.scalar

            async def rotate_on_lock(query):
                result = await scalar(query)
                if isinstance(result, models.ConnectorReview) and result.id == first["id"]:
                    self.deploy_evidence(self.entry)
                return result

            with patch.object(session, "scalar", rotate_on_lock):
                with self.assertRaises(review_service.Conflict):
                    await review_service.decide(session, reviewer, second["id"], {
                        "action": "publish", "revision": second["revision"], "targetId": target["targetId"]})
            await session.rollback()
        previous = await self.api("/" + first["id"])
        self.assertEqual(previous["status"], "published")
        self.assertTrue(previous["targets"][0]["active"])
        candidate = await self.api("/" + second["id"])
        self.assertEqual(candidate["status"], "approved")
        self.assertEqual(candidate["targets"], [])

    async def test_ppm_full_release_and_emergency_revocation(self):
        checked = await self.api("/preflight", self.body)
        self.assertEqual(checked["report"]["definition"], self.base["definition"])
        self.assertEqual((await self.api())["items"], [])
        await self.blocked()
        pending = await self.submit()
        await self.blocked()
        await self.decide(pending, "approve", who="admin", status=403)
        await self.decide(pending, "reject", who="admin", note="修改", status=403)
        await self.decide(pending, "reject", status=400)
        await self.decide(pending, "publish", status=409, targetId="wrong")
        await self.api("/submit", self.body, status=409)
        rejected = await self.decide(pending, "reject", note="请复核工具用途")
        self.assertEqual(rejected["status"], "rejected")
        await self.decide(pending, "approve", status=409)
        await self.blocked()
        pending = await self.submit()
        self.assertNotEqual(pending["id"], rejected["id"])
        approved = await self.decide(pending, "approve")
        await self.blocked()
        self.assertEqual(self.stats()["calls"], 0)
        target, = (await self.api("/" + approved["id"]))["targets"]
        self.assertEqual(target["subjectCount"], 1)
        self.assertEqual(set(target["fields"]), {"product_list", "bug_list", "bug_detail"})
        published = await self.decide(approved, "publish", targetId=target["targetId"])
        self.assertEqual(published["status"], "published")
        ticket, products = await self.root()
        bugs = await self.linked(ticket, products)
        self.assertTrue(bugs["ok"], bugs)
        bug = await self.linked(ticket, bugs["value"], tool="bug_detail")
        self.assertTrue(bug["ok"], bug)
        self.assertTrue(self.stats()["dual"])
        self.assertEqual(self.stats()["calls"], 3)
        await self.decide(published, "revoke", status=400)
        revoked = await self.decide(published, "revoke", note="紧急停用")
        await self.decide(revoked, "publish", targetId=target["targetId"], status=409)
        await self.blocked()
        cached = await self.post("result", {**ticket, "resultRef": products["resultRef"]})
        self.assertFalse(cached["ok"])
        self.assertEqual(self.stats()["calls"], 3)
        detail = await self.api("/" + revoked["id"])
        self.assertEqual([e["action"] for e in detail["events"]], ["submit", "approve", "publish", "revoke"])
        async with self.sessions() as session:
            events = (await session.scalars(select(models.AuditLog).where(
                models.AuditLog.target_id == revoked["id"]).order_by(models.AuditLog.at))).all()
            self.assertEqual([e.actor_id for e in events], ["admin", "reviewer", "reviewer", "reviewer"])
            self.assertFalse(any("declaration" in e.detail for e in events))
        await self.api("/submit", self.body, status=409)

    async def test_auth_scope_and_withdrawal(self):
        await self.api(who=None, status=401)
        await self.api(who="ordinaryUser", status=403)
        await self.api("/preflight", self.body, "ordinaryUser", 403)
        with patch.dict(os.environ, SODUWORK_CONNECTOR_CATALOG_REQUIRED="0"):
            legacy = await self.submit("author")
            await self.decide(legacy, "withdraw", who="author")
            self.assertTrue((await self.post("resolve", self.base))["ok"])
        pending = await self.submit("author")
        self.assertTrue(pending["canWithdraw"])
        self.assertFalse(pending["canManage"])
        self.assertEqual((await self.api(who="other"))["items"], [])
        await self.api("/" + pending["id"], who="other", status=404)
        self.assertFalse((await self.api("/" + pending["id"], who="author"))["targets"])
        await self.decide(pending, "approve", who="author", status=403)
        await self.decide(pending, "withdraw", status=403)
        withdrawn = await self.decide(pending, "withdraw", who="author")
        await self.decide(withdrawn, "approve", status=409)
        approved = await self.decide(await self.submit("author"), "approve")
        await self.decide(approved, "revoke", who="author", note="退回", status=403)
        await self.decide(approved, "publish", who="author", targetId="a", status=403)

    async def test_review_search_preserves_visible_history_counts_and_submission_order(self):
        # Include equal submission times, historical versions and a provider
        # that should not be discoverable by the author through search.
        submitted = datetime(2024, 1, 1, tzinfo=timezone.utc)
        async with self.sessions() as session:
            for n in range(1000):
                session.add(models.ConnectorReview(
                    id=f"row-{n:04}", connector_id=f"example.{n}", version="2.0.1", definition="a" * 64,
                    submitted_by="author" if n % 2 else "other", submitter_name="Test_Name" if n == 1 else "Writer",
                    driver="browser.read/1" if n == 999 else "mcp.http/1", site="erp" if n == 999 else "",
                    status="superseded" if n < 5 else "rejected", submitted_at=submitted,
                    report={}, declaration={}, provider="hidden-provider", events=[{"note": "detail only"}]))
            await session.commit()
        first = await self.api("/search", {"limit": 10}, "author")
        self.assertEqual(first["total"], 500)
        self.assertEqual(first["counts"], {"all": 500, "rejected": 498, "superseded": 2})
        self.assertEqual(first["anchor"], "row-0999")
        self.assertNotIn("hidden-provider", json.dumps(first))
        self.assertNotIn("detail only", json.dumps(first))
        self.assertEqual([r["id"] for r in first["items"]], [f"row-{n:04}" for n in range(999, 979, -2)])
        newest = await self.submit("author")
        later = await self.api("/search", {"limit": 10, "page": 2, "anchor": first["anchor"]}, "author")
        self.assertEqual(later["total"], first["total"])
        self.assertEqual([r["id"] for r in later["items"]], [f"row-{n:04}" for n in range(979, 959, -2)])
        last = await self.api("/search", {"page": 1001, "limit": 10}, "author")
        self.assertEqual((last["total"], last["page"], len(last["items"])), (501, 51, 1))
        self.assertEqual(last["items"][0]["id"], "row-0001")
        maximal = await self.api("/search", {"page": 2**31 - 1, "limit": 100}, "other")
        self.assertEqual((maximal["total"], maximal["page"], len(maximal["items"])), (500, 5, 100))
        empty = await self.api("/search", {"page": 2, "status": "approved"}, "author")
        self.assertEqual((empty["total"], empty["page"], empty["items"], empty["counts"]["all"]), (0, 1, [], 501))
        pending = await self.api("/search", {"status": "pending", "source": "mcp.http/1"}, "author")
        self.assertEqual((pending["counts"]["all"], pending["total"]), (500, 1))
        self.assertEqual(pending["items"][0]["id"], newest["id"])
        for who, query, total in [
            ("author", {"q": "hidden-provider"}, 0), ("reviewer", {"q": "HIDDEN-provider"}, 1000),
            ("author", {"q": "_"}, 1), ("author", {"q": "%"}, 0),
            ("author", {"q": "erp"}, 1), ("author", {"q": "  test_naMe  "}, 1),
            ("author", {"q": "网页", "labels": ["browser.read/1"]}, 1),
            ("author", {"source": "browser.read/1", "status": "rejected"}, 1),
            ("other", {"source": "browser.read/1"}, 0),
        ]:
            result = await self.api("/search", query, who)
            self.assertEqual(result["total"], total)
            self.assertEqual(len(result["items"]), min(30, total))
        await self.api("/search", {"anchor": "row-0999"}, "other", status=400)

    async def test_review_search_treats_unicode_names_and_punctuation_as_literal_text(self):
        async with self.sessions() as session:
            author = await session.get(models.User, "author")
            author.display_name = "Émile [A+B] 范例 Ω"
            await session.commit()
        row = await self.submit("author")
        for term in ("émile", "ÉMILE [a+b]", "[A+B]", "范例 ω"):
            result = await self.api("/search", {"q": term}, "author")
            self.assertEqual([item["id"] for item in result["items"]], [row["id"]])
        self.assertEqual((await self.api("/search", {"q": ".*"}, "author"))["total"], 0)

    async def test_review_search_keeps_the_last_page_consistent_during_approval(self):
        first = await self.submit("author")
        self.browser_fixture("erp")
        second = await self.submit("author")
        filters = {"page": 2, "limit": 1, "status": "pending"}
        before = await self.api("/search", filters, "author")
        async with self.sessions() as session:
            author = await session.get(models.User, "author")
            execute = session.execute

            async def approve_after_count(statement, *args, **kwargs):
                result = await execute(statement, *args, **kwargs)
                if "count(" in str(statement).lower():
                    await self.decide(second, "approve")
                return result

            with patch.object(session, "execute", approve_after_count):
                result = await review_service.search(session, author, filters)
        self.assertEqual(result, before)
        fresh = await self.api("/search", filters, "author")
        self.assertEqual((fresh["counts"]["pending"], fresh["total"], fresh["page"]), (1, 1, 1))
        self.assertEqual([item["id"] for item in fresh["items"]], [first["id"]])

    async def test_review_search_rejects_invalid_filters_without_echo(self):
        self.assertEqual(await self.api("/search", {"page": 9}),
                         {"items": [], "counts": {"all": 0}, "total": 0, "page": 1, "anchor": ""})
        await self.api("/search", {}, who=None, status=401)
        await self.api("/search", {}, who="ordinaryUser", status=403)
        for body in ({"limit": 0}, {"limit": 101}, {"page": False}, {"page": 0}, {"q": "x" * 129},
                     {"source": "unknown"}, {"status": "invalid"}, {"labels": ["private"]},
                     {"q": "fixture-app-key\x00"}, {"includeHidden": True}, {"anchor": "unknown"}):
            await self.api("/search", body, status=400)

    async def test_publish_blockers_are_fixed_codes_only_visible_to_admins(self):
        checked = await self.decide(await self.submit("author"), "approve")
        path = "/" + checked["id"]
        valid = await self.api(path)
        self.assertNotIn("targetIssue", valid)
        target, = valid["targets"]
        for reason, context in (
            ("READS_DISABLED", patch.dict(os.environ, SODUWORK_CONNECTOR_READS="0")),
            ("DEPLOYMENT_UNAVAILABLE", patch.object(review_service.managed_bindings, "deployment",
                                                   side_effect=ValueError("fixture-app-key"))),
            ("NO_MATCHING_MAPPING", patch.object(review_service.connector_read_policy, "unseal",
                                                side_effect=ValueError("fixture-app-key"))),
            ("APPLICATION_UNAVAILABLE", patch.object(review_service.managed_bindings, "application",
                                                    side_effect=ValueError("fixture-app-key"))),
        ):
            with context:
                detail = await self.api(path)
                self.assertEqual((detail["targets"], detail["targetIssue"]), ([], reason))
                self.assertNotIn("targetIssue", await self.api(path, who="author"))
                await self.decide(checked, "publish", targetId=target["targetId"], status=409)
        published = await self.decide(checked, "publish", targetId=target["targetId"])
        self.assertEqual(published["status"], "published")

    async def test_untrusted_sources_and_notes_do_not_persist(self):
        for body in ({"source": self.body["source"].replace("{", '{"id":"example.ppm",', 1)},
                     {"source": " " * 65537}, {"source": "null"}, {"source": "{}"},
                     {**self.body, "readMapping": "fixture-app-key"},
                     {"source": json.dumps({**self.declaration, "secret": "fixture-app-key"})}):
            await self.api("/submit", body, status=400)
        self.assertEqual((await self.api())["items"], [])
        pending = await self.submit()
        for note in ("a" * 301, "token=fixture-app-key", ["note"]):
            await self.decide(pending, "reject", note=note, status=400)
        await self.decide(pending, "approve", unexpected=True, status=400)
        detail = await self.api("/" + pending["id"])
        self.assertEqual(len(detail["events"]), 1)
        self.assertEqual(detail["status"], "pending")

    async def test_live_target_drift_and_offline_republication(self):
        approved = await self.decide(await self.submit(), "approve")
        path = "/" + approved["id"]
        old, = (await self.api(path))["targets"]
        self.review["subjects"][0]["resources"] = [71]
        self.publish_review()
        await self.decide(approved, "publish", targetId=old["targetId"], status=409)
        new, = (await self.api(path))["targets"]
        published = await self.decide(approved, "publish", targetId=new["targetId"])
        self.assertTrue((await self.api(path))["targets"][0]["active"])
        offline = await self.decide(published, "offline", note="暂停")
        await self.blocked()
        published = await self.decide(offline, "publish", targetId=new["targetId"])
        self.assertGreater(published["revision"], offline["revision"])
        self.publish_review()
        await self.blocked()
        self.assertFalse((await self.api(path))["targets"][0]["active"])

    async def test_replacing_version_is_atomic_and_comparison_uses_last_release(self):
        active = await self.release(await self.submit())
        previous = self.item
        self.item = {**previous, "id": "extended"}
        self.item.pop("readMapping")
        self.prepare_graph("ppm.extended.connector.json")
        self.publish_review(previous)
        self.body = {"source": json.dumps(self.declaration)}
        pending = await self.submit()
        detail = await self.api("/" + pending["id"])
        self.assertEqual(detail["report"]["previousVersion"], active["version"])
        self.assertEqual(detail["report"]["addedTools"], ["todo_list"])
        self.assertTrue(detail["report"]["scopeExpanded"])
        self.assertTrue((await self.post("resolve", self.base))["ok"])
        await self.release(pending)
        await self.blocked()
        old = await self.api("/" + active["id"])
        self.assertEqual(old["status"], "superseded")
        self.assertEqual(old["events"][-1]["action"], "supersede")
        await self.decide(old, "publish", targetId="old", status=409)

    async def test_session_and_permissions_revoked_during_upload(self):
        async def send(who, path, body, mutation, expected):
            async def stream():
                async with self.sessions() as session:
                    await mutation(session)
                    await session.commit()
                yield json.dumps(body).encode()

            response = await self.http.post(ROOT + path, content=stream(), headers={
                "Authorization": "Bearer " + self.tokens[who], "Content-Type": "application/json"})
            self.assertEqual(response.status_code, expected)

        async def remove_role(session):
            (await session.get(models.Role, "author-role")).permissions = []

        async def expire(session):
            (await session.get(models.User, "reviewer")).auth_version += 1

        await send("author", "/submit", self.body, remove_role, 403)
        self.assertFalse((await self.api())["items"])
        approved = await self.decide(await self.submit(), "approve")
        path = "/" + approved["id"]
        target, = (await self.api(path))["targets"]
        await send("reviewer", path + "/decision", {"action": "publish", "revision": approved["revision"],
                                                   "targetId": target["targetId"]}, expire, 401)
        self.assertEqual((await self.api(path))["status"], "approved")
        await self.blocked()

    async def test_no_incompatible_upgrade_or_revoked_candidate_replay(self):
        await self.release(await self.submit())
        self.declaration["version"] = "0.3.0"
        self.declaration["authNeeds"].reverse()
        await self.api("/preflight", {"source": json.dumps(self.declaration)}, status=409)
        self.declaration["authNeeds"].reverse()
        self.body = {"source": json.dumps(self.declaration)}
        candidate = await self.decide(await self.submit(), "approve")
        await self.decide(candidate, "revoke", note="撤销待上架版本")
        await self.api("/submit", self.body, status=409)
        await self.api("/preflight", self.body, status=409)
        self.assertTrue((await self.post("resolve", self.base))["ok"])

    async def test_late_submission_cannot_replace_a_newer_release(self):
        await self.release(await self.submit())
        late = {**self.declaration, "version": "0.2.1"}
        previous = self.item
        self.item = {**previous, "id": "extended"}
        self.item.pop("readMapping")
        self.prepare_graph("ppm.extended.connector.json")
        self.publish_review(previous)
        self.body = {"source": json.dumps(self.declaration)}
        async with self.sessions() as session:
            actor = await session.get(models.User, "author")
            flush = session.flush

            async def finish_competing_publication():
                # Let the faster submission take and vacate the unique candidate
                # slot after the first preflight, before the delayed insertion.
                await self.release(await self.submit())
                await flush()

            with patch.object(session, "flush", finish_competing_publication):
                with self.assertRaises(review_service.Conflict):
                    await review_service.prepare(session, actor, late, submit=True)
            await session.rollback()
        rows = (await self.api())["items"]
        self.assertEqual({r["version"]: r["status"] for r in rows},
                         {"0.2.0": "superseded", "0.3.0": "published"})

    async def test_concurrent_candidates_and_reviewers_have_one_winner(self):
        async def race(path, bodies):
            replies = await asyncio.gather(*(self.http.post(ROOT + path, json=body, headers={
                "Authorization": "Bearer " + self.tokens[who]}) for who, body in bodies))
            self.assertEqual(sorted(r.status_code for r in replies), [200, 409])
            return next(r.json() for r in replies if r.status_code == 200)
        pending = await race("/submit", [("author", self.body), ("other", self.body)])
        await race("/" + pending["id"] + "/decision", [
            ("admin", {"action": "approve", "revision": 1}),
            ("reviewer", {"action": "reject", "revision": 1, "note": "复核"})])
        self.assertEqual(len((await self.api("/" + pending["id"]))["events"]), 2)
        self.assertEqual(len((await self.api())["items"]), 1)


if __name__ == "__main__" and sys.argv[1:] == ["--browser"]:
    import socket
    import subprocess

    from fastapi.staticfiles import StaticFiles
    import uvicorn

    class Browser(Reviews):
        async def runTest(self):
            root = Path(__file__).resolve().parents[1]
            ui = root / "hub-frontend"
            electron = subprocess.check_output(
                ["node", "-p", "require('./client/node_modules/electron')"], cwd=root, text=True).strip()
            if os.getenv("SODUWORK_TEST_REFERENCE_UI"):
                from app.api import plugins
                self.app.include_router(plugins.router)
                self.app.include_router(plugins.run_router)

            @self.app.get("/healthz")
            async def health():
                return {"ok": True, "version": "1.15.0"}

            self.app.mount("/", StaticFiles(directory=ui / "dist", html=True))
            with socket.socket() as sock:
                sock.bind(("127.0.0.1", 0))
                port = sock.getsockname()[1]
                server = uvicorn.Server(uvicorn.Config(self.app, log_level="error", lifespan="off"))
                task = asyncio.create_task(server.serve(sockets=[sock]))
                try:
                    while not server.started:
                        if task.done():
                            await task
                            self.fail("isolated test server did not start")
                        await asyncio.sleep(.03)
                    env = {k: v for k, v in os.environ.items() if k not in {
                        "ELECTRON_RUN_AS_NODE", "NODE_OPTIONS", "CHROME_CRASHPAD_PIPE_NAME", "CHROME_CRASHPAD_PIPE_HANDLE"}}
                    proc = await asyncio.create_subprocess_exec(
                        electron, str(ui / "tests" / "connector-reviews-browser.cjs"),
                        "--user-data-dir=" + self.temp.name + "/electron",
                        env=env, cwd=ui, stdin=asyncio.subprocess.PIPE)
                    try:
                        payload = {"origin": f"http://127.0.0.1:{port}", **self.body,
                                   "upgrade": (FIXTURES / "ppm.extended.connector.json").read_text(encoding="utf-8"),
                                   "accounts": {k: self.tokens[k] for k in ("author", "admin")}}
                        self.browser_fixture()
                        payload["browserSource"] = self.browser_source
                        await asyncio.wait_for(proc.communicate(json.dumps(payload).encode()), 90)
                        self.assertEqual(proc.returncode, 0)
                    finally:
                        if proc.returncode is None:
                            proc.kill()
                            await proc.wait()
                    result = (await self.api())["items"]
                    self.assertEqual([r["status"] for r in result], ["revoked", "pending", "revoked", "rejected"])
                    self.assertEqual(result[0]["driver"], "browser.read/1")
                    await self.blocked()
                    self.assertEqual(self.stats()["calls"], 0)
                finally:
                    server.should_exit = True
                    await task

    outcome = unittest.TextTestRunner().run(Browser())
    raise SystemExit(not outcome.wasSuccessful())
elif __name__ == "__main__" and sys.argv[1:] == ["--peer-release"]:
    class PublishedPeer(Reviews):
        # The operator mapping comes from the fixture. Only declaration bytes
        # arrive from the independent author process.
        manifest = "ppm.extended.connector.json"

        async def publish_catalog(self):
            self.body = json.loads(await asyncio.to_thread(sys.stdin.readline))
            self.assertEqual(set(self.body), {"source"})
            checked = await self.api("/preflight", self.body, who="author")
            self.assertEqual(checked["report"]["definition"], self.base["definition"])
            pending = await self.submit(who="author")
            self.assertEqual((await self.post("catalog", {}))["items"], [])
            self.published = await self.release(pending)
            self.assertEqual(self.published["status"], "published")
            self.assertEqual(self.stats()["calls"], 0)

        async def withdraw_release(self):
            item = await self.decide(self.published, "offline", note="Synthetic withdrawal")
            return {"status": item["status"]}

    fixture = PublishedPeer()
    asyncio.run(peer(fixture, withdraw=fixture.withdraw_release))
elif __name__ == "__main__":
    unittest.main()
