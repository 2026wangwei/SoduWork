from __future__ import annotations

import copy
import os
from pathlib import Path
import shutil
import tempfile
import unittest
import zipfile
from unittest.mock import patch

import client_packages as packages
import build
import hashlib
import json
from test_release_notes import example_record
from release import expected, fingerprint, write


class ClientPackagesTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        (self.root / "client/main").mkdir(parents=True)
        shutil.copyfile(packages.ROOT / "client/main/default-hub.cjs", self.root / "client/main/default-hub.cjs")
        write(self.root / "client/package.json", {"version": "1.13.19"})
        self.env = {**os.environ, "GITHUB_REPOSITORY": "example/project", "PUBLIC_RELEASE_REPOSITORY": "example/project",
                    "GITHUB_EVENT_NAME": "workflow_dispatch", "GITHUB_REF": "refs/heads/build-default-hub-1.13.19",
                    "GITHUB_REF_PROTECTED": "true", "GITHUB_SHA": "a" * 40, "GITHUB_RUN_ID": "123",
                    "SODUWORK_ARTIFACT_LABEL": "cn", "SODUWORK_DEFAULT_HUB_URL": "https://hub.example.test/"}
        self.ctx = packages.package_context(self.env, self.root)

    def test_custom_builds_keep_product_version_and_source_identity(self):
        self.assertEqual(self.ctx["defaultHubUrl"], "https://hub.example.test")
        self.assertEqual(self.ctx["artifactLabel"], "cn")
        self.assertEqual(self.ctx["version"], "1.13.19")
        self.assertEqual(self.ctx["commit"], "a" * 40)
        self.assertNotIn("tag", self.ctx)

    def test_aws_and_implicit_public_builds_must_use_draft_release(self):
        for label in ("aws", "aws-patch"):
            with self.subTest(label=label), self.assertRaisesRegex(ValueError, "Draft release"):
                packages.plan_builds({**self.env, "SODUWORK_ARTIFACT_LABEL": label}, self.root)
        for url in (None, "", "https://service.soduwork.ai", "https://SERVICE.soduwork.ai.:443/"):
            env = {**self.env, "SODUWORK_DEFAULT_HUB_URL": url}
            if url is None:
                del env["SODUWORK_DEFAULT_HUB_URL"]
            with self.subTest(url=url), self.assertRaisesRegex(ValueError, "Draft release"):
                packages.package_context(env, self.root)

    def test_all_targets_share_one_reviewed_source_with_distinct_origins(self):
        env = {**self.env, "SODUWORK_ARTIFACT_LABEL": "all", "SODUWORK_DEFAULT_HUB_URL": "",
               "GITHUB_REF": "refs/heads/release1.13.x", "SODUWORK_UPGRADE_FROM": "1.13.18",
               "SODUWORK_NOTES_BASELINE": "1.12.9"}
        for target in ("stage", "intranet"):
            env["SODUWORK_" + target.upper() + "_HUB_URL"] = f"https://{target}.example.test"
        plans = packages.plan_builds(env, self.root)
        self.assertEqual([p["artifactLabel"] for p in plans], ["stage", "intranet"])
        self.assertEqual({p["commit"] for p in plans}, {self.env["GITHUB_SHA"]})
        self.assertEqual({p["patchBaseVersion"] for p in plans}, {"1.12.9"})
        for change in [{"GITHUB_REF": "refs/heads/release1.12.x"}, {"SODUWORK_NOTES_BASELINE": "1.13.20"},
                       {"SODUWORK_UPGRADE_FROM": "1.13.19"}, {"SODUWORK_DEFAULT_HUB_URL": env["SODUWORK_INTRANET_HUB_URL"]},
                       {"SODUWORK_STAGE_HUB_URL": env["SODUWORK_INTRANET_HUB_URL"]},
                       {"SODUWORK_INTRANET_HUB_URL": "https://service.soduwork.ai"}]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                packages.plan_builds({**env, **change}, self.root)

    def test_internal_patch_requires_the_correct_hub_branch_and_newer_version(self):
        env = {**self.env, "SODUWORK_ARTIFACT_LABEL": "intranet-patch",
               "SODUWORK_DEFAULT_HUB_URL": "https://intranet.example.test/",
               "SODUWORK_INTRANET_HUB_URL": "https://intranet.example.test",
               "GITHUB_REF": "refs/heads/build-default-hub-1.13.18"}
        self.assertEqual(packages.package_context(env, self.root)["patchBaseVersion"], "1.13.18")
        for key, value in [("GITHUB_REF", "refs/heads/build-default-hub-1.13.19"),
                           ("GITHUB_REF", "refs/heads/build-default-hub-1.12.18"),
                           ("GITHUB_REF", "refs/heads/release/1.13.x"),
                           ("GITHUB_REF_PROTECTED", "false"),
                           ("SODUWORK_INTRANET_HUB_URL", ""),
                           ("SODUWORK_DEFAULT_HUB_URL", "https://service.soduwork.ai")]:
            with self.subTest(key=key, value=value), self.assertRaises(ValueError):
                packages.package_context({**env, key: value}, self.root)

    def test_environment_labels_select_their_own_hub_for_releases_and_patches(self):
        origins = {name: f"https://{name}.example.test" for name in ("stage", "intranet")}
        env = {**self.env, **{f"SODUWORK_{name.upper()}_HUB_URL": url for name, url in origins.items()},
               "GITHUB_REF": "refs/heads/build-default-hub-1.13.18", "SODUWORK_DEFAULT_HUB_URL": ""}
        for target, url in origins.items():
            for suffix in ("", "-patch"):
                inputs = {**env, "SODUWORK_ARTIFACT_LABEL": target + suffix}
                with self.subTest(label=target + suffix):
                    ctx = packages.package_context(inputs, self.root)
                    self.assertEqual(ctx["defaultHubUrl"], url)
                    self.assertEqual("patchBaseVersion" in ctx, bool(suffix))
                    with self.assertRaisesRegex(ValueError, "differs"):
                        packages.package_context({**inputs, "SODUWORK_DEFAULT_HUB_URL": "https://wrong.example.test"}, self.root)
        with self.assertRaisesRegex(ValueError, "Unknown patch environment"):
            packages.package_context({**env, "SODUWORK_ARTIFACT_LABEL": "staging-patch"}, self.root)

    def test_environment_builds_detect_the_draft_baseline_and_pass_it_to_native_jobs(self):
        env = {**self.env, "SODUWORK_DEFAULT_HUB_URL": "", "SODUWORK_NOTES_BASELINE": "",
               "GITHUB_REF": "refs/heads/release/1.13.x"}
        for target in packages.ENVIRONMENTS:
            env["SODUWORK_" + target.upper() + "_HUB_URL"] = f"https://{target}.example.test"
        for label in (*packages.ENVIRONMENTS, "all"):
            with self.subTest(label=label), patch.object(packages, "api", return_value=None), \
                    patch("release_notes.previous", return_value=("v1.13.18", "b" * 40)) as previous:
                plans = packages.plan_builds({**env, "SODUWORK_ARTIFACT_LABEL": label}, self.root)
                ctx = packages.resolve_notes_context(plans[0], env["GITHUB_REF"], self.root)
                previous.assert_called_once_with(plans[0], self.root)
                self.assertEqual(ctx["patchBaseVersion"], "1.13.18")
                for plan in plans:
                    native = packages.package_context({**env, "SODUWORK_ARTIFACT_LABEL": plan["artifactLabel"],
                                                       "SODUWORK_NOTES_BASELINE": ctx["patchBaseVersion"]}, self.root)
                    self.assertEqual(native, {**plan, "patchBaseVersion": "1.13.18"})

    def test_auto_notes_do_not_replace_tagged_custom_or_explicit_inputs(self):
        ref = "refs/heads/release1.13.x"
        ctx = {**self.ctx, "artifactLabel": "stage"}
        with patch("release_notes.previous") as previous, patch.object(packages, "api", return_value={"ref": "tag"}) as api:
            for plan, branch in [(self.ctx, ref), (ctx, "refs/heads/main"),
                                 ({**ctx, "patchBaseVersion": "1.13.18"}, ref)]:
                self.assertEqual(packages.resolve_notes_context(plan, branch), plan)
            api.assert_not_called()
            self.assertEqual(packages.resolve_notes_context(ctx, ref), ctx)
            api.assert_called_once_with("/git/ref/tags/v1.13.19", optional=True)
            previous.assert_not_called()

    def test_new_environment_version_generates_once_and_restores_the_same_record_on_retry(self):
        folder, record, manifest = self.published_inputs()
        ctx = {**self.ctx, "artifactLabel": "intranet", "version": "1.13.20"}
        changes = [{"commit": sha, "message": "Fix conversation recovery"} for sha in record["commits"]]
        result = {key: record[key] for key in ("locales", "sources", "omitted")}
        with patch.object(packages, "api", return_value=None), patch.object(packages, "fetch_published_notes"), \
                patch("release_notes.git", return_value=ctx["commit"]), \
                patch("release_notes.previous", return_value=(manifest["tag"], manifest["commit"])), \
                patch("release_notes.evidence", return_value=changes), \
                patch("release_notes.model_notes", return_value=result) as model, \
                patch.dict(os.environ, {"GITHUB_RUN_ATTEMPT": "1"}):
            ctx = packages.resolve_notes_context(ctx, "refs/heads/release/1.13.x", self.root)
            packages.prepare_notes(ctx, folder, self.root)
            model.assert_called_once_with(ctx, manifest["tag"], changes)
            file = folder / "patch-notes.json"
            data = file.read_bytes()
            self.assertEqual(json.loads(data)["locales"], record["locales"])
            file.unlink()
            os.environ["GITHUB_RUN_ATTEMPT"] = "2"
            with patch("release_notes.restore", side_effect=lambda ctx, path: path.write_bytes(data)) as restore:
                packages.prepare_notes(ctx, folder, self.root)
                restore.assert_called_once_with(ctx, file)
                self.assertEqual(file.read_bytes(), data)
                model.assert_called_once()

    def test_preflight_rejects_reserved_versions_and_notes_from_another_baseline(self):
        folder, _, manifest = self.published_inputs()
        ctx = {**self.ctx, "version": "1.13.20", "patchBaseVersion": self.ctx["version"]}
        with patch.object(packages, "api", side_effect=[None, {"ref": "refs/tags/client-v1.13.20"}]), self.assertRaisesRegex(ValueError, "already tagged"):
            packages.prepare_notes(ctx, folder, self.root)
        with patch.object(packages, "api", return_value=None), patch.object(packages, "fetch_published_notes"), \
                patch.dict(os.environ, {"GITHUB_RUN_ATTEMPT": "1"}):
            generated = {"previousTag": manifest["tag"], "previousCommit": manifest["commit"]}
            with patch("release_notes.generate", return_value=generated) as generate:
                packages.prepare_notes(ctx, folder, self.root)
                generate.assert_called_once_with(ctx, folder / "patch-notes.json", self.root)
            with patch("release_notes.generate", return_value={**generated, "status": "unavailable"}):
                with self.assertRaisesRegex(ValueError, "published baseline"):
                    packages.prepare_notes(ctx, folder, self.root)
            with patch("release_notes.generate", return_value={"previousTag": manifest["tag"], "previousCommit": "f" * 40}):
                with self.assertRaisesRegex(ValueError, "published baseline"):
                    packages.prepare_notes(ctx, folder, self.root)

    def test_patch_bundles_both_versions_and_rejects_unrelated_provenance(self):
        folder, record, manifest = self.published_inputs()
        ctx = {**self.ctx, "version": "1.13.20", "patchBaseVersion": self.ctx["version"]}
        patch_notes = {**record, "version": ctx["version"], "runId": ctx["runId"],
                       "sourceCommit": ctx["commit"], "previousTag": manifest["tag"],
                       "previousCommit": manifest["commit"]}
        write(self.root / "client/main/release-history.json", {"releases": []})
        write(folder / "patch-notes.json", patch_notes)
        receipts = packages.bundle_notes(ctx, folder, self.root)
        output = self.root / "release-notes.json"
        packages.export_package_notes(ctx, folder, output)
        self.assertEqual(fingerprint(output)["sha256"], receipts["patchReleaseNotes"]["sha256"])
        self.assertNotEqual(output.read_bytes(), (folder / "release-notes.json").read_bytes())
        self.assertEqual(receipts["publishedReleaseNotes"]["version"], "1.13.19")
        self.assertEqual(receipts["patchReleaseNotes"]["sourceCommit"], ctx["commit"])
        history = json.loads((self.root / "client/main/release-history.json").read_text())
        self.assertEqual([entry["version"] for entry in history["releases"]], ["1.13.20", "1.13.19"])
        for key, value in [("previousCommit", "e" * 40), ("runId", "999")]:
            write(folder / "patch-notes.json", {**patch_notes, key: value})
            with self.assertRaises(ValueError):
                packages.export_package_notes(ctx, folder, output)
            with self.assertRaises(ValueError):
                packages.bundle_notes(ctx, folder, self.root)

    def test_untrusted_build_identity_labels_and_urls_fail(self):
        for key, value in [("GITHUB_EVENT_NAME", "pull_request"), ("GITHUB_REF_PROTECTED", "false"),
                           ("PUBLIC_RELEASE_REPOSITORY", "other/repo"), ("GITHUB_REF", "refs/tags/v1.13.19"),
                           ("GITHUB_SHA", "short"), ("GITHUB_RUN_ID", "0"), ("SODUWORK_ARTIFACT_LABEL", "../cn"),
                           ("SODUWORK_ARTIFACT_LABEL", "cn\ncommand"), ("SODUWORK_ARTIFACT_LABEL", ""),
                           ("SODUWORK_DEFAULT_HUB_URL", "https://user:secret@hub.example.test"),
                           ("SODUWORK_DEFAULT_HUB_URL", "https://hub.example.test/api")]:
            with self.subTest(key=key), self.assertRaises(ValueError) as caught:
                packages.package_context({**self.env, key: value}, self.root)
            self.assertNotIn("secret", str(caught.exception))

    def test_existing_binary_review_and_reviewer_gate_are_required(self):
        for rules, success in [([], False), ([{"type": "required_reviewers", "reviewers": []}], False),
                               ([{"type": "required_reviewers", "reviewers": [{"type": "User"}]}], True)]:
            def api(route):
                return {"private": False} if route == "" else {"protection_rules": rules}
            with patch.object(packages, "api", side_effect=api), patch.object(packages, "policy") as policy:
                if success:
                    packages.preflight(self.ctx, self.root)
                    policy.assert_called_once_with(self.ctx, self.root)
                else:
                    with self.assertRaisesRegex(ValueError, "required reviewers"):
                        packages.preflight(self.ctx, self.root)

    def candidate(self):
        folder = self.root / "packages"
        folder.mkdir()
        for name in expected(self.ctx, "windows"):
            (folder / name).write_bytes(b"synthetic accepted installer")
        checks = {"ok": True, "sourceCommit": self.ctx["commit"], "pipelineId": self.ctx["runId"],
                  "defaultHubUrl": self.ctx["defaultHubUrl"], "bundledReleaseHistorySha256": "b" * 64,
                  "publishedReleaseNotes": {"version": self.ctx["version"], "sourceCommit": "c" * 40,
                                            "runId": "120", "sha256": "d" * 64, "manifestSha256": "e" * 64},
                  "artifacts": [fingerprint(p) for p in folder.iterdir()]}
        return folder, checks

    def test_receipt_retains_original_installer_names_and_deployment_identity(self):
        folder, checks = self.candidate()
        result = packages.record_packages(self.ctx, "windows", folder, checks)
        self.assertTrue(result["deploymentRequired"])
        self.assertEqual(result["artifacts"][0]["name"], "SoduWork-1.13.19-Setup.exe")
        self.assertEqual(result["defaultHubUrl"], self.ctx["defaultHubUrl"])
        self.assertTrue((folder / "client-packages.json").is_file())

    def test_other_environment_build_or_replaced_bytes_cannot_be_registered_as_accepted(self):
        folder, checks = self.candidate()
        for key, value in [("ok", False), ("sourceCommit", "b" * 40), ("pipelineId", "124"),
                           ("defaultHubUrl", "https://other.example.test"), ("bundledReleaseHistorySha256", ""),
                           ("publishedReleaseNotes", {})]:
            with self.subTest(key=key), self.assertRaises(ValueError):
                packages.record_packages(self.ctx, "windows", folder, {**checks, key: value})
        original = copy.deepcopy(checks)
        (folder / expected(self.ctx, "windows")[0]).write_bytes(b"replaced installer")
        with self.assertRaisesRegex(ValueError, "different installer bytes"):
            packages.record_packages(self.ctx, "windows", folder, original)
        self.assertFalse((folder / "client-packages.json").exists())

    def test_linux_packages_still_require_signing_acceptance(self):
        folder, checks = self.candidate()
        with self.assertRaisesRegex(ValueError, "Linux package signing"):
            packages.record_packages(self.ctx, "linux", folder, checks)

    def test_on_demand_native_build_preserves_prepared_release_history(self):
        folder, checks = self.candidate()
        history = self.root / "client/main/release-history.json"
        history.write_bytes(b'{"versions":[]}\n')
        write(self.root / "tools/ci/soduwork-acceptance-baselines.json", {})
        write(self.root / "release-evidence/windows/acceptance.json", checks)
        dist = self.root / "client/dist"
        dist.mkdir()
        name = expected(self.ctx, "windows")[0]
        shutil.move(folder / name, dist / name)
        with patch.object(build, "ROOT", self.root), patch.object(build, "package_native", return_value={}), \
                patch.object(build, "first_release", return_value=True), patch.object(build, "run"), \
                patch("release_notes.bundle") as bundle:
            result = build.native(self.ctx, "windows", folder, self.root, preserve_release_history=True)
        bundle.assert_not_called()
        self.assertEqual(result["bundledReleaseHistorySha256"], hashlib.sha256(history.read_bytes()).hexdigest())
        self.assertNotIn("releaseNotesSha256", result)
        self.assertEqual((folder / name).read_bytes(), (dist / name).read_bytes())

    def published_inputs(self):
        folder = self.root / "published"
        record = example_record()
        record.update(version=self.ctx["version"], runId="120")
        write(folder / "release-notes.json", record)
        manifest = {**self.ctx, "commit": record["sourceCommit"], "runId": record["runId"],
                    "tag": "v" + self.ctx["version"], "component": "all",
                    "assets": [fingerprint(folder / "release-notes.json")]}
        write(folder / "release-manifest.json", manifest)
        return folder, record, manifest

    def test_package_summary_and_download_use_the_verified_release_record(self):
        folder, record, manifest = self.published_inputs()
        output = self.root / "release-notes.json"
        summary = self.root / "summary.md"
        with patch.dict(os.environ, {"GITHUB_STEP_SUMMARY": str(summary)}):
            packages.export_package_notes(self.ctx, folder, output)
            self.assertEqual(fingerprint(output), manifest["assets"][0])
            self.assertIn(record["locales"]["en-US"]["summary"], summary.read_text())
            self.assertIn("### Bug fixes", summary.read_text())
            summary.unlink()
            record.update(status="unavailable", locales={}, sources=[], omitted=[])
            write(folder / "release-notes.json", record)
            with self.assertRaisesRegex(ValueError, "differ"):
                packages.export_package_notes(self.ctx, folder, output)
            self.assertFalse(summary.exists())
            manifest["assets"] = [fingerprint(folder / "release-notes.json")]
            write(folder / "release-manifest.json", manifest)
            packages.export_package_notes(self.ctx, folder, output)
            self.assertIn("unavailable", summary.read_text())
            self.assertEqual(fingerprint(output), manifest["assets"][0])

    def test_published_notes_reuse_original_prose_and_provenance_without_claiming_original_build(self):
        folder, record, manifest = self.published_inputs()
        history = self.root / "client/main/release-history.json"
        write(history, {"schema": 1, "releases": [{"version": "1.0.0", "notes": ["Older notes"]}]})
        result = packages.bundle_published_notes(self.ctx, folder, self.root)
        self.assertEqual(result["runId"], "120")
        self.assertEqual(self.ctx["runId"], "123")
        self.assertEqual(result["sha256"], manifest["assets"][0]["sha256"])
        bundled = json.loads(history.read_text())["releases"]
        self.assertEqual(bundled[0]["version"], self.ctx["version"])
        self.assertEqual(bundled[0]["locales"], record["locales"])
        self.assertEqual(bundled[1]["version"], "1.0.0")

    def test_wrong_version_or_replaced_published_notes_fail_closed(self):
        folder, record, manifest = self.published_inputs()
        for key, value in [("version", "1.0.0"), ("repository", "other/repo"), ("commit", "f" * 40),
                           ("runId", "121"), ("tag", "v1.0.0")]:
            write(folder / "release-manifest.json", {**manifest, key: value})
            with self.subTest(key=key), self.assertRaises(ValueError):
                packages.verify_published_notes(self.ctx, folder)
        write(folder / "release-manifest.json", manifest)
        (folder / "release-notes.json").write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "differ"):
            packages.verify_published_notes(self.ctx, folder)

    def test_unavailable_published_notes_preserve_the_same_history_without_inventing_notes(self):
        folder, record, manifest = self.published_inputs()
        record.update(status="unavailable", locales={}, sources=[], omitted=[])
        write(folder / "release-notes.json", record)
        manifest["assets"] = [fingerprint(folder / "release-notes.json")]
        write(folder / "release-manifest.json", manifest)
        history = self.root / "client/main/release-history.json"
        original = b'{"schema":1,"releases":[]}\n'
        history.write_bytes(original)
        packages.bundle_published_notes(self.ctx, folder, self.root)
        self.assertEqual(history.read_bytes(), original)

    def test_fetch_requires_stable_release_and_pinned_published_asset_bytes(self):
        folder, _, _ = self.published_inputs()
        release = {"tag_name": "v" + self.ctx["version"], "draft": False, "prerelease": False,
                   "assets": [{"name": p.name, "digest": "sha256:" + fingerprint(p)["sha256"],
                               "browser_download_url": "https://github.com/example/project/releases/download/v" +
                                                       self.ctx["version"] + "/" + p.name} for p in folder.iterdir()]}
        target = self.root / "download"
        def download(url, file, digest):
            self.assertEqual(fingerprint(folder / file.name)["sha256"], digest)
            shutil.copyfile(folder / file.name, file)
        with patch.object(packages, "api", return_value=release), patch.object(packages, "download", side_effect=download):
            packages.fetch_published_notes(self.ctx, target)
        self.assertEqual(packages.verify_published_notes(self.ctx, target)["runId"], "120")
        for flag in ["draft", "prerelease"]:
            with patch.object(packages, "api", return_value={**release, flag: True}), self.assertRaises(ValueError):
                packages.fetch_published_notes(self.ctx, self.root / flag)
        for index in range(len(release["assets"])):
            invalid = copy.deepcopy(release)
            invalid["assets"][index]["digest"] = ""
            with patch.object(packages, "api", return_value=invalid), \
                    patch.object(packages, "download", side_effect=download), self.assertRaisesRegex(ValueError, "digest"):
                packages.fetch_published_notes(self.ctx, self.root / ("invalid-" + str(index)))

    def test_draft_archive_extracts_only_verified_metadata(self):
        import draft_packages
        archive = self.root / "candidate.zip"
        files = ["release-manifest.json", "release-notes.json"]
        with zipfile.ZipFile(archive, "w") as z:
            for name in files + ["installer.exe"]:
                z.writestr(name, b"contents")
        item = {"id": 1, "expired": False, "digest": "sha256:" + fingerprint(archive)["sha256"]}
        out = self.root / "inputs"
        out.mkdir()

        def fetch(cmd, stdout, check):
            stdout.write(archive.read_bytes())

        with patch.object(draft_packages.subprocess, "run", side_effect=fetch):
            draft_packages.extract_artifact("example/project", item, files, out)
            self.assertEqual(sorted(p.name for p in out.iterdir()), files)
            with self.assertRaisesRegex(ValueError, "digest mismatch"):
                draft_packages.extract_artifact("example/project", {**item, "digest": "sha256:" + "0" * 64}, files, out)

    def test_draft_pins_source_and_notes_without_restoring_installers(self):
        import draft_packages
        original, _, manifest = self.published_inputs()
        repo, sha, run_id = manifest["repository"], manifest["commit"], manifest["runId"]
        origin = "https://service.soduwork.ai"
        branch = "release/1.13.x"
        run = {"repository": {"full_name": repo}, "head_repository": {"full_name": repo},
               "path": ".github/workflows/release.yml", "event": "workflow_dispatch",
               "head_sha": sha, "head_branch": branch, "conclusion": "success"}
        candidate = {"name": "release-candidate"}
        batch = {"total_count": 1, "artifacts": [candidate]}
        manifest["receipts"] = [
            {"shard": shard, "commit": sha, "runId": run_id, "version": manifest["version"], "repository": repo,
             "acceptance": {"ok": True, "sourceCommit": sha, "pipelineId": run_id, "defaultHubUrl": origin,
                            "releaseNotesSha256": manifest["assets"][0]["sha256"]}}
            for shard in packages.SHARDS["client"]]

        def extract(repository, asset, names, dest):
            self.assertEqual((repository, asset, names), (repo, candidate, ["release-manifest.json", "release-notes.json"]))
            shutil.copyfile(original / "release-notes.json", dest / "release-notes.json")
            write(dest / "release-manifest.json", manifest)

        inputs = self.root / "draft-inputs"
        with patch.dict(os.environ, {"GITHUB_REF_NAME": branch}), \
                patch.object(draft_packages, "api", side_effect=[run, batch] * 2), \
                patch.object(draft_packages, "extract_artifact", side_effect=extract), \
                patch.object(draft_packages.subprocess, "run") as ancestry:
            self.assertEqual(draft_packages.prepare(self.ctx, inputs, run_id), (sha, origin))
            ancestry.assert_called_once_with(["git", "merge-base", "--is-ancestor", sha, self.ctx["commit"]], check=True)
            self.assertEqual(sorted(p.name for p in inputs.iterdir()), ["release-manifest.json", "release-notes.json"])
            manifest["receipts"][0]["acceptance"]["releaseNotesSha256"] = "0" * 64
            with self.assertRaisesRegex(ValueError, "acceptance"):
                draft_packages.prepare(self.ctx, self.root / "changed", run_id)

    def test_workflow_only_uploads_actions_artifacts_and_reuses_native_quality_gates(self):
        workflow = (packages.ROOT / ".github/workflows/client-packages.yml").read_text()
        native = (packages.ROOT / ".github/workflows/client-native.yml").read_text()
        self.assertEqual(workflow.count("notes_baseline: ${{ needs.preflight.outputs.notes_baseline }}"), 2)
        self.assertIn("default: custom", workflow)
        for removed in ("SODUWORK_AWS_HUB_URL", "aws-patch", "reuse_installer", "accepted_origin"):
            self.assertNotIn(removed, workflow + native)
        self.assertNotIn("inputs.notes_baseline != ''", workflow)
        for text in ["workflow_dispatch:", "needs: [preflight, quality, security]",
                     "name: release-notes", "path: release-evidence/release-notes.json",
                     "./.github/workflows/ci.yml", "./.github/workflows/security.yml", "inputs.default_hub_url",
                     "actions/upload-artifact@", "needs: [preflight, stage-build]", "needs: promotion-inputs"]:
            self.assertIn(text, workflow)
        for text in ["environment: public-release", "client-${{ inputs.version }}-${{ inputs.label }}",
                     "Build once and run native installation acceptance"]:
            self.assertIn(text, native)
        for text in ["contents: write", "release.py draft", "RELEASE_PASSWORD"]:
            self.assertNotIn(text, workflow)
        for line in workflow.splitlines():
            if "run:" in line:
                self.assertNotIn("inputs.", line)


if __name__ == "__main__":
    unittest.main()
