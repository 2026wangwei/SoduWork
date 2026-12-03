"""Exercise interrupted native receipts through authenticated HTTP and durable SQLite.

The client must prove that its original runtime stopped before reusing a receipt.
Hub keeps the same turn identity and continues to reject duplicate scheduling.
"""
import asyncio
import copy
import unittest
from unittest.mock import AsyncMock, patch

import httpx
from fastapi import FastAPI
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

import test_collaboration_receipt_delivery as receipts
from app import automation_models  # Register foreign-key targets for standalone fixture creation.
from app.api import tasks
from app.db import get_session
from app.models import Attachment, Client, Task, TaskEvent
from app.realtime import hub
from app.services import device_auth


class ConversationTurnRestartTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.base = receipts.ReceiptDeliveryTests(
            "test_null_legacy_conversation_receipt_keeps_requirement_detail_readable")
        await self.base.asyncSetUp()
        self.publish = patch.object(hub, "publish", new_callable=AsyncMock)
        self.publish.start()
        self.scope = {"conversationId": "chat", "turnId": "turn", "executor": "native"}

    async def asyncTearDown(self):
        self.publish.stop()
        await self.base.asyncTearDown()

    async def _saved_state(self, state):
        routing = {"executionSubmissionMode": "manual", "selectedStrategy": "direct",
                   "outputContract": {"kind": "office-artifact", "deliverables": ["Explain the game rules in chat"]},
                   "conversationTurn": {**self.scope, "state": state}}
        async with self.base.sessions() as session, session.begin():
            task = await session.get(Task, "task")
            task.status = "doing"
            task.work_routing = copy.deepcopy(routing)
        return routing

    async def _restart(self):
        # Recreate transport, connection pool, and device authentication without
        # rewriting the persisted task or inventing a replacement turn.
        database_url = self.base.engine.url
        await self.base.http.aclose()
        await self.base.engine.dispose()
        self.base.engine = create_async_engine(database_url)
        self.base.sessions = async_sessionmaker(self.base.engine, expire_on_commit=False)
        app = FastAPI()
        app.include_router(tasks.router)

        async def isolated_session():
            async with self.base.sessions() as session:
                yield session

        app.dependency_overrides[get_session] = isolated_session
        self.base.http = httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://fixture")
        async with self.base.sessions() as session:
            token, _ = device_auth.issue_session(await session.get(Client, "owner"))
            self.base.headers["owner"] = {"Authorization": "Device " + token}

    async def _transition(self, action, device="owner", **changes):
        return await self.base.http.post(
            "/api/v1/tasks/task/conversation-turn", headers=self.base.headers[device],
            json={**self.scope, "action": action, **changes})

    async def test_clarification_survives_restart_and_only_one_same_chat_reply_wins(self):
        await self._saved_state("running")
        async with self.base.sessions() as session, session.begin():
            task = await session.get(Task, "task")
            task.work_routing = {**task.work_routing, "outputContract": {"deliveryForm": "files"}}
        pending = await self._transition("wait", deliveryIssue={"code": "capture_pending", "reason": "Collecting"})
        self.assertEqual(pending.status_code, 200, pending.text)
        for _ in range(2):
            paused = await self._transition("complete", awaitingClarification=True)
            self.assertEqual(paused.status_code, 200, paused.text)
            self.assertEqual(paused.json()["turn"]["state"], "awaiting_input")
            self.assertEqual(paused.json()["turn"]["requirementVersion"], 1)
            self.assertNotIn("deliveryIssue", paused.json()["turn"])
        await self._restart()
        reply = {"expectedClarificationTurnId": "turn", "turnId": "reply"}
        for invalid in ({"turnId": "unscoped"}, {**reply, "conversationId": "other"},
                        {**reply, "expectedClarificationTurnId": "older"}, {**reply, "executor": "workflow"},
                        {**reply, "expectedCompletedTurnId": "turn"}):
            denied = await self._transition("prepare", **invalid)
            self.assertEqual(denied.status_code, 409, denied.text)
        foreign = await self._transition("prepare", device="owner-other-device", **reply)
        self.assertEqual(foreign.status_code, 404, foreign.text)
        late_complete = await self._transition("complete")
        self.assertEqual(late_complete.status_code, 409, late_complete.text)
        attempts = await asyncio.gather(*(self._transition("prepare", **{**reply, "turnId": name})
                                          for name in ("reply-a", "reply-b")))
        self.assertEqual(sorted(result.status_code for result in attempts), [200, 409],
                         [result.text for result in attempts])
        accepted = next(result.json()["turn"] for result in attempts if result.status_code == 200)
        self.assertEqual(accepted["clarificationOf"], "turn")
        duplicate = await self._transition("prepare", **{**reply, "turnId": accepted["turnId"]})
        self.assertEqual(duplicate.json()["turn"], accepted)
        restarted = await self._transition("start", turnId=accepted["turnId"])
        self.assertEqual(restarted.status_code, 200, restarted.text)
        failed = await self._transition("complete", turnId=accepted["turnId"])
        self.assertEqual(failed.json()["turn"]["deliveryIssue"]["code"], "capture_failed")
        async with self.base.sessions() as session:
            events = (await session.scalars(select(TaskEvent).where(TaskEvent.kind == "conversation.turn"))).all()
            self.assertEqual(sum(event.detail.get("state") == "awaiting_input" for event in events), 1)
            self.assertEqual(sum(event.detail.get("state") == "queued" for event in events), 1)
            self.assertEqual((await session.get(Task, "task")).status, "doing")
        retry = {**reply, "turnId": "retry", "retryOfTurnId": accepted["turnId"]}
        for invalid in ({**retry, "retryOfTurnId": "another-child"}, {**retry, "expectedClarificationTurnId": "another-source"}):
            denied = await self._transition("prepare", **invalid)
            self.assertEqual(denied.status_code, 409, denied.text)
        for _ in range(2):
            queued = await self._transition("prepare", **retry)
            self.assertEqual(queued.status_code, 200, queued.text)
            self.assertEqual(queued.json()["turn"]["clarificationOf"], "turn")
            self.assertEqual(queued.json()["turn"]["retryOfTurnId"], accepted["turnId"])

    async def test_stale_or_already_delivered_turn_cannot_become_a_question_or_auto_resume(self):
        await self._saved_state("running")
        async with self.base.sessions() as session, session.begin():
            task = await session.get(Task, "task")
            task.work_routing = {**task.work_routing, "conversationTurn": {
                **task.work_routing["conversationTurn"], "requirementVersion": 1}}
            task.requirement_version = 2
        stale = await self._transition("complete", awaitingClarification=True)
        self.assertEqual(stale.status_code, 409, stale.text)
        async with self.base.sessions() as session, session.begin():
            task = await session.get(Task, "task")
            task.requirement_version = 1
            session.add(Attachment(id="proof", task_id=task.id, filename="article.md", role="output",
                                   source_ref="conversation:chat", evidence_meta={"identifier": "turn", "category": "primary"}))
        delivered = await self._transition("complete", awaitingClarification=True)
        self.assertEqual(delivered.status_code, 409, delivered.text)
        completed = await self._transition("complete")
        self.assertEqual(completed.json()["turn"]["state"], "completed")
        refused = await self._transition("prepare", turnId="second", expectedCompletedTurnId="turn")
        self.assertEqual(refused.status_code, 409, refused.text)

    async def test_explicit_legacy_continuation_rechecks_frozen_reviews_before_start(self):
        await self._saved_state("completed")
        self.assertEqual((await self._transition("complete", awaitingClarification=True)).status_code, 409)
        link = {"expectedCompletedTurnId": "turn", "turnId": "second"}
        self.assertEqual((await self._transition("prepare", **{**link, "conversationId": "other"})).status_code, 409)
        first = await self._transition("prepare", **link)
        self.assertEqual(first.status_code, 200, first.text)
        self.assertEqual(first.json()["turn"]["continuationOf"], "turn")
        self.assertEqual((await self._transition("prepare", **link)).json()["turn"], first.json()["turn"])
        async with self.base.sessions() as session, session.begin():
            session.add(automation_models.ArtifactVersion(task_id="task", checksum="updated", kind="text"))
        blocked = await self._transition("start", turnId="second")
        self.assertEqual(blocked.status_code, 409, blocked.text)

    async def test_clarification_cannot_transfer_to_another_devices_execution_ownership(self):
        await self._saved_state("running")
        paused = await self._transition("complete", awaitingClarification=True)
        self.assertEqual(paused.status_code, 200, paused.text)
        async with self.base.sessions() as session, session.begin():
            task = await session.get(Task, "task")
            task.owner_client_id = "owner-other-device"
        followup = await self._transition("prepare", device="owner-other-device",
            expectedClarificationTurnId="turn", turnId="reply")
        self.assertEqual(followup.status_code, 409, followup.text)

    async def test_older_desktop_missing_declared_file_cannot_report_completion(self):
        from app.services.conversation_turns import _file_contract
        from types import SimpleNamespace
        def file_contract(contract, url=""):
            return _file_contract(SimpleNamespace(work_routing={"outputContract": contract}, artifact_url=url))

        for name in ("result.gif", "report.MARKDOWN", "outline.odt", "slides.odp", "planning.ods",
                     "bundle.7z", "bundle.tar.gz", "audio.mp3", "recording.wav", "video.MP4", "export.mov",
                     "\ufeff交付/草稿-2.pdf\u3000", "cafe\u0301.md", "-first-draft.docx", r"docs\Final report.pdf",
                     "图/𠮷-2.svg", ("𠮷" * 100 + "/") * 2 + "𠮷" * 100 + ".md"):
            with self.subTest(name=name):
                self.assertTrue(file_contract({"outputs": [name]}))
        for row in ("Discuss the changes in article.md", "Discuss the changes in docs/article.md",
                    ".hidden/draft.md", "draft/.md", "../outside.gif", "https://host/draft.pdf", "report.zİp",
                    "foo\tbar.md", "internal.log", "a" * 598 + ".md", {"path": "\ufeff\u3000"}):
            with self.subTest(row=row):
                self.assertFalse(file_contract({"outputs": [row]}))
        for contract in ({"deliveryForm": "files"}, {"deliverables": ["article.md"]},
                         {"outputs": ["交付/方案.docx"]}, {"expectedArtifacts": [{"entry": "a b.bin"}]}):
            self.assertTrue(file_contract(contract))
        for contract in ({"kind": "office-artifact", "deliverables": ["按需求约定交付最终成果"]},
                         {"outputs": ["https://example.invalid/report.pdf", "../article.md", ".git/config.txt"]},
                         {"deliverables": ["This is discussed in article.md"]},
                         {"kind": "repository-change", "outputs": ["README.md"]},
                         {"deliveryForm": "text", "deliverables": ["article.md"]}):
            self.assertFalse(file_contract(contract))
        self.assertFalse(file_contract({"deliveryForm": "files"}, "https://example.invalid/ready"))
        await self._saved_state("running")
        async with self.base.sessions() as session, session.begin():
            task = await session.get(Task, "task")
            task.work_routing = {**task.work_routing, "outputContract": {"deliverables": ["交付/方案.docx"]}}
            version = automation_models.ArtifactVersion(id="earlier-version", task_id="task",
                checksum="previous", kind="files", source_ref="conversation:chat")
            session.add(version)
            session.add(automation_models.ApprovalRequest(id="earlier-review", task_id="task",
                artifact_version_id=version.id, action="review", status="pending"))
        for _ in range(2):
            result = await self._transition("complete")
            self.assertEqual(result.json()["turn"]["state"], "failed")
            self.assertEqual(result.json()["turn"]["deliveryIssue"]["code"], "capture_failed")
        async with self.base.sessions() as session:
            earlier = await session.get(automation_models.ApprovalRequest, "earlier-review")
            self.assertEqual(earlier.status, "pending")

    async def test_restart_reuses_queued_running_and_waiting_receipts(self):
        for state in ("queued", "running", "waiting"):
            with self.subTest(state=state):
                routing = await self._saved_state(state)
                await self._restart()
                detail = await self.base.http.get(
                    "/api/v1/tasks/task", headers=self.base.headers["owner"])
                self.assertEqual(detail.status_code, 200, detail.text)
                self.assertEqual(detail.json()["workRouting"], routing)

                # Reconnecting alone leaves the original receipt unchanged.
                # The recovered queue only claims start for its queued head.
                if state == "queued":
                    started = await self._transition("start")
                    self.assertEqual(started.status_code, 200, started.text)
                    self.assertEqual(started.json()["turn"]["state"], "running")
                result = await self._transition("complete")
                self.assertEqual(result.status_code, 200, result.text)
                self.assertEqual(result.json()["turn"], {**self.scope, "state": "completed"})
                self.assertEqual(result.json()["task"]["status"], "doing")
                saved = result.json()["task"]["workRouting"]
                self.assertEqual(saved["outputContract"], routing["outputContract"])
                self.assertEqual(saved["executionSubmissionMode"], "manual")

                async with self.base.sessions() as session:
                    before = len((await session.scalars(select(TaskEvent).where(
                        TaskEvent.task_id == "task", TaskEvent.kind == "conversation.turn"))).all())
                duplicate = await self._transition("complete")
                self.assertEqual(duplicate.status_code, 200, duplicate.text)
                async with self.base.sessions() as session:
                    after = len((await session.scalars(select(TaskEvent).where(
                        TaskEvent.task_id == "task", TaskEvent.kind == "conversation.turn"))).all())
                self.assertEqual(after, before, "retrying a completion must not duplicate its receipt")

    async def test_restart_does_not_allow_replacement_turns_or_other_conversations(self):
        for state in ("queued", "running", "waiting"):
            with self.subTest(state=state):
                routing = await self._saved_state(state)
                await self._restart()
                for changes in ({"turnId": "new-turn"}, {"conversationId": "other-chat"}):
                    response = await self._transition("prepare", **changes)
                    self.assertEqual(response.status_code, 409, response.text)
                    self.assertIn("执行或排队", response.json()["detail"])
                    stale = await self._transition("complete", **changes)
                    self.assertEqual(stale.status_code, 409, stale.text)
                async with self.base.sessions() as session:
                    self.assertEqual((await session.get(Task, "task")).work_routing, routing)

    async def test_restart_does_not_transfer_execution_to_another_device_or_account(self):
        routing = await self._saved_state("running")
        await self._restart()
        for device in ("owner-other-device", "creator", "requester", "unrelated"):
            with self.subTest(device=device):
                for action in ("prepare", "start", "complete", "fail", "cancel"):
                    response = await self._transition(action, device=device)
                    self.assertEqual(response.status_code, 404, response.text)
        async with self.base.sessions() as session:
            self.assertEqual((await session.get(Task, "task")).work_routing, routing)

    async def test_restart_cannot_restart_a_terminal_receipt(self):
        for state in ("completed", "failed", "cancelled"):
            with self.subTest(state=state):
                routing = await self._saved_state(state)
                await self._restart()
                response = await self._transition("start")
                self.assertEqual(response.status_code, 409, response.text)
                async with self.base.sessions() as session:
                    self.assertEqual((await session.get(Task, "task")).work_routing, routing)


if __name__ == "__main__":
    unittest.main()
