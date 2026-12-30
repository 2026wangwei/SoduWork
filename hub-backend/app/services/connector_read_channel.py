"""Process-local leases for the device-authenticated, chat-only connector API."""
from __future__ import annotations

import asyncio
import hashlib
import re
import secrets
import time
from dataclasses import dataclass

from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import async_sessionmaker

from ..auth import sign_claims
from . import connector_read_graph as graph
from . import (
    connector_read_policy,
    connector_reviews,
    conversation_reads,
    managed_bindings,
    managed_grants,
    mcp_company_write,
    mcp_read_http,
    mcp_servers,
    plugin_mcp_limits,
)
from .connector_read_projection import _UNSAFE, Approval, ManagedPage, Publication
from .connector_review_report import valid_connector_id

_BASE = {"definition", "installationId"}
_TURN = {"sessionId", "turnId"}
_FIELDS = {"catalog": set(), "declaration": {"definition", "revision"}, "resolve": _BASE,
           "open": _BASE | _TURN | {"instanceId", "revision", "policyRevision", "reviewRevision", "fields"},
           "call": _TURN | {"ticket", "tool"}, "result": _TURN | {"ticket", "resultRef"},
           "close": _TURN | {"ticket"}}
_CODES = {"STALE_BINDING", "AUTH_POLICY_REQUIRED", "AUTH_REQUIRED", "LIMIT_EXCEEDED",
          "REF_EXPIRED", "RESULT_MISMATCH", "SCOPE_DENIED", "UNSUPPORTED", "OUTCOME_UNKNOWN",
          "SCHEMA_CHANGED", "INVALID_ARGUMENT", "REF_REQUIRED", "REF_CONFLICT"}


def _fields(value):
    return (type(value) is list and 1 <= len(value) <= 64
            and all(type(v) is str for v in value) and len(value) == len(set(value)))


def _valid(action, body):
    if type(body) is not dict or action not in _FIELDS:
        return False
    allowed = _FIELDS[action]
    extra = {"open": {"related"}, "call": {"ref", "args"}}.get(action, set())
    if body.keys() != allowed and body.keys() != allowed | extra:
        return False
    for key, value in body.items():
        if key == "fields":
            if not _fields(value):
                return False
        elif key == "related":
            if type(value) is not dict or not 1 <= len(value) < graph.MAX_CALLS or not all(map(_fields, value.values())):
                return False
        elif key == "args":
            if type(value) is not dict or len(value) > 16:
                return False
        elif (type(value) is not str or not 1 <= len(value) <= 128 or not value.isprintable()
              or value != value.strip()):
            return False
        elif key in ("definition", "revision", "policyRevision", "reviewRevision"):
            if not re.fullmatch("[a-f0-9]{64}", value):
                return False
        elif key == "installationId" and not re.fullmatch("[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}", value):
            return False
        elif key in _TURN and len(value) > 120:
            return False
    return True


def _principal(client):
    return client.id, client.user_ref, int(client.auth_version or 1)


def _published(data, user, definition=None):
    for binding in data.bindings:
        if not binding.readMapping or not managed_bindings.permits(binding, user):
            continue
        try:
            mapping = connector_read_policy.unseal(data, binding)
            if ((definition is not None and mapping.definition != definition)
                    or not valid_connector_id(mapping.declaration.get("id"))
                    or not any(s.owner == user.id for s in mapping.subjects)):
                continue
            managed_bindings.application(data, binding)
        except ValueError:
            continue
        yield binding, mapping


async def _catalog(session, client, body):
    user = await managed_bindings.member(session, client)
    data = managed_bindings.deployment()
    candidates = {}
    for binding, mapping in _published(data, user, body.get("definition")):
        target = (mapping.declaration["id"], mapping.definition, binding.provider,
                  hashlib.sha256(binding.readMapping.encode()).hexdigest())
        candidates[target] = mapping
    revisions = await connector_reviews.published_revisions(session, {target[0] for target in candidates})
    items = []
    for target, mapping in candidates.items():
        revision = revisions.get(target)
        if not revision or mapping.expiresAt <= time.time() * 1000:
            continue
        if body:
            if revision == body["revision"]:
                return {"ok": True, "declaration": mapping.declaration}
            continue
        items.append({"id": target[0], "version": mapping.declaration["version"],
                      "definition": mapping.definition, "revision": revision})
    if body:
        raise ValueError("STALE_BINDING")
    return {"ok": True, "items": sorted(items, key=lambda row: row["id"])}


@dataclass(slots=True, repr=False)
class Candidate:
    item: dict
    name: str
    mapping: connector_read_policy.Mapping
    subject: str
    scopes: tuple[graph.Scope, ...]
    publication: Publication


