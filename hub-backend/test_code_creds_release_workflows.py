"""Release callers preserve explicit repository transport without changing authorization."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

from app.services import code_creds, git_ops, local_base, runner_deploy, runner_scm, workdirs

HTTPS = "https://git.example.test/team/repo.git"
SSH = "git@git.example.test:team/repo.git"
CREDS = {"name": "Fixture", "email": "fixture@example.test", "token": "fixture-token", "key": "fixture-key"}


class ReleaseCredentialWorkflows(unittest.TestCase):
    def test_workdir_and_agent_preserve_https_and_reject_unusable_ssh_identity(self):
        for url in (HTTPS, SSH, ""):
            with self.subTest(url=url), patch.object(code_creds, "_write_key", side_effect=code_creds.KeyFileError("fixture")):
                operations = (
                    lambda: workdirs._repo_env(SimpleNamespace(git_url=url), dict(CREDS)),
                    lambda: local_base._env_for({"needs_llm": False}, {"git": dict(CREDS), "repoGitUrl": url}),
                )
                for operation in operations:
                    if url == HTTPS:
                        self.assertEqual(operation()["SODUWORK_GIT_TOKEN"], CREDS["token"])
                    else:
                        with self.assertRaises(code_creds.KeyFileError):
                            operation()

    def test_mirror_calls_pass_url_through_to_real_credential_environment(self):
        with tempfile.TemporaryDirectory(prefix="credential-mirror-", dir=Path(__file__).resolve().parent) as directory:
            Path(directory, ".git").mkdir()
            for url in (HTTPS, SSH):
                observed = []
                def command(_cwd, *args, **kwargs):
                    env = git_ops._env(kwargs.get("git_creds"), kwargs.get("ref", ""), kwargs.get("url", ""))
                    if kwargs.get("git_creds"):
                        observed.append(env)
                    if args[0] == "rev-parse":
                        return 0, "a" * 40
                    return 0, ""
                with self.subTest(url=url), patch.object(git_ops, "_git", side_effect=command), patch.object(code_creds, "_write_key", return_value="fixture.key") as write:
                    operations = (
                        lambda: git_ops.probe_remote_branch(directory, "main", CREDS, "fixture", url=url),
                        lambda: git_ops.branch_commits(directory, "task/demo", "main", git_creds=CREDS, url=url),
                        lambda: git_ops.find_task_branch(directory, "demo", CREDS, url=url),
                        lambda: git_ops.branch_merged(directory, "task/demo", "main", git_creds=CREDS, url=url),
                        lambda: git_ops.merge_to(directory, "task/demo", "main", CREDS, url=url),
                    )
                    for operation in operations:
                        operation()
                    self.assertTrue(observed)
                    if url == HTTPS:
                        write.assert_not_called()
                    else:
                        self.assertTrue(write.called)
                        self.assertTrue(all("fixture.key" in env["GIT_SSH_COMMAND"] for env in observed))

    def test_scm_payload_preserves_explicit_url_for_existing_mirror(self):
        payload = {"gitUrl": HTTPS, "git": dict(CREDS), "target": "main", "branch": "task/demo"}
        def command(_cwd, *args, **kwargs):
            git_ops._env(kwargs.get("git_creds"), url=kwargs.get("url", ""))
            return 0, "a" * 40 if args[0] == "rev-parse" else ""
        with patch.object(runner_scm, "_ready", return_value=("fixture-mirror", {"ok": True})), patch.object(git_ops, "_git", side_effect=command), patch.object(code_creds, "_write_key", side_effect=AssertionError("unused key")):
            self.assertTrue(runner_scm.probe_sync(payload)["ok"])
            self.assertTrue(runner_scm.inspect_sync(payload)["ok"])

    def test_git_cleanup_only_follows_successful_ssh_preparation(self):
        for url, failed, expected_cleanup in ((HTTPS, False, False), (SSH, True, False), (SSH, False, True)):
            with self.subTest(url=url, failed=failed):
                process = Mock(returncode=0)
                process.communicate.return_value = ("", "")
                side_effect = code_creds.KeyFileError("fixture") if failed else None
                with patch.object(code_creds, "_write_key", return_value="fixture.key", side_effect=side_effect), patch.object(git_ops.subprocess, "Popen", return_value=process) as popen, patch.object(code_creds, "forget_key") as cleanup:
                    code, _ = git_ops._git("fixture", "fetch", "origin", git_creds=CREDS, ref="shared", url=url)
                self.assertEqual(cleanup.called, expected_cleanup)
                self.assertEqual(code == 0, not failed)
                self.assertEqual(popen.called, not failed)

    def test_deployment_cleanup_does_not_delete_an_unused_or_unprepared_key(self):
        for url, failed, expected_cleanup in ((HTTPS, False, False), (SSH, True, False), (SSH, False, True)):
            with self.subTest(url=url, failed=failed):
                state = {}
                def save(value):
                    state.update(value)
                side_effect = code_creds.KeyFileError("fixture") if failed else None
                spec = {"runId": "fixture-deployment", "gitUrl": url, "git": dict(CREDS), "argv": ["fixture"], "checks": []}
                with patch.object(runner_deploy, "_load", return_value=None), patch.object(runner_deploy, "_save", side_effect=save), patch.object(runner_deploy, "_prepare", return_value="fixture-directory") as prepare, patch.object(runner_deploy, "_run", return_value=(0, "")), patch.object(code_creds, "_write_key", return_value="fixture.key", side_effect=side_effect), patch.object(code_creds, "forget_key") as cleanup:
                    runner_deploy._worker(spec, "fixture-root", [])
                self.assertEqual(cleanup.called, expected_cleanup)
                self.assertEqual(prepare.called, not failed)
                self.assertEqual(state["state"], "failed" if failed else "succeeded")

    def test_https_and_failed_ssh_preparation_preserve_an_existing_same_ref_key(self):
        with tempfile.TemporaryDirectory(prefix="credential-owned-key-", dir=Path(__file__).resolve().parent) as directory:
            for url in (HTTPS, SSH):
                with self.subTest(url=url):
                    target = Path(directory, "shared.key")
                    target.write_text("existing-synthetic-identity", encoding="utf-8")
                    process = Mock(returncode=0)
                    process.communicate.return_value = ("", "")
                    with patch.object(code_creds, "_store_dir", return_value=directory), patch.object(code_creds, "_write_key", side_effect=code_creds.KeyFileError("fixture")), patch.object(git_ops.subprocess, "Popen", return_value=process):
                        git_ops._git("fixture", "fetch", "origin", git_creds=CREDS, ref="shared", url=url)
                    self.assertEqual(target.read_text(encoding="utf-8"), "existing-synthetic-identity")

    def test_https_context_keeps_local_git_mirror_reads_available(self):
        with tempfile.TemporaryDirectory(prefix="credential-local-mirror-", dir=Path(__file__).resolve().parent) as directory:
            remote = Path(directory, "remote.git")
            env = git_ops._env()
            env.pop("GIT_ALLOW_PROTOCOL", None)
            env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull)
            subprocess.run(["git", "init", "--bare", str(remote)], env=env, capture_output=True, check=True, timeout=10)
            env = code_creds.env_for(env, {"token": "fixture-token", "key": "fixture-key"}, url=HTTPS)
            result = subprocess.run(["git", "ls-remote", remote.as_uri()], env=env, capture_output=True, text=True, timeout=10)
            self.assertEqual(result.returncode, 0, result.stderr)

    def test_key_only_https_keeps_stricter_count_based_protocol_settings(self):
        with tempfile.TemporaryDirectory(prefix="credential-key-only-", dir=Path(__file__).resolve().parent) as directory:
            env = git_ops._env()
            env.update(GIT_CONFIG_COUNT="1", GIT_CONFIG_KEY_0="protocol.file.allow", GIT_CONFIG_VALUE_0="never", GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull)
            env = code_creds.env_for(env, {"key": "fixture-key"}, url=HTTPS)
            self.assertEqual(env["GIT_CONFIG_COUNT"], "1")
            self.assertEqual(env["GIT_CONFIG_KEY_0"], "protocol.file.allow")
            result = subprocess.run(["git", "ls-remote", "file:///fixture-nonexistent-repository"], cwd=directory, env=env, capture_output=True, text=True, timeout=10)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("transport 'file' not allowed", result.stderr)

    def test_config_parameters_cannot_reenable_ssh_or_relax_other_protocol_limits(self):
        with tempfile.TemporaryDirectory(prefix="credential-parameters-", dir=Path(__file__).resolve().parent) as directory:
            env = git_ops._env()
            env["GIT_CONFIG_PARAMETERS"] = "'protocol.ssh.allow=always' 'protocol.file.allow=never'"
            env = code_creds.env_for(env, {"token": "fixture-token", "key": "fixture-key"}, url=HTTPS)
            env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull, GIT_TERMINAL_PROMPT="0", GIT_SSH_COMMAND="fixture-nonexistent-ssh")
            for url, protocol in ((SSH, "ssh"), ("file:///fixture-nonexistent-repository", "file")):
                with self.subTest(protocol=protocol):
                    result = subprocess.run(["git", "ls-remote", url], cwd=directory, env=env, capture_output=True, text=True, timeout=10)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn("transport '" + protocol + "' not allowed", result.stderr)
                    self.assertNotIn("fixture-nonexistent-ssh", result.stderr)

    def test_https_context_rejects_real_git_ssh_rewrite_even_with_inherited_allowlist(self):
        with tempfile.TemporaryDirectory(prefix="credential-rewrite-", dir=Path(__file__).resolve().parent) as directory:
            for inherited in (None, "ssh:https", "ssh", "file:https"):
                with self.subTest(inherited=inherited), patch.dict(os.environ):
                    os.environ.pop("GIT_ALLOW_PROTOCOL", None)
                    if inherited is not None:
                        os.environ["GIT_ALLOW_PROTOCOL"] = inherited
                    env = git_ops._env({"token": "fixture-token", "key": "fixture-key"}, url=HTTPS)
                    env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull, GIT_TERMINAL_PROMPT="0")
                    # If the protocol guard fails, no real SSH or network is used.
                    env["GIT_SSH_COMMAND"] = "fixture-nonexistent-ssh"
                    result = subprocess.run(["git", "-c", "url.ssh://git@git.example.test/.insteadOf=https://git.example.test/", "ls-remote", HTTPS], cwd=directory, env=env, capture_output=True, text=True, timeout=10)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn("transport 'ssh' not allowed", result.stderr)
                    self.assertNotIn("fixture-nonexistent-ssh", result.stderr)


if __name__ == "__main__":
    unittest.main()
