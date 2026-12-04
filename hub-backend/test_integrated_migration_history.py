"""Regression checks for the release plus account-isolation Alembic line."""
import io
import asyncio
from types import SimpleNamespace
from unittest.mock import Mock
from sqlalchemy.ext.asyncio import create_async_engine
from app import schema_migrations
import unittest
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import tempfile
from unittest.mock import patch

from alembic import command
from alembic.operations import Operations
from alembic.runtime.migration import MigrationContext, MigrationStep
from alembic.script import ScriptDirectory
from sqlalchemy import MetaData, Table, create_engine, inspect, text

from app.config import get_settings
from app.models import Client, Task
from app.schema_migrations import (
    SchemaMigrationError, _config, migrate_database, normalize_sqlite_merge_revision,
)


OLD_MERGE = "0067_merge_release_account_ownership"
CANONICAL_MERGE = "0067_merge_account_ownership"
NOTICE_PARENT = "0101_mcp_task_create_receipts"
NOTICE_REVISION = "0102_account_work_notices"
CURRENT_HEAD = "0103_project_sidebar_sync"


class IntegratedMigrationHistoryTests(unittest.TestCase):

    def test_shared_sidebar_upgrade_preserves_existing_membership_and_rolls_back(self):
        config = _config()
        script = ScriptDirectory.from_config(config)
        migration = script.get_revision("0103_project_sidebar_sync")
        self.assertEqual(migration.down_revision, NOTICE_REVISION)
        with tempfile.TemporaryDirectory(prefix="sidebar-upgrade-") as folder:
            database = Path(folder) / "hub.db"
            url = "sqlite+aiosqlite:///" + database.as_posix()
            with patch.dict(os.environ, {"DATABASE_URL": url}):
                get_settings.cache_clear()
                self.addCleanup(get_settings.cache_clear)
                command.upgrade(config, migration.down_revision)
                engine = create_engine("sqlite:///" + database.as_posix())
                try:
                    with engine.begin() as conn:
                        conn.execute(text("INSERT INTO account_conversation_project "
                            "(owner_user_id,id,name,revision,deleted,members) "
                            "VALUES ('owner','project-old','Existing',3,0,'[]')"))
                    command.upgrade(config, migration.revision)
                    with engine.begin() as conn:
                        self.assertEqual(conn.execute(text("SELECT name,revision,deleted,members,share_empty "
                            "FROM account_conversation_project")).one(), ("Existing", 3, 0, "[]", 0))
                        conn.execute(text("INSERT INTO account_conversation_project_order "
                            "(owner_user_id,client_id,revision,project_ids) "
                            "VALUES ('owner','desktop',1,'[]')"))
                        self.assertEqual(inspect(conn).get_pk_constraint("account_conversation_project_order")
                                         ["constrained_columns"], ["owner_user_id", "client_id"])
                    command.downgrade(config, migration.down_revision)
                    with engine.connect() as conn:
                        self.assertFalse(inspect(conn).has_table("account_conversation_project_order"))
                        self.assertEqual(conn.execute(text("SELECT name,revision,deleted,members "
                            "FROM account_conversation_project")).one(), ("Existing", 3, 0, "[]"))
                finally:
                    engine.dispose()

    def test_upgrade_branch_runner_queue_survives_release_desktop_migration(self):
        with tempfile.TemporaryDirectory(prefix="smoke-runner-queue-merge-") as temporary:
            database = Path(temporary) / "test.db"
            with closing(sqlite3.connect(database)) as connection:
                connection.executescript("""
                    CREATE TABLE alembic_version (version_num VARCHAR(32) PRIMARY KEY);
                    INSERT INTO alembic_version VALUES ('0095_schedule_device_scope');
                    CREATE TABLE account_conversation_project (id VARCHAR(120) PRIMARY KEY);
                    CREATE TABLE ai_schedule (id VARCHAR(36) PRIMARY KEY);
                    INSERT INTO ai_schedule VALUES ('fixture-schedule');
                    CREATE TABLE ai_schedule_run (id VARCHAR(36) PRIMARY KEY);
                    INSERT INTO ai_schedule_run VALUES ('fixture-run');
                    CREATE TABLE automation_workflow_run (id VARCHAR(36) PRIMARY KEY);
                    INSERT INTO automation_workflow_run VALUES ('fixture-workflow');
                """)
            with patch.dict(os.environ, {"DATABASE_URL": "sqlite+aiosqlite:///" + database.as_posix()}):
                get_settings.cache_clear()
                try:
                    command.upgrade(_config(), "0097_runner_notifications")
                    with closing(sqlite3.connect(database)) as connection:
                        connection.execute("""
                            INSERT INTO runner_notification_outbox
                                (id, task_id, event_type, execution_id, sequence, attempts, available_at, created_at)
                            VALUES ('pending', 'task', 'execution.updated', 'execution', 7, 2,
                                    CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                        """)
                        connection.commit()
                    command.upgrade(_config(), "head")
                    command.upgrade(_config(), "head")
                    with closing(sqlite3.connect(database)) as connection:
                        self.assertEqual(connection.execute("SELECT version_num FROM alembic_version").fetchall(),
                                         [(CURRENT_HEAD,)])
                        self.assertEqual(connection.execute("SELECT id, target_desktop_id FROM ai_schedule").fetchall(),
                                         [("fixture-schedule", "")])
                        self.assertEqual(connection.execute("SELECT id, plan_activation_at FROM ai_schedule_run").fetchall(),
                                         [("fixture-run", None)])
                        self.assertEqual(connection.execute("SELECT COUNT(*) FROM ai_schedule_plan_version").fetchone(),
                                         (0,))
                        self.assertEqual(connection.execute(
                            "SELECT id, sequence, attempts FROM runner_notification_outbox").fetchall(),
                            [("pending", 7, 2)])
                        self.assertEqual(connection.execute(
                            "SELECT id, last_polled_at FROM automation_workflow_run").fetchall(),
                            [("fixture-workflow", None)])
                        self.assertEqual(connection.execute(
                            "SELECT COUNT(*) FROM mcp_task_create_receipt").fetchone(), (0,))
                finally:
                    get_settings.cache_clear()

    def test_mcp_receipt_upgrade_downgrade_preserves_existing_workflow(self):
        with tempfile.TemporaryDirectory(prefix="soduwork-mcp-schema-") as temporary:
            database = Path(temporary) / "test.db"
            with closing(sqlite3.connect(database)) as connection:
                connection.executescript("""
                    CREATE TABLE alembic_version (version_num VARCHAR(32) PRIMARY KEY);
                    INSERT INTO alembic_version VALUES ('0099_schedule_installation_reset');
                    CREATE TABLE account_conversation_project (id VARCHAR(120) PRIMARY KEY);
                    CREATE TABLE automation_workflow_run (id VARCHAR(36) PRIMARY KEY, state TEXT);
                    INSERT INTO automation_workflow_run VALUES ('existing', 'running');
                """)
            environment = {"DATABASE_URL": "sqlite+aiosqlite:///" + database.as_posix(),
                           "SODUWORK_DATA_ROOT": str(Path(temporary) / "data")}
            with patch.dict(os.environ, environment):
                get_settings.cache_clear()
                try:
                    config = _config()
                    command.upgrade(config, "head")
                    with closing(sqlite3.connect(database)) as connection:
                        self.assertEqual(connection.execute(
                            "SELECT * FROM automation_workflow_run").fetchone(), ("existing", "running", None))
                        columns = connection.execute("PRAGMA table_info(mcp_task_create_receipt)").fetchall()
                        self.assertEqual([column[1] for column in columns],
                                         ["id", "request_digest", "task_id", "direct_started",
                                          "result", "legacy_until"])
                        self.assertEqual([column[1] for column in columns if column[5]], ["id"])
                        insert = "INSERT INTO mcp_task_create_receipt (id,request_digest,task_id) VALUES (?,?,?)"
                        connection.execute(insert, ("fixture-key", "digest", "task"))
                        self.assertEqual(connection.execute(
                            "SELECT direct_started, result, legacy_until FROM mcp_task_create_receipt"
                        ).fetchone(), (0, None, None))
                        with self.assertRaises(sqlite3.IntegrityError):
                            connection.execute(insert, ("fixture-key", "other-digest", "task2"))
                        connection.rollback()
                    command.downgrade(config, "0100_workflow_poll_fairness")
                    with closing(sqlite3.connect(database)) as connection:
                        self.assertEqual(connection.execute(
                            "SELECT * FROM automation_workflow_run").fetchone(), ("existing", "running", None))
                        self.assertFalse(connection.execute(
                            "PRAGMA table_info(mcp_task_create_receipt)").fetchall())
                    command.downgrade(config, "0099_schedule_installation_reset")
                    with closing(sqlite3.connect(database)) as connection:
                        self.assertEqual(connection.execute(
                            "SELECT * FROM automation_workflow_run").fetchone(), ("existing", "running"))
                    command.upgrade(config, "head")
                    with closing(sqlite3.connect(database)) as connection:
                        self.assertEqual(connection.execute("SELECT version_num FROM alembic_version").fetchone(),
                                         (CURRENT_HEAD,))
                        self.assertEqual(connection.execute(
                            "SELECT COUNT(*) FROM mcp_task_create_receipt").fetchone(), (0,))
                finally:
                    get_settings.cache_clear()

    def test_installation_tracking_preserves_existing_plans_and_receipts_on_upgrade_and_downgrade(self):
        import importlib
        migration = importlib.import_module("migrations.versions.0099_schedule_installation_reset")
        engine = create_engine("sqlite://")
        try:
            with engine.begin() as connection, Operations.context(MigrationContext.configure(connection)):
                connection.execute(text("CREATE TABLE ai_schedule (id TEXT PRIMARY KEY, enabled BOOLEAN)"))
                connection.execute(text("CREATE TABLE ai_schedule_run (id TEXT PRIMARY KEY, state TEXT)"))
                connection.execute(text("INSERT INTO ai_schedule VALUES ('plan', 1)"))
                connection.execute(text("INSERT INTO ai_schedule_run VALUES ('run', 'running')"))
                migration.upgrade()
                self.assertEqual(connection.execute(text("SELECT enabled, activation_at FROM ai_schedule")).one(),
                                 (1, None))
                self.assertEqual(connection.execute(text("SELECT state, plan_activation_at FROM ai_schedule_run")).one(),
                                 ("running", None))
                self.assertTrue(inspect(connection).has_table("schedule_installation_reset"))
                migration.downgrade()
                self.assertFalse(inspect(connection).has_table("schedule_installation_reset"))
                self.assertEqual(connection.execute(text("SELECT * FROM ai_schedule")).one(), ("plan", 1))
                self.assertEqual(connection.execute(text("SELECT * FROM ai_schedule_run")).one(), ("run", "running"))
        finally:
            engine.dispose()

    def test_runner_notifications_migration_preserves_unpublished_jobs_on_downgrade(self):
        import importlib

        migration = importlib.import_module("migrations.versions.0097_runner_notifications")
        engine = create_engine("sqlite://")
        try:
            with engine.begin() as connection, Operations.context(MigrationContext.configure(connection)):
                migration.upgrade()
                connection.execute(text("""
                    INSERT INTO runner_notification_outbox
                        (id, task_id, event_type, execution_id, sequence, attempts, available_at, created_at)
                    VALUES ('job', 'task', 'execution.updated', 'execution', 5, 0,
                            CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                """))
                with self.assertRaisesRegex(RuntimeError, "Drain pending Runner notifications"):
                    migration.downgrade()
                self.assertEqual(connection.scalar(text("SELECT sequence FROM runner_notification_outbox")), 5)
                connection.execute(text("DELETE FROM runner_notification_outbox"))
                migration.downgrade()
                self.assertFalse(inspect(connection).has_table("runner_notification_outbox"))
        finally:
            engine.dispose()

    def test_downgrade_cannot_orphan_an_endpoint_only_schedule_input(self):
        import importlib
        migration = importlib.import_module("migrations.versions.0082_endpoint_conversation_content")
        engine = create_engine("sqlite://")
        try:
            with engine.begin() as connection:
                for table, column in (("account_conversation", "content_ref"),
                        ("personal_conversation_relay", "content_ref"),
                        ("automation_execution_event", "detail"), ("conversation_handoff", "options"),
                        ("conversation_message_receipt", "payload"), ("ai_schedule_run", "receipt")):
                    connection.execute(text(f"CREATE TABLE {table} ({column} TEXT)"))
                receipt = '{"conversationInput":{"contentRef":{"sha256":"preserved"}}}'
                connection.execute(text("INSERT INTO ai_schedule_run VALUES (:receipt)"), {"receipt": receipt})
                with Operations.context(MigrationContext.configure(connection=connection)):
                    with self.assertRaisesRegex(RuntimeError, "Restore endpoint content"):
                        migration.downgrade()
                self.assertEqual(connection.scalar(text("SELECT receipt FROM ai_schedule_run")), receipt)
        finally:
            engine.dispose()

    def merge_context(self, dialect, *, downgrade=False, connection=None):
        script = ScriptDirectory.from_config(_config())
        revision = script.get_revision("0067_merge_release_account_ownership")
        step = (MigrationStep.downgrade_from_script if downgrade else MigrationStep.upgrade_from_script)(
            script.revision_map, revision)
        output = io.StringIO()
        options = {"fn": lambda _heads, _context: [step], "script": script}
        if connection is None:
            options.update(as_sql=True, output_buffer=output,
                           starting_rev=revision.revision if downgrade else revision.down_revision)
        context = MigrationContext.configure(connection=connection, dialect_name=dialect, opts=options)
        with Operations.context(context), context.begin_transaction():
            context.run_migrations()
        return output.getvalue()

    def test_device_scope_upgrade_keeps_legacy_targets_and_supports_safe_downgrade(self):
        import importlib
        migration = importlib.import_module("migrations.versions.0095_schedule_device_scope")
        engine = create_engine("sqlite://")
        try:
            with engine.begin() as conn:
                conn.execute(text("CREATE TABLE ai_schedule (id TEXT PRIMARY KEY, assignee_id TEXT)"))
                conn.execute(text("INSERT INTO ai_schedule VALUES ('legacy', 'runner:pinned:codex')"))
                with Operations.context(MigrationContext.configure(conn)):
                    migration.upgrade()
                    self.assertEqual(conn.execute(text("SELECT * FROM ai_schedule")).one(),
                                     ("legacy", "runner:pinned:codex", 0))
                    migration.downgrade()
                    self.assertEqual(conn.execute(text("SELECT * FROM ai_schedule")).one(),
                                     ("legacy", "runner:pinned:codex"))
                    migration.upgrade()
                    conn.execute(text("UPDATE ai_schedule SET device_bound_runner = TRUE"))
                    with self.assertRaisesRegex(RuntimeError, "device scope"):
                        migration.downgrade()
                    self.assertEqual(conn.scalar(text("SELECT device_bound_runner FROM ai_schedule")), 1)
        finally:
            engine.dispose()

    def test_postgres_expands_version_column_before_writing_permanent_merge_id(self):
        sql = self.merge_context("postgresql")
        widening = "ALTER TABLE alembic_version ALTER COLUMN version_num TYPE VARCHAR(128)"
        stamp = "UPDATE alembic_version SET version_num='0067_merge_release_account_ownership'"
        self.assertIn(widening, sql)
        self.assertIn(stamp, sql)
        self.assertLess(sql.index(widening), sql.index(stamp), sql)

    def test_postgres_downgrade_keeps_capacity_while_merge_id_is_still_stored(self):
        sql = self.merge_context("postgresql", downgrade=True)
        self.assertNotIn("ALTER TABLE", sql)
        self.assertIn("WHERE alembic_version.version_num = '0067_merge_release_account_ownership'", sql)
        self.assertIn("0065_merge_usage_notifications", sql)
        self.assertIn("0066_schedule_account_ownership", sql)

    def test_sqlite_merge_and_unmerge_preserve_permanent_ids_and_other_data(self):
        engine = create_engine("sqlite://")
        parents = ["0065_merge_usage_notifications", "0066_schedule_account_ownership"]
        try:
            with engine.begin() as connection:
                connection.execute(text("CREATE TABLE alembic_version (version_num VARCHAR(32) PRIMARY KEY)"))
                connection.execute(text("INSERT INTO alembic_version VALUES (:revision)"),
                                   [{"revision": revision} for revision in parents])
                connection.execute(text("CREATE TABLE preserved_data (value TEXT)"))
                connection.execute(text("INSERT INTO preserved_data VALUES ('unchanged')"))
                self.merge_context("sqlite", connection=connection)
                self.assertEqual(list(connection.scalars(text("SELECT version_num FROM alembic_version"))),
                                 ["0067_merge_release_account_ownership"])
                self.merge_context("sqlite", downgrade=True, connection=connection)
                self.assertEqual(sorted(connection.scalars(text("SELECT version_num FROM alembic_version"))), parents)
                self.merge_context("sqlite", connection=connection)
                self.assertEqual(connection.scalar(text("SELECT value FROM preserved_data")), "unchanged")
                self.assertEqual(connection.execute(text("PRAGMA table_info(alembic_version)")).one()[2], "VARCHAR(32)")
        finally:
            engine.dispose()

    def test_account_notice_upgrade_and_downgrade_preserve_existing_receipts(self):
        from datetime import datetime, timezone
        from app.account_notice_models import AccountNotice

        with tempfile.TemporaryDirectory(prefix="soduwork-account-notice-migration-") as directory:
            database = Path(directory) / "test.db"
            with patch.dict(os.environ, {"DATABASE_URL": "sqlite+aiosqlite:///" + database.as_posix()}):
                get_settings.cache_clear()
                self.addCleanup(get_settings.cache_clear)
                config = _config()
                engine = create_engine("sqlite:///" + database.as_posix())
                try:
                    command.upgrade(config, NOTICE_PARENT)
                    with engine.begin() as connection:
                        connection.execute(text(
                            "INSERT INTO mcp_task_create_receipt (id,request_digest,task_id) "
                            "VALUES ('existing','existing-digest','existing-task')"
                        ))
                    command.upgrade(config, CURRENT_HEAD)
                    notice = AccountNotice.__table__
                    with engine.begin() as connection:
                        schema = inspect(connection)
                        self.assertEqual(schema.get_pk_constraint(notice.name)["constrained_columns"],
                                         list(notice.primary_key.columns.keys()))
                        self.assertIn(["user_id", "at", "id"],
                                      [index["column_names"] for index in schema.get_indexes(notice.name)])
                        connection.execute(notice.insert(), [
                            dict(user_id=user, id="event", kind="handoff.done", task_id="task",
                                 at=datetime.now(timezone.utc), read_level=level, dismissed_level=0)
                            for user, level in (("author", 1), ("requester", 0))
                        ])
                    command.upgrade(config, CURRENT_HEAD)
                    with engine.connect() as connection:
                        self.assertEqual(connection.execute(
                            notice.select().with_only_columns(notice.c.user_id, notice.c.read_level)
                            .order_by(notice.c.user_id)
                        ).all(), [("author", 1), ("requester", 0)])
                    command.downgrade(config, NOTICE_PARENT)
                    with engine.connect() as connection:
                        self.assertFalse(inspect(connection).has_table(notice.name))
                        self.assertEqual(connection.scalar(text(
                            "SELECT task_id FROM mcp_task_create_receipt WHERE id='existing'"
                        )), "existing-task")
                finally:
                    engine.dispose()

    def test_release_and_account_lines_have_one_head_and_expected_parents(self):
        script = ScriptDirectory.from_config(_config())
        self.assertEqual(script.get_heads(), [CURRENT_HEAD])
        expected = {
            CURRENT_HEAD: NOTICE_REVISION,
            NOTICE_REVISION: NOTICE_PARENT,
            NOTICE_PARENT: "0100_workflow_poll_fairness",
            "0100_workflow_poll_fairness": "0099_schedule_installation_reset",
            "0099_schedule_installation_reset": "0098_merge_runner_notifications",
            "0098_merge_runner_notifications": ("0096_schedule_target_desktop", "0097_runner_notifications"),
            "0097_runner_notifications": "0095_schedule_device_scope",
            "0096_schedule_target_desktop": "0095_schedule_device_scope",
            "0095_schedule_device_scope": "0094_merge_proxy_peer_identity",
            "0094_merge_proxy_peer_identity": ("0093_proxy_usage_shadow", "0093_device_peer_identity"),
            "0093_device_peer_identity": "0092_task_text_storage",
            "0093_proxy_usage_shadow": "0092_task_text_storage",
            "0092_task_text_storage": "0091_domain_sort_validation",
            "0091_domain_sort_validation": "0090_requirement_creator",
            "0090_requirement_creator": "0089_schedule_model_source",
            "0089_schedule_model_source": "0088_schedule_requirement_source",
            "0088_schedule_requirement_source": "0086_usage_quota_scope",
            "0086_usage_quota_scope": "0085_merge_public_schedule",
            "0085_merge_public_schedule": ("0080_merge_public_discovery", "0084_schedule_custom_rule"),
            "0080_merge_public_discovery": ("0079_merge_public_projects", "0079_native_discovery"),
            "0084_schedule_custom_rule": "0083_schedule_timing_rules",
            "0083_schedule_timing_rules": "0082_endpoint_content",
            "0082_endpoint_content": "0081_merge_legal_account",
            "0081_merge_legal_account": ("0080_legal_publications", "0080_account_lifecycle"),
            "0080_legal_publications": "0079_native_discovery",
            "0080_account_lifecycle": "0079_native_discovery",
            "0079_native_discovery": "0078_account_task_projection",
            "0079_merge_public_projects": ("0077_merge_public_runtime", "0078_account_task_projection"),
            "0078_account_task_projection": "0077_conversation_projects",
            "0077_conversation_projects": "0076_merge_model_runtime",
            "0077_merge_public_runtime": (
                "0068_merge_notify_accounts", "0069_merge_public_main", "0076_merge_model_runtime"),
            "0063_plugin_recommendations": "0062_plugin_recommendation_cover",
            "0063_plugin_recommendation": "0063_plugin_recommendations",
            "0065_merge_feature_branches": ("0063_plugin_recommendations", "0064_usage_attribution"),
            "0076_merge_model_runtime": (
                "0074_model_runtime_leases", "0075_merge_cloud_relay"),
            "0075_merge_cloud_relay": (
                "0074_cloud_execution_durability", "0074_personal_conversation_relay"),
            "0074_personal_conversation_relay": "0073_remote_screen_grants",
            "0074_cloud_execution_durability": "0073_remote_screen_grants",
            "0073_remote_screen_grants": "0072_account_conversations",
            "0072_account_conversations": "0071_schedule_source_app",
            "0071_schedule_source_app": "0070_merge_notes_schedule",
            "0069_client_release_notes": "0068_merge_notification_account",
            "0069_schedule_model_selection": "0068_merge_notification_account",
            "0070_merge_notes_schedule": (
                "0069_client_release_notes", "0069_schedule_model_selection"),
            "0063_task_notification_outbox": "0062_plugin_recommendation_cover",
            "0064_usage_attribution": "0063_task_notification_outbox",
            "0065_merge_recommendation_usage": (
                "0064_usage_attribution", "0063_plugin_recommendation"),
            "0063_email_accounts": "0062_plugin_recommendation_cover",
            "0064_repository_issues": "0063_email_accounts",
            "0065_task_account_ownership": "0064_repository_issues",
            "0066_schedule_account_ownership": "0065_task_account_ownership",
            "0067_merge_release_account_ownership": (
                "0065_merge_usage_notifications", "0066_schedule_account_ownership"),
            "0065_merge_usage_notifications": "0065_merge_recommendation_usage",
            "0065_im_transport": ("0064_usage_attribution", "0063_plugin_recommendation"),
            "0066_merge_im_transport": ("0065_im_transport", "0065_merge_recommendation_usage"),
            "0068_merge_notification_account": (
                "0067_merge_release_account_ownership", "0066_merge_im_transport"),
            "0069_merge_public_main": ("0065_merge_feature_branches", "0068_merge_notification_account"),
        }
        for revision, parent in expected.items():
            self.assertEqual(script.get_revision(revision).down_revision, parent, revision)

    def test_both_baselines_can_upgrade_to_the_merge_head(self):
        # The migration tests exercise DDL. This test is intentionally limited
        # to graph traversal so it does not touch a configured business DB.
        script = ScriptDirectory.from_config(_config())
        for baseline in ("0065_merge_recommendation_usage", "0066_schedule_account_ownership",
                         "0065_merge_usage_notifications", "0067_merge_release_account_ownership",
                         "0065_im_transport", "0066_merge_im_transport", "0065_merge_feature_branches",
                         "0068_merge_notification_account", "0077_merge_public_runtime", "0078_account_task_projection",
                         "0080_merge_public_discovery", "0084_schedule_custom_rule", "0086_usage_quota_scope"):
            path = list(script.iterate_revisions(CURRENT_HEAD, baseline))
            self.assertTrue(path, baseline)

    def test_existing_branch_databases_preserve_personal_configuration(self):
        for baseline in ("0065_merge_usage_notifications", "0066_merge_im_transport",
                         "0067_merge_release_account_ownership", "0065_merge_feature_branches",
                         "0068_merge_notification_account", "0077_merge_public_runtime", "0078_account_task_projection",
                         "0080_merge_public_discovery", "0084_schedule_custom_rule", "0086_usage_quota_scope"):
            with self.subTest(baseline=baseline), tempfile.TemporaryDirectory(prefix="smoke-history-") as temp:
                database = Path(temp) / "test.db"
                with patch.dict(os.environ, {"DATABASE_URL": "sqlite+aiosqlite:///" + database.as_posix()}):
                    get_settings.cache_clear()
                    try:
                        command.upgrade(_config(), baseline)
                        engine = create_engine("sqlite:///" + database.as_posix())
                        try:
                            with engine.begin() as connection:
                                connection.execute(Client.__table__.insert().values(
                                    id="fixture-history-device", name="Preserved device",
                                    git_creds={"token": "fixture-history-token"}))
                        finally:
                            engine.dispose()
                        command.upgrade(_config(), "head")
                        command.upgrade(_config(), "head")
                        with closing(sqlite3.connect(database)) as connection:
                            self.assertEqual(connection.execute(
                                "SELECT version_num FROM alembic_version").fetchall(),
                                [(CURRENT_HEAD,)])
                            name, raw = connection.execute(
                                "SELECT name, git_creds FROM client WHERE id='fixture-history-device'").fetchone()
                            self.assertEqual(name, "Preserved device")
                            self.assertEqual([row[2] for row in connection.execute(
                                "PRAGMA index_info('ix_remote_screen_source_state_expiry')")],
                                ["source_client_id", "state", "expires_at"])
                            self.assertEqual(json.loads(raw), {"token": "fixture-history-token"})
                            self.assertIsNotNone(connection.execute(
                                "SELECT name FROM sqlite_master WHERE type='table' AND name='im_connection'").fetchone())
                            for table in ("legal_draft", "legal_version", "legal_receipt"):
                                self.assertEqual(connection.execute(f"SELECT count(*) FROM {table}").fetchone(), (0,))
                            self.assertIsNotNone(connection.execute(
                                "SELECT name FROM sqlite_master WHERE type='table' AND name='personal_conversation_relay'").fetchone())
                            self.assertIsNotNone(connection.execute(
                                "SELECT name FROM sqlite_master WHERE type='table' AND name='account_conversation_project'").fetchone())
                            columns = {row[1] for row in connection.execute(
                                "PRAGMA table_info(automation_execution_session)")}
                            self.assertTrue({"delivery_stream_id", "delivery_seq", "delivery_digest", "persisted_seq"} <= columns)
                    finally:
                        get_settings.cache_clear()

    def test_model_source_upgrade_scrubs_only_local_inline_receipt_references(self):
        from app.models import AiScheduleRun
        with tempfile.TemporaryDirectory(prefix="smoke-schedule-model-history-") as temp:
            database = Path(temp) / "test.db"
            with patch.dict(os.environ, {"DATABASE_URL": "sqlite+aiosqlite:///" + database.as_posix()}):
                get_settings.cache_clear()
                try:
                    command.upgrade(_config(), "0088_schedule_requirement_source")
                    engine = create_engine("sqlite:///" + database.as_posix())
                    ordinary = {"conversationInput": {"modelName": "hub-model", "text": "preserved"},
                                "route": {"resolved": {"model": "hub-model"}},
                                "pluginInputs": {"model": "local:user-authored-input"},
                                "images": [{"model": value} for value in (
                                    "image::device:provider::hub-model", "image::::local:opaque",
                                    "image::  ::local:opaque", "image::device:provider::Local:opaque")]}
                    private = {"conversationInput": {"modelName": "local:opaque", "text": "preserved"},
                               "route": {"resolved": {"model": " image::device:provider:: local:opaque "}}}
                    marked_private = {"modelSource": "device", "modelName": "private-wire",
                                      "route": {"resolved": {"model": "private-wire"}},
                                      "pluginInputs": {"model": "local:user-authored-input"}}
                    try:
                        with engine.begin() as connection:
                            for identity, receipt in (("private", private), ("ordinary", ordinary),
                                                      ("marked-private", marked_private)):
                                connection.execute(AiScheduleRun.__table__.insert().values(
                                    id=identity, schedule_id="fixture-schedule", receipt=receipt))
                    finally:
                        engine.dispose()
                    command.upgrade(_config(), "head")
                    command.upgrade(_config(), "head")
                    with closing(sqlite3.connect(database)) as connection:
                        rows = {row[0]: json.loads(row[1]) for row in connection.execute(
                            "SELECT id, receipt FROM ai_schedule_run")}
                    self.assertEqual(rows["ordinary"], ordinary)
                    self.assertEqual(rows["private"]["conversationInput"], {
                        "modelName": "", "modelSource": "device", "text": "preserved"})
                    self.assertEqual(rows["private"]["route"]["resolved"], {
                        "model": "", "modelSource": "device"})
                    self.assertEqual(rows["marked-private"], {"modelSource": "device", "modelName": "",
                        "route": {"resolved": {"model": "", "modelSource": "device"}},
                        "pluginInputs": {"model": "local:user-authored-input"}})
                    self.assertNotIn("local:opaque", json.dumps(rows["private"]))
                finally:
                    get_settings.cache_clear()

    def test_requirement_source_upgrade_preserves_existing_schedules_and_task_links(self):
        with tempfile.TemporaryDirectory(prefix="smoke-schedule-source-history-") as temp:
            database = Path(temp) / "test.db"
            with patch.dict(os.environ, {"DATABASE_URL": "sqlite+aiosqlite:///" + database.as_posix()}):
                get_settings.cache_clear()
                try:
                    command.upgrade(_config(), "0086_usage_quota_scope")
                    engine = create_engine("sqlite:///" + database.as_posix())
                    try:
                        with engine.begin() as connection:
                            schedules = Table("ai_schedule", MetaData(), autoload_with=connection)
                            self.assertNotIn("source_requirement", schedules.c)
                            connection.execute(Client.__table__.insert().values(
                                id="fixture-source-device", name="Preserved source device"))
                            connection.execute(Task.__table__.insert().values(
                                id="fixture-source-task", title="Original requirement", note="Original background",
                                owner_client_id="fixture-source-device", automation_schedule_id="schedule-enabled",
                                requirement_version=7))
                            for enabled in (True, False):
                                connection.execute(schedules.insert().values(
                                    id="schedule-enabled" if enabled else "schedule-disabled",
                                    title="Preserved schedule", note="Keep original schedule instructions",
                                    every="weekly", at_hour=14, at_minute=35, weekday=3,
                                    model_name="managed::local:variant" if enabled else "Local:Enterprise",
                                    assignee_id="local:pi", assignee_type="agent", repo_id="fixture-repository",
                                    flow=False, owner_client_id="fixture-source-device", enabled=enabled,
                                    last_task_id="fixture-source-task", last_error="Preserved previous result",
                                    created_by_name="Preserved owner", created_by="fixture-source-owner",
                                    owner_user_id="fixture-source-owner", source_app={"id": "preserved-app"}))
                            old_schedules = [dict(row) for row in connection.execute(
                                text("SELECT * FROM ai_schedule ORDER BY id")).mappings()]
                            old_tasks = [dict(row) for row in connection.execute(text("SELECT * FROM task")).mappings()]
                    finally:
                        engine.dispose()

                    def assert_preserved(expected_source):
                        with closing(sqlite3.connect(database)) as connection:
                            connection.row_factory = sqlite3.Row
                            self.assertEqual([row[0] for row in connection.execute(
                                "SELECT version_num FROM alembic_version")], [CURRENT_HEAD])
                            column = next(row for row in connection.execute("PRAGMA table_info(ai_schedule)")
                                          if row["name"] == "source_requirement")
                            self.assertEqual(column["notnull"], 1)
                            self.assertEqual(column["dflt_value"], "'{}'")
                            model_source = next(row for row in connection.execute(
                                "PRAGMA table_info(ai_schedule)") if row["name"] == "model_source")
                            self.assertEqual(model_source["notnull"], 1)
                            self.assertEqual(model_source["dflt_value"], "'managed'")
                            actual = [dict(row) for row in connection.execute("SELECT * FROM ai_schedule ORDER BY id")]
                            for row in actual:
                                self.assertIsNone(row.pop("activation_at"))
                                self.assertEqual(row.pop("model_source"), "managed")
                                self.assertEqual(row.pop("device_bound_runner"), 0)
                                self.assertEqual(row.pop("target_desktop_id"), "")
                                self.assertEqual(json.loads(row.pop("source_requirement")),
                                                 expected_source if row["id"] == "schedule-enabled" else {})
                            self.assertEqual(actual, old_schedules)
                            self.assertEqual([dict(row) for row in connection.execute("SELECT * FROM task")], old_tasks)

                    command.upgrade(_config(), "head")
                    assert_preserved({})
                    provenance = {"id": "fixture-source-task", "title": "Recorded source", "requirementVersion": 7}
                    with closing(sqlite3.connect(database)) as connection:
                        connection.execute("UPDATE ai_schedule SET source_requirement=? WHERE id='schedule-enabled'",
                                           (json.dumps(provenance),))
                        connection.commit()
                    command.upgrade(_config(), "head")
                    assert_preserved(provenance)
                finally:
                    get_settings.cache_clear()


