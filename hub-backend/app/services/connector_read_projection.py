"""Lease-local execution and projection for reviewed managed reads.

The Hub owns all keys and validates each parent relation before dispatch.
Only projected rows, opaque references and scoped anchors can reach a device.
"""
from __future__ import annotations

import asyncio
import copy
import json
import re
import secrets
import time
from dataclasses import dataclass

from . import (
    connector_model_policy,
    connector_oauth,
    connector_reviews,
    conversation_reads,
    device_auth,
    managed_bindings,
    managed_execution,
    managed_grants,
    mcp_company_write,
    mcp_read_http,
    mcp_servers,
    plugin_mcp_limits,
)
from . import connector_read_graph as graph
from . import plugin_mcp_gateway as gateway
from .connector_read_anchor import anchor


@dataclass(frozen=True, slots=True, repr=False)
class Publication:
    """Bind an approval to the reviewed release, including its exact sealed target."""
    connector_id: str
    definition: str
    provider: str
    fingerprint: bytes
    revision: str

    async def check(self, session):
        current = await connector_reviews.publication(
            session, self.connector_id, self.definition, self.provider, self.fingerprint)
        if current is None or current != self.revision:
            raise ValueError("SCOPE_DENIED")


@dataclass(frozen=True, slots=True, repr=False)
class Approval:
    """Independent, immutable scope from the Hub reviewer, never from a manifest."""
    revision: str
    definition: str
    policy_revision: str
    subject_digest: str
    owner: str
    device: str
    conversation: str
    ticket_id: str
    instance: str
    instance_revision: str
    tool: str
    fields: frozenset[str]
    resources: frozenset[int]
    expires: int
    wire: str = "legacy"
    output_digest: str = ""
    mapped: bool = False
    allow_legacy_text: bool = True
    related: tuple[graph.Scope, ...] = ()
    publication: Publication | None = None


# Credentials are checked by managed_execution and the gateway policy. Also
# withhold suspect text from otherwise displayable, reviewed business fields.
_UNSAFE = re.compile(r"[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]|</?[a-z!]|//|"
                     r"\b(?:bearer|basic)\s+\S|(?:token|password|secret|cookie|api[-_ ]?key)\s*[:=]|"
                     r"ignore (?:all )?(?:previous|prior|system) instructions|忽略之前的指令", re.I)


def _project(output, scope, value, limit, args, prior):
    # Reject the entire page before truncation, caching or allocating references.
    if len(json.dumps(value, ensure_ascii=False, allow_nan=False).encode()) > limit:
        raise OverflowError()
    if type(value) is not dict:
        raise ValueError()
    value = value.get("structuredContent", value)
    if type(value) is not dict:
        raise ValueError()
    is_list = "items" in output
    rows = value[output["items"]] if is_list else [value]
    if type(rows) is not list:
        raise ValueError()
    if len(rows) > 100:
        raise OverflowError()
    filters = {}
    for check in output.get("checks", []):
        field, name = check["field"], check["input"]
        if check["scope"] == "root":
            key = value[field]
            if type(key) is not int or key != args[name] or (not is_list and key not in scope.resources):
                raise ValueError()
        elif name in args:
            filters[field] = set(args[name].split(","))
    kinds = {"integer": int, "string": str, "boolean": bool}
    projected = []
    seen = set()
    for row in rows:
        if type(row) is not dict:
            raise ValueError()
        for name, field in output["fields"].items():
            item = row[name]
            if type(item) is not kinds[field["type"]] or (type(item) is int and abs(item) > 2**53 - 1):
                raise ValueError()
        if any(row[name] not in allowed for name, allowed in filters.items()):
            raise ValueError()
        # Do not silently inherit a list's status if a later detail changed.
        if not is_list and any(row.get(name) != old for name, old in prior.items()):
            raise ValueError()
        key = None
        if is_list:
            key = row[output["key"]]
            if key in seen or key not in scope.resources:
                raise ValueError()
            seen.add(key)
        data = {name: row[name] for name in output["expose"] if name in scope.fields}
        if any(type(v) is str and (len(v) > 1024 or _UNSAFE.search(v)) for v in data.values()):
            raise ValueError()
        projected.append((data, key, {name: row[name] for name in filters}))
    return projected


