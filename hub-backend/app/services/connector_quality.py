"""Release-reviewed business evidence for bundled connectors, independent of grants."""
from __future__ import annotations

import json
import re
from datetime import date
from hashlib import sha256
from pathlib import Path

from .connector_model_policy import allowed

CHECKS = ("authorized", "businessRead", "fieldScope", "denial", "revocation")
MAX_BYTES = 256 * 1024


def _unique(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate key in connector evidence")
        result[key] = value
    return result


def load_json(path: Path) -> dict:
    if path.is_symlink() or not path.is_file():
        raise ValueError("Expected a regular connector evidence file")
    with path.open("rb") as stream:
        data = stream.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise ValueError("Connector evidence is too large")
    try:
        doc = json.loads(data.decode("utf-8"), object_pairs_hook=_unique)
    except (ValueError, RecursionError):
        raise ValueError("Invalid connector evidence JSON") from None
    if not isinstance(doc, dict):
        raise ValueError("Expected a connector evidence object")
    return doc


def load_manifest(directory: Path) -> dict:
    doc = load_json(directory / "quality.json")
    if (set(doc) != {"version", "providers"} or type(doc["version"]) is not int or doc["version"] != 1
            or not isinstance(doc["providers"], dict)):
        raise ValueError("Unsupported connector quality manifest")
    return doc["providers"]


def revision(provider: dict) -> str:
    # Same validated contract as the Hub catalog. Formatting-only edits do not invalidate a review.
    data = json.dumps(provider, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    return sha256(data.encode("utf-8")).hexdigest()


def candidates(provider: dict) -> list[str]:
    spec = {"command": "soduwork-connector", "args": [provider["id"]]}
    return [t["name"] for t in provider["tools"] if t["readOnly"] is True
            and t["name"] != "ping" and allowed(spec, t["name"])]


def _tools(value, available):
    if (not isinstance(value, list) or not value or not all(isinstance(t, str) and t in available for t in value)
            or len(set(value)) != len(value)):
        raise ValueError("Choose distinct business read tools from this provider")
    return [t for t in available if t in value]


def acceptance(provider: dict, evidence: dict) -> list[str]:
    # Human review is required before committing a receipt. This validates its
    # scope and shape, never the truth of a human assertion or a live credential.
    if not isinstance(evidence, dict) or set(evidence) != {
            "provider", "revision", "environment", "testedOn", "review", "tools", "checks"}:
        raise ValueError("Incomplete or unexpected acceptance fields")
    if (evidence["provider"] != provider["id"] or evidence["revision"] != revision(provider)
            or evidence["environment"] != "live"):
        raise ValueError("Live evidence for this exact provider revision is required")
    if not isinstance(evidence["review"], str) or not re.fullmatch(r"QA-[1-9][0-9]{0,11}", evidence["review"]):
        raise ValueError("Use an anonymous QA record number")
    stamp = evidence["testedOn"]
    if not isinstance(stamp, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", stamp):
        raise ValueError("Use an ISO acceptance date")
    try:
        past = date.fromisoformat(stamp) <= date.today()
    except ValueError:
        past = False
    if not past:
        raise ValueError("Invalid or future acceptance date")
    checks = evidence["checks"]
    if not isinstance(checks, dict) or set(checks) != set(CHECKS) or any(v is not True for v in checks.values()):
        raise ValueError("All business acceptance checks must explicitly pass")
    return _tools(evidence["tools"], candidates(provider))


def pending(*, listed=True):
    return {"status": "pending", "listed": listed, "verifiedTools": [], "pilotTools": []}


def project(provider: dict, records: dict) -> dict:
    """Strict catalog projection. Nothing here can enable or expand a tool grant."""
    item = records.get(provider["id"], {})
    if not isinstance(item, dict) or set(item) - {"listed", "disabled", "pilot", "acceptance"}:
        raise ValueError("Unknown connector quality settings")
    listed, disabled = item.get("listed", True), item.get("disabled", False)
    if type(listed) is not bool or type(disabled) is not bool:
        raise ValueError("Invalid connector quality flags")
    result = pending(listed=listed)
    if disabled:
        if "acceptance" in item:
            raise ValueError("Disabled providers cannot publish acceptance")
        result.update(status="disabled", listed=False)
        return result
    if "pilot" in item:
        pilot = item["pilot"]
        if (not isinstance(pilot, dict) or set(pilot) != {"revision", "tools"}
                or pilot["revision"] != revision(provider)):
            raise ValueError("Invalid pilot or changed provider revision")
        result.update(status="pilot", pilotTools=_tools(pilot["tools"], candidates(provider)))
    if "acceptance" in item:
        result.update(status="verified", verifiedTools=acceptance(provider, item["acceptance"]))
    return result


def public(provider: dict, records: dict) -> dict:
    try:
        return project(provider, records)
    except ValueError:
        # One stale receipt cannot break other templates or claim verification.
        item = records.get(provider["id"])
        if isinstance(item, dict) and item.get("disabled") is True:
            return {**pending(listed=False), "status": "disabled"}
        return pending(listed=isinstance(item, dict) and item.get("listed", True) is True)
