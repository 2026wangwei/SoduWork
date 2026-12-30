"""One reviewed read, one pinned HTTP target, one protocol decision.

The caller owns authorization and projection. Nothing in a server response,
model argument or installed manifest can create a Review or select a target.
"""
from __future__ import annotations

import asyncio
import copy
import http.client
import os
import threading
import time
import urllib.request
from dataclasses import dataclass

from . import mcp_http
from . import mcp_param_headers as headers
from . import mcp_read_schema as schema

VERSION = "2026-07-28"
_PREFIX = "io.modelcontextprotocol/"
_ERRORS = {-32020: "HEADER_MISMATCH", -32021: "CAPABILITY_REQUIRED", -32022: "VERSION_UNSUPPORTED"}
_MAX_REPLY = 1_048_576


@dataclass(frozen=True, slots=True, repr=False)
class Review:
    url: str
    name: str
    input_digest: str
    output_digest: str = ""
    mirrors: tuple[headers.Mirror, ...] = ()
    modern_only: bool = False
    retry_version: str = ""
    allow_legacy_text: bool = True
    parameters: dict[str, str] | None = None
    required: tuple[str, ...] = ()
    related: tuple[Review, ...] = ()


class ReadError(ValueError):
    def __init__(self, code, *, dispatched=False):
        self.code = code
        self.dispatched = dispatched
        super().__init__(code)


def require_enabled():
    if os.environ.get("SODUWORK_CONNECTOR_MCP") != "1":
        raise ReadError("DISABLED")


class _LegacyProbe(Exception):
    pass


def _complete(result, modern, method):
    kind = result.get("resultType", None if modern else "complete")
    if kind == "input_required":
        raise ReadError("INPUT_REQUIRED")
    if kind != "complete":
        raise ReadError("INVALID_RESULT")
    if result.get("isError", False) is not False:
        raise ReadError("TOOL_ERROR")
    # Never reuse a directory across reads, even if marked public.
    if modern and method in ("server/discover", "tools/list") and (
            type(result.get("ttlMs")) is not int or result["ttlMs"] < 0
            or result.get("cacheScope") not in ("private", "public")):
        raise ReadError("INVALID_RESULT")
    return result


def _check_tool(tool, review, modern):
    annotations = tool.get("annotations", {})
    if (type(annotations) is not dict or annotations.get("readOnlyHint", review.parameters is None) is not True
            or annotations.get("destructiveHint", False) is not False):
        raise ReadError("REVIEW_REQUIRED")
    inputs = tool.get("inputSchema")
    if type(inputs) is not dict or inputs.get("type") != "object" or schema.digest(inputs) != review.input_digest:
        raise ReadError("REVIEW_REQUIRED")
    if modern:
        headers.review_mirrors(inputs, review.mirrors)
    if ("outputSchema" in tool) != bool(review.output_digest) or (
            review.output_digest and schema.digest(tool["outputSchema"]) != review.output_digest):
        raise ReadError("REVIEW_REQUIRED")
    supported = schema.supported(inputs, parameters=review.parameters, required_names=review.required)
    if not supported or (review.output_digest and (
            not schema.supported(tool["outputSchema"]) or tool["outputSchema"]["type"] != "object")):
        raise ReadError("UNSUPPORTED_SCHEMA")


def _output(result, tool, modern, allow_legacy_text):
    # Return data only to the host's subsequent resource and field projection.
    if "structuredContent" in result:
        data = result["structuredContent"]
    elif allow_legacy_text and not modern and not tool.get("outputSchema"):
        content = result.get("content")
        if (type(content) is not list or len(content) != 1 or type(content[0]) is not dict
                or content[0].get("type") != "text" or type(content[0].get("text")) is not str):
            raise ReadError("RESULT_MISMATCH")
        data = schema.decode(content[0]["text"].encode())
    else:
        raise ReadError("RESULT_MISMATCH")
    if type(data) is not dict or ("outputSchema" in tool and not schema.matches(tool["outputSchema"], data)):
        raise ReadError("RESULT_MISMATCH")
    return {"structuredContent": data}


