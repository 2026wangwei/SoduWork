"""Project membership follows account identities without copying chat content."""
import asyncio
import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import AsyncMock, patch

import httpx
from fastapi import FastAPI, Request
from sqlalchemy import URL
from sqlalchemy.ext.asyncio import create_async_engine, async_sessionmaker

from app.account_conversation_models import AccountConversation, ConversationProject
from app.api import conversation_projects
from app.db import Base, get_session
from app.deps import current_client
from app.models import Client
from app.services import client_domain_events


class _ConversationProjectsTestCase(unittest.IsolatedAsyncioTestCase):
    def database_url(self):
        return "sqlite+aiosqlite:///:memory:"

    async def asyncSetUp(self):
        await client_domain_events.stop()
        self.engine = create_async_engine(self.database_url())
        self.addAsyncCleanup(self.engine.dispose)
        self.sessions = async_sessionmaker(self.engine, expire_on_commit=False)
        async with self.engine.begin() as connection:
            await connection.run_sync(lambda c: Base.metadata.create_all(c, tables=[
                AccountConversation.__table__, ConversationProject.__table__, Client.__table__]))
        async with self.sessions() as session:
            session.add_all([Client(id="pc", user_ref="alice", auth_state="active"),
                             Client(id="phone", user_ref="alice", auth_state="active"),
                             Client(id="other", user_ref="bob", auth_state="active")])
            await session.commit()
        app = FastAPI()
        app.include_router(conversation_projects.router)

        async def session():
            async with self.sessions() as value:
                yield value

        async def client(request: Request):
            return Client(id=request.headers.get("device", "pc"),
                          user_ref=request.headers.get("owner", "alice"))

        app.dependency_overrides[get_session] = session
        app.dependency_overrides[current_client] = client
        self.http = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")

    async def asyncTearDown(self):
        await client_domain_events.stop()
        await self.http.aclose()


