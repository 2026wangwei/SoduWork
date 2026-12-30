"""Offline business-evidence checks. All positive receipts in this file are synthetic."""
import copy
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
from app.services import capability_catalog as catalog, connector_catalog, connector_quality as quality

ROOT = Path(__file__).resolve().parents[1]
BUNDLE = ROOT / "skills/mcp-tools/connectors"
TOOL = ROOT / "tools/contracts/connector-read/builtin_quality.py"


class BusinessEvidence(unittest.TestCase):
    def setUp(self):
        self.doc = connector_catalog.load_provider(BUNDLE / "providers/jira.json")
        self.acceptance = {
            "provider": "jira", "revision": quality.revision(self.doc), "environment": "live",
            "review": "QA-42", "testedOn": "2026-01-01", "tools": ["get_issue"],
            "checks": dict.fromkeys(quality.CHECKS, True),
        }

    def test_shipped_evidence_matches_studio_and_stays_out_of_account_and_auth_data(self):
        studio = json.loads((ROOT / "skills/mcp-studio/references/connectors.json").read_text(encoding="utf-8"))
        providers = {item["providerId"]: item for item in connector_catalog.templates()}
        self.assertCountEqual(providers, [path.stem for path in (BUNDLE / "providers").glob("*.json")])
        self.assertEqual({k: v["quality"] for k, v in providers.items()},
                         {entry["id"]: entry["quality"] for entry in studio})
        for key, row in providers.items():
            projected = row["quality"]
            self.assertEqual(row["trust"], "reviewed")
            self.assertNotIn("quality", row["template"])
            self.assertEqual(set(projected), {"status", "listed", "verifiedTools", "pilotTools"})
            self.assertEqual(projected["status"] == "verified", bool(projected["verifiedTools"]))
            self.assertEqual(catalog.mcp_template("connector-" + key)["quality"], projected)
        self.assertNotIn("quality", catalog.mcp_template("mcp-time"))
        self.assertNotIn("ping", quality.candidates(connector_catalog.load_provider(BUNDLE / "providers/mongodb.json")))
        self.assertNotIn("get_myself", quality.candidates(self.doc))

    def test_verified_scope_is_an_explicit_subset_and_never_a_grant(self):
        records = quality.load_manifest(BUNDLE)
        before = copy.deepcopy(self.doc)
        records["jira"]["acceptance"] = self.acceptance
        result = quality.project(self.doc, records)
        self.assertEqual(result, {"status": "verified", "listed": True,
                                  "pilotTools": ["search_issues_jql", "get_issue"], "verifiedTools": ["get_issue"]})
        self.assertEqual(self.doc, before)
        self.assertEqual(quality.public({**self.doc, "name": "different"}, records), quality.pending())
        self.assertEqual(quality.public(self.doc, {}), quality.pending())

    def test_invalid_or_untrusted_receipts_never_promote(self):
        for patching in [
            {"environment": "fixture"}, {"environment": "probe"}, {"testedOn": "3000-01-01"},
            {"testedOn": "2025-02-29"}, {"testedOn": "private"}, {"review": "free text"},
            {"provider": "github"}, {"revision": "0" * 64}, {"account": "private"},
            {"tools": []}, {"tools": ["get_issue", "get_issue"]}, {"tools": ["get_myself"]},
            {"tools": ["create_issue"]}, {"tools": ["unknown"]}, {"tools": [{}]},
            {"checks": {}}, {"checks": {**self.acceptance["checks"], "revocation": 1}},
            *({"checks": {**self.acceptance["checks"], check: False}} for check in quality.CHECKS),
        ]:
            record = {"jira": {"acceptance": {**self.acceptance, **patching}}}
            with self.subTest(patching=patching):
                with self.assertRaises(ValueError):
                    quality.project(self.doc, record)
                self.assertEqual(quality.public(self.doc, record), quality.pending())

    def test_disable_wins_even_if_old_receipt_was_left_in_place(self):
        record = {"jira": {"disabled": True, "acceptance": self.acceptance}}
        with self.assertRaises(ValueError):
            quality.project(self.doc, record)
        self.assertEqual(quality.public(self.doc, record), {**quality.pending(listed=False), "status": "disabled"})
        for invalid in [{"status": "verified"}, {"listed": 1}, {"pilot": None}, {"disabled": "false"}, []]:
            with self.assertRaises(ValueError):
                quality.project(self.doc, {"jira": invalid})

    def test_duplicate_and_oversize_manifests_are_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "quality.json"
            for raw in [b'{"version":1,"providers":{},"providers":{}}',
                        b'{"version":true,"providers":{}}', b" " * (quality.MAX_BYTES + 1), b"\xff"]:
                target.write_bytes(raw)
                with self.assertRaises(ValueError):
                    quality.load_manifest(target.parent)

    def test_cli_starts_unconfirmed_and_never_publishes_or_echoes_unexpected_data(self):
        def run(*args):
            return subprocess.run([sys.executable, "-I", "-B", "-S", str(TOOL), *args],
                                  capture_output=True, text=True, timeout=15)

        original = (BUNDLE / "quality.json").read_bytes()
        example = json.loads(run("--draft", "jira").stdout)
        self.assertEqual(example["environment"], "unconfirmed")
        self.assertFalse(any(example["checks"].values()))
        self.assertEqual(example["tools"], ["search_issues_jql", "get_issue"])
        with tempfile.TemporaryDirectory() as tmp:
            filename = Path(tmp) / "form.json"
            for doc in (example, {**self.acceptance, "account": "private-material"},
                        {**self.acceptance, "testedOn": "private-material"}):
                filename.write_text(json.dumps(doc), encoding="utf-8")
                res = run("--review", str(filename))
                self.assertNotEqual(res.returncode, 0)
                self.assertNotIn("private-material", res.stderr + res.stdout)
            filename.write_text(json.dumps(self.acceptance), encoding="utf-8")
            res = run("--review", str(filename))
            self.assertEqual(res.returncode, 0, res.stderr)
            self.assertEqual(json.loads(res.stdout), {"provider": "jira", "tools": ["get_issue"],
                                                      "result": "ready-for-human-review", "published": False})
        self.assertEqual((BUNDLE / "quality.json").read_bytes(), original)


class CatalogDelivery(unittest.IsolatedAsyncioTestCase):
    async def test_same_quality_reaches_personal_and_admin_catalogs(self):
        async def selections(*_):
            yield set(), None

        with (patch.object(catalog.skills, "catalog_with_policy", return_value=({"builtinCatalog": []}, [])),
              patch.object(catalog.skill_preferences, "selected_names", return_value=set()),
              patch.object(catalog, "_personal_submissions", return_value=[]),
              patch.object(catalog, "_device_selections", selections),
              patch.object(catalog.skills, "home_root", return_value=""),
              patch.object(catalog.skills, "default_roots", return_value=[])):
            user = await catalog.client_catalog(None, SimpleNamespace())
            admin = await catalog.admin_catalog(None)
        def builtins(data):
            return {t["key"]: (t["quality"], t.get("taxonomy")) for t in data["mcpTemplates"]
                    if t["key"].startswith("connector-")}
        self.assertEqual(builtins(user), {t["key"]: (t["quality"], t.get("taxonomy"))
                                          for t in connector_catalog.templates()})
        self.assertEqual(builtins(user), builtins(admin))