class SQLiteMergeCompatibilityTests(unittest.TestCase):
    def _historical_snapshot(self, revision):
        directory = Path(self.enterContext(tempfile.TemporaryDirectory(prefix="soduwork-migration-base-")))
        database = directory / "base.db"
        environment = {
            "DATABASE_URL": "sqlite+aiosqlite:///" + database.as_posix(),
            "SODUWORK_DATA_ROOT": str(directory / "data"),
            "SODUWORK_ENV": "development",
            "CLUSTER_REDIS_URL": "",
        }
        with patch.dict(os.environ, environment):
            get_settings.cache_clear()
            try:
                command.upgrade(_config(), revision)
            finally:
                get_settings.cache_clear()
        return database

    @staticmethod
    def _copy_snapshot(source, target):
        # Each branch still migrates its own database from the actual common parent.
        with closing(sqlite3.connect(source)) as base, closing(sqlite3.connect(target)) as copy:
            base.backup(copy)

    def test_proxy_and_peer_merge_preserves_data_from_either_installed_branch(self):
        proxy = "0093_proxy_usage_shadow"
        peer = "0093_device_peer_identity"
        snapshot = self._historical_snapshot("0092_task_text_storage")
        for installed in ((proxy,), (peer,), (proxy, peer)):
            with self.subTest(installed=installed), tempfile.TemporaryDirectory(prefix="soduwork-peer-merge-") as folder:
                filename = Path(folder) / "test.db"
                self._copy_snapshot(snapshot, filename)
                environment = {
                    "DATABASE_URL": "sqlite+aiosqlite:///" + filename.as_posix(),
                    "SODUWORK_DATA_ROOT": str(Path(folder) / "data"),
                    "SODUWORK_ENV": "development",
                    "CLUSTER_REDIS_URL": "",
                }
                with patch.dict(os.environ, environment):
                    get_settings.cache_clear()
                    try:
                        config = _config()
                        for parent in installed:
                            command.upgrade(config, parent)

                        old_peers, old_usage = [], []
                        with closing(sqlite3.connect(filename)) as database, database:
                            self.assertEqual({row[0] for row in database.execute(
                                "SELECT version_num FROM alembic_version")}, set(installed))
                            if peer in installed:
                                database.execute("INSERT INTO client_peer_identity (client_id,role,public_key) "
                                                 "VALUES ('fixture-device','desktop','fixture-public-key')")
                                old_peers = database.execute("SELECT * FROM client_peer_identity").fetchall()
                            if proxy in installed:
                                database.execute(
                                    "INSERT INTO proxy_usage_observation (id,client_id,user_id,agent,provider,model,"
                                    "funding,protocol,outcome,evidence,provider_response_hash,counts) "
                                    "VALUES ('fixture-usage','fixture-device','fixture-user','runner','provider','model',"
                                    "'managed','http','success','reported','fixture-digest',?)",
                                    (json.dumps({"input": 17}),))
                                old_usage = database.execute("SELECT * FROM proxy_usage_observation").fetchall()

                        for _ in range(2):
                            command.upgrade(config, "head")
                            with closing(sqlite3.connect(filename)) as database:
                                self.assertEqual(database.execute(
                                    "SELECT version_num FROM alembic_version").fetchall(), [(CURRENT_HEAD,)])
                                self.assertEqual(database.execute(
                                    "SELECT * FROM client_peer_identity").fetchall(), old_peers)
                                self.assertEqual(database.execute(
                                    "SELECT * FROM proxy_usage_observation").fetchall(), old_usage)
                                self.assertEqual([row[1] for row in database.execute(
                                    "PRAGMA table_info(client_peer_identity)") if row[5]], ["client_id"])
                                index_name = "ix_proxy_usage_observation_recorded_at"
                                self.assertIn(index_name, [row[1] for row in database.execute(
                                    "PRAGMA index_list(proxy_usage_observation)")])
                                self.assertEqual([row[2] for row in database.execute(
                                    f"PRAGMA index_info({index_name})")], ["recorded_at"])
                    finally:
                        get_settings.cache_clear()

    def test_only_the_known_noop_marker_is_normalized(self):
        cases = (
            (["0066_schedule_account_ownership"], False,
             ["0066_schedule_account_ownership"]),
            (["unrecognized_revision"], False, ["unrecognized_revision"]),
            ([OLD_MERGE, "0065_merge_usage_notifications"], True,
             [CANONICAL_MERGE, "0065_merge_usage_notifications"]),
            ([OLD_MERGE, CANONICAL_MERGE], True, [CANONICAL_MERGE]),
        )
        for before, changed, after in cases:
            with self.subTest(before=before):
                engine = create_engine("sqlite://")
                try:
                    with engine.begin() as connection:
                        connection.exec_driver_sql(
                            "CREATE TABLE alembic_version "
                            "(version_num VARCHAR(32) NOT NULL PRIMARY KEY)")
                        for revision in before:
                            connection.exec_driver_sql(
                                "INSERT INTO alembic_version VALUES (?)", (revision,))
                        self.assertEqual(normalize_sqlite_merge_revision(connection), changed)
                        self.assertEqual(set(connection.exec_driver_sql(
                            "SELECT version_num FROM alembic_version").scalars()), set(after))
                        self.assertFalse(normalize_sqlite_merge_revision(connection))
                finally:
                    engine.dispose()

    def test_empty_sqlite_and_postgres_are_untouched(self):
        engine = create_engine("sqlite://")
        try:
            with engine.begin() as connection:
                self.assertFalse(normalize_sqlite_merge_revision(connection))
                self.assertEqual(connection.exec_driver_sql(
                    "SELECT name FROM sqlite_master WHERE type='table'").all(), [])
        finally:
            engine.dispose()
        postgres = Mock(dialect=SimpleNamespace(name="postgresql"))
        self.assertFalse(normalize_sqlite_merge_revision(postgres))
        self.assertEqual(postgres.mock_calls, [])

    def test_old_sqlite_marker_upgrades_to_single_head_without_replaying_business_migrations(self):
        from app.config import get_settings

        with tempfile.TemporaryDirectory(prefix="soduwork-merge-compat-") as directory:
            path = Path(directory) / ".smoke-merge.db"
            environment = {
                "DATABASE_URL": "sqlite+aiosqlite:///" + path.as_posix(),
                "AUTH_SECRET": "isolated-merge-compatibility-secret-20261024",
                "ADMIN_PASS": "isolated-merge-test-password",
                "SODUWORK_ENV": "development", "CLUSTER_REDIS_URL": "",
                "SODUWORK_DATA_ROOT": str(Path(directory) / "data"),
            }
            with patch.dict(os.environ, environment):
                get_settings.cache_clear()
                try:
                    command.upgrade(_config(), CANONICAL_MERGE)
                    with closing(sqlite3.connect(path)) as database, database:
                        database.execute(
                            "INSERT INTO app_user(id,username,password_hash,display_name,"
                            "org_id,role_id,is_super,is_active,positions,domains,auth_version) "
                            "VALUES('preserved-user','preserved-user','existing-hash',"
                            "'Existing person','existing-org','existing-role',0,1,'[]','[]',7)")
                        database.execute("UPDATE alembic_version SET version_num=?", (OLD_MERGE,))
                        before = [statement for statement in database.iterdump()
                                  if "alembic_version" not in statement]
                    for _ in range(2):
                        command.upgrade(_config(), "head")
                        with closing(sqlite3.connect(path)) as database:
                            self.assertEqual(database.execute(
                                "SELECT version_num FROM alembic_version").fetchall(),
                                [(CURRENT_HEAD,)])
                            self.assertEqual(database.execute(
                                "SELECT username FROM app_user WHERE id='preserved-user'").fetchone()[0],
                                "preserved-user")
                            self.assertIsNotNone(database.execute(
                                "SELECT name FROM sqlite_master WHERE type='table' AND name='im_connection'"
                            ).fetchone())
                finally:
                    get_settings.cache_clear()

    def test_legal_account_merge_preserves_data_from_either_installed_branch(self):
        snapshot = self._historical_snapshot("0079_native_discovery")
        for installed in ("0080_legal_publications", "0080_account_lifecycle", "both"):
            with self.subTest(installed=installed), tempfile.TemporaryDirectory(prefix="soduwork-legal-merge-") as folder:
                filename = Path(folder) / ".smoke-merge.db"
                self._copy_snapshot(snapshot, filename)
                environment = {"DATABASE_URL": "sqlite+aiosqlite:///" + filename.as_posix(),
                    "AUTH_SECRET": "isolated-legal-merge-secret", "ADMIN_PASS": "isolated-legal-merge-password",
                    "SODUWORK_ENV": "development", "CLUSTER_REDIS_URL": "", "SODUWORK_DATA_ROOT": str(Path(folder) / "data")}
                with patch.dict(os.environ, environment):
                    get_settings.cache_clear()
                    try:
                        config = _config()
                        parents = ("0080_legal_publications", "0080_account_lifecycle") if installed == "both" else (installed,)
                        for parent in parents:
                            command.upgrade(config, parent)
                        with closing(sqlite3.connect(filename)) as database, database:
                            database.execute("INSERT INTO account_conversation "
                                "(id,owner_user_id,source_client_id,source_session_id,title,archived,deleted,revision) "
                                "VALUES ('retained','owner','device','native','Preserved title',1,0,7)")
                            if "0080_account_lifecycle" in parents:
                                database.execute("UPDATE account_conversation SET lifecycle_revision=7")
                            if "0080_legal_publications" in parents:
                                database.execute("INSERT INTO legal_draft (kind,revision,payload,updated_by) "
                                    "VALUES ('terms',3,'{}','publisher')")
                                database.execute("INSERT INTO legal_version "
                                    "(id,kind,version,payload,digest,action,effective_at,published_at,published_by) "
                                    "VALUES ('original','terms','v1','{}','original-digest','accept','2026-01-01','2026-01-01','publisher')")
                                database.execute("INSERT INTO legal_receipt "
                                    "(id,user_id,version_id,action,locale,digest,device_id) "
                                    "VALUES ('receipt','owner','original','accept','en-US','original-digest','device')")
                        command.upgrade(config, "head")
                        command.upgrade(config, "head")
                        with closing(sqlite3.connect(filename)) as database:
                            self.assertEqual(database.execute("SELECT version_num FROM alembic_version").fetchall(), [(CURRENT_HEAD,)])
                            expected_revision = 7 if "0080_account_lifecycle" in parents else 0
                            self.assertEqual(database.execute("SELECT title,archived,deleted,revision,lifecycle_revision "
                                "FROM account_conversation").fetchall(), [("Preserved title", 1, 0, 7, expected_revision)])
                            if "0080_legal_publications" in parents:
                                self.assertEqual(database.execute("SELECT revision FROM legal_draft").fetchone(), (3,))
                                self.assertEqual(database.execute("SELECT digest FROM legal_version").fetchone(), ("original-digest",))
                                self.assertEqual(database.execute("SELECT version_id,action,locale,digest FROM legal_receipt").fetchone(),
                                    ("original", "accept", "en-US", "original-digest"))
                            else:
                                self.assertEqual(database.execute("SELECT count(*) FROM legal_version").fetchone(), (0,))
                    finally:
                        get_settings.cache_clear()


    def test_startup_merges_historical_heads_and_checks_exact_readiness(self):
        from app.config import get_settings

        with tempfile.TemporaryDirectory(prefix="soduwork-startup-merge-") as directory:
            path = Path(directory) / ".smoke-startup.db"
            url = "sqlite+aiosqlite:///" + path.as_posix()
            environment = {
                "DATABASE_URL": url,
                "AUTH_SECRET": "isolated-startup-merge-secret-20261024",
                "ADMIN_PASS": "isolated-merge-test-password",
                "SODUWORK_ENV": "development", "CLUSTER_REDIS_URL": "",
                "SODUWORK_DATA_ROOT": str(Path(directory) / "data"),
            }

            def set_markers(markers):
                with closing(sqlite3.connect(path)) as database, database:
                    database.execute("DELETE FROM alembic_version")
                    database.executemany("INSERT INTO alembic_version VALUES (?)",
                                         [(marker,) for marker in markers])

            def snapshot():
                with closing(sqlite3.connect(path)) as database:
                    markers = set(row[0] for row in database.execute(
                        "SELECT version_num FROM alembic_version"))
                    business = [statement for statement in database.iterdump()
                                if "alembic_version" not in statement]
                    return markers, business

            async def verify_startup():
                engine = create_async_engine(url)
                metadata = Mock(sorted_tables=[])
                ensure, backfill = Mock(), Mock()
                before = snapshot()[1]
                try:
                    markers = (CANONICAL_MERGE, "0065_merge_usage_notifications")
                    set_markers(markers)
                    with self.assertRaises(SchemaMigrationError):
                        await migrate_database(engine, metadata, ensure, backfill, mode="check")
                    self.assertEqual(snapshot()[0], set(markers))
                    for _ in range(2):
                        self.assertEqual(await migrate_database(
                            engine, metadata, ensure, backfill), CURRENT_HEAD)
                        current_markers, business = snapshot()
                        self.assertEqual(current_markers, {CURRENT_HEAD})
                        self.assertTrue(any("CREATE TABLE im_connection" in statement
                                            for statement in business))
                    head_business = snapshot()[1]
                    self.assertEqual(await migrate_database(
                        engine, metadata, ensure, backfill, mode="check"), CURRENT_HEAD)
                    metadata.create_all.assert_not_called()
                    ensure.assert_not_called()
                    backfill.assert_not_called()

                    # check mode must reject an extra marker even when the
                    # correct head is present, without rewriting either one.
                    markers = (CURRENT_HEAD, "0001_commercial_baseline")
                    set_markers(markers)
                    with self.assertRaises(SchemaMigrationError):
                        await migrate_database(engine, metadata, ensure, backfill, mode="check")
                    self.assertEqual(snapshot(), (set(markers), head_business))

                    # A provisional marker mixed with another revision must
                    # take the versioned route, never the schema-adoption path.
                    with patch.object(schema_migrations, "_upgrade_head",
                                      side_effect=RuntimeError("normal upgrade reached")):
                        with self.assertRaisesRegex(RuntimeError, "normal upgrade reached"):
                            await migrate_database(engine, metadata, ensure, backfill)
                    metadata.create_all.assert_not_called()
                    ensure.assert_not_called()
                    backfill.assert_not_called()

                    set_markers(("0001_commercial_baseline",))
                    with patch.object(schema_migrations, "_stamp_adopted_schema",
                                      side_effect=RuntimeError("legacy adoption reached")):
                        with self.assertRaisesRegex(RuntimeError, "legacy adoption reached"):
                            await migrate_database(engine, metadata, ensure, backfill)
                    metadata.create_all.assert_called_once()
                    ensure.assert_called_once()
                    backfill.assert_called_once()
                finally:
                    await engine.dispose()

            with patch.dict(os.environ, environment):
                get_settings.cache_clear()
                try:
                    command.upgrade(_config(), CANONICAL_MERGE)
                    with closing(sqlite3.connect(path)) as database, database:
                        database.execute(
                            "INSERT INTO app_user(id,username,password_hash,display_name,"
                            "org_id,role_id,is_super,is_active,positions,domains,auth_version) "
                            "VALUES('startup-user','startup-user','unchanged-hash',"
                            "'Existing person','existing-org','existing-role',0,1,'[]','[]',7)")
                    asyncio.run(verify_startup())
                finally:
                    get_settings.cache_clear()


if __name__ == "__main__":
    unittest.main()