class ManagedPage:
    """One signed turn with bounded, revocable pages and private relationships."""

    __slots__ = ("_sessions", "_ticket", "_current", "_review", "_used", "_pages", "_keys", "_sources",
                 "_tools", "_scopes", "_busy", "_published", "_operations")

    def __init__(self, sessions, ticket, declaration, current):
        self._sessions = sessions
        self._ticket = ticket
        self._current = current
        self._used = set()
        self._pages = {}
        self._keys = {}
        self._sources = {}
        self._busy = False
        self._published = 0
        self._operations = 0
        try:
            self._review = review = current()
            self._live()
            if ((review.mapped and (not review.publication or review.publication.definition != review.definition
                                    or review.publication.connector_id != declaration["id"]))
                    or review.wire not in ("legacy", "auto", "modern")
                    or (review.output_digest and (review.wire == "legacy"
                        or not re.fullmatch("[0-9a-f]{64}", review.output_digest)))
                    or (review.related and (not review.mapped or review.wire == "legacy" or review.allow_legacy_text))):
                raise ValueError()
            scopes = (graph.Scope(review.tool, review.fields, review.resources, review.output_digest), *review.related)
            self._tools = copy.deepcopy(graph.validate(declaration, review.definition, scopes))
            self._scopes = {item.tool: item for item in scopes}
        except mcp_read_http.ReadError:
            self.close()
            raise
        except Exception:
            self.close()
            raise ValueError("SCOPE_DENIED") from None

    def close(self):
        self._ticket = self._review = self._current = None
        self._pages.clear()
        self._keys.clear()
        self._sources.clear()
        self._used.clear()
        self._scopes = {}
        self._tools = {}

    def _live(self):
        # Mapped reads also call this from the transport thread. Its callback
        # checks only local policy, never the async session or UserInfo. A close
        # can run while policy I/O is in progress, so check identity again last.
        review, current = self._review, self._current
        if (not self._ticket or type(review) is not Approval or not current or current() != review or not review.revision
                or type(review.fields) is not frozenset or type(review.resources) is not frozenset
                or not review.ticket_id or not review.conversation or type(review.expires) is not int
                or time.time() >= review.expires):
            raise ValueError()

        if review.wire != "legacy":
            mcp_read_http.require_enabled()
        if self._review is not review or not self._ticket:
            raise ValueError()
        return True

    async def _plan(self, session, *, check_subject=False):
        self._live()
        review = self._review
        if review.mapped:
            await review.publication.check(session)
            client, claims = await device_auth.principal_from_read_ticket(session, self._ticket)
        else:
            client, claims = await device_auth.principal_from_mcp_ticket(session, self._ticket)
        choice = claims["connectorSelection"]
        name = choice["name"]
        audience = "connector-read" if review.mapped else "plugin-mcp"
        if (claims["typ"] != audience or claims["jti"] != review.ticket_id or client.id != review.device
                or client.user_ref != review.owner or claims["ref"] != review.conversation
                or claims["bids"] or claims["pvids"] or claims.get("appmcp") or claims["pmcp"] != [name]
                or choice != {"personal": True, "mode": "read", "name": name, "id": review.instance,
                              "revision": review.instance_revision}):
            raise ValueError()
        row, = [r for r in mcp_servers.personal_load(client) if r["id"] == review.instance]
        _, record, binding, app = await managed_grants.validate(session, client, row)
        if review.mapped:
            if (not binding.readMapping or review.wire not in ("auto", "modern")
                    or name != row["name"] or not row["enabled"]
                    or conversation_reads.revision(client, {**row, "_personal": True}) != review.instance_revision):
                raise ValueError()
            spec = managed_execution.reviewed_spec(binding, app, choice)
        else:
            _, spec = await gateway._server(session, client, claims, name)
        if (spec["managedInstance"] != review.instance or spec["managedRevision"] != review.instance_revision
                or spec["policyRevision"] != review.policy_revision or spec["type"] != "http"
                or spec["allowedTools"] != binding.names or spec["enabledTools"] != binding.names
                or self._tools.keys() != set(binding.names) or binding.names[0] != review.tool
                or not all(gateway._allowed(spec, tool) for tool in binding.names)):
            raise ValueError()
        if (not managed_bindings.managed(binding.provider) or binding.transport != "mcpHttp"
                or binding.flow != managed_bindings.USER or not binding.organizationHeader
                or not record.get("account") or record["bindingRevision"] != review.policy_revision
                or mcp_company_write.revision([binding.provider, record["account"]]) != review.subject_digest
                or any(not tool.readOnly or tool.fixed or not tool.schemaDigest for tool in binding.tools)
                or binding.tools[0].parameters
                or spec["managedTools"] != [managed_execution.definition(tool) for tool in binding.tools]):
            raise ValueError()
        if review.mapped and check_subject:
            # A cached page is never enough to establish that the signed-in
            # subject is still active. Do not rotate tokens on a cache hit.
            self._live()
            if (record.get("expiresAt", 0) <= time.time()
                    or await managed_grants.subject(binding, app, record) != record["account"]):
                raise ValueError()
        self._live()
        if time.time() >= claims["exp"]:
            raise ValueError()
        return client, claims, name, spec

    async def _catalog_check(self):
        # Never depend on the request or dispatch transaction's older snapshot.
        review = self._review
        if review and review.mapped:
            async with self._sessions() as session:
                await review.publication.check(session)
        self._live()

    def _dispatch_guard(self, loop):
        # Called in the transport worker after it leaves the executor queue.
        # Keep the database on its owning event loop. A busy or stopped loop
        # cannot grant permission to send the business request.
        if loop.is_closed():
            raise ValueError()
        check = asyncio.run_coroutine_threadsafe(self._catalog_check(), loop)
        try:
            check.result(timeout=3)
        finally:
            check.cancel()
        return self._live()

    async def _recheck(self):
        # Re-resolve the device, account, policy and selection outside the
        # dispatch transaction. Never authorize a cached page from an ORM snapshot.
        if self._review and self._review.mapped:
            # UserInfo is an external await. Read the latest local state again
            # afterward so a revocation during identity verification still wins.
            async with self._sessions() as session:
                await self._plan(session, check_subject=True)
        async with self._sessions() as session:
            await self._plan(session)
        await self._catalog_check()

    def _admit(self):
        review = self._review
        if not review:
            raise ValueError("REF_EXPIRED")
        if self._busy:
            raise ValueError("LIMIT_EXCEEDED" if review.related else "SCOPE_DENIED")
        self._operations += 1
        if review.related and self._operations > graph.MAX_OPERATIONS:
            self.close()
            raise ValueError("LIMIT_EXCEEDED")

    def _resolve(self, tool, reference, args):
        self._admit()
        review = self._review
        if tool not in self._scopes:
            raise ValueError("SCOPE_DENIED")
        prior, values = {}, {}
        if tool == review.tool:
            if reference is not None or args is not None:
                raise ValueError("REF_CONFLICT")
        else:
            if reference is None:
                raise ValueError("REF_REQUIRED")
            if reference not in self._keys:
                raise ValueError("REF_EXPIRED")
            source, prior = self._sources[reference]
            key = self._keys[reference]
            target = self._tools[tool]
            values = graph.arguments(self._tools[source], target, key, args)
            if "items" not in target["output"] and key not in self._scopes[tool].resources:
                raise ValueError("SCOPE_DENIED")
        # Reordering an equivalent selection cannot circumvent duplicate detection.
        signature = (tool, tuple(sorted((k, tuple(sorted(v.split(","))) if type(v) is str else v)
                                        for k, v in values.items())))
        if signature in self._used or len(self._used) >= graph.MAX_CALLS:
            raise ValueError("LIMIT_EXCEEDED" if review.related else "SCOPE_DENIED")
        self._used.add(signature)
        return self._scopes[tool], values, prior

    def _charge(self, page, limit):
        size = len(json.dumps(page, ensure_ascii=False).encode())
        if size > limit or (self._review.related and self._published + size > graph.MAX_PUBLISHED_BYTES):
            raise OverflowError()
        self._published += size

    def _publish(self, tool, rows, limit):
        self._live()
        page = {"resultRef": secrets.token_urlsafe(24), "rows": []}
        keys, sources = {}, {}
        for data, key, filters in rows:
            item = {"data": data}
            if key is not None:
                reference = secrets.token_urlsafe(24)
                keys[reference] = key
                sources[reference] = (tool, filters)
                item["ref"] = reference
                if self._review.related:
                    item["anchor"] = anchor(self._review, tool, key)
            page["rows"].append(item)
        self._charge(page, limit)
        self._live()
        self._pages[page["resultRef"]] = page
        self._keys.update(keys)
        self._sources.update(sources)
        return copy.deepcopy(page)

    async def call(self, tool=None, reference=None, arguments=None):
        if tool is None and self._review:
            tool = self._review.tool
        scope, values, prior = self._resolve(tool, reference, arguments)
        self._busy = True
        published = False
        failure = "SCOPE_DENIED"
        try:
            async with self._sessions() as session:
                client, claims, name, spec = await self._plan(session)
                async with plugin_mcp_limits.governed(claims, name, "call") as limits:
                    self._live()
                    if time.time() >= claims["exp"]:
                        raise plugin_mcp_limits.LocalRejection()
                    failure = "RESULT_MISMATCH"
                    loop = asyncio.get_running_loop()
                    value = await gateway._checked(spec, managed_execution.call(
                        session, client, spec, tool, values, min(60, limits["timeoutSeconds"]),
                        wire=self._review.wire, output_digest=scope.output_digest,
                        allow_legacy_text=self._review.allow_legacy_text, recheck=self._recheck,
                        dispatch_guard=(lambda: self._dispatch_guard(loop)) if self._review.mapped else None))
                failure = "SCOPE_DENIED"
                self._live()
                failure = "RESULT_MISMATCH"
                checked = connector_model_policy.check_output(spec, value)
                rows = _project(self._tools[tool]["output"], scope, checked, limits["maxResultChars"], values, prior)
            failure = "SCOPE_DENIED"
            await self._recheck()
            page = self._publish(tool, rows, limits["maxResultChars"])
            published = True
            return page
        except TimeoutError:
            raise ValueError("OUTCOME_UNKNOWN") from None
        except OverflowError:
            raise ValueError("LIMIT_EXCEEDED") from None
        except (managed_grants.ReauthorizationRequired, connector_oauth.AccountChanged):
            raise ValueError("AUTH_REQUIRED") from None
        except mcp_read_http.ReadError:
            raise
        except Exception:
            raise ValueError(failure) from None
        finally:
            self._busy = False
            if not published:
                self.close()

    async def result(self, reference):
        if type(reference) is not str or reference not in self._pages:
            raise ValueError("REF_EXPIRED")
        self._admit()
        self._busy = True
        try:
            await self._recheck()
            page = self._pages[reference]
            if self._review.related:
                self._charge(page, graph.MAX_PUBLISHED_BYTES)
            return copy.deepcopy(page)
        except asyncio.CancelledError:
            self.close()
            raise
        except OverflowError:
            self.close()
            raise ValueError("LIMIT_EXCEEDED") from None
        except Exception:
            self.close()
            raise ValueError("SCOPE_DENIED") from None
        finally:
            self._busy = False