class ConversationProjectsTests(_ConversationProjectsTestCase):
    async def test_committed_edits_wake_only_owner_devices_and_conflicts_do_not_publish(self):
        with patch("app.services.native_discovery.wake", new_callable=AsyncMock) as wake:
            response = await self.http.put("/api/v1/conversation-projects/project-one",
                                           json={"name": "One", "revision": 0, "chatIds": []})
            self.assertEqual(response.status_code, 200)
            wake.assert_not_awaited()
            await client_domain_events.flush_for_test(self.sessions)
            self.assertEqual(set(response.json()), {"id", "name", "revision", "deleted", "chatIds"})
            self.assertEqual({tuple(call.args) for call in wake.await_args_list},
                             {("pc", "alice", "conversation-projects"),
                              ("phone", "alice", "conversation-projects")})
            wake.reset_mock()
            conflict = await self.http.put("/api/v1/conversation-projects/project-one",
                                           json={"name": "Conflict", "revision": 0})
            self.assertEqual(conflict.status_code, 409)
            await client_domain_events.flush_for_test(self.sessions)
            wake.assert_not_awaited()

    async def test_failed_push_does_not_change_committed_write_response(self):
        with patch("app.services.native_discovery.wake", new_callable=AsyncMock, side_effect=OSError("offline")):
            response = await self.http.put("/api/v1/conversation-projects/project-one",
                                           json={"name": "Saved", "revision": 0, "chatIds": []})
            await client_domain_events.flush_for_test(self.sessions)
        self.assertEqual(response.status_code, 200)
        rows = (await self.http.get("/api/v1/conversation-projects")).json()["items"]
        self.assertEqual(rows[0]["name"], "Saved")

    async def save(self, body, **headers):
        return await self.http.put("/api/v1/conversation-projects/project-one", json=body, headers=headers)

    async def directory(self, **headers):
        return (await self.http.get("/api/v1/conversation-projects", headers=headers)).json()["items"]

    async def test_batch_persists_all_101_project_creations(self):
        url = "/api/v1/conversation-projects"
        before = await self.http.get(url)
        self.assertEqual(before.status_code, 200, before.text)
        self.assertEqual(before.json()["items"], [])
        edits = [{"id": f"project-{index:03d}", "name": f"Project {index}", "revision": 0}
                 for index in range(101)]
        expected = [{"id": edit["id"], "name": edit["name"], "revision": 1, "deleted": False, "chatIds": []}
                    for edit in edits]

        saved = await self.http.post(f"{url}/batch", json={
            "directoryRevision": before.json()["directoryRevision"], "edits": edits,
        })
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertCountEqual(saved.json()["items"], expected)
        readback = await self.http.get(url)
        self.assertEqual(readback.status_code, 200, readback.text)
        self.assertCountEqual(readback.json()["items"], expected)

    async def batch_fixture(self):
        url = "/api/v1/conversation-projects"
        source = await self.save({"name": "Source", "revision": 0, "chatIds": ["native", "task:move"]})
        self.assertEqual(source.status_code, 200, source.text)
        destination = await self.http.put(f"{url}/project-two", json={"name": "Destination", "revision": 0})
        self.assertEqual(destination.status_code, 200, destination.text)
        headers = {"device": "phone"}
        response = await self.http.get(url, headers=headers)
        self.assertEqual(response.status_code, 200, response.text)
        before = response.json()
        opaque = before["items"][0]["chatIds"][0]
        self.assertTrue(opaque.startswith("member:"))
        return url, headers, before, {
            "directoryRevision": before["directoryRevision"],
            "edits": [
                {"id": "project-one", "name": "Source", "revision": 1, "chatIds": [opaque]},
                {"id": "project-two", "name": "Destination", "revision": 1, "chatIds": ["task:move"]},
            ],
        }

    async def test_batch_moves_cloud_member_and_keeps_unresolved_native_member(self):
        url, headers, before, batch = await self.batch_fixture()
        response = await self.http.post(f"{url}/batch", headers=headers, json=batch)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["items"], [
            {"id": "project-one", "name": "Source", "revision": 2, "deleted": False,
             "chatIds": [before["items"][0]["chatIds"][0]]},
            {"id": "project-two", "name": "Destination", "revision": 2, "deleted": False,
             "chatIds": ["cloud-task:move"]},
        ])
        self.assertEqual([item["chatIds"] for item in await self.directory()], [["native"], ["cloud-task:move"]])

    async def test_batch_rejects_stale_project_and_keeps_owner_devices_unchanged(self):
        url, headers, before, batch = await self.batch_fixture()
        batch["edits"][1]["revision"] = 0
        await client_domain_events.flush_for_test(self.sessions)
        with patch("app.services.native_discovery.wake", new_callable=AsyncMock) as wake:
            response = await self.http.post(f"{url}/batch", headers=headers, json=batch)
            self.assertEqual(response.status_code, 409, response.text)
            await client_domain_events.flush_for_test(self.sessions)
            wake.assert_not_awaited()
        after = await self.http.get(url, headers=headers)
        self.assertEqual(after.status_code, 200, after.text)
        self.assertEqual(after.json(), before)

    async def test_batch_cannot_assign_unresolved_native_member_to_unrelated_project(self):
        url, headers, before, batch = await self.batch_fixture()
        opaque = batch["edits"][0]["chatIds"].pop()
        batch["edits"][1]["chatIds"].append(opaque)
        response = await self.http.post(f"{url}/batch", headers=headers, json=batch)
        self.assertEqual(response.status_code, 422, response.text)
        after = await self.http.get(url, headers=headers)
        self.assertEqual(after.status_code, 200, after.text)
        self.assertEqual(after.json(), before)

    async def test_batch_directory_revision_changes_when_a_native_member_is_uploaded(self):
        url, headers, before, batch = await self.batch_fixture()
        async with self.sessions() as session:
            session.add(AccountConversation(id="mirror", owner_user_id="alice", source_client_id="pc",
                                            source_session_id="native"))
            await session.commit()
        response = await self.http.post(f"{url}/batch", headers=headers, json=batch)
        self.assertEqual(response.status_code, 409, response.text)
        after = await self.http.get(url, headers=headers)
        self.assertEqual(after.status_code, 200, after.text)
        self.assertNotEqual(after.json()["directoryRevision"], before["directoryRevision"])
        self.assertEqual(after.json()["items"][0]["chatIds"], ["account:mirror", "cloud-task:move"])
        self.assertEqual(after.json()["items"][1], before["items"][1])

    async def test_sync_before_chat_upload_retains_members_and_resolves_after_upload(self):
        made = await self.save({"name": "Project", "revision": 0, "chatIds": ["native"]})
        self.assertEqual(made.status_code, 200, made.text)
        self.assertEqual(made.json()["chatIds"], ["native"])
        phone = (await self.directory(device="phone"))[0]
        self.assertTrue(phone["chatIds"][0].startswith("member:"))
        # A metadata edit never discards the PC's not-yet-uploaded chat.
        renamed = await self.save({"name": "Renamed", "revision": 1}, device="phone")
        self.assertEqual(renamed.status_code, 200, renamed.text)
        async with self.sessions() as session:
            session.add(AccountConversation(id="mirror", owner_user_id="alice", source_client_id="pc",
                                            source_session_id="native"))
            await session.commit()
        self.assertEqual((await self.directory(device="phone"))[0]["chatIds"], ["account:mirror"])
        self.assertEqual((await self.directory())[0]["chatIds"], ["native"])
        removed = await self.save({"name": "Renamed", "revision": 2, "chatIds": []}, device="phone")
        self.assertEqual(removed.status_code, 200, removed.text)
        self.assertEqual((await self.directory())[0]["chatIds"], [])

    async def test_revision_conflicts_and_explicit_tombstones_do_not_overwrite(self):
        await self.save({"name": "Original", "revision": 0, "chatIds": ["one"]})
        conflict = await self.save({"name": "Stale", "revision": 0, "chatIds": []}, device="phone")
        self.assertEqual(conflict.status_code, 409)
        self.assertEqual((await self.directory())[0]["name"], "Original")
        deleted = await self.save({"name": "Original", "revision": 1, "deleted": True})
        self.assertTrue(deleted.json()["deleted"])
        self.assertEqual(deleted.json()["revision"], 2)
        self.assertEqual((await self.directory(device="phone"))[0]["revision"], 2)

    async def test_another_account_cannot_read_or_retain_foreign_members(self):
        await self.save({"name": "Private", "revision": 0, "chatIds": ["native"]})
        opaque = (await self.directory(device="phone"))[0]["chatIds"][0]
        self.assertEqual(await self.directory(owner="bob"), [])
        denied = await self.save({"name": "Other", "revision": 0, "chatIds": [opaque]}, owner="bob")
        self.assertEqual(denied.status_code, 422)
        async with self.sessions() as session:
            session.add(AccountConversation(id="private", owner_user_id="alice", source_client_id="pc",
                                            source_session_id="native"))
            await session.commit()
        denied = await self.save({"name": "Other", "revision": 0, "chatIds": ["account:private"]}, owner="bob")
        self.assertEqual(denied.status_code, 404)

    async def test_unresolved_members_survive_explicit_membership_edits(self):
        await self.save({"name": "Project", "revision": 0, "chatIds": ["native"]})
        phone = (await self.directory(device="phone"))[0]
        changed = await self.save({"name": "Project", "revision": 1,
                                   "chatIds": phone["chatIds"] + ["task:task-one"]}, device="phone")
        self.assertEqual(changed.status_code, 200, changed.text)
        self.assertEqual((await self.directory())[0]["chatIds"], ["native", "cloud-task:task-one"])


