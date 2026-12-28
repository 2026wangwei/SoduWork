"""Real filesystem/ZIP compatibility for per-turn local file delivery."""
import io
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import zipfile

os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")

from app.services import ai_local, ai_remote, artifact_bytes, artifact_ingest


class ArtifactTransferLimitTests(unittest.TestCase):
    def test_local_read_bounds_file_growth_and_accepts_the_exact_limit(self):
        with tempfile.TemporaryDirectory() as root, patch.object(artifact_bytes, "MAX_BYTES", 4):
            path = Path(root, "report.md")
            path.write_bytes(b"1234")
            self.assertEqual(artifact_ingest._read_local_artifact(root, path.name), b"1234")
            path.write_bytes(b"12345")
            with self.assertRaises(artifact_bytes.ArtifactTooLarge):
                artifact_ingest._read_local_artifact(root, path.name)
            with patch.object(artifact_bytes.os, "fstat", return_value=SimpleNamespace(st_size=4)):
                with self.assertRaises(artifact_bytes.ArtifactTooLarge):
                    artifact_ingest._read_local_artifact(root, path.name)

    def test_remote_reported_and_actual_bytes_obey_the_same_limit(self):
        with patch.object(artifact_bytes, "MAX_BYTES", 4):
            for size, content in [(5, b"a"), (4, b"abcde"), (4, b"abcd")]:
                packet = {"ok": True, "data": {"size": size, "offset": 0, "eof": True, "bytes": content}}
                with self.subTest(size=size, content=content), patch.object(ai_remote.runner_hub, "call_sync",
                                                                          return_value=packet):
                    if max(size, len(content)) > 4:
                        with self.assertRaises(artifact_bytes.ArtifactTooLarge):
                            ai_remote._download(None, "turn", "result")
                    else:
                        self.assertEqual(ai_remote._download(None, "turn", "result"), content)


class LocalArtifactContractTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="soduwork-artifact-contract-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.workspace = self.root / "workspace"
        self.workspace.mkdir()
        self.run = {"ref": "fixture-run", "ws": str(self.workspace), "seen": set()}

    def write(self, name, body, timestamp):
        full = self.workspace / name
        full.parent.mkdir(parents=True, exist_ok=True)
        full.write_bytes(body)
        os.utime(full, (1700000000 + timestamp, 1700000000 + timestamp))

    def collect(self, **changes):
        self.run.update({"state": "done", "artifactMode": "files", "cli": "pi", "lines": [], **changes})
        with patch.dict(ai_local._RUNS, {self.run["ref"]: self.run}), \
                patch.object(ai_local, "_store_dir", return_value=str(self.root / "archive")), \
                patch.object(ai_local, "_git_delivery", return_value={}):
            status = ai_local.status_sync({}, self.run["ref"])
            loose, archived = set(), set()
            for row in status["attachments"]:
                if row["id"].startswith("@bundle/"):
                    with zipfile.ZipFile(self.root / "archive" / "bundles" / row["filename"]) as archive:
                        archived.update(archive.namelist())
                else:
                    loose.add(row["filename"])
        return loose, archived

    def test_standalone_outputs_exclude_process_files_in_files_and_mixed_modes(self):
        self.write("untouched.pdf", b"old", 1)
        self.write("report.pdf", b"old", 1)
        self.run["seen"] = ai_local._snapshot(str(self.workspace))
        self.write("untouched.pdf", b"old", 2)
        self.write("report.pdf", b"new", 2)
        for name in ["slides.pptx", "table.xlsx", "notes.md", "work.json", "input.csv", "scratch/check.csv",
                     "convert.py", "working.ignoreme", "image.png", "readme.txt", "test.log"]:
            self.write(name, b"content", 2)
        for mode in ["files", "mixed"]:
            with self.subTest(mode=mode):
                outputs = {"report.pdf", "slides.pptx", "table.xlsx"}
                self.assertEqual(self.collect(artifactMode=mode, expectedOutputPaths=[]), (outputs, outputs))
                self.assertEqual(self.collect(artifactMode=mode, expectedOutputPaths=["report.pdf"]),
                                 ({"report.pdf"}, set()))

    def test_multiple_requested_formats_and_named_results_take_precedence_over_fallbacks(self):
        for name in ["notes.md", "document.md", "table.csv", "report.pdf", "source.json", "convert.py"]:
            self.write(name, b"content", 1)
        request = {"kind": "user", "text": "请导出 PDF、Markdown 和 CSV", "seq": 10}
        outputs = {"report.pdf", "document.md", "table.csv"}
        self.assertEqual(self.collect(lines=[{"kind": "say", "text": "[old](source.json)", "seq": 2}, request]),
                         (outputs, outputs))
        answer = {"kind": "say", "text": "[说明](notes.md) 和 [脚本](convert.py)，中间文件 [数据](source.json)", "seq": 11}
        self.assertEqual(self.collect(lines=[answer]), ({"notes.md", "convert.py"}, set()))
        self.assertEqual(self.collect(lines=[{"kind": "user", "text": "仅作分析，不需要文件"}]), (set(), set()))

    def test_declared_site_keeps_linked_data_and_nested_assets_without_unrelated_files(self):
        self.write("report.html", b'<script src="lib/app.js"></script><link href="styles/main.css">', 2)
        self.write("lib/app.js", b"fetch('data/list.json?rev=3')", 1)
        self.write("styles/main.css", b"body { background: url(../images/bg%20color.png) }", 1)
        for name in ["data/list.json", "data/extra.json", "images/bg color.png", "scratch/report.html", "helper.py"]:
            self.write(name, b"content", 2)
        loose, _ = self.collect(expectedOutputPaths=["report.html"], artifactMode="mixed")
        self.assertEqual(loose, {"report.html", "lib/app.js", "styles/main.css", "data/list.json", "images/bg color.png"})

    def test_report_request_excludes_unrelated_intermediates_with_or_without_an_explicit_link(self):
        for name in ["final.md", "notes.md", "budget.xlsx", "analysis.csv", "research/raw.csv", "metrics.json", "data/refs.txt"]:
            self.write(name, b"content", 1)
        request = {"kind": "user", "text": "整理一份总结，只交付最终报告"}
        for text in ["总结已完成。", "总结在 `final.md`。", "[总结](final.md)，中间数据 `analysis.csv` 无需交付。"]:
            with self.subTest(text=text):
                self.assertEqual(self.collect(lines=[request, {"kind": "say", "text": text}]), ({"final.md"}, set()))
                both = {"kind": "user", "text": "整理一份总结和 Excel 预算表"}
                self.assertEqual(self.collect(lines=[both, {"kind": "say", "text": text}]),
                                 ({"final.md", "budget.xlsx"}, set()))
        self.assertEqual(self.collect(lines=[{"kind": "user", "text": "分析一下原因"}]), (set(), set()))

    def test_explicitly_excluded_files_cannot_reenter_through_inference(self):
        self.write("report.pdf", b"working copy", 1)
        self.write("final.md", b"ready", 2)
        for question in ["只分析，不交付任何文件", "分析一下原因，不要交付任何文件", "Do not deliver files."]:
            lines = [{"kind": "user", "text": question}, {"kind": "say", "text": "[报告](report.pdf)"}]
            self.assertEqual(self.collect(lines=lines), (set(), set()))
        for answer in ["中间文件 [报告](report.pdf) 无需交付。", "The intermediate file is `report.pdf`."]:
            lines = [{"kind": "user", "text": "整理一份报告"}, {"kind": "say", "text": answer}]
            self.assertEqual(self.collect(lines=lines), ({"final.md"}, set()))

    def test_source_names_and_tool_mentions_cannot_replace_a_requested_export(self):
        for name in ["input.csv", "convert.py", "metadata.json", "results/report.pdf"]:
            self.write(name, b"content", 1)
        for request, answer in [("请根据 input.csv 生成 PDF 报告", "已完成。"),
                                ("请生成 PDF", "已完成，使用了 `convert.py`。"),
                                ("请导出 PDF 报告", "已完成。"),
                                ("Export a PDF from input.csv", "I used `convert.py`.")]:
            with self.subTest(request=request):
                lines = [{"kind": "user", "text": request}, {"kind": "say", "text": answer}]
                self.assertEqual(self.collect(lines=lines), ({"results/report.pdf"}, set()))
        self.assertEqual(self.collect(contextRequest="请生成 CSV 文件 input.csv"), ({"input.csv"}, set()))

    def test_script_imports_and_responsive_images_resolve_relative_to_their_owners(self):
        self.write("dashboard/index.html",
                   b"""<script src="js/app.js"></script><img src='hero.png' srcset='hero.png 1x, hero2x.png 2x'><!-- <img src='old.png'> -->""", 1)
        self.write("dashboard/js/app.js", b"""import { load } from '../lib/load.js';""", 1)
        self.write("dashboard/lib/load.js", b"fetch('data/list.json')", 1)
        for name in ["dashboard/data/list.json", "data/list.json", "dashboard/lib/data/list.json", "dashboard/old.png", "dashboard/assets/unused.png",
                     "dashboard/hero.png", "dashboard/hero2x.png", "input.csv"]:
            self.write(name, b"content", 1)
        self.write("report.md", b"Compiled from input.csv for this report", 1)
        loose, _ = self.collect(expectedOutputPaths=["dashboard/index.html", "report.md"])
        self.assertEqual(loose, {"dashboard/index.html", "dashboard/js/app.js", "dashboard/lib/load.js",
                                 "dashboard/data/list.json", "dashboard/hero.png", "dashboard/hero2x.png", "report.md"})

    def test_website_asset_revision_is_complete_without_a_prior_status_poll(self):
        from app.services import local_base, local_ctx, local_stream
        self.run.update(state="done", cli="pi", cliSid="sid", artifactMode="files", lines=[], round=1)
        self.write("index.html", b'<link href="site.css"><img src="logo.png">', 1)
        self.write("site.css", b"body{}", 1)
        self.write("logo.png", b"old", 1)
        profile = {"bin": lambda: "dummy", "resume": lambda *_args: []}
        with patch.dict(ai_local._RUNS, {self.run["ref"]: self.run}), \
                patch.dict(local_ctx._PROFILES, {"pi": profile}), patch.object(local_stream, "_spawn"), \
                patch.object(local_base, "_store_dir", return_value=str(self.root)):
            self.assertTrue(local_stream._resume(self.run["ref"], "把网页的 logo 换成新版", {})["ok"])
            self.assertIn("priorSite", local_base._PERSIST_KEYS)
            self.assertEqual(self.collect(), (set(), set()))
            self.write("logo.png", b"new", 2)
            self.assertEqual(self.collect(lines=[{"kind": "say", "text": "[网页](index.html)"}]),
                             ({"index.html", "site.css", "logo.png"}, set()))

    def test_retry_keeps_the_original_request_when_working_files_compete_with_the_export(self):
        from app.services import local_base, local_ctx, local_stream
        self.run.update(state="done", cli="pi", cliSid="sid", artifactMode="files", round=1, seq=3,
                        lines=[{"kind": "user", "text": "请生成 CSV", "seq": 1}])
        self.write("report.pdf", b"document", 1)
        self.write("records.csv", b"data", 1)
        profile = {"bin": lambda: "dummy", "resume": lambda *_args: []}
        with patch.dict(ai_local._RUNS, {self.run["ref"]: self.run}), \
                patch.dict(local_ctx._PROFILES, {"pi": profile}), patch.object(local_stream, "_spawn"), \
                patch.object(local_base, "_store_dir", return_value=str(self.root)):
            self.assertTrue(local_stream._resume(self.run["ref"], "retry", {}, keep_outputs=True)["ok"])
            self.assertEqual(self.collect(), ({"records.csv"}, set()))

    def test_failed_baseline_write_cannot_reuse_a_previous_turn(self):
        from app.services import local_base
        with patch.object(local_base, "_store_dir", return_value=str(self.root)):
            local_base._save_baseline(self.run["ref"], set(), round_id=2)
            self.write("previous.pdf", b"content", 1)
            with patch.object(local_base.os, "replace", side_effect=OSError("disk full")):
                local_base._save_baseline(self.run["ref"], ai_local._snapshot(str(self.workspace)), round_id=3)
            seen = local_base._load_baseline(self.run["ref"], round_id=3)
            self.assertIsNone(seen)
            self.assertEqual(self.collect(seen=seen), (set(), set()))

    def test_followup_resets_both_baselines_but_internal_continuations_preserve_files(self):
        from app.services import local_base, local_ctx, local_stream
        self.run.update(state="done", cli="pi", cliSid="sid", artifactMode="files", lines=[], round=1,
                        expectedOutputPaths=["report.html"], expectedOutputBaseline={})
        self.write("report.html", b"v1", 1)
        self.write("old.pdf", b"old", 1)
        profile = {"bin": lambda: "dummy", "resume": lambda *_args: []}
        with patch.dict(ai_local._RUNS, {self.run["ref"]: self.run}), \
                patch.dict(local_ctx._PROFILES, {"pi": profile}), patch.object(local_stream, "_spawn"), \
                patch.object(local_base, "_store_dir", return_value=str(self.root)):
            for options in ({"recovery": True}, {"keep_outputs": True}):
                self.assertTrue(local_ctx.prepare_resume(self.run["ref"], "retry", {}, **options)["ok"])
                self.assertEqual(self.collect(), ({"report.html"}, set()))
            self.assertTrue(local_stream._resume(self.run["ref"], "What changed?", {})["ok"])
            self.assertEqual(self.run["seen"], local_base._load_baseline(self.run["ref"], round_id=self.run["round"]))
            self.assertEqual(self.collect(), (set(), set()))
            self.write("scratch.pdf", b"temp", 2)
            self.assertEqual(self.collect(), (set(), set()))
            self.write("report.html", b"v2", 2)
            self.assertEqual(self.collect(), ({"report.html"}, set()))

    def test_missing_or_legacy_baselines_do_not_republish_workspace_contents(self):
        from app.services import local_base
        self.write("existing.pdf", b"old", 1)
        with patch.object(local_base, "_store_dir", return_value=str(self.root)):
            self.assertEqual(self.collect(seen=local_base._load_baseline(self.run["ref"])), (set(), set()))
            local_base._save_baseline(self.run["ref"], {("existing.pdf", 1700000001.0)})
            self.write("new.pdf", b"new", 2)
            self.assertEqual(self.collect(seen=local_base._load_baseline(self.run["ref"])), ({"new.pdf"}, set()))

    def test_verification_exports_do_not_create_a_requirement_bundle(self):
        self.write("Plan.md", b"# Test plan", 1)
        self.write(".soduwork/tmp/Plan.docx", b"working copy", 2)
        self.write(".soduwork/tmp/preview/Plan.pdf", b"rendered preview", 3)
        self.write(".soduwork/tmp/check.txt", b"verified", 4)
        entries = ai_local._fresh_entries(self.run)
        self.assertEqual([name for name, _ in entries], ["Plan.md"])
        with patch.object(ai_local, "_store_dir") as store:
            self.assertIsNone(ai_local._bundle_artifact(self.run, entries))
            store.assert_not_called()

        from app.services import agent_runner
        with patch.object(agent_runner.storage, "put", return_value="fixture"):
            files = agent_runner._collect_files_sync(str(self.workspace), "task")
        self.assertEqual([file["filename"] for file in files], ["Plan.md"])

    def test_archive_preserves_directories_exact_bytes_and_live_store_override(self):
        expected = {"index.html": b'<link href="css/site.css">',
                    "css/site.css": b"body { color: blue }", "assets/data.bin": b"\x00\xff",
                    "guide.md": b"Guide", "summary.txt": b"Summary"}
        for i, (name, data) in enumerate(expected.items()):
            self.write(name, data, 1000 + i)
        with patch.object(ai_local, "_store_dir", return_value=str(self.root / "archive")) as store:
            bundle = ai_local._bundle_artifact(self.run, ai_local._fresh_entries(self.run))
        store.assert_called_once_with("fixture-run")
        self.assertEqual(bundle["files"], len(expected))
        filename = self.root / "archive" / "bundles" / bundle["filename"]
        with zipfile.ZipFile(filename) as zipped:
            self.assertEqual({name: zipped.read(name) for name in zipped.namelist()}, expected)

    def flat_output_status(self, count):
        expected = {}
        for index in range(count):
            name = "output-%02d.md" % index
            expected[name] = bytes((index, 0, 255)) + name.encode("utf-8")
            self.write(name, expected[name], 2000 + index)
        self.assertEqual(len(ai_local._fresh_entries(self.run)), count)
        self.assertEqual(set(ai_local._new_files(self.run)), set(expected))
        self.assertEqual(self.run["artDropped"], 0)
        run = dict(self.run, state="done", artifactMode="files", cli="pi", lines=[])
        with patch.dict(ai_local._RUNS, {run["ref"]: run}), patch.object(
            ai_local, "_store_dir", return_value=str(self.root / "archive")
        ):
            status = ai_local.status_sync({}, run["ref"])
            self.assertTrue(status["ok"])
            attachments = status["attachments"]
            individual = [item for item in attachments if not item["id"].startswith("@bundle/")]
            bundles = [item for item in attachments if item["id"].startswith("@bundle/")]
            self.assertEqual(len(individual), count)
            self.assertEqual({item["filename"] for item in individual}, set(expected))
            for item in individual:
                self.assertEqual(ai_local.fetch_attachment_for_sync({}, run["ref"], item["id"]),
                                 expected[item["filename"]])
            bundled_bytes = [ai_local.fetch_attachment_for_sync({}, run["ref"], item["id"])
                             for item in bundles]
        self.assertEqual(status["artifactsDropped"], 0)
        self.assertEqual(status["artifactsHidden"], 0)
        return status, bundles, bundled_bytes, expected

    def test_auto_archive_starts_after_two_final_outputs_without_renaming_loose_files(self):
        for count in (1, 2, 3, 20):
            with self.subTest(files=count):
                status, bundles, bundled_bytes, expected = self.flat_output_status(count)
                bundled = count > 2
                self.assertEqual(len(status["attachments"]), count + int(bundled))
                self.assertEqual(len(bundles), int(bundled))
                self.assertEqual(status["artifactsBundled"], count if bundled else 0)
                if bundled:
                    with zipfile.ZipFile(io.BytesIO(bundled_bytes[0])) as zipped:
                        self.assertEqual({name: zipped.read(name) for name in zipped.namelist()}, expected)

    def test_twenty_one_flat_outputs_expose_individual_files_and_complete_bundle(self):
        status, bundles, bundled_bytes, expected = self.flat_output_status(21)
        self.assertEqual(len(status["attachments"]), 22)
        self.assertEqual(len(bundles), 1)
        self.assertEqual(status["artifactsBundled"], 21)
        self.assertIsNotNone(bundled_bytes[0])
        with zipfile.ZipFile(io.BytesIO(bundled_bytes[0])) as zipped:
            self.assertEqual(len(zipped.namelist()), 21)
            self.assertEqual({name: zipped.read(name) for name in zipped.namelist()}, expected)

    def test_noise_baseline_and_live_cap_override_keep_the_original_delivery_rules(self):
        self.write("existing.txt", b"unchanged", 1000)
        self.run["seen"] = ai_local._snapshot(str(self.workspace))
        self.write("report.md", b"report", 1001)
        self.write("assets/facts.json", b"{}", 1002)
        self.write(".pytest_cache/CACHEDIR.TAG", b"cache", 1003)
        self.write("application.db", b"private database", 1004)
        entries = ai_local._fresh_entries(self.run)
        # Internal file selections retain native separators; ZIP names use "/".
        selected = os.path.join("assets", "facts.json")
        self.assertEqual([name for name, _ in entries], [selected, "report.md"])
        with patch.object(ai_local, "_ART_CAP", 1):
            self.assertEqual(ai_local._new_files(self.run), [selected])
        self.assertEqual(self.run["artDropped"], 1)

    def test_outside_files_and_symlink_targets_never_enter_a_bundle(self):
        external = self.root / "private.txt"
        external.write_text("private")
        self.assertEqual(ai_local._safe_work_file(self.run, "../private.txt"), "")
        self.write("outputs/report.md", b"report", 1000)
        with patch.object(ai_local, "_store_dir", return_value=str(self.root / "archive")) as store:
            self.assertIsNone(ai_local._bundle_artifact(
                self.run, [("../private.txt", 1001), ("outputs/report.md", 1000)]))
        store.assert_not_called()
        if os.name != "nt":
            (self.workspace / "outputs" / "linked.txt").symlink_to(external)
            self.assertEqual(ai_local._safe_work_file(self.run, "outputs/linked.txt"), "")
            with patch.object(ai_local, "_store_dir", return_value=str(self.root / "archive")) as store:
                self.assertIsNone(ai_local._bundle_artifact(
                    self.run, [("outputs/linked.txt", 1001), ("outputs/report.md", 1000)]))
            store.assert_not_called()
        self.assertFalse((self.root / "archive").exists())


    def test_single_file_has_no_bundle_and_verification_is_not_added_to_a_bundle(self):
        self.write('result.md', b'result', 1000)
        self.write('screenshot.png', b'proof', 1001)
        with patch.object(ai_local, '_store_dir', return_value=str(self.root / 'archive')):
            self.assertIsNone(ai_local._bundle_artifact(self.run, ai_local._fresh_entries(self.run)))
            self.write('appendix.md', b'appendix', 1002)
            self.assertIsNone(ai_local._bundle_artifact(self.run, ai_local._fresh_entries(self.run)))
            self.write('summary.txt', b'summary', 1003)
            bundle = ai_local._bundle_artifact(self.run, ai_local._fresh_entries(self.run))
        with zipfile.ZipFile(self.root / 'archive' / 'bundles' / bundle['filename']) as archive:
            self.assertEqual(set(archive.namelist()), {'result.md', 'appendix.md', 'summary.txt'})

    def test_declared_image_delivers_while_reserved_capture_stays_loose_for_preview(self):
        requested = 'design-screenshot.png'
        capture = '.soduwork/evidence/home.png'
        self.run.update(expectedOutputPaths=[requested, capture, "index.html", "notes.md"], state="done",
                        artifactMode="files", cli="pi", lines=[])
        for filename in [requested, capture, '界面效果截图.png', 'index.html', 'notes.md']:
            self.write(filename, b'result', 1000)
        with patch.dict(ai_local._RUNS, {self.run['ref']: self.run}), patch.object(
                ai_local, '_store_dir', return_value=str(self.root / 'archive')):
            status = ai_local.status_sync({}, self.run['ref'])
        entries = {row['filename']: row for row in status['attachments']}
        self.assertTrue(entries[requested]['declaredOutput'])
        self.assertIn(capture, entries)
        self.assertIn('界面效果截图.png', entries)
        [bundle] = [row for row in entries.values() if row['id'].startswith('@bundle/')]
        with zipfile.ZipFile(self.root / 'archive' / 'bundles' / bundle['filename']) as archive:
            self.assertEqual(set(archive.namelist()), {requested, 'index.html', 'notes.md'})

    def test_declared_report_scopes_loose_files_and_zip_without_losing_requested_notes(self):
        self.run.update(expectedOutputPaths=['report.html'], state='done', artifactMode='files', cli='pi', lines=[])
        notes = ['SKILL.md', 'UPSTREAM.md', '评测总览.md', '对比报告-A.md', '对比报告-B.md']
        for name in ['report.html', *notes]:
            self.write(name, b'result', 1000)
        self.write('examples/demo.html', b'<p>Example</p>', 1000)
        with patch.dict(ai_local._RUNS, {self.run['ref']: self.run}), patch.object(
                ai_local, '_store_dir', return_value=str(self.root / 'archive')):
            def outputs():
                return ai_local.status_sync({}, self.run['ref'])['attachments']
            self.assertEqual([row['filename'] for row in outputs()], ['report.html'])
            self.run['expectedOutputPaths'].extend(['SKILL.md', 'summary.txt'])
            self.write('report.html', b'<link href="styles.css">', 1001)
            self.write('summary.txt', b'also deliver', 1001)
            self.write('styles.css', b'body {}', 1001)
            bundle, *files = outputs()
            expected = {'report.html', 'SKILL.md', 'summary.txt', 'styles.css'}
            self.assertEqual({row['filename'] for row in files}, expected)
            with zipfile.ZipFile(self.root / 'archive' / 'bundles' / bundle['filename']) as archive:
                self.assertEqual(set(archive.namelist()), expected)
            self.write('report.html', b'<link href="styles.css"><a href="UPSTREAM%2emd">source</a>', 1002)
            self.write('UPSTREAM.md', '[Index](评测总览.md)'.encode(), 1002)
            self.write('评测总览.md', b'[Source](UPSTREAM.md) [Demo](examples/demo.html)', 1002)
            bundle, *files = outputs()
            expected.update({'UPSTREAM.md', '评测总览.md', 'examples/demo.html'})
            self.assertEqual({row['filename'] for row in files}, expected)
            with zipfile.ZipFile(self.root / 'archive' / 'bundles' / bundle['filename']) as archive:
                self.assertEqual(set(archive.namelist()), expected)
            self.write('report.html', b'\xff' * 100, 1003)
            # An unreadable report cannot opt the entire workspace into delivery.
            self.assertEqual({row['filename'] for row in outputs()[1:]}, set(self.run['expectedOutputPaths']))

    def test_support_files_do_not_trigger_auto_archive_but_overflow_remains_complete(self):
        self.write('index.html', b'<link href="site.css">', 1000)
        self.write('site.css', b'body{}', 1001)
        self.write('script.js', b'void 0;', 1002)
        with patch.object(ai_local, '_store_dir', return_value=str(self.root / 'archive')):
            self.assertIsNone(ai_local._bundle_artifact(self.run, ai_local._fresh_entries(self.run)))
            for index in range(201):
                self.write('assets/%s.css' % index, b'body{}', 1003 + index)
            bundle = ai_local._bundle_artifact(self.run, ai_local._fresh_entries(self.run))
            self.assertEqual(bundle['files'], 204)
            with zipfile.ZipFile(self.root / 'archive' / 'bundles' / bundle['filename']) as archive:
                self.assertEqual(len(archive.namelist()), 204)


if __name__ == "__main__":
    unittest.main()
