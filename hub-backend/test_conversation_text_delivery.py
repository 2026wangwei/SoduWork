"""Authenticated native text deliveries use one frozen review candidate per turn."""
import asyncio
import hashlib
import unittest
from unittest.mock import AsyncMock, patch

from sqlalchemy import select

import test_collaboration_receipt_delivery as receipts
from app.automation_models import ApprovalRequest, ArtifactVersion
from app.models import Task, TaskEvent
from app.realtime import hub
from app.services import ai_exec


class ConversationTextDeliveryTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.base = receipts.ReceiptDeliveryTests(
            "test_null_legacy_conversation_receipt_keeps_requirement_detail_readable")
        await self.base.asyncSetUp()
        self.addAsyncCleanup(self.base.asyncTearDown)
        self.enterContext(patch.object(hub, "publish", new_callable=AsyncMock))
        self.scope = {"conversationId": "chat", "turnId": "test-turn", "executor": "native"}

    async def transition(self, action, device="owner", **extra):
        return await self.base.http.post("/api/v1/tasks/task/conversation-turn",
            headers=self.base.headers[device], json={**self.scope, "action": action, **extra})

    async def begin(self, choice="infer", contract=None):
        async with self.base.sessions() as session, session.begin():
            task = await session.get(Task, "task")
            task.work_routing = {"selectedStrategy": "direct", "outputContract": contract or {"deliveryForm": "text"}}
        prepared = await self.transition("prepare", submissionChoice=choice)
        self.assertEqual(prepared.status_code, 200, prepared.text)
        issued = prepared.json()["turn"]
        self.assertTrue(issued["supportsTextDelivery"])
        self.assertTrue(issued["ownerScope"])
        self.assertEqual(issued["requirementVersion"], 1)
        started = await self.transition("start")
        self.assertEqual(started.status_code, 200, started.text)
        self.assertEqual(started.json()["turn"]["state"], "running")

    async def frozen(self):
        async with self.base.sessions() as session:
            artifacts = list(await session.scalars(select(ArtifactVersion).where(ArtifactVersion.task_id == "task")))
            requests = list(await session.scalars(select(ApprovalRequest).where(ApprovalRequest.task_id == "task")))
            events = list(await session.scalars(select(TaskEvent).where(
                TaskEvent.task_id == "task", TaskEvent.kind == ai_exec.EV_ARTIFACTS)))
            return artifacts, requests, events

    async def test_identical_concurrent_completions_freeze_exactly_one_text_version_and_review(self):
        await self.begin()
        text = "第一项建议\n\nSecond proposal."
        first, replay = await asyncio.gather(*(self.transition("complete", deliveryText=text) for _ in range(2)))
        for reply in (first, replay):
            self.assertEqual(reply.status_code, 200, reply.text)
            self.assertEqual(reply.json()["turn"]["state"], "completed")
        result = first.json()["turn"]["textDelivery"]
        self.assertEqual(replay.json()["turn"]["textDelivery"], result)
        self.assertEqual(result["sha256"], hashlib.sha256(text.encode()).hexdigest())
        changed = await self.transition("complete", deliveryText=text + " Changed.")
        self.assertEqual(changed.status_code, 409, changed.text)
        artifacts, requests, events = await self.frozen()
        self.assertEqual([(v.id, v.seq, v.kind, v.source_ref, v.manifest["text"]) for v in artifacts],
                         [(result["versionId"], 1, "text", "conversation:chat", text)])
        self.assertEqual([(r.id, r.artifact_version_id, r.action, r.status) for r in requests],
                         [(result["requestId"], result["versionId"], "review", "pending")])
        self.assertEqual([e.detail["identifier"] for e in events], [self.scope["turnId"]])

    async def test_wrong_turn_device_workflow_and_clarification_cannot_freeze_a_reply(self):
        await self.begin("auto")
        attempts = [({"turnId": "other"}, 409), ({"conversationId": "other"}, 409),
                    ({"device": "owner-other-device"}, 404), ({"executor": "workflow"}, 422),
                    ({"awaitingClarification": True}, 422)]
        for extra, status in attempts:
            with self.subTest(extra=extra):
                reply = await self.transition("complete", deliveryText="Only this native reply", **extra)
                self.assertEqual(reply.status_code, status, reply.text)
        question = await self.transition("complete", awaitingClarification=True)
        self.assertEqual(question.status_code, 200, question.text)
        late = await self.transition("complete", deliveryText="Stale answer")
        self.assertEqual(late.status_code, 409, late.text)
        self.assertEqual(await self.frozen(), ([], [], []))

    async def test_manual_file_url_and_workflow_contracts_keep_their_existing_delivery_routes(self):
        for choice, form, strategy in (("manual", "text", "direct"), ("auto", "files", "direct"),
                                       ("auto", "url", "direct"), ("auto", "text", "workflow")):
            with self.subTest(choice=choice, form=form, strategy=strategy):
                await self.begin(choice, {"deliveryForm": form})
                if strategy == "workflow":
                    async with self.base.sessions() as session, session.begin():
                        task = await session.get(Task, "task")
                        task.work_routing = {**task.work_routing, "selectedStrategy": strategy}
                reply = await self.transition("complete", deliveryText="An ordinary message")
                self.assertEqual(reply.status_code, 409, reply.text)
                self.assertEqual(await self.frozen(), ([], [], []))


if __name__ == "__main__":
    unittest.main()