class _ReadSession(mcp_http.HttpSession):
    """Reuse pinned TLS, SSE framing, redirect refusal and the legacy handshake."""

    def __init__(self, review, credentials, pinned_ips, timeout, dispatch_guard):
        require_enabled()
        # Endpoints and resolved addresses come only from the trusted binding.
        from .managed_oauth import _url
        _url(review.url)
        if (not pinned_ips or not review.name or not review.input_digest
                or len({key.strip().lower() for key in credentials}) != len(credentials)
                or any(key != key.strip() or key.lower().startswith(("mcp-", "proxy-", "x-forwarded-"))
                       or key.lower() in {"host", "content-type", "content-length", "connection", "cookie",
                                          "transfer-encoding", "accept", "upgrade", "te", "forwarded", "user-agent"}
                       or type(value) is not str or not value.strip() for key, value in credentials.items())):
            raise ReadError("INVALID_BINDING")
        super().__init__({"url": review.url, "headers": dict(credentials)}, timeout, pinned_ips=tuple(pinned_ips))
        self.deadline = time.monotonic() + min(120, timeout)
        self.stopped = threading.Event()
        self.review = review
        self.dispatch_guard = dispatch_guard
        self.modern = True
        self.negotiated = ""
        self.dispatched = False
        self.tool = None

    def _dispatch_timeout(self, method):
        # The event-loop recheck can precede a wait for an executor thread.
        # Check the synchronous lease and deployment once more immediately
        # before transport.open, including on a permitted credential retry.
        if method == "tools/call" and self.dispatch_guard is not None:
            try:
                allowed = self.dispatch_guard()
            except Exception:
                raise ReadError("SCOPE_DENIED") from None
            if allowed is not True:
                raise ReadError("SCOPE_DENIED")
        remaining = self.deadline - time.monotonic()
        require_enabled()
        if self.stopped.is_set() or remaining <= 0:
            raise ReadError("CANCELLED")
        if method == "tools/call":
            self.dispatched = True
        return remaining

    def _request(self, payload):
        if not self.modern:
            req = super()._request(payload)
            if payload["method"] == "tools/call" and schema.encoded(schema.decode(req.data)) != schema.encoded(payload):
                raise ReadError("INVALID_ARGUMENTS")
            return req
        method, params = payload["method"], payload["params"]
        params["_meta"] = {_PREFIX + "protocolVersion": VERSION, _PREFIX + "clientCapabilities": {},
                           _PREFIX + "clientInfo": {"name": "soduwork-hub", "version": "1"}}
        fields = {**self._request_headers(), "MCP-Protocol-Version": VERSION, "Mcp-Method": method}
        if method == "tools/call":
            fields.update(headers.call_headers(params["name"], self.tool["inputSchema"],
                                               params["arguments"], self.review.mirrors))
        if len({key.lower() for key in fields}) != len(fields):
            raise ReadError("HEADER_MISMATCH")
        encoded = schema.encoded(payload)
        req = urllib.request.Request(self.url, data=encoded, headers=fields, method="POST")
        # Compare the final urllib representation, including case-folded names.
        body = schema.decode(req.data)
        wire = {k.lower(): v for k, v in req.header_items()}
        # Python equality conflates booleans, integers and some floats.
        if (len(wire) != len(req.header_items()) or req.data != encoded or wire.get("mcp-method") != body["method"]
                or wire.get("mcp-protocol-version") != body["params"]["_meta"][_PREFIX + "protocolVersion"]):
            raise ReadError("HEADER_MISMATCH")
        if method == "tools/call":
            headers.verify_call_headers(wire, self.review.name, self.tool["inputSchema"],
                                        body["params"]["arguments"], self.review.mirrors)
        return req

    def _reply(self, response, request_id, deadline):
        result = mcp_http._read_reply(response, request_id, deadline, decode=schema.decode, max_bytes=_MAX_REPLY)
        if not self.modern and not self.initialized:
            # Check the legacy hello before acknowledging its session.
            _complete(result, False, "initialize")
            version = result.get("protocolVersion")
            if (type(version) is not str or version not in mcp_http._SUPPORTED_VERSIONS
                    or (self.review.retry_version and version != self.review.retry_version)):
                raise ReadError("VERSION_UNSUPPORTED")
            capabilities = result.get("capabilities")
            if type(capabilities) is not dict or type(capabilities.get("tools")) is not dict:
                raise ReadError("CAPABILITY_REQUIRED")
            # The base session resets on a failed initialized notification.
            self.negotiated = version
        return result

    def _bad_request(self, response, request_id, deadline):
        # A truncated/oversized error is inconclusive. Do not switch protocols.
        raw = b"".join(mcp_http._response_chunks(response, deadline, max_bytes=65_536))
        try:
            message = schema.decode(raw)
        except ValueError:
            if raw.lstrip().startswith((b"{", b"[")):
                raise ReadError("INVALID_REPLY") from None
            message = None
        if isinstance(message, dict):
            error = message.get("error")
            code = error.get("code") if type(error) is dict else None
            if type(code) is int and code in _ERRORS:
                if (message.get("jsonrpc") != "2.0" or "result" in message or "method" in message
                        or ("id" in message and (type(message["id"]) is not int or message["id"] != request_id))):
                    raise ReadError("INVALID_REPLY")
                # There is only one supported modern revision. Never retry the
                # rejected version or use the advertised list to downgrade.
                raise ReadError(_ERRORS[code])
        if self.modern and request_id == 1:
            raise _LegacyProbe()
        raise ReadError("BAD_REQUEST")

    def _rpc(self, method, params):
        try:
            return _complete(self._post(method, params), self.modern, method)
        except mcp_http.ProtocolError as exc:
            raise ReadError(_ERRORS.get(exc.code, "PROTOCOL_ERROR")) from None

    def _discover(self):
        if self.review.retry_version in mcp_http._SUPPORTED_VERSIONS:
            if self.review.modern_only:
                raise ReadError("VERSION_UNSUPPORTED")
            self.modern = False
            self.initialize()
            return
        try:
            result = self._rpc("server/discover", {})
        except _LegacyProbe:
            if self.review.modern_only or self.review.retry_version:
                raise ReadError("VERSION_UNSUPPORTED") from None
            self.modern = False
            self.initialize()
            return
        versions = result.get("supportedVersions")
        if (type(versions) is not list or not all(type(v) is str for v in versions) or VERSION not in versions):
            raise ReadError("VERSION_UNSUPPORTED")
        capabilities = result.get("capabilities")
        if type(capabilities) is not dict or type(capabilities.get("tools")) is not dict:
            raise ReadError("CAPABILITY_REQUIRED")
        self.negotiated = self.protocol_version = VERSION

    def _catalog(self):
        # Verify the reviewed set in one pass, across pages. Unrelated tools
        # never enter the approved set or affect its parameter projection.
        pending = {item.name: item for item in (self.review, *self.review.related)}
        if len(pending) != 1 + len(self.review.related):
            raise ReadError("INVALID_BINDING")
        selected = None
        names, cursors = set(), set()
        params = {}
        for _ in range(20):
            page = self._rpc("tools/list", params)
            if type(page.get("tools")) is not list:
                raise ReadError("INVALID_CATALOG")
            for tool in page["tools"]:
                name = tool.get("name") if type(tool) is dict else None
                if (type(name) is not str or not name.strip() or len(name) > 200 or name in names
                        or len(names) >= 500):
                    raise ReadError("INVALID_CATALOG")
                names.add(name)
                if name in pending:
                    _check_tool(tool, pending.pop(name), self.modern)
                    if name == self.review.name:
                        selected = tool
            if "nextCursor" not in page:
                if pending or selected is None:
                    raise ReadError("REVIEW_REQUIRED")
                return selected
            cursor = page["nextCursor"]
            if type(cursor) is not str or not cursor or len(cursor) > 2000 or cursor in cursors:
                raise ReadError("INVALID_CATALOG")
            cursors.add(cursor)
            params = {"cursor": cursor}
        raise ReadError("LIMIT_EXCEEDED")

    def prepare(self, arguments):
        with self._lock:
            if type(arguments) is not dict:
                raise ReadError("INVALID_ARGUMENTS")
            try:
                raw = schema.encoded(arguments)
                if len(raw) > 65_536:
                    raise ReadError("LIMIT_EXCEEDED")
                self.arguments = schema.decode(raw)
            except ReadError:
                raise
            except (ValueError, TypeError, OverflowError, RecursionError):
                raise ReadError("INVALID_ARGUMENTS") from None
            for value in self.spec["headers"].values():
                secret = value.removeprefix("Bearer ")
                if secret and schema.encoded(secret)[1:-1] in raw:
                    raise ReadError("PRIVATE_ARGUMENT")
            self._discover()
            self.tool = self._catalog()
            if not schema.matches(self.tool["inputSchema"], self.arguments, arguments=True):
                raise ReadError("INVALID_ARGUMENTS")

    def execute(self):
        with self._lock:
            if self.dispatched or self.tool is None:
                raise ReadError("SCOPE_DENIED")
            try:
                result = self._rpc("tools/call", {"name": self.review.name, "arguments": self.arguments})
            except ReadError as exc:
                if self.modern and self.dispatched and exc.code == "HEADER_MISMATCH":
                    # Directory-only refresh. Even a 401 here must not cause
                    # the owner's credential retry loop to replay tools/call.
                    self.tool = None
                    try:
                        self._catalog()
                    except mcp_http.AuthorizationRejected:
                        raise ReadError("HEADER_MISMATCH") from None
                raise
            return _output(result, self.tool, self.modern, self.review.allow_legacy_text)


