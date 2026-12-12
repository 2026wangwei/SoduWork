"""Exercise the install job, binary discovery and uninstall without vendor software."""
import hashlib
import io
import json
import os
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from app.services import acp_agents, acp_native_packages, agent_setup, managed_agents

_initialize_peer = agent_setup._acp_install_issue


class NativeAcpPackagesTests(unittest.TestCase):
    def setUp(self):
        temp = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.object(acp_native_packages, "_data_root", return_value=temp))
        self.enterContext(patch.object(acp_native_packages, "platform_key", return_value="windows-x64"))
        self.zip = io.BytesIO()
        with zipfile.ZipFile(self.zip, "w") as package:
            package.writestr("bin/devin.exe", "synthetic ACP peer")
            package.writestr("share/data.txt", "peer resource")
        self.payload = self.zip.getvalue()
        digest = hashlib.sha256(self.payload).hexdigest()
        self.asset = {"format": "zip", "entry": "bin/devin.exe", "url": "https://example.test/devin.zip",
                      "sha256": digest}
        release = {"version": "1.2.3", "platforms": {"windows-x64": self.asset}}
        self.enterContext(patch.dict(agent_setup._SPECS["devin"], nativeRelease=release))
        self.enterContext(patch.dict(acp_agents.CATALOG["devin"], nativeRelease=release))
        self.enterContext(patch.object(agent_setup, "_spawn", side_effect=lambda jid, fn, *args: fn(jid, *args)))
        def download(url, path, expected, say, **kwargs):
            self.assertEqual(expected, hashlib.sha256(self.payload).hexdigest())
            path.write_bytes(self.payload)
        self.download = self.enterContext(patch.object(managed_agents, "_download", side_effect=download))
        self.probe = self.enterContext(patch.object(agent_setup, "_acp_install_issue", create=True, return_value=""))

    def perform(self, action):
        return agent_setup.job(agent_setup.start_install("devin", action))

    def test_management_install_publishes_complete_verified_distribution_and_removes_only_owned_files(self):
        self.assertEqual(self.download.call_count, 0)
        self.assertTrue(self.perform("install")["ok"])
        installed = Path(acp_agents.find_bin("devin"))
        self.assertEqual(installed.read_text(), "synthetic ACP peer")
        self.assertEqual((installed.parent.parent / "share/data.txt").read_text(), "peer resource")
        self.assertEqual(self.probe.call_args.args[1], "devin")
        self.assertTrue(self.perform("install")["ok"])
        self.assertEqual(acp_agents.find_bin("devin"), str(installed))
        self.assertTrue(self.perform("check")["ok"])
        self.assertEqual(self.download.call_count, 1)
        self.assertTrue(self.perform("uninstall")["ok"])
        self.assertFalse(installed.exists())
        self.assertFalse(agent_setup.can_uninstall("devin"))

    def test_staged_peer_completes_only_initialize_before_publication(self):
        trace = Path(acp_native_packages._data_root()) / "requests.jsonl"
        script = ("import json,sys\n"
                  "for line in sys.stdin:\n"
                  "    msg=json.loads(line)\n"
                  f"    with open({str(trace)!r}, 'a') as out: out.write(json.dumps(msg['method'])+'\\n')\n"
                  "    print(json.dumps({'jsonrpc':'2.0','id':msg['id'],'result':{'protocolVersion':1}}), flush=True)\n")
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as archive:
            if os.name == "nt":
                self.asset["entry"] = "bin/devin.cmd"
                archive.writestr("bin/peer.py", script)
                archive.writestr(self.asset["entry"], f'@"{sys.executable}" "%~dp0peer.py" %*\r\n')
            else:
                self.asset["entry"] = "bin/devin"
                archive.writestr(self.asset["entry"], "#!/usr/bin/env python3\n" + script)
        self.payload = buf.getvalue()
        self.asset["sha256"] = hashlib.sha256(self.payload).hexdigest()
        self.probe.side_effect = _initialize_peer
        job = self.perform("install")
        self.assertTrue(job["ok"], job)
        self.assertEqual([json.loads(line) for line in trace.read_text().splitlines()], ["initialize"])
        self.assertTrue(Path(acp_agents.find_bin("devin")).is_file())

    def test_failed_replacement_keeps_the_last_known_working_installation(self):
        self.assertTrue(self.perform("install")["ok"])
        first = acp_agents.find_bin("devin")
        self.probe.return_value = "initialize failed"
        self.assertFalse(self.perform("install")["ok"])
        self.assertEqual(acp_agents.find_bin("devin"), first)
        self.download.side_effect = RuntimeError("checksum mismatch")
        self.assertFalse(self.perform("update")["ok"])
        self.assertEqual(acp_agents.find_bin("devin"), first)

    def test_uninstall_can_retry_when_a_running_agent_locks_its_files(self):
        self.assertTrue(self.perform("install")["ok"])
        with patch.object(acp_native_packages.shutil, "rmtree", side_effect=PermissionError("busy")):
            self.assertFalse(self.perform("uninstall")["ok"])
        self.assertTrue(agent_setup.can_uninstall("devin"))
        self.assertTrue(self.perform("uninstall")["ok"])

    def test_private_release_under_executable_override_and_removal_on_other_platform(self):
        with tempfile.TemporaryDirectory() as temp:
            external = Path(temp, "external")
            with patch.dict(os.environ, SODUWORK_AGENT_DEVIN_BIN=str(external)):
                install = self.perform("install")
                self.assertFalse(install["ok"])
                item = agent_setup.detect("devin", probes={})
                self.assertTrue(item["present"])
                self.assertTrue(item["canUninstall"])
                self.assertEqual(item["setupState"], "broken")
                self.assertIn("覆盖路径", item["runtimeIssue"])
                external.write_text("external CLI")
                self.assertEqual(agent_setup.detect("devin", probes={})["bin"], str(external))
                with patch.object(acp_native_packages, "platform_key", return_value="linux-arm64"):
                    self.assertTrue(self.perform("uninstall")["ok"])
                self.assertTrue(external.exists())
                self.assertFalse(agent_setup.detect("devin", probes={})["canUninstall"])

    def test_platform_without_a_reviewed_archive_cannot_install(self):
        with patch.object(acp_native_packages, "platform_key", return_value="linux-arm64"):
            self.assertFalse(self.perform("install")["ok"])
            self.download.assert_not_called()
