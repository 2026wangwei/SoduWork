"""Release-note requests and diagnostics for the configured model gateway."""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import traceback
import urllib.error
import urllib.request


class ModelUnavailable(ValueError):
    def __init__(self, reason, http_status=None):
        super().__init__(reason)
        self.reason = reason
        self.http_status = http_status


class NotesValidationError(ModelUnavailable):
    """Diagnostics built only from fixed rules, schema paths and numeric positions."""
    def __init__(self, stage, code, message, **details):
        super().__init__("invalid_output")
        self.diagnostic = dict(stage=stage, error_code=code, message=message, **details)
        self.args = (message,)


def safe_model(value=None):
    if value is None:
        value = os.environ.get("RELEASE_NOTES_MODEL", "")
    if not isinstance(value, str) or "://" in value or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}", value):
        return "unconfigured-or-invalid"
    for name, secret in os.environ.items():
        if re.search("KEY|TOKEN|SECRET|PASSWORD", name) and len(secret) >= 4 and secret in value:
            return "redacted"
    return value


def log_event(event, **fields):
    print(json.dumps({"event": "release_notes_" + event, "model": safe_model(), **fields}), flush=True)


def redact_diagnostic(value):
    """Preserve original error text while removing credentials and endpoint URLs."""
    for name, secret in sorted(os.environ.items(), key=lambda item: len(item[1]), reverse=True):
        if re.search("KEY|TOKEN|SECRET|PASSWORD", name, re.I) and len(secret) >= 4:
            value = value.replace(secret, "[REDACTED]")
    value = re.sub(r"https?://[^\s\"'<>]+", "[REDACTED_URL]", value)
    value = re.sub(r"(?i)(bearer\s+)[^\s\"',;]+", r"\1[REDACTED]", value)
    return value


def exception_diagnostic(error):
    # No locals, response bodies or reasoning; preserve messages and chained stacks.
    return {"exception_type": type(error).__name__,
            "exception_message": redact_diagnostic(str(error)),
            "traceback": redact_diagnostic("".join(traceback.format_exception(error)))}


def log_usage(usage):
    """Optional provider counters only; never log arbitrary response metadata."""
    if not isinstance(usage, dict):
        return
    counters = {name: usage.get(name) for name in
                ("prompt_tokens", "completion_tokens", "total_tokens")}
    details = usage.get("completion_tokens_details")
    if isinstance(details, dict):
        counters["reasoning_tokens"] = details.get("reasoning_tokens")
    counters = {name: value for name, value in counters.items()
                if type(value) is int and value >= 0}
    if counters:
        log_event("usage", **counters)


def open_model_request(opener, endpoint, key, body, timeout):
    """Send one request to the configured gateway without changing model or route."""
    request = urllib.request.Request(
        endpoint, data=json.dumps(body).encode(),
        headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"})
    log_event("request", requested_model=safe_model(body["model"]),
              timeout_seconds=timeout, max_tokens=body["max_tokens"])
    try:
        return opener.open(request, timeout=timeout)
    except urllib.error.HTTPError as error:
        with error:
            reason = {401: "credentials_rejected", 403: "access_denied", 404: "model_unavailable",
                      429: "rate_limited"}.get(error.code, "provider_error")
            raise ModelUnavailable(reason, error.code) from error


def report_result(record, elapsed, failure=None, stage="generation"):
    unavailable = record.get("status") == "unavailable"
    reason = getattr(failure, "reason", "invalid_output") if unavailable else "generated"
    status = getattr(failure, "http_status", None)
    diagnostic = {}
    if unavailable and failure is not None:
        diagnostic = dict(stage=stage, error_code="unexpected_exception",
                          **exception_diagnostic(failure))
        if isinstance(failure, NotesValidationError):
            diagnostic.update(failure.diagnostic)
        elif isinstance(failure, ModelUnavailable):
            diagnostic.pop("error_code")
    log_event("completed", status="unavailable" if unavailable else "generated",
              seconds=round(elapsed, 2), reason=reason, http_status=status, **diagnostic)
    descriptions = {
        "configuration": "Model configuration is missing or invalid.",
        "model_unavailable": "The configured model is unavailable or is no longer listed.",
        "credentials_rejected": "The provider rejected the selected API key.",
        "access_denied": "The provider denied access; check model and provider access rules.",
        "rate_limited": "The model request was rate limited.",
        "provider_error": "The model provider returned an error.",
        "transport_error": "The model service could not be reached or the request timed out.",
        "invalid_output": "The model response failed release-note validation.",
    }
    if unavailable:
        message = descriptions.get(reason, descriptions["invalid_output"])
        if diagnostic.get("error_code"):
            message += " Stage: " + diagnostic["stage"] + "; code: " + diagnostic["error_code"] + "."
            if diagnostic.get("message"):
                message += " " + diagnostic["message"]
            if diagnostic.get("path"):
                message += " Path: " + diagnostic["path"] + "."
            if "line" in diagnostic:
                message += f" JSON line {diagnostic['line']}, column {diagnostic['column']}."
        if status is not None:
            message += f" HTTP {status}."
        message += " Release notes were left empty; packaging can continue."
        if reason == "invalid_output":
            message += " Inspect the validation diagnostic; retry generation in a new candidate run after correcting the output issue."
        else:
            message += " Check the RELEASE_NOTES_* repository variables and the selected API key Secret."
        escaped = message.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")
        print("::warning title=Release notes unavailable::" + escaped, flush=True)
    else:
        message = "Generated and validated release notes in all four languages."
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        try:
            with Path(summary).open("a", encoding="utf-8") as stream:
                stream.write(f"\n### Release notes\n\nConfigured model: `{safe_model()}` · {elapsed:.2f} seconds\n\n{message}\n")
        except OSError as error:
            log_event("summary_unavailable", **exception_diagnostic(error))
            print("::warning title=Release notes summary unavailable::Could not append the job summary.", flush=True)
