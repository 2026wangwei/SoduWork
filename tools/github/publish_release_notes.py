"""Publish presentation metadata from a release artifact without altering signed installers."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import urllib.error
import urllib.parse
import urllib.request

from release import require
from release_notes import validate


def installer_catalog(request):
    rows = request("/api/v1/admin/client-releases")["releases"]
    catalog = {row["id"]: row for row in rows}
    require(len(catalog) == len(rows), "Duplicate installer IDs in Hub catalog")
    return catalog


def require_publishable(record):
    validate(record)
    require(record.get("channel", "stable") == "stable", "Only stable release notes are supported")
    require(record.get("status") != "unavailable",
            "Release notes unavailable; provide a reviewed release-notes.json before completing deployment")
    require(all(len(section["title"]) <= 200 for content in record["locales"].values()
                for section in content["sections"]), "Release note section title exceeds the Hub limit")


def publish(record, request, *, expected_revision=None, check_only=False):
    require_publishable(record)
    version, locales = record["version"], record["locales"]
    route = "/api/v1/admin/client-release-notes/" + version + "?channel=stable"
    if not check_only:
        before = installer_catalog(request)
        require(any(r["version"] == version and r["channel"] == "stable" and r["enabled"] is True
                    for r in before.values()), "Enable a matching installer before publishing notes")
    try:
        existing = request(route)
    except urllib.error.HTTPError as error:
        if error.code != 404:
            raise
        existing = None
    revision = 0
    if existing is not None:
        revision = existing["revision"]
        require(existing["version"] == version and existing["channel"] == "stable"
                and type(revision) is int and revision > 0, "Unexpected Hub release notes identity")
        require(existing["locales"] == locales or expected_revision is not None,
                "Hub release notes differ; review them and pass --expected-revision to replace them")
    require(expected_revision is None or expected_revision == revision, "Hub release notes revision changed")
    if check_only:
        return {"version": version, "revision": revision, "validated": True}
    if existing is None or existing["status"] != "published" or existing["locales"] != locales:
        result = request(route, {"locales": locales, "status": "published", "expectedRevision": revision})
        revision += 1
        require(result.get("ok") is True and result["revision"] == revision, "Unexpected Hub publication response")
    saved = request(route)
    require(saved["version"] == version and saved["channel"] == "stable" and saved["revision"] == revision
            and saved["locales"] == locales and saved["status"] == "published", "Published notes differ")
    require(before == installer_catalog(request),
            "Installer catalog changed during notes publication; inspect before continuing")
    return {"version": version, "revision": revision, "installerCatalogUnchanged": True}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--file", type=Path, required=True)
    parser.add_argument("--sha256", help="Expected digest from native acceptance")
    parser.add_argument("--hub")
    parser.add_argument("--check-only", action="store_true", help="Validate notes and check for Hub conflicts without writing")
    parser.add_argument("--expected-revision", type=int,
                        help="Allow replacing different Hub notes only at this reviewed revision (0 for creation)")
    args = parser.parse_args()
    data = args.file.read_bytes()
    if args.sha256 is not None:
        require(hashlib.sha256(data).hexdigest() == args.sha256, "Release notes differ from the accepted artifact")
    record = json.loads(data)
    if not args.hub:
        require(args.check_only, "Specify --hub when publishing release notes")
        require_publishable(record)
        print(json.dumps({"version": record["version"], "validated": True}))
        return
    origin = urllib.parse.urlsplit(args.hub)
    require(origin.scheme == "https" and origin.hostname and origin.path in ("", "/") and not
            (origin.username or origin.password or origin.query or origin.fragment), "Use an HTTPS Hub origin")
    token = os.environ.get("RELEASE_NOTES_HUB_TOKEN")
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *args, **kwargs):
            return None
    opener = urllib.request.build_opener(NoRedirect)
    def request(route, body=None):
        require(token, "Set RELEASE_NOTES_HUB_TOKEN in the deployment environment")
        req = urllib.request.Request(args.hub.rstrip("/") + route,
                data=json.dumps(body).encode() if body is not None else None,
                method="PUT" if body is not None else "GET",
                headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"})
        with opener.open(req, timeout=30) as response:
            return json.load(response)
    print(json.dumps(publish(record, request, expected_revision=args.expected_revision, check_only=args.check_only)))


if __name__ == "__main__":
    main()
