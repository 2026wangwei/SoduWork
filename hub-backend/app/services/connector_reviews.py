"""Review and publish managed reads or synthetic browser metadata."""
from __future__ import annotations

import hashlib
import os
import re
from datetime import datetime, timezone
from uuid import uuid4

from sqlalchemy import case, func, literal, or_, select, true
from sqlalchemy.orm import defer

from ..models import ConnectorReview as Review
from ..timestamps import iso_utc
from . import audit, browser_review, connector_read_policy, managed_bindings
from . import connector_review_report as checks

_MCP = "mcp.http/1"


async def publication(session, connector_id, definition, provider, fingerprint):
    """Return a release-specific consent key, None for denial, or '' for legacy deployments."""
    # The current release wins over revoked candidates. Never fall back after
    # the release was taken offline, superseded or revoked.
    rank = case((Review.lane == "release", 0), (Review.status == "revoked", 1),
                (Review.legacy_targets.is_not(None), 2), else_=3)
    query = (select(Review.id, Review.revision, Review.definition, Review.provider, Review.driver,
                    Review.target_id, Review.status, Review.lane, Review.legacy_targets)
             .where(Review.connector_id == connector_id).order_by(rank).limit(1))
    row = (await session.execute(query)).first()
    legacy = os.getenv("SODUWORK_CONNECTOR_CATALOG_REQUIRED") != "1"
    if row is None:
        return "" if legacy else None
    # Browser catalog entries are never authorization for an MCP lease,
    # including when the legacy fallback is enabled.
    if row.driver != _MCP:
        return None
    if row.lane == "release":
        if (row.status == "published" and row.definition == definition
                and row.provider == provider and row.target_id == fingerprint.hex()):
            return f"{row.id}:{row.revision}"
    elif legacy and row.status != "revoked" and fingerprint.hex() in (row.legacy_targets or []):
        return ""
    return None


async def published_revisions(session, connector_ids):
    """Load explicit releases in one query. Legacy execution never implies publication."""
    if not connector_ids:
        return {}
    query = (select(Review.connector_id, Review.definition, Review.provider, Review.target_id,
                    Review.id, Review.revision)
             .where(Review.connector_id.in_(connector_ids), Review.driver == _MCP,
                    Review.lane == "release", Review.status == "published"))
    return {(row.connector_id, row.definition, row.provider, row.target_id):
            hashlib.sha256(f"{row.id}:{row.revision}".encode()).hexdigest()
            for row in await session.execute(query)}


class Conflict(ValueError):
    """A reviewed snapshot or the permitted transition has changed."""


class Forbidden(ValueError):
    """The actor cannot perform this decision."""


def _mappings(data):
    for binding in data.bindings:
        if binding.readMapping:
            try:
                yield binding, connector_read_policy.unseal(data, binding)
            except ValueError:
                continue


def _target_options(review):
    """Only operator-sealed MCP policies or operator-attested replays are candidates."""
    if review.driver == browser_review.DRIVER:
        items = browser_review.targets(review)
        return items, None if items else "REPLAY_UNAVAILABLE"
    if review.driver != _MCP or not connector_read_policy.enabled():
        return [], "READS_DISABLED"
    try:
        data = managed_bindings.deployment()
    except ValueError:
        return [], "DEPLOYMENT_UNAVAILABLE"
    items = []
    issue = "NO_MATCHING_MAPPING"
    for binding, mapping in _mappings(data):
        if mapping.definition != review.definition or mapping.declaration != review.declaration:
            continue
        try:
            managed_bindings.application(data, binding)
        except ValueError:
            issue = "APPLICATION_UNAVAILABLE"
            continue
        target = hashlib.sha256(binding.readMapping.encode()).hexdigest()
        fields = {binding.names[0]: mapping.fields}
        fields.update({name: info.fields for name, info in mapping.related.items()})
        items.append({"targetId": target, "provider": binding.provider, "label": binding.label,
                      "environment": binding.environment, "slot": mapping.slot, "fields": fields,
                      "subjectCount": len(mapping.subjects), "expiresAt": mapping.expiresAt,
                      "active": review.status == "published" and review.target_id == target})
    return items, None if items else issue


def targets(review):
    return _target_options(review)[0]


def _legacy_targets(connector_id):
    """A first submission cannot interrupt a legacy deployment or admit a new one."""
    if os.getenv("SODUWORK_CONNECTOR_CATALOG_REQUIRED") == "1":
        return []
    try:
        data = managed_bindings.deployment()
    except ValueError:
        raise Conflict("现有受管策略无法读取，请检查部署配置") from None
    return [hashlib.sha256(b.readMapping.encode()).hexdigest()
            for b, m in _mappings(data) if m.declaration.get("id") == connector_id]


