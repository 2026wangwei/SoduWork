"""Private-key permissions must fail closed before Git can use a different identity."""
import os
import stat
import subprocess
import tempfile
import traceback
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import call, patch

from app.services import code_creds


KEY = "synthetic-ssh-material-for-permission-tests\nsecond-fixture-line\n"
TOKEN = "synthetic-https-token-for-permission-tests"
SID = "S-1-5-21-111111111-222222222-333333333-1001"
SSH_URL = "git@git.example.test:team/repository.git"
HTTPS_URL = "https://git.example.test/team/repository.git"


def sid_output():
    # whoami output uses the Windows console code page, not necessarily UTF-8.
    return ('"测试域\\测试用户","' + SID + '"\r\n').encode("gbk")


class PrivateKeyFilePermissionTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(
            prefix="code-creds-permissions-", dir=Path(__file__).resolve().parent)
        self.directory = Path(self.temporary.name)
        self.addCleanup(self.temporary.cleanup)
        store = patch.object(code_creds, "_store_dir", return_value=str(self.directory))
        store.start()
        self.addCleanup(store.stop)

    def assert_redacted_error(self, exception):
        self.assertNotIn(KEY, str(exception))
        rendered = "".join(traceback.format_exception(exception))
        self.assertNotIn(KEY, rendered)
        self.assertNotIn(TOKEN, rendered)

    def test_windows_acl_uses_sid_without_username_in_one_checked_grant(self):
        for username in (None, "测试用户"):
            with self.subTest(username_present=username is not None):
                env = {} if username is None else {"USERNAME": username}

                def command(args, **kwargs):
                    output = sid_output() if args[0].lower() == "whoami" else b""
                    return subprocess.CompletedProcess(args, 0, output, b"")

                with patch.object(code_creds, "_WIN", True), \
                        patch.dict(os.environ, env, clear=True), \
                        patch.object(code_creds.subprocess, "run", side_effect=command) as run:
                    code_creds._lock_down(str(self.directory / "fixture.key"))

                self.assertEqual(run.call_count, 2)
                lookup, grant = run.call_args_list
                self.assertEqual(lookup.args[0], ["whoami", "/user", "/fo", "csv", "/nh"])
                self.assertTrue(lookup.kwargs.get("check"))
                self.assertFalse(lookup.kwargs.get("text", False))
                self.assertEqual(grant.args[0], ["icacls", str(self.directory / "fixture.key"),
                                              "/inheritance:r", "/grant:r", f"*{SID}:F"])
                self.assertTrue(grant.kwargs.get("check"))
                self.assertFalse(grant.kwargs.get("shell", False))
                self.assertIsInstance(grant.kwargs.get("timeout"), (int, float))

    def test_failed_or_unparseable_sid_lookup_never_writes_secret(self):
        failures = [
            subprocess.CalledProcessError(1, ["whoami"], output=KEY.encode()),
            subprocess.TimeoutExpired(["whoami"], 10, output=KEY.encode()),
            subprocess.CompletedProcess(["whoami"], 0, b'"user","no-valid-sid"\r\n', b""),
        ]
        for index, failure in enumerate(failures):
            with self.subTest(failure=type(failure).__name__):
                def command(args, **kwargs):
                    if isinstance(failure, BaseException):
                        raise failure
                    return failure

                with patch.object(code_creds, "_WIN", True), \
                        patch.object(code_creds.subprocess, "run", side_effect=command), \
                        self.assertRaises(code_creds.KeyFileError) as caught:
                    code_creds._write_key(KEY, f"lookup-failure-{index}")
                self.assert_redacted_error(caught.exception)
                path = self.directory / f"lookup-failure-{index}.key"
                if path.exists():
                    self.assertEqual(path.read_bytes(), b"")

    def test_failed_acl_grant_never_writes_secret(self):
        def command(args, **kwargs):
            if args[0].lower() == "whoami":
                return subprocess.CompletedProcess(args, 0, sid_output(), b"")
            raise subprocess.CalledProcessError(5, args, output=KEY.encode(), stderr=TOKEN.encode())

        with patch.object(code_creds, "_WIN", True), \
                patch.object(code_creds.subprocess, "run", side_effect=command), \
                self.assertRaises(code_creds.KeyFileError) as caught:
            code_creds._write_key(KEY, "acl-failure")
        self.assert_redacted_error(caught.exception)
        path = self.directory / "acl-failure.key"
        if path.exists():
            self.assertEqual(path.read_bytes(), b"")

    def test_new_file_is_empty_when_permissions_are_applied(self):
        observations = []

        def lock(path):
            observations.append(Path(path).read_bytes())
            os.chmod(path, stat.S_IREAD | stat.S_IWRITE)

        with patch.object(code_creds, "_lock_down", side_effect=lock):
            path = code_creds._write_key(KEY.replace("\n", "\r\n"), "first-write")
        self.assertTrue(observations)
        self.assertEqual(observations[0], b"", "No secret may be present before the first permission check")
        self.assertEqual(Path(path).read_bytes(), KEY.encode())

    def test_existing_key_acl_failure_preserves_contents(self):
        path = self.directory / "cached.key"
        original = KEY + "existing-cache-content\n"
        path.write_text(original, encoding="utf-8", newline="\n")
        with patch.object(code_creds, "_lock_down", side_effect=OSError("fixture ACL failure")), \
                patch.object(code_creds, "_remove_key_file") as cleanup, \
                self.assertRaises(code_creds.KeyFileError):
            code_creds._write_key(KEY, "cached")
        cleanup.assert_not_called()
        self.assertTrue(path.is_file())
        self.assertEqual(path.read_bytes(), original.encode())

    def test_rewrite_repairs_readonly_file_before_replacing_existing_contents(self):
        path = self.directory / "reused.key"
        path.write_text("old-synthetic-material\n", encoding="utf-8")
        os.chmod(path, stat.S_IREAD)
        def restore_if_present():
            if path.exists():
                os.chmod(path, stat.S_IREAD | stat.S_IWRITE)

        self.addCleanup(restore_if_present)
        observations = []

        def lock(filename):
            observations.append(Path(filename).read_text(encoding="utf-8"))
            os.chmod(filename, stat.S_IREAD | stat.S_IWRITE)

        with patch.object(code_creds, "_lock_down", side_effect=lock):
            first = code_creds._write_key(KEY, "reused")
            second = code_creds._write_key(KEY + "updated\n", "reused")
        self.assertEqual(first, second)
        self.assertEqual(observations[0], "old-synthetic-material\n")
        self.assertIn(KEY, observations[1:])
        self.assertEqual(path.read_text(encoding="utf-8"), KEY + "updated\n")
        path.unlink()
        self.assertFalse(path.exists())

    def test_filesystem_failure_raises_a_redacted_error_instead_of_empty_path(self):
        with patch.object(code_creds, "_store_dir", side_effect=OSError(KEY + TOKEN)), \
                self.assertRaises(code_creds.KeyFileError) as caught:
            code_creds._write_key(KEY, "store-failure")
        self.assertIsInstance(caught.exception, RuntimeError)
        self.assert_redacted_error(caught.exception)

    @unittest.skipIf(os.name == "nt", "POSIX permission bits require a POSIX filesystem")
    def test_posix_create_and_readonly_rewrite_keep_mode_600(self):
        path = Path(code_creds._write_key(KEY, "posix-permissions"))
        self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
        self.assertEqual(path.read_bytes(), KEY.encode())
        path.chmod(0o400)
        self.assertEqual(code_creds._write_key(KEY + "updated\n", "posix-permissions"), str(path))
        self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
        self.assertEqual(path.read_bytes(), (KEY + "updated\n").encode())
        path.unlink()