async def probe(review, credentials, *, pinned_ips, timeout):
    """Check the root and all related schemas at login without a business call."""
    await _run(review, credentials, {}, pinned_ips, timeout, None, None)


async def read(review, credentials, arguments, *, pinned_ips, timeout, recheck, dispatch_guard=None):
    """Recheck live authority on the event loop after listing, before dispatch."""
    if not callable(recheck):
        raise ReadError("SCOPE_DENIED")
    return await _run(review, credentials, arguments, pinned_ips, timeout, recheck, dispatch_guard)


async def _run(review, credentials, arguments, pinned_ips, timeout, recheck, dispatch_guard):
    session = None
    try:
        session = _ReadSession(copy.deepcopy(review), credentials, pinned_ips, timeout, dispatch_guard)
        await asyncio.to_thread(session.prepare, copy.deepcopy(arguments))
        if recheck is None:
            session._dispatch_timeout(None)
            return
        try:
            await recheck()
        except Exception:
            raise ReadError("SCOPE_DENIED") from None
        result = await asyncio.to_thread(session.execute)
        session._dispatch_timeout(None)
        return result
    except mcp_http.AuthorizationRejected as exc:
        if session and session.negotiated:
            exc.negotiated = session.negotiated
        raise
    except (headers.HeaderError, ReadError) as exc:
        raise ReadError(exc.code, dispatched=bool(session and session.dispatched)) from None
    except (ValueError, TypeError, OverflowError, RecursionError, OSError, http.client.HTTPException) as exc:
        dispatched = bool(session and session.dispatched)
        code = "RESULT_UNKNOWN" if dispatched else "TRANSPORT_ERROR"
        if isinstance(exc, mcp_http.ResponseTooLarge):
            code = "LIMIT_EXCEEDED"
        raise ReadError(code, dispatched=dispatched) from None
    finally:
        if session:
            session.stopped.set()
            await asyncio.to_thread(session.close)
