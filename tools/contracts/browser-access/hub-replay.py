"""Exercise the standalone author ZIP and independent Hub review on loopback fixtures."""
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile


ROOT = Path(__file__).resolve().parents[3]
CHROME = ROOT / ".local/browser-p0/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"


def run():
    auth = {"AUTH_SECRET": secrets.token_hex(32), "DATABASE_URL": "sqlite+aiosqlite:///:memory:"}
    os.environ.update(auth)
    sys.path.insert(0, str(ROOT / "hub-backend"))
    from test_connector_reviews import Reviews, mcp_read_schema

    class Catalog(Reviews):
        async def test_offline_adapter(self):
            with patch.dict(os.environ, SODUWORK_CONNECTOR_READS="0", SODUWORK_CONNECTOR_MCP="0"):
                for site in ("ppm", "erp"):
                    spec, proof = records[site]
                    self.browser_fixture(site)
                    self.assertEqual(json.loads(self.browser_source), spec)
                    self.assertEqual(self.entry["definition"], proof["definition"])
                    self.assertEqual(mcp_read_schema.digest(proof["evidence"]), proof["replayDigest"])
                    self.assertEqual(proof["evidence"]["accepted"], 4)
                    self.assertEqual(proof["evidence"]["sealedFrames"], 24)
                    self.evidence.unlink()
                    row = await self.submit("author")
                    approved = await self.decide(row, "approve")
                    path = "/" + row["id"]
                    detail = await self.api(path)
                    self.assertEqual(detail["targets"], [])
                    self.assertEqual(detail["report"]["recipeDigest"], proof["recipeDigest"])
                    self.entry["replayDigest"] = proof["replayDigest"]
                    self.deploy_evidence(self.entry)
                    target, = (await self.api(path))["targets"]
                    published = await self.decide(approved, "publish", targetId=target["targetId"])
                    self.assertTrue((await self.api(path))["targets"][0]["active"])
                    self.assertFalse((await self.post("resolve", {**self.base, "definition": proof["definition"]}))["ok"])
                    self.evidence.unlink()
                    missing = await self.api(path)
                    self.assertEqual(missing["status"], "published")
                    self.assertEqual(missing["targets"], [])
                    # Unmounting the proof has no effect on the review decision.
                    # Restore the same proof before and after an explicit stop.
                    self.deploy_evidence(self.entry)
                    restored, = (await self.api(path))["targets"]
                    self.assertTrue(restored["active"])
                    self.assertEqual(restored["targetId"], target["targetId"])
                    self.evidence.unlink()
                    offline = await self.decide(published, "offline", note="暂时停用")
                    self.deploy_evidence(self.entry)
                    stopped, = (await self.api(path))["targets"]
                    self.assertFalse(stopped["active"])
                    published = await self.decide(offline, "publish", targetId=target["targetId"])
                    self.evidence.unlink()
                    await self.decide(published, "revoke", note="验收结束")
                    self.deploy_evidence(self.entry)
                    revoked = await self.api(path)
                    self.assertEqual(revoked["status"], "revoked")
                    self.assertFalse(any(x["active"] for x in revoked["targets"]))
                    self.assertEqual([event["action"] for event in revoked["events"]],
                                     ["submit", "approve", "publish", "offline", "publish", "revoke"])
                    self.assertEqual(self.stats()["calls"], 0)

    records = {}
    with tempfile.TemporaryDirectory(prefix="sw-browser-catalog-") as temp:
        folder = Path(temp).resolve()
        env = {"PATH": os.environ["PATH"], "HOME": str(folder), "TMPDIR": str(folder),
               "CHROME_FOR_TESTING": str(Path(os.environ.get("CHROME_FOR_TESTING", CHROME)).resolve(strict=True))}
        archive = folder / "author.zip"
        subprocess.run([sys.executable, "-I", "-B", str(ROOT / "tools/contracts/connector-read/build_author_kit.py"),
                        str(archive)], cwd=folder, env=env, check=True, timeout=30, stdout=subprocess.PIPE)
        # Only extract this freshly built archive from the reviewed source inventory.
        with zipfile.ZipFile(archive) as kit:
            kit.extractall(folder / "operator")
            kit.extractall(folder / "author")
        for site in ("ppm", "erp"):
            work = folder / site
            work.mkdir()

            def command(role, name, source):
                result = subprocess.run(["node", str(folder / role / "connector.cjs"), name, str(source)],
                                        cwd=work, env=env, timeout=65, capture_output=True)
                report = json.loads(result.stdout)
                if result.returncode or not report["ok"] or report["enabled"]:
                    raise RuntimeError("Offline kit check failed")
                return report

            draft = command("author", "browser-draft", folder / "author/examples" / (site + ".browser-plan.json"))
            source = work / "outputs/connector-v1/connector.json"
            proof = command("operator", "browser-replay", source)
            if draft["definition"] != proof["definition"]:
                raise RuntimeError("Definition mismatch")
            records[site] = (json.loads(source.read_text(encoding="utf-8")), proof)
            print(json.dumps(proof, ensure_ascii=False))
        suite = unittest.TestSuite([Catalog("test_offline_adapter")])
        return 0 if unittest.TextTestRunner().run(suite).wasSuccessful() else 1


if __name__ == "__main__":
    raise SystemExit(run())
