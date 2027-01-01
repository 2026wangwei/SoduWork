"""Single-stage catalog review. The API never receives a deployment policy or OAuth credentials."""
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.exc import StaleDataError

from ..auth import verify_user_claims
from ..db import get_session
from ..deps import require_perm
from ..models import Role, User
from ..services import connector_reviews as reviews
from ..services.mcp_read_schema import decode

router = APIRouter(prefix="/api/v1/admin/connector-reviews", tags=["connector-reviews"])
_admin = require_perm("integration.manage")


def _response(data):
    if data is None:
        raise HTTPException(404, "审核记录不存在")
    return JSONResponse(data, headers={"Cache-Control": "no-store"})


async def _body(request, limit):
    # Avoid Pydantic echoing uploaded data or silently accepting duplicate keys.
    if request.query_params or request.headers.get("content-type", "").split(";")[0].strip().lower() != "application/json":
        raise ValueError()
    raw = bytearray()
    async for part in request.stream():
        if len(raw) + len(part) > limit:
            raise ValueError()
        raw.extend(part)
    obj = decode(raw)
    if not isinstance(obj, dict):
        raise ValueError()
    return obj


async def _actor(request, session, user, *, write=True):
    # A slow upload may outlive the login, a role change or a revocation. End
    # the authentication read transaction and lock the current actor for the write.
    actor_id, version = user.id, user.auth_version
    await session.rollback()
    auth = request.headers.getlist("authorization")
    claims = verify_user_claims(auth[0][7:]) if len(auth) == 1 and auth[0].startswith("Bearer ") else None
    query = select(User).where(User.id == actor_id)
    actor = await session.scalar(query.with_for_update() if write else query)
    if (not claims or claims.get("uid") != actor_id or not actor or not actor.is_active
            or actor.account_deleted_at or actor.auth_version != version):
        raise HTTPException(401, "登录授权已变更，请重新登录")
    if not actor.is_super:
        role = select(Role.permissions).where(Role.id == actor.role_id)
        permissions = await session.scalar(role.with_for_update() if write else role)
        if "integration.manage" not in (permissions or []):
            raise HTTPException(403, "无该操作权限")
    return actor


async def _run(session, operation):
    try:
        data = await operation
        await session.commit()
        return _response(data)
    except reviews.Forbidden as exc:
        raise HTTPException(403, str(exc)) from None
    except reviews.Conflict as exc:
        raise HTTPException(409, str(exc)) from None
    except (IntegrityError, StaleDataError):
        await session.rollback()
        raise HTTPException(409, "已有并发提交或审核，请刷新后重试") from None
    except (ValueError, RecursionError, OverflowError):
        raise HTTPException(400, "请核对只读声明、操作及审核意见，勿包含敏感信息") from None


async def _prepare(request, session, user, submit):
    body = await _body(request, 400_000)
    if set(body) != {"source"} or type(body["source"]) is not str:
        raise ValueError()
    raw = body["source"].encode()
    if len(raw) > 65536:
        raise ValueError()
    actor = await _actor(request, session, user)
    return await reviews.prepare(session, actor, decode(raw), submit=submit)


@router.get("")
async def listing(user: User = Depends(_admin), session: AsyncSession = Depends(get_session)):
    return _response(await reviews.listing(session, user))


@router.post("/search")
async def search(request: Request, user: User = Depends(_admin), session: AsyncSession = Depends(get_session)):
    # Keep search terms out of access log URLs and validation error responses.
    try:
        body = await _body(request, 4096)
        actor = await _actor(request, session, user, write=False)
        return _response(await reviews.search(session, actor, body))
    except (ValueError, RecursionError, OverflowError):
        raise HTTPException(400, "请核对审核筛选条件并刷新列表") from None


@router.get("/{key}")
async def detail(key: str, user: User = Depends(_admin), session: AsyncSession = Depends(get_session)):
    return _response(await reviews.detail(session, user, key))


@router.post("/preflight")
async def preflight(request: Request, user: User = Depends(_admin), session: AsyncSession = Depends(get_session)):
    return await _run(session, _prepare(request, session, user, False))


@router.post("/submit")
async def submit(request: Request, user: User = Depends(_admin), session: AsyncSession = Depends(get_session)):
    return await _run(session, _prepare(request, session, user, True))


@router.post("/{key}/decision")
async def decision(key: str, request: Request, user: User = Depends(_admin), session: AsyncSession = Depends(get_session)):
    async def apply():
        body = await _body(request, 8192)
        actor = await _actor(request, session, user)
        return await reviews.decide(session, actor, key, body)
    return await _run(session, apply())