async def _resolve(session, client, body):
    user = await managed_bindings.member(session, client)
    try:
        data = managed_bindings.deployment()
    except ValueError:
        raise ValueError("AUTH_POLICY_REQUIRED") from None
    rows = [r for r in mcp_servers.personal_load(client) if r.get("enabled") and r.get("approved")]
    candidates, providers, publications = [], [], []
    for binding, mapping in _published(data, user, body["definition"]):
        target = (mapping.declaration["id"], mapping.definition, binding.provider,
                  hashlib.sha256(binding.readMapping.encode()).digest())
        release = await connector_reviews.publication(session, *target)
        if release is None:
            continue
        publication = Publication(*target, release)
        publications.append(publication)
        labels = {"label": binding.label, "environment": binding.environment, "slot": mapping.slot}
        providers.append({"provider": binding.provider, **labels})
        for row in rows:
            if (row.get("templateKey") != binding.provider
                    or ("instanceId" in body and body["instanceId"] != row["id"])):
                continue
            try:
                _, record, live, app = await managed_grants.validate(session, client, row)
            except ValueError:
                continue
            if live.readMapping != binding.readMapping:
                continue
            subject = next((s for s in mapping.subjects if s.owner == user.id and s.account == record["account"]), None)
            if not subject:
                continue
            revision = conversation_reads.revision(client, {**row, "_personal": True})
            subject_digest = mcp_company_write.revision([binding.provider, subject.account])
            consent = ["read-review-v1", _principal(client), body["installationId"],
                       revision, app["revision"], subject_digest]
            # Preserve consent for a legacy target only while the Hub still accepts it.
            if release:
                consent.append(release)
            review = mcp_company_write.revision(consent)
            item = {**labels, "instanceId": row["id"], "revision": revision, "policyRevision": app["revision"],
                    "reviewRevision": review, "tool": binding.names[0], "fields": mapping.fields,
                    "expiresAt": mapping.expiresAt}
            if mapping.related:
                item["related"] = {name: entry.fields for name, entry in mapping.related.items()}
            if (re.fullmatch(r"[\w ().-]{1,64}", row["name"]) and not _UNSAFE.search(row["name"])
                    and not re.search(r"[A-Za-z0-9_-]{24,}", row["name"])):
                item["connectionName"] = row["name"]
            candidates.append(Candidate(item, row["name"], mapping, subject_digest,
                                        mapping.scopes(item["tool"], subject), publication))
    if not providers:
        raise ValueError("AUTH_POLICY_REQUIRED")
    # Identity discovery can await network I/O. Do not return login hints or
    # issue a lease from a snapshot taken before the administrator withdrew it.
    sessions = async_sessionmaker(session.bind, expire_on_commit=False)
    async with sessions() as fresh:
        for published in publications:
            await published.check(fresh)
    return candidates, providers


def _current(provider, fingerprint, approval):
    # The sealed operator file is checked separately from the live Hub catalog.
    if not connector_read_policy.enabled():
        return None
    data = managed_bindings.deployment()
    binding = next((b for b in data.bindings if b.provider == provider), None)
    if not binding or hashlib.sha256(binding.readMapping.encode()).digest() != fingerprint:
        return None
    connector_read_policy.unseal(data, binding)
    return approval


@dataclass(slots=True, repr=False)
class Lease:
    scope: tuple
    expires: int
    page: ManagedPage | None

    def close(self):
        if self.page:
            self.page.close()
            self.page = None