class ConversationProjectConcurrencyTests(_ConversationProjectsTestCase):
    def database_url(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        return URL.create("sqlite+aiosqlite", database=str(Path(directory.name) / "projects.sqlite"))

    async def test_concurrent_batches_cannot_assign_the_same_member_to_disjoint_projects(self):
        url = "/api/v1/conversation-projects"
        for project in ("one", "two"):
            response = await self.http.put(f"{url}/project-{project}", json={"name": project, "revision": 0})
            self.assertEqual(response.status_code, 200, response.text)
        snapshot = await self.http.get(url)
        self.assertEqual(snapshot.status_code, 200, snapshot.text)
        revision = snapshot.json()["directoryRevision"]

        def assign(project):
            return {"directoryRevision": revision, "edits": [
                {"id": f"project-{project}", "name": project, "revision": 1, "chatIds": ["task:move"]},
            ]}

        first, second = await asyncio.gather(
            self.http.post(f"{url}/batch", json=assign("one"), headers={"device": "pc"}),
            self.http.post(f"{url}/batch", json=assign("two"), headers={"device": "phone"}),
        )
        self.assertCountEqual([first.status_code, second.status_code], [200, 409],
                              f"{first.text}\n{second.text}")
        readback = await self.http.get(url)
        self.assertEqual(readback.status_code, 200, readback.text)
        items = {item["id"]: item for item in readback.json()["items"]}
        winner, loser = ("one", "two") if first.status_code == 200 else ("two", "one")
        self.assertEqual(items[f"project-{winner}"]["chatIds"], ["cloud-task:move"])
        self.assertEqual(items[f"project-{loser}"]["chatIds"], [])
        self.assertEqual(items[f"project-{loser}"]["revision"], 1)