def _author_report(declaration, previous):
    return {**checks.report(declaration), "comparisonHidden": bool(previous)}


def _visible(user):
    query = select(Review)
    return query if user.is_super else query.where(Review.submitted_by == user.id)


def summary(row, user, *, include_note=True):
    mine = row.submitted_by == user.id
    return {"id": row.id, "connectorId": row.connector_id, "version": row.version,
            "driver": row.driver, "site": row.site,
            "definition": row.definition, "status": row.status, "submittedBy": row.submitter_name,
            "submittedAt": iso_utc(row.submitted_at), "updatedAt": iso_utc(row.updated_at),
            "revision": row.revision, "provider": row.provider if user.is_super else "",
            "note": row.events[-1]["note"] if include_note and row.events else "",
            "canReview": user.is_super and not mine and row.status == "pending",
            "canWithdraw": mine and row.status == "pending", "canManage": user.is_super}


async def listing(session, user):
    rows = await session.scalars(_visible(user).options(defer(Review.declaration), defer(Review.report))
                                 .order_by(Review.submitted_at.desc(), Review.id.desc()))
    return {"items": [summary(row, user) for row in rows]}


async def search(session, user, body):
    """Bound the catalog query and restrict both matches and counts to the same viewer."""
    if set(body) - {"status", "source", "q", "labels", "page", "limit", "anchor"}:
        raise ValueError()
    page, limit = body.get("page", 1), body.get("limit", 30)
    source, status = body.get("source", ""), body.get("status", "all")
    text, labels, anchor = body.get("q", ""), body.get("labels", []), body.get("anchor", "")
    drivers = (_MCP, browser_review.DRIVER)
    statuses = ("all", "pending", "approved", "published", "offline", "rejected", "withdrawn", "revoked", "superseded")
    if (type(page) is not int or not 1 <= page <= 2**31 - 1 or type(limit) is not int or not 1 <= limit <= 100
            or source not in ("", *drivers) or status not in statuses
            or not isinstance(text, str) or len(text) > 128 or not isinstance(anchor, str) or len(anchor) > 36
            or not isinstance(labels, list) or len(labels) > 2 or any(d not in drivers for d in labels)
            or any(ord(c) < 32 for c in text + anchor)):
        raise ValueError()

    # Hold the newest visible submission across page changes. Fresh submissions
    # show up on refresh instead of shifting every subsequent page by one row.
    order = (Review.submitted_at.desc(), Review.id.desc())
    query = _visible(user)
    newest = query.with_only_columns(Review.id, Review.submitted_at)
    boundary = (await session.execute(newest.where(Review.id == anchor) if anchor else
                                      newest.order_by(*order).limit(1))).one_or_none()
    if not boundary:
        if anchor:
            raise ValueError()
        return {"items": [], "counts": {"all": 0}, "total": 0, "page": 1, "anchor": ""}
    query = query.where(or_(Review.submitted_at < boundary.submitted_at,
                            (Review.submitted_at == boundary.submitted_at) & (Review.id <= boundary.id)))
    if source:
        query = query.where(Review.driver == source)
    term = text.strip()
    if term:
        # Match only fields the caller can see. Labels are localized by the UI.
        fields = [Review.connector_id, Review.version, Review.site]
        if user.is_super:
            fields.append(Review.provider)
        matches = [f.icontains(term, autoescape=True) for f in fields]
        if session.get_bind().dialect.name == "sqlite":
            # SQLite LIKE folds ASCII only. SQLAlchemy's SQLite REGEXP uses
            # Python's Unicode matching. Keep the user's input literal.
            matches.append(Review.submitter_name.regexp_match("(?i)" + re.escape(term)))
        else:
            # PostgreSQL clusters using the C locale fold ASCII only. Map
            # one-to-one non-ASCII case pairs in the term without assuming ICU.
            letters = "".join(dict.fromkeys(
                c for c in term if not c.isascii() and c.isalpha() and len(c.lower()) == len(c.upper()) == 1
            ))
            name = Review.submitter_name
            if letters:
                name = func.translate(name, letters.upper(), letters.lower())
            matches.append(name.icontains(term.lower(), autoescape=True))
        if labels:
            matches.append(Review.driver.in_(labels))
        query = query.where(or_(*matches))
    # Count and page in one statement so a concurrent decision cannot empty
    # the last page between reads. The aggregate also survives an empty page.
    totals = query.with_only_columns(
        func.count().label("all"),
        *(func.count().filter(Review.status == state).label(state) for state in statuses[1:]),
    ).cte("totals")
    if status != "all":
        query = query.where(Review.status == status)
    offset = 0
    if page > 1:
        # The requested offset can exceed a 32-bit bind even for valid pages.
        requested = literal((page - 1) * limit)
        size = totals.c[status]
        offset = select(case((size > requested, requested), (size > 0, (size - 1) // limit * limit),
                             else_=0)).scalar_subquery()
    keys = query.with_only_columns(Review.id).order_by(*order).offset(offset).limit(limit).cte("page_keys")
    # Keep declaration, diagnostic, deployment and audit data on the detail path.
    statement = (select(totals, Review).select_from(totals).outerjoin(keys, true())
                 .outerjoin(Review, Review.id == keys.c.id).order_by(*order)
                 .options(defer(Review.events), defer(Review.declaration), defer(Review.report),
                          defer(Review.browser_policy), defer(Review.legacy_targets)))
    rows = (await session.execute(statement)).mappings().all()
    counts = {state: rows[0][state] for state in statuses if state == "all" or rows[0][state]}
    total = counts.get(status, 0)
    page = min(page, max(1, (total + limit - 1) // limit))
    items = [summary(row[Review], user, include_note=False) for row in rows if row[Review] is not None]
    return {"items": items, "counts": counts, "total": total, "page": page, "anchor": boundary.id}


async def detail(session, user, key):
    row = await session.scalar(_visible(user).where(Review.id == key))
    if row is None:
        return None
    options, issue = _target_options(row) if user.is_super else ([], None)
    return {**summary(row, user), "declaration": row.declaration,
            "report": row.report if user.is_super else _author_report(row.declaration, row.report.get("previousVersion")),
            "events": row.events if user.is_super else [dict(e, provider="") for e in row.events],
            "targets": options, **({"targetIssue": issue} if issue else {})}


def _event(session, row, user, action, note):
    now = datetime.now(timezone.utc)
    row.updated_at = now
    row.events = [*(row.events or []), {"action": action, "at": iso_utc(now), "note": note,
                  "actor": user.display_name or user.username, "provider": row.provider or ""}]
    audit.add(session, user, "connector.review." + action, "connector_review", row.id, row.connector_id,
              {"definition": row.definition, "version": row.version, "status": row.status,
               "driver": row.driver, "targetId": row.target_id or ""})


async def _previous(session, connector_id):
    # Versions are monotonically increasing. Worker clocks need not be synchronized.
    versions = (await session.execute(select(Review.id, Review.version).where(
        Review.connector_id == connector_id, Review.provider != ""))).all()
    if versions:
        newest = max(versions, key=lambda r: checks.version_key(r.version))
        return await session.get(Review, newest.id)


async def _check_baseline(session, row):
    previous = await _previous(session, row.connector_id)
    if (row.report["previousDefinition"] != (previous.definition if previous else None)
            or previous and checks.version_key(row.version) <= checks.version_key(previous.version)):
        raise Conflict("上架版本已变化，请重新预检送审")
    if await session.scalar(select(Review.id).where(
            Review.connector_id == row.connector_id, Review.status == "revoked",
            Review.version == row.version).limit(1)):
        raise Conflict("此版本已撤销，请使用新的版本号")


async def prepare(session, user, declaration, *, submit):
    result = checks.report(declaration)
    connector_id = result["connectorId"]
    candidate = await session.scalar(select(Review.id).where(
        Review.connector_id == connector_id, Review.lane == "candidate"))
    if candidate:
        raise Conflict("已有待审核或待上架版本，请先处理该版本")
    driver = declaration["driver"]
    site = declaration.get("site", "")
    # A rejected or withdrawn submission still names the same source. Use
    # all history for identity, and only past releases for version ordering.
    history = (await session.execute(select(Review.driver, Review.site).where(
        Review.connector_id == connector_id).distinct())).all()
    existing = bool(history)
    if any(row.driver != driver for row in history):
        raise Conflict("请为不同驱动使用独立的连接器标识")
    if any(row.site != site for row in history):
        raise Conflict("请为其他站点使用独立的连接器标识")
    previous = await _previous(session, connector_id)
    if previous:
        if declaration["authNeeds"] != previous.declaration["authNeeds"]:
            raise Conflict("请保留已上架版本的凭据要求及顺序，以便桌面端升级")
        if checks.version_key(result["version"]) <= checks.version_key(previous.version):
            raise Conflict("请使用高于最近一次上架版本的新版本号")
        if submit or user.is_super:
            result = checks.report(declaration, previous.declaration)
    legacy = _legacy_targets(connector_id) if not existing and (submit or driver == browser_review.DRIVER) else None
    if driver == browser_review.DRIVER and legacy:
        raise Conflict("请为网页适配使用独立的连接器标识")
    if not submit:
        if await session.scalar(select(Review.id).where(
                Review.connector_id == connector_id, Review.status == "revoked", Review.version == result["version"]).limit(1)):
            raise Conflict("此版本已撤销，请使用新的版本号")
        if not user.is_super:
            result["comparisonHidden"] = bool(previous)
        return {"declaration": declaration, "report": result, "firstSubmission": not existing}
    row = Review(id=str(uuid4()), connector_id=connector_id, version=result["version"],
                 driver=driver, site=site,
                 definition=result["definition"], declaration=declaration, report=result,
                 submitted_by=user.id, submitter_name=user.display_name or user.username,
                 lane="candidate", status="pending",
                 legacy_targets=legacy if driver == _MCP else None)
    session.add(row)
    _event(session, row, user, "submit", "")
    # The unique candidate slot is held until commit. A faster writer may
    # have already published and vacated it during preflight.
    await session.flush()
    await _check_baseline(session, row)
    if not existing and await session.scalar(select(Review.id).where(
            Review.connector_id == connector_id, Review.id != row.id).limit(1)):
        raise Conflict("已有并发送审，请重新预检")
    return summary(row, user)


_TRANSITIONS = {"approve": ({"pending"}, "approved"), "reject": ({"pending"}, "rejected"),
                "withdraw": ({"pending"}, "withdrawn"), "publish": ({"approved", "offline"}, "published"),
                "offline": ({"published"}, "offline"),
                "revoke": ({"approved", "published", "offline"}, "revoked")}


async def decide(session, user, key, body):
    action = body.get("action")
    if (not isinstance(action, str) or action not in _TRANSITIONS
            or set(body) - {"action", "revision", "note"} != ({"targetId"} if action == "publish" else set())
            or type(body.get("revision")) is not int):
        raise ValueError()
    note = checks.validate_note(body.get("note", ""))
    if not note and action in ("reject", "offline", "revoke"):
        raise ValueError()
    row = await session.scalar(_visible(user).where(Review.id == key).with_for_update())
    if row is None:
        return None
    if action == "withdraw":
        if user.id != row.submitted_by:
            raise Forbidden("仅提交人可以撤回送审")
    elif not user.is_super or (action in {"approve", "reject"} and row.submitted_by == user.id):
        raise Forbidden("需要由另一位超级管理员审核，发布和撤销仅限超级管理员")
    allowed, status = _TRANSITIONS[action]
    if row.revision != body["revision"] or row.status not in allowed:
        raise Conflict("审核状态已变更，请刷新后重试")
    if action in ("approve", "publish"):
        if row.lane == "candidate":
            await _check_baseline(session, row)
        current = checks.report(row.declaration)
        if (current["definition"] != row.definition or row.driver != row.declaration["driver"]
                or row.site != row.declaration.get("site", "") or row.connector_id != current["connectorId"]
                or row.version != current["version"] or row.report.get("recipeDigest") != current.get("recipeDigest")
                or row.report.get("policyVersion") != current.get("policyVersion")):
            raise Conflict("声明已变化，请重新送审")
    if action == "publish":
        # The operator can rotate or withdraw a deployment while this
        # transaction waits on the previous release. Recheck after the lock.
        old = None
        if row.status == "approved":
            old = await session.scalar(select(Review).where(
                Review.connector_id == row.connector_id, Review.lane == "release").with_for_update())
        target = next((t for t in targets(row) if t["targetId"] == body["targetId"]), None)
        if not target:
            if row.driver == browser_review.DRIVER:
                raise Conflict("网页回放证据不可用或已经变更，请重新核对")
            raise Conflict("受管策略不可用或已经变更，请重新核对")
        if old:
            old.lane, old.status = None, "superseded"
            _event(session, old, user, "supersede", "")
            await session.flush()
        row.lane = "release"
        row.provider, row.target_id = target["provider"], target["targetId"]
        if row.driver == browser_review.DRIVER:
            row.browser_policy = browser_review.snapshot(target)
    elif action in ("reject", "withdraw", "revoke"):
        row.lane = None
    row.status = status
    _event(session, row, user, action, note)
    await session.flush()
    return summary(row, user)