class Channel:
    """One ASGI worker owns each page. Lost state fails closed, never replays."""

    def __init__(self):
        self._leases = {}

    def _expire(self, ticket):
        lease = self._leases.pop(ticket, None)
        if lease:
            lease.close()

    def _issue(self, client, session, body, candidate):
        item, mapping = candidate.item, candidate.mapping
        if (any(item[k] != body[k] for k in ("revision", "policyRevision", "reviewRevision"))
                or not set(body["fields"]) <= set(item["fields"])
                or body.get("related") != item.get("related")):
            raise ValueError("STALE_BINDING")
        scope = (*_principal(client), body["sessionId"], body["turnId"])
        if any(lease.scope == scope for lease in self._leases.values()):
            raise ValueError("SCOPE_DENIED")
        if (len(self._leases) >= 512
                or sum(lease.scope[0] == client.id for lease in self._leases.values()) >= 32):
            raise ValueError("LIMIT_EXCEEDED")
        now = int(time.time())
        expires = min(now + 120, mapping.expiresAt // 1000)
        if expires <= now:
            raise ValueError("STALE_BINDING")
        selection = {"id": item["instanceId"], "name": candidate.name, "personal": True,
                     "mode": "read", "revision": item["revision"]}
        claims = {**plugin_mcp_limits.ticket_claims(), "cid": client.id, "uid": client.user_ref,
                  "ver": scope[2], "ref": body["sessionId"], "bids": [], "pvids": [], "pmcp": [candidate.name],
                  "connectorSelection": selection, "mcl": graph.MAX_CALLS if mapping.related else 1, "mcc": 1, "mto": 15}
        private = sign_claims(claims, token_id=claims["jti"], token_type="connector-read",
                              issued_at=now, ttl_seconds=expires - now)
        approval = Approval(item["reviewRevision"], mapping.definition, item["policyRevision"], candidate.subject,
                            client.user_ref, client.id, body["sessionId"], claims["jti"], item["instanceId"],
                            item["revision"], item["tool"], frozenset(body["fields"]), candidate.scopes[0].resources,
                            expires, wire=mapping.wire, output_digest=mapping.outputDigest, mapped=True,
                            allow_legacy_text=mapping.allowLegacyText, related=candidate.scopes[1:],
                            publication=candidate.publication)
        provider, fingerprint = mapping.provider, candidate.publication.fingerprint
        page = ManagedPage(async_sessionmaker(session.bind, expire_on_commit=False), private, mapping.declaration,
                           lambda: _current(provider, fingerprint, approval))
        ticket = secrets.token_urlsafe(32)
        self._leases[ticket] = Lease(scope, expires, page)
        # Retain a closed turn's tombstone only until its original deadline.
        asyncio.get_running_loop().call_later(expires - time.time(), self._expire, ticket)
        return {"ok": True, "ticket": ticket, "expiresAt": expires * 1000}

    async def dispatch(self, session, client, action, body):
        try:
            return await self._dispatch(session, client, action, body)
        except mcp_read_http.ReadError as exc:
            code = {"RESULT_UNKNOWN": "OUTCOME_UNKNOWN", "REVIEW_REQUIRED": "SCHEMA_CHANGED",
                    "VERSION_UNSUPPORTED": "UNSUPPORTED", "CAPABILITY_REQUIRED": "UNSUPPORTED",
                    "INVALID_RESULT": "RESULT_MISMATCH", "UNSUPPORTED_SCHEMA": "UNSUPPORTED"}.get(exc.code, exc.code)
            return {"ok": False, "code": code if code in _CODES else "SCOPE_DENIED"}
        except SQLAlchemyError:
            # An unavailable catalogue is never evidence of an unmanaged deployment.
            return {"ok": False, "code": "SCOPE_DENIED"}
        except (ValueError, OSError, TypeError, KeyError, RecursionError) as exc:
            code = str(exc)
            return {"ok": False, "code": code if code in _CODES else "SCOPE_DENIED"}

    async def _dispatch(self, session, client, action, body):
        if not connector_read_policy.enabled():
            for lease in self._leases.values():
                lease.close()
            raise ValueError("UNSUPPORTED")
        if not _valid(action, body):
            raise ValueError("INVALID_ARGUMENT")
        if action in ("catalog", "declaration"):
            result = await _catalog(session, client, body)
            if not connector_read_policy.enabled():
                raise ValueError("UNSUPPORTED")
            return result
        if action in ("resolve", "open"):
            candidates, providers = await _resolve(session, client, body)
            if not connector_read_policy.enabled():
                raise ValueError("UNSUPPORTED")
            if action == "resolve":
                if not candidates:
                    return {"ok": False, "code": "AUTH_REQUIRED", "providers": providers}
                return {"ok": True, "items": [c.item for c in candidates]}
            if len(candidates) != 1:
                raise ValueError("STALE_BINDING")
            return self._issue(client, session, body, candidates[0])
        lease = self._leases.get(body["ticket"])
        if not lease or not lease.page or lease.expires <= time.time():
            raise ValueError("REF_EXPIRED")
        if lease.scope != (*_principal(client), body["sessionId"], body["turnId"]):
            raise ValueError("SCOPE_DENIED")
        if action == "close":
            lease.close()
            return {"ok": True}
        if action == "call":
            value = await lease.page.call(body["tool"], body.get("ref"), body.get("args"))
        else:
            value = await lease.page.result(body["resultRef"])
        if not lease.page or lease.expires <= time.time() or not connector_read_policy.enabled():
            lease.close()
            raise ValueError("SCOPE_DENIED")
        return {"ok": True, "value": value}
