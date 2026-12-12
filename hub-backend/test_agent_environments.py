"""Per-provider package ownership, version selection and rollback on a single Runner."""
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from app.agent_catalog import AGENTS
from app.services import acp_agents, agent_environments as environments, agent_npm_runtime, agent_setup


class AgentEnvironmentTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.enterContext(patch.dict(os.environ, SODUWORK_DATA_ROOT=str(self.root)))

    def test_same_command_name_is_bound_to_its_agent_and_interpreter(self):
        for key in ("codebuddy", "openclaw"):
            with environments.staging_npm(key) as publish:
                node, npm = environments.interpreter(key)
                for path in (node, npm):
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.touch()
                prefix = environments.prefix(key)
                command = Path(agent_npm_runtime.private_bin_dir(str(prefix))) / ("tool.cmd" if os.name == "nt" else "tool")
                command.parent.mkdir(parents=True, exist_ok=True)
                command.write_text(key)
                command.chmod(0o755)
                publish()
            self.assertTrue(environments.owns_npm(key))
        names = ["tool"]
        first = agent_npm_runtime.private_bin(names, key="codebuddy")
        second = agent_npm_runtime.private_bin(names, key="openclaw")
        self.assertNotEqual(first, second)
        child = {"PATH": "keep", "NODE_PATH": "global", "npm_config_prefix": "system"}
        agent_npm_runtime.bind_agent_environment(child, "codebuddy", first)
        self.assertNotIn("NODE_PATH", child)
        self.assertEqual(child["NPM_CONFIG_PREFIX"], str(environments.prefix("codebuddy")))
        self.assertIn("22.23.3", child["PATH"].split(os.pathsep)[0])
        other = {}
        agent_npm_runtime.bind_agent_environment(other, "openclaw", second)
        self.assertIn("24.18.0", other["PATH"].split(os.pathsep)[0])
        with patch.dict(AGENTS["codebuddy"]["install"], nodeVersion="24.18.0"):
            self.assertEqual(environments.version_for("codebuddy", installed=True), "22.23.3")
        environments.remove_npm("codebuddy")
        self.assertFalse(Path(first).exists())
        self.assertEqual(Path(second).read_text(), "openclaw")

    def test_failed_update_leaves_the_original_generation_selected(self):
        key = "codebuddy"
        with environments.staging_npm(key) as publish:
            original = environments.prefix(key)
            publish()
        with environments.staging_npm(key):
            failed = environments.prefix(key)
        self.assertEqual(environments.prefix(key), original)
        self.assertFalse(failed.exists())
        self.assertTrue(original.exists())

    def test_explicit_install_worker_publishes_only_after_protocol_validation(self):
        key = "codebuddy"
        def install_worker(jid, selected, action, *, publish):
            self.assertEqual((selected, action), (key, "install"))
            spec = AGENTS[key]["install"]
            root = Path(agent_npm_runtime.private_root())
            pkg = root.joinpath(*spec["pkg"].split("/"))
            pkg.mkdir(parents=True)
            (pkg / "package.json").write_text(json.dumps({"name": spec["pkg"], "version": spec["version"]}))
            exe = Path(agent_npm_runtime.private_bin_dir()) / ("codebuddy.cmd" if os.name == "nt" else "codebuddy")
            exe.parent.mkdir(parents=True, exist_ok=True)
            exe.write_text("synthetic")
            exe.chmod(0o755)
            self.assertEqual(acp_agents.find_bin(key), str(exe))
            publish()
        before = os.environ.get("PATH")
        with (patch.object(environments, "ensure") as ensure,
              patch.object(agent_setup, "_run_npm", side_effect=install_worker),
              patch.object(agent_setup, "_spawn", side_effect=lambda jid, fn, *args: fn(jid, *args))):
            agent_setup.start_install(key, "install")
            ensure.assert_called_once()
        self.assertTrue(Path(acp_agents.find_bin(key)).is_file())
        self.assertTrue(environments.owns_npm(key))
        self.assertEqual(os.environ.get("PATH"), before)
