"""Pin stage and intranet builds to an accepted Draft source and its release notes."""
import hashlib
import shutil
import tempfile
import zipfile
import os
from pathlib import Path
import re
import subprocess

from client_packages import verify_published_notes
from release import SHARDS, api, fingerprint, require


def extract_artifact(repo, artifact, names, folder):
    require(not artifact["expired"] and re.fullmatch(r"sha256:[0-9a-f]{64}", artifact.get("digest", "")),
            "Draft Actions artifact expired or missing digest")
    with tempfile.TemporaryFile() as stream:
        subprocess.run(["gh", "api", f"repos/{repo}/actions/artifacts/{int(artifact['id'])}/zip"],
                       stdout=stream, check=True)
        stream.seek(0)
        require("sha256:" + hashlib.file_digest(stream, "sha256").hexdigest() == artifact["digest"],
                "Draft Actions archive digest mismatch")
        stream.seek(0)
        with zipfile.ZipFile(stream) as archive:
            members = archive.namelist()
            for name in names:
                require(Path(name).name == name and members.count(name) == 1, "Missing or duplicate draft file")
                with archive.open(name) as src, (folder / name).open("xb") as dest:
                    shutil.copyfileobj(src, dest)


def prepare(ctx, folder, run_id):
    require(re.fullmatch(r"[1-9][0-9]*", run_id), "Expected a numeric Draft release workflow run ID")
    run = api("/actions/runs/" + run_id)
    sha = run["head_sha"]
    require(run["repository"]["full_name"] == run["head_repository"]["full_name"] == ctx["repository"] and
            run["path"] == ".github/workflows/release.yml" and run["event"] == "workflow_dispatch" and
            run["head_branch"] == os.environ["GITHUB_REF_NAME"] and re.fullmatch(r"[a-f0-9]{40}", sha) and
            run["conclusion"] == "success", "Expected an accepted Draft release on this branch")
    batch = api(f"/actions/runs/{run_id}/artifacts?per_page=100")
    require(len(batch["artifacts"]) == batch["total_count"], "Incomplete draft artifact inventory")
    artifacts = {a["name"]: a for a in batch["artifacts"]}
    require(len(artifacts) == len(batch["artifacts"]), "Ambiguous draft artifact names")
    folder.mkdir(parents=True, exist_ok=False)
    extract_artifact(ctx["repository"], artifacts["release-candidate"],
                     ["release-manifest.json", "release-notes.json"], folder)
    manifest = verify_published_notes(ctx, folder)
    require(manifest["commit"] == sha and manifest["runId"] == run_id, "Draft candidate identity mismatch")
    subprocess.run(["git", "merge-base", "--is-ancestor", sha, ctx["commit"]], check=True)
    receipts = [r for r in manifest["receipts"] if r["shard"] in SHARDS["client"]]
    require(sorted(r["shard"] for r in receipts) == sorted(SHARDS["client"]), "Incomplete client receipts")
    notes_digest = fingerprint(folder / "release-notes.json")["sha256"]
    for receipt in receipts:
        check = receipt["acceptance"]
        require(receipt["commit"] == sha and receipt["runId"] == run_id and
                receipt["repository"] == ctx["repository"] and receipt["version"] == ctx["version"] and
                check["ok"] is True and check["sourceCommit"] == sha and str(check["pipelineId"]) == run_id
                and check.get("releaseNotesSha256") == notes_digest,
                "Draft client acceptance identity mismatch")
    origins = {r["acceptance"]["defaultHubUrl"] for r in receipts}
    require(len(origins) == 1, "Draft client receipts disagree on default Hub")
    return sha, origins.pop()