class HttpsKeyIsolationTests(unittest.TestCase):
    def test_explicit_https_ignores_bad_key_and_retains_https_token(self):
        with patch.object(code_creds, "_write_key", side_effect=AssertionError("unused SSH identity")):
            env = code_creds.env_for({}, {"token": TOKEN, "key": KEY}, url=HTTPS_URL)
        self.assertEqual(env["SODUWORK_GIT_TOKEN"], TOKEN)
        self.assertNotIn("GIT_SSH_COMMAND", env)

    def test_known_https_does_not_require_a_token_to_skip_an_unused_key(self):
        with patch.object(code_creds, "_write_key", side_effect=AssertionError("unused SSH identity")):
            env = code_creds.env_for({}, {"key": KEY}, url=HTTPS_URL)
        self.assertNotIn("GIT_SSH_COMMAND", env)

    def test_git_ops_uses_explicit_https_without_preparing_unused_key(self):
        from app.services import git_ops
        with patch.object(code_creds, "_write_key", side_effect=AssertionError("unused SSH identity")):
            env = git_ops._env({"token": TOKEN, "key": KEY}, url=HTTPS_URL)
        self.assertEqual(env["SODUWORK_GIT_TOKEN"], TOKEN)
        self.assertNotIn("GIT_SSH_COMMAND", env)

    def test_explicit_ssh_still_fails_on_bad_key(self):
        with patch.object(code_creds, "_write_key", side_effect=code_creds.KeyFileError("fixture")):
            with self.assertRaises(code_creds.KeyFileError):
                code_creds.env_for({}, {"token": TOKEN, "key": KEY}, url=SSH_URL)

    def test_unknown_protocol_never_infers_https_from_token(self):
        for url in ("", "http://git.example.test/team/repo.git", "https://", "https://git.example.test:bad/repo", "file:///fixture"):
            with self.subTest(url=url), patch.object(code_creds, "_write_key", side_effect=code_creds.KeyFileError("fixture")):
                with self.assertRaises(code_creds.KeyFileError):
                    code_creds.env_for({}, {"token": TOKEN, "key": KEY}, url=url)

    def test_empty_key_path_cannot_silently_use_an_inherited_ssh_identity(self):
        with patch.object(code_creds, "_write_key", return_value=""), \
                patch.object(code_creds, "_ssh_bin") as ssh_bin, \
                self.assertRaises(code_creds.KeyFileError):
            code_creds.env_for({"GIT_SSH_COMMAND": "ssh-default-fixture-identity"},
                               {"key": KEY}, ref="empty-path", url=SSH_URL)
        ssh_bin.assert_not_called()

    def test_environment_key_failure_is_not_replaced_by_an_inherited_ssh_identity(self):
        env = {"GIT_SSH_COMMAND": "ssh-default-fixture-identity"}
        with patch.object(code_creds, "_write_key", side_effect=code_creds.KeyFileError("Private-key preparation failed")), \
                patch.object(code_creds, "_ssh_bin") as ssh_bin, \
                patch.object(code_creds.subprocess, "run") as run, \
                self.assertRaises(code_creds.KeyFileError):
            code_creds.env_for(env, {"key": KEY}, ref="failure", url=SSH_URL)
        ssh_bin.assert_not_called()
        run.assert_not_called()

    def test_probe_key_preparation_failure_skips_git_and_cleans_its_unique_ref(self):
        with patch.dict(os.environ, {"GIT_SSH_COMMAND": "ssh-inherited-fixture"}), \
                patch.object(code_creds, "_write_key", side_effect=code_creds.KeyFileError("Private-key preparation failed")) as write, \
                patch.object(code_creds, "forget_key", return_value=True) as cleanup, \
                patch.object(code_creds, "_run_probe_git") as run:
            result = code_creds.probe_sync({"key": KEY}, SSH_URL)
        self.assertFalse(result["ok"])
        self.assertEqual(result["kind"], "ssh")
        run.assert_not_called()
        ref = write.call_args.args[1]
        self.assertRegex(ref, r"^probe-[a-f0-9]{32}$")
        cleanup.assert_called_once_with(ref)
        self.assertNotIn(KEY, str(result))

    def test_https_probe_does_not_write_or_clean_an_unused_ssh_key(self):
        credentials = {"token": TOKEN, "key": KEY}
        with patch.object(code_creds, "_write_key") as write, \
                patch.object(code_creds, "forget_key") as cleanup, \
                patch.object(code_creds, "_run_probe_git", return_value=subprocess.CompletedProcess([], 0, "", "")) as run:
            result = code_creds.probe_sync(credentials, HTTPS_URL)
        self.assertTrue(result["ok"])
        write.assert_not_called()
        cleanup.assert_not_called()
        env = run.call_args.kwargs["env"]
        self.assertEqual(env["SODUWORK_GIT_TOKEN"], TOKEN)
        self.assertEqual(credentials["key"], KEY)

    def test_each_probe_has_a_distinct_key_path_and_matching_cleanup(self):
        ids = ["a" * 32, "b" * 32]
        with patch.object(code_creds.uuid, "uuid4", side_effect=[SimpleNamespace(hex=value) for value in ids]), \
                patch.object(code_creds, "_write_key", side_effect=lambda key, ref: f"fixture/{ref}.key") as write, \
                patch.object(code_creds, "forget_key", return_value=True) as cleanup, \
                patch.object(code_creds, "_run_probe_git", return_value=subprocess.CompletedProcess([], 0, "", "")) as run:
            results = [code_creds.probe_sync({"key": KEY}, SSH_URL) for _ in ids]
        self.assertTrue(all(result["ok"] for result in results))
        refs = [item.args[1] for item in write.call_args_list]
        self.assertEqual(refs, ["probe-" + value for value in ids])
        self.assertEqual(cleanup.call_args_list, [call(ref) for ref in refs])
        for operation, ref in zip(run.call_args_list, refs):
            self.assertIn(f"fixture/{ref}.key", operation.kwargs["env"]["GIT_SSH_COMMAND"])
            self.assertIn("IdentitiesOnly=yes", operation.kwargs["env"]["GIT_SSH_COMMAND"])

    def test_git_timeout_still_cleans_the_probe_key(self):
        with patch.object(code_creds, "_write_key", return_value="fixture.key") as write, \
                patch.object(code_creds, "forget_key", return_value=True) as cleanup, \
                patch.object(code_creds, "_run_probe_git", side_effect=subprocess.TimeoutExpired(["git"], 40)):
            result = code_creds.probe_sync({"key": KEY}, SSH_URL)
        self.assertFalse(result["ok"])
        cleanup.assert_called_once_with(write.call_args.args[1])

    def test_probe_cleanup_failure_cannot_be_reported_as_success(self):
        with patch.object(code_creds, "_write_key", return_value="fixture.key"), \
                patch.object(code_creds, "forget_key", return_value=False), \
                patch.object(code_creds, "_run_probe_git", return_value=subprocess.CompletedProcess([], 0, "", "")):
            result = code_creds.probe_sync({"key": KEY}, SSH_URL)
        self.assertFalse(result["ok"])
        self.assertNotIn(KEY, str(result))


if __name__ == "__main__":
    unittest.main()
