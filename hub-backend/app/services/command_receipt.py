"""Bounded command output and display-safe facts from execution receipts."""
from __future__ import annotations

import re

_PROBES = {
    "SODUWORK_PROBE_NO_MATCH": "no-match",
    "SODUWORK_PROBE_FILE_ABSENT": "file-absent",
    "SODUWORK_PROBE_ENV_UNSET": "env-unset",
}


def excerpt(text: str, limit: int, marker: str = "") -> str:
    if len(text) <= limit:
        return text
    available = limit - len(marker)
    head = available // 2
    return text[:head] + marker + text[-(available - head):]


def fields(item: dict) -> dict:
    result: dict = {}
    code = item.get("exitCode")
    if type(code) is int and -(2**31) <= code < 2**32:
        result["exitCode"] = code
    signal = item.get("signal")
    if isinstance(signal, str) and re.fullmatch(r"SIG[A-Z0-9]{1,10}", signal):
        result["signal"] = signal
    if item.get("outputTruncated") is True:
        result["outputTruncated"] = True
    if (item.get("isError") is False and item.get("state") != "cancelled"
            and not result.get("exitCode") and not result.get("signal") and not result.get("outputTruncated")
            and item.get("probeOutcome") in _PROBES.values()):
        result["probeOutcome"] = item["probeOutcome"]
    return result


def output(text: str, limit: int, receipt: dict) -> dict:
    facts = fields(receipt)
    if len(text) > limit:
        facts.pop("probeOutcome", None)
        facts["outputTruncated"] = True
    elif len(text) < 100:
        outcome = _PROBES.get(text.strip())
        if outcome:
            facts.update(fields({**receipt, **facts, "probeOutcome": outcome}))
    return {**facts, "full": excerpt(text, limit, "\n…\n")}
