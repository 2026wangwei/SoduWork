"""Prepare and lint release-review evidence without accessing accounts or publishing it."""
import argparse
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[3]
DIRECTORY = ROOT / "skills/mcp-tools/connectors"
sys.path.insert(0, str(ROOT / "hub-backend"))
from app.services import connector_catalog, connector_quality as quality  # noqa: E402


def catalog(records):
    providers = {}
    for file in sorted((DIRECTORY / "providers").glob("*.json")):
        doc = connector_catalog.load_provider(file)
        providers[doc["id"]] = doc
    if not providers or set(records) - providers.keys():
        raise ValueError("Missing or unknown provider in connector quality manifest")
    result = {}
    for key, doc in providers.items():
        try:
            result[key] = quality.project(doc, records)
        except ValueError as exc:
            raise ValueError(f"{key}: {exc}") from None
    return result


def run(args):
    records = quality.load_manifest(DIRECTORY)
    if args.catalog:
        return catalog(records)
    evidence = quality.load_json(args.review) if args.review else {}
    key = args.draft or evidence.get("provider")
    # It must be possible to renew an out-of-date receipt before the
    # complete catalog passes strict publication checks again.
    source = next((p for p in (DIRECTORY / "providers").glob("*.json") if p.stem == key), None)
    if not source:
        raise ValueError("Choose a bundled provider ID")
    provider = connector_catalog.load_provider(source)
    if quality.public(provider, records)["status"] == "disabled":
        raise ValueError("A disabled template cannot be promoted through acceptance")
    if args.draft:
        return {
            "provider": key, "revision": quality.revision(provider), "environment": "unconfirmed",
            "testedOn": "", "review": "", "tools": quality.candidates(provider),
            "checks": dict.fromkeys(quality.CHECKS, False),
        }
    tools = quality.acceptance(provider, evidence)
    return {"provider": key, "tools": tools, "result": "ready-for-human-review", "published": False}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--catalog", action="store_true", help="Print validated, public quality metadata")
    mode.add_argument("--draft", metavar="PROVIDER", help="Print an unconfirmed, credential-free form")
    mode.add_argument("--review", type=Path, metavar="FILE", help="Validate one completed form, without publishing")
    try:
        print(json.dumps(run(parser.parse_args()), indent=2))
    except ValueError as error:
        parser.exit(1, str(error) + "\n")
    except OSError:
        parser.exit(1, "Cannot read connector metadata or evidence\n")
