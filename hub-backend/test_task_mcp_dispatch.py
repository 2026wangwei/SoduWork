import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app import automation_models as automation, models
from app.api import plugin_client_runs, task_mcp, tasks
from app.db import Base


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


class TaskMcpWorkflowCatalogTests(unittest.IsolatedAsyncioTestCase):
    async def test_visible_binding_can_be_selected_and_persisted_once(self):
        # Import the application so every table used by real task creation is registered.
        import app.main  # noqa: F401

        engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        self.addAsyncCleanup(engine.dispose)
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        async with sessions() as session:
            session.add_all([
                models.OrgUnit(id="fixture-company", name="Fixture company"),
                models.OrgUnit(id="fixture-other-company", name="Fixture other company"),
                models.User(id="fixture-user", username="fixture-user", org_id="fixture-company", is_active=True),
                models.Client(id="fixture-device", user_ref="fixture-user", auth_state="active"),
            ])
            for suffix, org_id in (("visible", "fixture-company"), ("hidden", "fixture-other-company")):
                plugin_id, version_id = f"fixture-plugin-{suffix}", f"fixture-version-{suffix}"
                session.add_all([
                    automation.Plugin(
                        id=plugin_id, key=f"fixture-key-{suffix}", name=f"Fixture {suffix}",
                        org_id=org_id, enabled=True,
                    ),
                    automation.PluginVersion(
                        id=version_id, plugin_id=plugin_id, version="1.0.0", checksum=f"fixture-{suffix}",
                        workflow={"nodes": [{"key": "check", "type": "condition",
                                             "config": {"inputKey": "optional", "equals": False}}]},
                        trust_state="approved", enabled=True,
                    ),
                    automation.PluginBinding(
                        id=f"fixture-binding-{suffix}", org_id=org_id, plugin_id=plugin_id,
                        version_id=version_id, enabled=True,
                    ),
                ])
            await session.commit()
            client = await session.get(models.Client, "fixture-device")

            with patch.object(tasks, "list_ai_agents", AsyncMock(return_value={"agents": []})):
                options = await task_mcp._call_tool("task_options", {}, session, client)
            self.assertEqual([row["key"] for row in options["flows"]], ["fixture-binding-visible"])
            parser_choices = await task_mcp.svc._flow_choices(session, client)
            self.assertEqual([row["key"] for row in parser_choices], ["fixture-key-visible"])

            result = await task_mcp._call_tool(
                "task_create",
                {"title": "Fixture workflow request", "assigneeKind": "ai", "flow": options["flows"][0]["key"]},
                session, client,
            )
            self.assertTrue(result["flowStarted"], result["warn"])
            self.assertEqual(result["warn"], "")
            self.assertEqual(list(await session.scalars(select(models.Task.id))), [result["id"]])
            runs = list(await session.scalars(select(automation.WorkflowRun)))
            self.assertEqual(len(runs), 1)
            self.assertEqual(runs[0].task_id, result["id"])
            self.assertEqual(runs[0].binding_id, "fixture-binding-visible")
