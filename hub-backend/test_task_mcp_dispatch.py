import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException

from app.api import plugin_client_runs, task_mcp, tasks


class TaskMcpDispatchTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.session = object()
        self.client = SimpleNamespace(id="fixture-device")
        self.create = self.enterContext(
            patch.object(task_mcp.svc, "create_task", AsyncMock(return_value={"id": "fixture-task"})),
        )
        self.start = self.enterContext(patch.object(plugin_client_runs, "client_start_run", AsyncMock()))
        self.dispatch = self.enterContext(patch.object(tasks, "ai_dispatch_task", AsyncMock()))

    async def create_assigned(self, **options):
        return await task_mcp._call_tool(
            "task_create",
            {"title": "Fixture requirement", "assigneeKind": "ai", **options},
            self.session,
            self.client,
        )

    async def test_creates_task_once_and_starts_selected_workflow(self):
        result = await self.create_assigned(
            flow="fixture-binding", repoId="fixture-repo", agentId="fixture-agent", note="Fixture notes",
        )
        self.create.assert_awaited_once()
        self.assertEqual(self.create.await_args.kwargs, {"origin": "local"})
        self.start.assert_awaited_once_with(
            task_id="fixture-task",
            body={
                "bindingId": "fixture-binding", "instruction": "Fixture notes", "repoId": "fixture-repo",
                "execution": {"agentId": "fixture-agent"},
            },
            client=self.client,
            session=self.session,
        )
        self.dispatch.assert_not_awaited()
        self.assertEqual(result["id"], "fixture-task")
        self.assertTrue(result["flowStarted"])
        self.assertFalse(result["dispatched"])
        self.assertEqual(result["warn"], "")

    async def test_refused_workflow_keeps_created_task_and_reports_warning(self):
        self.start.side_effect = HTTPException(409, "Fixture binding unavailable")
        result = await self.create_assigned(flow="missing-binding")
        self.create.assert_awaited_once()
        self.start.assert_awaited_once()
        self.dispatch.assert_not_awaited()
        self.assertEqual(result["id"], "fixture-task")
        self.assertFalse(result["flowStarted"])
        self.assertFalse(result["dispatched"])
        self.assertIn("Fixture binding unavailable", result["warn"])

    async def test_no_workflow_uses_direct_dispatch(self):
        result = await self.create_assigned(agentId="fixture-agent")
        self.create.assert_awaited_once()
        self.start.assert_not_awaited()
        self.dispatch.assert_awaited_once_with(
            tid="fixture-task",
            body={
                "brief": "Fixture requirement", "assigneeId": "fixture-agent", "assigneeType": "agent",
            },
            client=self.client,
            session=self.session,
        )
        self.assertTrue(result["dispatched"])
        self.assertFalse(result["flowStarted"])
        self.assertEqual(result["warn"], "")
