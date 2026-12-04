"""Cross-device cloud conversation E2E using the real Hub and Runner fixture."""
import json
import unittest

import test_conversation_handoffs as fixture
from app import db, models
from app.api import cloud_conversations, conversation_projects
from app.services import device_auth, runner_hub


class CloudConversationE2ETests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.fixture = fixture.HandoffTests("test_security_two_phase_real_execution_and_restart")
        await self.fixture.asyncSetUp()
        self.http = self.fixture.http
        self.fixture.app.include_router(cloud_conversations.router)
        self.fixture.app.include_router(conversation_projects.router)

    async def asyncTearDown(self):
        await self.fixture.asyncTearDown()

    async def create(self, request_id, **changes):
        body = {"sessionId": "cloud-" + request_id, "agentId": "codex", "model": "",
                "title": "Cross-device E2E", "text": "CLOUD_NEW_TEST: create a report",
                "requiredSkills": [], **changes}
        return await self.http.post("/api/v1/cloud-conversations/" + request_id,
            data={"options": json.dumps(body)})

    async def test_mobile_to_work_computer_directory_and_transcript(self):
        """Mobile submission is executed and replayed from a same-account desktop."""
        from app.automation_models import RunnerNode

        desktop = models.Client(id="u-e2e-desktop", user_ref=self.fixture.owner.id,
                                auth_state="active")
        async with db.SessionLocal() as session:
            session.add(desktop)
            node = await session.get(RunnerNode, "cloud")
            node.client_id = desktop.id
            await session.commit()

        runner = self.fixture.runner
        runner.client_id = desktop.id
        runner.tags = [runner_hub.CLIENT_TAG]

        targets = await self.http.get("/api/v1/conversation-handoffs/targets?agentId=codex")
        self.assertEqual(targets.status_code, 200, targets.text)
        target = next((item for item in targets.json()["targets"]
                       if item.get("runnerKind") == "work-computer"), None)
        self.assertIsNotNone(target, targets.text)
        self.assertEqual(target["runnerId"], runner.id)

        mobile_request = await self.create(
            "mobile-work-computer-e2e",
            targetRunnerId=target["runnerId"],
            targetRunnerKind="work-computer",
            text="CLOUD_NEW_TEST: create the report on my work computer",
        )
        self.assertEqual(mobile_request.status_code, 200, mobile_request.text)
        receipt = mobile_request.json()
        self.assertEqual(receipt["target"]["runnerId"], runner.id, receipt)
        self.assertEqual(receipt["target"]["runnerKind"], "work-computer", receipt)
        self.assertEqual(receipt["source"]["title"], "电脑会话", receipt)

        await self.fixture.complete(receipt["ref"])

        desktop_headers = {"Authorization": "Device " + device_auth.issue_session(desktop)[0]}
        directory = await self.http.get("/api/v1/cloud-conversations", headers=desktop_headers)
        self.assertEqual(directory.status_code, 200, directory.text)
        row = next((item for item in directory.json()["chats"]
                    if item.get("taskId") == receipt["taskId"]), None)
        self.assertIsNotNone(row, directory.text)
        self.assertEqual(row["ref"], receipt["ref"], row)
        self.assertEqual(row["runnerKind"], "work-computer", row)
        self.assertEqual(row["title"], "电脑会话", row)
        self.assertTrue(row["titleFromContent"])
        self.assertTrue(row["remoteProjection"], row)
        self.assertFalse(row["readOnly"], row)
        self.assertTrue(row["canContinue"], row)
        self.assertTrue(row["canSend"], row)

        follow = await self.http.post(
            f'/api/v1/tasks/{receipt["taskId"]}/ai-say',
            headers=desktop_headers,
            json={"text": "Continue the report from desktop.", "messageId": "desktop-follow-up"},
        )
        self.assertEqual(follow.status_code, 200, follow.text)
        self.assertEqual(follow.json()["delivery"], "accepted", follow.text)
        await self.fixture.complete(receipt["ref"])

        replay = await self.http.get(
            f'/api/v1/tasks/{receipt["taskId"]}/ai-session?ref={receipt["ref"]}',
            headers=desktop_headers,
        )
        self.assertEqual(replay.status_code, 200, replay.text)
        users = [item for item in replay.json()["items"] if item.get("kind") == "user"]
        self.assertEqual([item["text"] for item in users],
                         ["CLOUD_NEW_TEST: create the report on my work computer",
                          "Continue the report from desktop."], replay.text)

        # Group membership may disappear while the execution and its transcript remain on their origin.
        projects = "/api/v1/conversation-projects"
        project = projects + "/project-cross-device"
        member = "cloud-task:" + receipt["taskId"]
        created = await self.http.put(project, json={"name": "Mobile group", "chatIds": [member],
                                                     "keepEmpty": True, "revision": 0})
        self.assertEqual(created.status_code, 200, created.text)
        shown = await self.http.get(projects, params={"includeEmpty": "true"}, headers=desktop_headers)
        self.assertIn(member, next(p for p in shown.json()["items"] if p["id"] == "project-cross-device")["chatIds"])
        removed = await self.http.put(project, headers=desktop_headers,
                                      json={"name": "Mobile group", "revision": created.json()["revision"],
                                            "deleted": True, "chatIds": []})
        self.assertEqual(removed.status_code, 200, removed.text)
        phone_projects = (await self.http.get(projects, params={"includeEmpty": "true"})).json()["items"]
        tombstone = next(p for p in phone_projects if p["id"] == "project-cross-device")
        self.assertTrue(tombstone["deleted"])
        self.assertEqual(tombstone["chatIds"], [])
        after = await self.http.get("/api/v1/cloud-conversations")
        self.assertEqual(after.status_code, 200, after.text)
        restored = next(item for item in after.json()["chats"] if item["taskId"] == row["taskId"])
        self.assertEqual((restored["sessionId"], restored["ref"], restored["target"]["runnerId"]),
                         (row["sessionId"], receipt["ref"], runner.id))
        phone_replay = await self.http.get(
            f'/api/v1/tasks/{receipt["taskId"]}/ai-session?ref={restored["ref"]}')
        self.assertEqual(phone_replay.status_code, 200, phone_replay.text)
        self.assertEqual([i for i in phone_replay.json()["items"] if i.get("kind") == "user"], users)

        async def activity():
            found = await self.http.get("/api/v1/cloud-conversations", headers=desktop_headers)
            self.assertEqual(found.status_code, 200, found.text)
            return next(it["at"] for it in found.json()["chats"] if it["taskId"] == receipt["taskId"])

        advanced = await activity()
        self.assertGreater(advanced, row["at"])
        repeated = await self.http.post(
            f'/api/v1/tasks/{receipt["taskId"]}/ai-say', headers=desktop_headers,
            json={"text": "Continue the report from desktop.", "messageId": "desktop-follow-up"},
        )
        self.assertTrue(repeated.json()["duplicate"], repeated.text)
        self.assertEqual(await activity(), advanced)
        await self.http.get(f'/api/v1/tasks/{receipt["taskId"]}/ai-session', headers=desktop_headers)
        self.assertEqual(await activity(), advanced)
        legacy = await self.http.post(f'/api/v1/tasks/{receipt["taskId"]}/ai-say',
                                      headers=desktop_headers, json={"text": "Legacy client follow-up."})
        self.assertEqual(legacy.status_code, 200, legacy.text)
        self.assertGreater(await activity(), advanced)

        # SQLite server defaults and ORM writes can encode the same second
        # differently. An opaque cursor must advance past either representation.
        from datetime import datetime
        from sqlalchemy import func, update
        original_time = datetime(2020, 1, 1)
        for name in ("directory-second", "directory-third"):
            sibling = await self.create(name, targetRunnerId=target["runnerId"],
                                        targetRunnerKind="work-computer")
            self.assertEqual(sibling.status_code, 200, sibling.text)
            async with db.SessionLocal() as session:
                await session.execute(update(models.Task).where(models.Task.id == sibling.json()["taskId"])
                                      .values(updated_at=func.current_timestamp() if name.endswith("second")
                                              else original_time))
                await session.commit()
        expected = (await self.http.get("/api/v1/cloud-conversations", headers=desktop_headers)).json()
        observed = []
        cursor = ""
        for _ in expected["chats"]:
            result = await self.http.get("/api/v1/cloud-conversations", headers=desktop_headers,
                                         params={"limit": 1, "cursor": cursor})
            self.assertEqual(result.status_code, 200, result.text)
            page = result.json()
            observed.extend(it["taskId"] for it in page["chats"])
            cursor = page["nextCursor"]
            if not page["hasMore"]:
                break
        self.assertFalse(cursor)
        self.assertEqual(observed, [it["taskId"] for it in expected["chats"]])

        foreign_headers = {"Authorization": "Device " + self.fixture.other_token}
        foreign_directory = await self.http.get("/api/v1/cloud-conversations", headers=foreign_headers)
        self.assertEqual(foreign_directory.status_code, 200, foreign_directory.text)
        self.assertFalse(any(item.get("taskId") == receipt["taskId"]
                             for item in foreign_directory.json()["chats"]), foreign_directory.text)


if __name__ == "__main__":
    unittest.main()
