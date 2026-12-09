"""Reuse an accepted Draft release as the source of environment packages."""
import argparse
import os
from pathlib import Path
import re
import subprocess

from client_packages import verify_published_notes
from release import SHARDS, api, expected, fingerprint, read, require, write


def fetch_asset(repo, asset, file):
    require(file.name == asset["name"] and re.fullmatch(r"sha256:[0-9a-f]{64}", asset.get("digest", "")),
            "Draft asset name or digest missing")
    with file.open("xb") as stream:
        subprocess.run(["gh", "api", "-H", "Accept: application/octet-stream",
                        f"repos/{repo}/releases/assets/{int(asset['id'])}"], stdout=stream, check=True)
    proof = fingerprint(file)
    require("sha256:" + proof["sha256"] == asset["digest"] and proof["size"] == asset["size"],
            "Draft asset digest mismatch")
    return proof


def prepare(ctx, folder, release_id):
    require(re.fullmatch(r"[1-9][0-9]*", release_id), "Expected a numeric draft release ID")
    release = api("/releases/" + release_id)
    require(release["draft"] and release["tag_name"] == "v" + ctx["version"], "Expected this version's draft")
    folder.mkdir(parents=True, exist_ok=False)
    assets = {a["name"]: a for a in release["assets"]}
    for name in ("release-manifest.json", "release-notes.json"):
        fetch_asset(ctx["repository"], assets[name], folder / name)
    manifest = verify_published_notes(ctx, folder)
    sha, run_id = manifest["commit"], manifest["runId"]
    require(re.fullmatch(r"[0-9a-f]{40}", sha) and release["target_commitish"] == sha and
            re.fullmatch(r"[1-9][0-9]*", run_id), "Draft candidate identity mismatch")
    run = api("/actions/runs/" + run_id)
    require(run["repository"]["full_name"] == run["head_repository"]["full_name"] == ctx["repository"] and
            run["path"] == ".github/workflows/release.yml" and run["event"] == "workflow_dispatch" and
            run["head_branch"] == os.environ["GITHUB_REF_NAME"] and run["head_sha"] == sha and
            run["conclusion"] == "success", "Expected an accepted Draft release on this branch")
    subprocess.run(["git", "merge-base", "--is-ancestor", sha, ctx["commit"]], check=True)
    receipts = [r for r in manifest["receipts"] if r["shard"] in SHARDS["client"]]
    require(sorted(r["shard"] for r in receipts) == sorted(SHARDS["client"]), "Incomplete client receipts")
    for receipt in receipts:
        check = receipt["acceptance"]
        require(receipt["commit"] == sha and receipt["runId"] == run_id and
                receipt["repository"] == ctx["repository"] and receipt["version"] == ctx["version"] and
                check["ok"] is True and check["sourceCommit"] == sha and str(check["pipelineId"]) == run_id,
                "Draft client acceptance identity mismatch")
    origins = {r["acceptance"]["defaultHubUrl"] for r in receipts}
    require(len(origins) == 1, "Draft client receipts disagree on default Hub")
    write(folder / "draft-assets.json", assets)
    return sha, origins.pop()


def reuse(folder, output, shard, label, origin):
    manifest = read(folder / "release-manifest.json")
    assets = read(folder / "draft-assets.json")
    receipt, = [r for r in manifest["receipts"] if r["shard"] == shard]
    check = receipt["acceptance"]
    require(check["ok"] is True and check["defaultHubUrl"] == origin and
            check["sourceCommit"] == manifest["commit"] and str(check["pipelineId"]) == manifest["runId"] and
            check["releaseNotesSha256"] == fingerprint(folder / "release-notes.json")["sha256"],
            "Draft acceptance differs from requested environment")
    require([a["name"] for a in receipt["artifacts"]] == expected(manifest, shard), "Incomplete draft shard")
    output.mkdir(parents=True, exist_ok=False)
    for item in receipt["artifacts"]:
        proof = fetch_asset(manifest["repository"], assets[item["name"]], output / item["name"])
        require(proof == item and proof in manifest["assets"], "Installer differs from accepted draft")
    write(output / "client-packages.json", {**receipt, "defaultHubUrl": origin, "artifactLabel": label,
          "draftRunId": manifest["runId"], "runId": os.environ["GITHUB_RUN_ID"]})


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("shard", choices=SHARDS["client"])
    args = parser.parse_args()
    reuse(Path("release-evidence/published-notes"), Path("release-out") / args.shard, args.shard,
          os.environ["SODUWORK_ARTIFACT_LABEL"], os.environ["SODUWORK_DEFAULT_HUB_URL"])
