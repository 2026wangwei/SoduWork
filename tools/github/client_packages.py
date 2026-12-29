"""Build one default-Hub variant on demand, without creating a GitHub Release."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

from build import download, native
from release import ROOT, SHARDS, VERSION, release_branch, api, expected, fingerprint, policy, read, require, validate_linux_signing, write


ENVIRONMENTS = ("stage", "intranet")


def maintenance_ref(version, ref):
    branch = release_branch(version)
    return ref in ("refs/heads/" + branch, "refs/heads/" + branch.replace("/", ""))


def package_context(env=None, root=ROOT):
    env = dict(os.environ if env is None else env)
    repo = env.get("GITHUB_REPOSITORY", "")
    require(re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", repo), "GitHub repository required")
    require(env.get("PUBLIC_RELEASE_REPOSITORY") == repo, "Explicit public build repository required")
    require(env.get("GITHUB_EVENT_NAME") == "workflow_dispatch", "Manual package build required")
    require(env.get("GITHUB_REF_PROTECTED") == "true" and env.get("GITHUB_REF", "").startswith("refs/heads/"),
            "Select a protected branch containing the intended version and build tools")
    sha, run = env.get("GITHUB_SHA", ""), env.get("GITHUB_RUN_ID", "")
    require(re.fullmatch(r"[a-f0-9]{40}", sha) and re.fullmatch(r"[1-9]\d*", run), "Missing build identity")
    label = env.get("SODUWORK_ARTIFACT_LABEL", "custom")
    require(re.fullmatch(r"[a-z0-9][a-z0-9-]{0,31}", label), "Artifact label must be a short lowercase slug")
    target = label.removesuffix("-patch")
    require(target != "aws", "Use the signed AWS installers from Draft release")
    patch_build = label.endswith("-patch")
    known_target = target in ENVIRONMENTS
    require(not patch_build or known_target, "Unknown patch environment")
    if known_target:
        origin = env.get(f"SODUWORK_{target.upper()}_HUB_URL", "")
        require(origin.startswith("https://"), "Configure the HTTPS Hub origin for the selected environment")
        env["SODUWORK_DEFAULT_HUB_URL"] = env.get("SODUWORK_DEFAULT_HUB_URL") or origin
    # Share the exact URL parser with the packaged application. No shell
    # interpolation, and parser errors never echo credential-bearing inputs.
    script = r"""const {buildDefaultHub, DEFAULT_HUB_URL} = require('./client/main/default-hub.cjs');
        const hub = new URL(buildDefaultHub());
        const isPublic = hub.hostname.replace(/\.$/, '') === new URL(DEFAULT_HUB_URL).hostname;
        process.stdout.write(JSON.stringify([hub.origin, isPublic]));"""
    result = subprocess.run(["node", "-e", script],
                            cwd=root, env=env, capture_output=True, text=True, timeout=15)
    require(result.returncode == 0, "Invalid default Hub URL; use an http(s) origin without credentials or a path")
    hub, public = json.loads(result.stdout)
    require(not public, "Use Draft release for the public Hub or specify a different Hub for a custom build")
    version = read(root / "client/package.json")["version"]
    require(re.fullmatch(r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)", version), "Stable package version required")
    ctx = dict(schema=1, kind="soduwork-on-demand-client", component="client", version=version,
                repository=repo, commit=sha, runId=run, artifactLabel=label, defaultHubUrl=hub)
    if known_target:
        require(hub == origin.removesuffix("/"), "Requested Hub differs from the selected environment")
    notes_base = env.get("SODUWORK_NOTES_BASELINE", "")
    if notes_base:
        require(known_target and not patch_build and maintenance_ref(version, env["GITHUB_REF"]),
                "Reviewed release notes require a matching maintenance branch")
        require(re.fullmatch(VERSION, notes_base) and tuple(map(int, notes_base.split("."))) <
                tuple(map(int, version.split("."))), "Expected an older published notes baseline")
        ctx["patchBaseVersion"] = notes_base
    if patch_build:
        branch = re.fullmatch(r"refs/heads/build-default-hub-([0-9]+\.[0-9]+\.[0-9]+)", env["GITHUB_REF"])
        require(branch, "Select the protected patch build branch")
        baseline = branch[1]
        old, new = baseline.split("."), version.split(".")
        require(old[:2] == new[:2] and int(old[2]) < int(new[2]), "A higher patch version in the same series is required")
        ctx["patchBaseVersion"] = baseline
    return ctx


def plan_builds(env=None, root=ROOT):
    env = dict(os.environ if env is None else env)
    label = env.get("SODUWORK_ARTIFACT_LABEL", "custom")
    if label != "all":
        return [package_context(env, root)]
    require(not env.get("SODUWORK_DEFAULT_HUB_URL"), "All targets use their configured Hub origins")
    contexts = [package_context({**env, "SODUWORK_ARTIFACT_LABEL": name}, root)
                for name in ENVIRONMENTS]
    require(len({ctx["defaultHubUrl"] for ctx in contexts}) == len(ENVIRONMENTS),
            "Configure distinct stage and intranet Hub origins")
    version = contexts[0]["version"]
    previous = env.get("SODUWORK_UPGRADE_FROM")
    if previous:
        require(re.fullmatch(VERSION, previous) and tuple(map(int, previous.split("."))) <
                tuple(map(int, version.split("."))), "Expected an older installed client version")
    require(maintenance_ref(version, env["GITHUB_REF"]),
            "Use the matching protected maintenance branch for multi-environment packages")
    return contexts


def preflight(ctx, root=ROOT):
    require(api("")["private"] is False, "Public build repository required")
    environment = api("/environments/public-release")
    require(any(rule.get("type") == "required_reviewers" and rule.get("reviewers")
                for rule in environment.get("protection_rules", [])), "Configure required reviewers on public-release")
    policy(ctx, root)


def verify_published_notes(ctx, folder):
    import release_notes
    manifest = read(folder / "release-manifest.json")
    require(manifest.get("repository") == ctx["repository"] and manifest.get("version") == ctx["version"]
            and manifest.get("tag") == "v" + ctx["version"] and manifest.get("component") in ("client", "all"),
            "Published release belongs to another product/version")
    assets = [a for a in manifest["assets"] if a["name"] == release_notes.NAME]
    require(len(assets) == 1 and fingerprint(folder / release_notes.NAME) == assets[0],
            "Published release notes differ from their release manifest")
    release_notes.validate(read(folder / release_notes.NAME), manifest)
    return manifest


def fetch_published_notes(ctx, folder):
    release = api("/releases/tags/v" + ctx["version"])
    require(release.get("tag_name") == "v" + ctx["version"] and not release.get("draft")
            and not release.get("prerelease"), "On-demand packages require an existing stable release")
    folder.mkdir(parents=True, exist_ok=False)
    for name in ("release-manifest.json", "release-notes.json"):
        assets = [a for a in release["assets"] if a["name"] == name]
        require(len(assets) == 1, "Published release notes and manifest are required")
        asset = assets[0]
        require(re.fullmatch(r"sha256:[a-f0-9]{64}", asset.get("digest", "")), "Published asset digest required")
        url = "https://github.com/" + ctx["repository"] + "/releases/download/v" + ctx["version"] + "/" + name
        require(asset["browser_download_url"] == url, "Published asset URL differs")
        download(url, folder / name, asset["digest"].split(":")[1])
    verify_published_notes(ctx, folder)


def bundle_published_notes(ctx, folder, root=ROOT):
    import release_notes
    manifest = verify_published_notes(ctx, folder)
    digest = release_notes.bundle(manifest, folder / release_notes.NAME, root)
    return {"version": manifest["version"], "sourceCommit": manifest["commit"],
            "runId": manifest["runId"], "sha256": digest,
            "manifestSha256": hashlib.sha256((folder / "release-manifest.json").read_bytes()).hexdigest()}


def resolve_notes_context(ctx, ref, root=ROOT):
    """Only named environments on the matching maintenance branch can generate notes."""
    import release_notes
    if ("patchBaseVersion" in ctx or ctx["artifactLabel"] not in ENVIRONMENTS
            or not maintenance_ref(ctx["version"], ref)):
        return ctx
    if api("/git/ref/tags/v" + ctx["version"], optional=True) is not None:
        return ctx
    tag, _ = release_notes.previous(ctx, root)
    return {**ctx, "patchBaseVersion": tag.removeprefix("v")}


def prepare_notes(ctx, folder, root=ROOT):
    import release_notes
    if "patchBaseVersion" not in ctx:
        fetch_published_notes(ctx, folder)
        return
    for prefix in ("v", "client-v"):
        require(api("/git/ref/tags/" + prefix + ctx["version"], optional=True) is None, "Target version already tagged")
    base = {**ctx, "version": ctx["patchBaseVersion"]}
    fetch_published_notes(base, folder)
    manifest = verify_published_notes(base, folder)
    file = folder / "patch-notes.json"
    if os.environ.get("GITHUB_RUN_ATTEMPT", "1") != "1":
        release_notes.restore(ctx, file)
    notes = release_notes.generate(ctx, file, root)
    require(notes["previousTag"] == manifest["tag"] and notes["previousCommit"] == manifest["commit"]
            and notes.get("status") != "unavailable", "Patch notes must describe the published baseline to HEAD")


def patch_notes_file(ctx, folder, base_commit):
    import release_notes
    file = folder / "patch-notes.json"
    notes = release_notes.validate(read(file), ctx)
    require(notes["previousTag"] == "v" + ctx["patchBaseVersion"]
            and notes["previousCommit"] == base_commit
            and notes.get("status") != "unavailable", "Invalid internal patch notes")
    return file


def export_package_notes(ctx, folder, output):
    """Expose the exact target record, never its upgrade baseline, as in Draft release."""
    import release_notes
    base = {**ctx, "version": ctx.get("patchBaseVersion", ctx["version"])}
    manifest = verify_published_notes(base, folder)
    file = (patch_notes_file(ctx, folder, manifest["commit"]) if "patchBaseVersion" in ctx
            else folder / release_notes.NAME)
    record = read(file)
    body = release_notes.markdown(record)
    output.write_bytes(file.read_bytes())
    if summary := os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(summary, "a", encoding="utf-8") as stream:
            print(f"## SoduWork {ctx['version']} release notes\n", file=stream)
            print(body or "Release notes are unavailable for this version.", file=stream)


def bundle_notes(ctx, folder, root=ROOT):
    import release_notes
    base = {**ctx, "version": ctx.get("patchBaseVersion", ctx["version"])}
    evidence = {"publishedReleaseNotes": bundle_published_notes(base, folder, root)}
    if "patchBaseVersion" in ctx:
        file = patch_notes_file(ctx, folder, evidence["publishedReleaseNotes"]["sourceCommit"])
        evidence["patchReleaseNotes"] = {"version": ctx["version"], "sourceCommit": ctx["commit"],
                                         "runId": ctx["runId"], "sha256": release_notes.bundle(ctx, file, root)}
    return evidence


def record_packages(ctx, shard, folder, checks):
    require(shard in SHARDS["client"], "Desktop platform required")
    require(checks.get("ok") is True, "Native acceptance did not pass")
    require(checks.get("sourceCommit") == ctx["commit"] and str(checks.get("pipelineId")) == ctx["runId"],
            "Acceptance belongs to another build")
    require(checks.get("defaultHubUrl") == ctx["defaultHubUrl"], "Acceptance used another default Hub")
    require(re.fullmatch(r"[a-f0-9]{64}", checks.get("bundledReleaseHistorySha256", "")), "Bundled notes evidence required")
    notes = checks.get("publishedReleaseNotes", {})
    require(notes.get("version") == ctx.get("patchBaseVersion", ctx["version"]) and re.fullmatch(r"[a-f0-9]{40}", notes.get("sourceCommit", ""))
            and re.fullmatch(r"[1-9]\d*", str(notes.get("runId", "")))
            and all(re.fullmatch(r"[a-f0-9]{64}", notes.get(k, "")) for k in ("sha256", "manifestSha256")),
            "Published release notes provenance required")
    if "patchBaseVersion" in ctx:
        patch = checks.get("patchReleaseNotes", {})
        require(patch.get("version") == ctx["version"] and patch.get("sourceCommit") == ctx["commit"]
                and patch.get("runId") == ctx["runId"] and re.fullmatch(r"[a-f0-9]{64}", patch.get("sha256", "")),
                "Internal patch notes provenance required")
    if shard == "linux":
        validate_linux_signing(ctx, checks)
    names = expected(ctx, shard)
    require(sorted(p.name for p in folder.iterdir()) == sorted(names), "Unexpected package files")
    artifacts = [fingerprint(folder / name) for name in names]
    accepted = checks.get("artifacts", [])
    installers = [item for item in artifacts if item["name"].endswith((".exe", ".dmg", ".deb", ".rpm", ".tar.gz"))]
    require([{key: item[key] for key in ("name", "size", "sha256")} for item in accepted] == installers,
            "Native acceptance tested different installer bytes")
    record = {**ctx, "shard": shard, "artifacts": artifacts, "acceptance": checks,
              "deploymentRequired": True}
    write(folder / "client-packages.json", record)
    return record


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["preflight", *SHARDS["client"]])
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if args.command == "preflight":
        contexts = plan_builds()
        ctx = contexts[0]
        preflight(ctx)
        if os.environ.get("SODUWORK_UPGRADE_FROM"):
            for target in ENVIRONMENTS:
                require(api("/environments/client-release-" + target)["name"] == "client-release-" + target,
                        "Configure stage and intranet deployment environments before publishing")
        folder = ROOT / "release-evidence/published-notes"
        draft_id = os.environ.get("SODUWORK_DRAFT_RUN_ID")
        source = ctx["commit"]
        if draft_id:
            import draft_packages
            require(len(contexts) == len(ENVIRONMENTS) and "patchBaseVersion" not in ctx,
                    "Select all targets and omit notes_baseline for a draft")
            source, draft_origin = draft_packages.prepare(ctx, folder, draft_id)
            require(all(c["defaultHubUrl"] != draft_origin for c in contexts),
                    "Use Draft release directly for its original Hub")
        else:
            ctx = resolve_notes_context(ctx, os.environ["GITHUB_REF"])
            prepare_notes(ctx, folder)
        export_package_notes(ctx, folder, folder.parent / "release-notes.json")
        if os.environ.get("GITHUB_OUTPUT"):
            with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as stream:
                print(f"package_commit={source}", file=stream)
                if ctx["artifactLabel"] in ENVIRONMENTS:
                    print("notes_baseline=" + ctx.get("patchBaseVersion", ""), file=stream)
                targets = [{"label": c["artifactLabel"], "origin": c["defaultHubUrl"]} for c in contexts]
                stream.write("targets=" + json.dumps(targets) + "\n")
                stream.write(f"version={ctx['version']}\nlabel={ctx['artifactLabel']}\ndefault_hub_url={ctx['defaultHubUrl']}\n")
        print(json.dumps(ctx))
        return
    ctx = package_context()
    policy(ctx)
    require(args.output is not None, "Output directory required")
    args.output.mkdir(parents=True, exist_ok=False)
    notes = bundle_notes(ctx, ROOT / "release-evidence/published-notes")
    with tempfile.TemporaryDirectory(prefix="soduwork-client-packages-") as temporary:
        checks = native(ctx, args.command, args.output.resolve(), Path(temporary), preserve_release_history=True)
        checks.update(notes)
        record = record_packages(ctx, args.command, args.output, checks)
    print(json.dumps({key: record[key] for key in ("version", "artifactLabel", "defaultHubUrl", "shard")}))


if __name__ == "__main__":
    main()
