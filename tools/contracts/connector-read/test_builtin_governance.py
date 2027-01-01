"""Offline regression tests. Run with python3 -I -B -S tools/contracts/connector-read/test_builtin_governance.py."""
from collections import Counter
import copy
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import builtin_governance as plan  # noqa: E402


class Governance(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.matrix = plan.matrix()
        cls.rows = {item["provider"]: item for item in cls.matrix["providers"]}
        cls.tools = [tool for row in cls.rows.values() for tool in row["tools"]]

    def test_live_evidence_is_separate_from_schema_fixtures(self):
        self.assertEqual(len(self.rows), 59)
        self.assertEqual(len(self.tools), 221)
        self.assertEqual(Counter(t["track"] for t in self.tools),
                         {"business": 135, "nonread": 55, "host": 24, "query_sql": 3, "ping": 4})
        self.assertEqual(sum(t["bridged"] for t in self.tools), 10)
        self.assertEqual(sum(t["positiveInputs"] for t in self.tools), 258)
        self.assertEqual(sum(t["negativeInputs"] for t in self.tools), 1119)
        self.assertTrue(all(t["negativeInputs"] >= 2 and t["positiveInputs"] for t in self.tools))
        quality = plan.qa.catalog(plan.qa.quality.load_manifest(plan.qa.DIRECTORY))
        for key, row in self.rows.items():
            with self.subTest(provider=key):
                self.assertEqual(row["quality"], quality[key]["status"])
                self.assertEqual([t["name"] for t in row["tools"] if t["acceptedForBusinessRead"]],
                                 quality[key]["verifiedTools"])

    def test_review_targets_match_the_unconfirmed_forms_for_the_exact_revisions(self):
        for key, row in self.rows.items():
            with self.subTest(provider=key):
                args = SimpleNamespace(catalog=False, draft=key, review=None)
                if row["quality"] == "disabled":
                    self.assertIsNone(row["firstRead"])
                    with self.assertRaises(ValueError):
                        plan.qa.run(args)
                    continue
                draft = plan.qa.run(args)
                self.assertEqual(row["revision"], draft["revision"])
                self.assertIn(row["firstRead"], draft["tools"])
                self.assertEqual([t["name"] for t in row["tools"] if t["track"] == "business"], draft["tools"])
                self.assertFalse(any(draft["checks"].values()))
                doc = plan.qa.connector_catalog.load_provider(plan.inventory.SOURCES / (key + ".json"))
                with self.assertRaises(ValueError):
                    plan.qa.quality.acceptance(doc, draft)

    def test_specialized_implementations_and_hidden_entries_stay_distinct(self):
        self.assertEqual(Counter(row["lane"] for row in self.rows.values()),
                         {"database": 7, "native": 9, "pilot": 4, "projection": 26, "review": 9, "hidden": 4})
        for key in ("kling", "volcengine-ark", "runway", "elevenlabs"):
            self.assertEqual(self.rows[key]["lane"], "hidden")
        for key in ("salesforce", "shopify", "linear", "trello", "telegram"):
            self.assertEqual(self.rows[key]["lane"], "review")
        self.assertEqual(plan.lane({"quality": {"status": "disabled"}}), "disabled")
        self.assertTrue(self.rows["hubspot"]["configCheckOnly"])
        self.assertEqual(self.rows["mysql"]["lane"], "database")

    def test_new_providers_and_inappropriate_first_cases_require_review(self):
        with patch.object(plan.inventory, "inventory", return_value=[{"id": "unknown"}]):
            with self.assertRaisesRegex(ValueError, "retired providers"):
                plan.matrix()
        row = next(item for item in plan.inventory.inventory() if item["id"] == "gmail")
        doc = plan.qa.connector_catalog.load_provider(plan.inventory.SOURCES / "gmail.json")
        for name in ("send_message", "list_labels", "missing"):
            with self.subTest(name=name), patch.dict(plan.FOCUS, gmail=(name, "试验", "test")):
                with self.assertRaisesRegex(ValueError, "First case"):
                    plan.review(row, doc, [])
        with self.assertRaises(ValueError):
            plan.track({"name": "other", "access": "read"}, [])

    def test_permissive_shapes_or_invalid_operation_fixtures_block_publication(self):
        with self.assertRaises(ValueError):
            plan.cases("sample", {"inputSchema": {"additionalProperties": True}})
        with self.assertRaises(ValueError):
            plan.sample({"type": "string", "pattern": "^unreviewed-schema$"})
        with self.assertRaises(ValueError):
            plan.change_sample("mysql", "new-operation")
        doc = plan.qa.connector_catalog.load_provider(plan.inventory.SOURCES / "mysql.json")
        tool = next(item for item in doc["tools"] if item["name"] == "database_change")
        batch = plan.cases("mysql", tool)
        self.assertEqual({args["operation"] for args in batch["accept"]},
                         set(tool["inputSchema"]["properties"]["operation"]["enum"]))
        with self.assertRaisesRegex(ValueError, "Database rejected"):
            plan.validate_database(doc, {**batch, "accept": [{"operation": "update", "table": "sample"}]})
        with self.assertRaisesRegex(ValueError, "Database accepted"):
            plan.validate_database(doc, {**batch, "reject": batch["accept"]})

    def test_published_checklist_pins_the_full_matrix(self):
        saved = plan.REPORT.read_text(encoding="utf-8")
        self.assertEqual(plan.markdown(self.matrix), saved)
        changed = copy.deepcopy(self.matrix)
        # A revision-only change must be visible even if the summary counts still match.
        changed["providers"][0]["revision"] = "0" * 64
        self.assertNotEqual(plan.markdown(changed), saved)

    def test_pilot_queue_includes_only_exposed_tools_without_promoting_them(self):
        data = plan.retest.select(self.matrix)
        self.assertEqual(data["mode"], "pilot-review")
        self.assertFalse(data["published"])
        self.assertEqual({row["provider"] for row in data["providers"]},
                         {"gmail", "google-drive", "jira", "hubspot", "mysql", "mongodb"})
        tools = [tool for row in data["providers"] for tool in row["tools"]]
        self.assertEqual(len(tools), 10)
        self.assertTrue(all(tool["bridged"] and tool["track"] == "business" for tool in tools))
        self.assertEqual(plan.markdown(self.matrix), plan.REPORT.read_text(encoding="utf-8"))

    def test_impact_includes_shared_execution_paths_and_never_echoes_filenames(self):
        def affected(*paths):
            report = plan.retest.select(self.matrix, paths)
            self.assertFalse(report["published"])
            self.assertNotIn("private-marker", json.dumps(report))
            return {item["provider"] for item in report["providers"]}
        self.assertEqual(affected("private-marker"), set())
        self.assertEqual(affected(plan.retest.BRIDGES + "jira.connector.json"), {"jira"})
        self.assertEqual(affected(plan.retest.SERVICE + "network_query.py",
                                  plan.retest.PROVIDERS + "providers/gmail.json"), {"mysql", "postgres", "gmail"})
        self.assertEqual(affected("tools/connector-runtime/sdk.py"),
                         {"postgres", "mysql", "sqlite", "redis", "mongodb", "clickhouse", "elasticsearch"})
        self.assertEqual(affected(plan.retest.PROVIDERS + "providers/private-marker.json"), set(self.rows))
        self.assertEqual(affected(plan.retest.PROVIDERS + "validation.cjs"), set(self.rows))

    def test_runner_dependency_changes_cover_the_database_kits(self):
        result = plan.retest.select(self.matrix, ["hub-backend/requirements-runner.txt"])
        self.assertEqual({row["provider"] for row in result["providers"]},
                         {key for key, row in self.rows.items() if row["lane"] == "database"})
        self.assertEqual(sum(len(row["tools"]) for row in result["providers"]), 39)
        self.assertFalse(result["published"])

    def test_git_impact_includes_staged_unstaged_deleted_and_new_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            def git(*args):
                subprocess.run(["git", *args], cwd=root, check=True, capture_output=True)
            git("init", "-q")
            for name in ["staged", "unstaged", "removed"]:
                (root / name).write_text("original")
            git("add", ".")
            git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
                "-c", "commit.gpgSign=false", "-c", "core.hooksPath=/dev/null", "commit", "-m", "Fixture")
            for name in ["staged", "unstaged", "new file"]:
                (root / name).write_text("new")
            git("add", "staged")
            (root / "removed").unlink()
            _, changed = plan.retest.changes(root, "HEAD")
            self.assertEqual(set(changed), {"staged", "unstaged", "removed", "new file"})
            with self.assertRaisesRegex(ValueError, "^Could not compare"):
                plan.retest.changes(root, "--private-marker")

    def test_export_from_outside_the_repository_contains_no_request_or_account_data(self):
        cli = [sys.executable, "-I", "-S", "-B", plan.__file__, "--provider"]
        with tempfile.TemporaryDirectory() as tmp:
            result = subprocess.run([*cli, "jira"], cwd=tmp, capture_output=True, check=True, timeout=30)
            self.assertEqual(json.loads(result.stdout)["providers"], [self.rows["jira"]])
            denied = subprocess.run([*cli, "../jira"], cwd=tmp, capture_output=True, timeout=30)
            self.assertNotEqual(denied.returncode, 0)
            self.assertFalse(denied.stdout)
            self.assertEqual(list(Path(tmp).iterdir()), [])
        self.assertNotRegex(json.dumps(self.matrix), r"https?://|inputSchema|authHeader|fixedQuery|apiToken|baseUrl")


if __name__ == "__main__":
    unittest.main()
