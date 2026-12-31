"""Device-only connector reader. Never accept tickets in paths or query strings."""
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession

from ..db import get_session
from ..deps import current_client, without_device_heartbeat
from ..models import Client
from ..services import device_auth
from ..services.connector_read_channel import Channel
from ..services.mcp_read_schema import decode

router = APIRouter(prefix="/api/v1/connector-reads", tags=["connector-reads"])


async def _require_session(request: Request):
    # Reject the rollout bridge before it can authenticate using only a long-lived key.
    auth = request.headers.getlist("authorization")
    if len(auth) != 1 or not auth[0].startswith("Device "):
        raise HTTPException(401, "需要有效的 SoduWork 设备会话")


@router.post("/{action}", dependencies=[Depends(_require_session)])
@without_device_heartbeat
async def read(action: Literal["catalog", "declaration", "resolve", "open", "call", "result", "close"], request: Request,
               client: Client = Depends(current_client), session: AsyncSession = Depends(get_session)):
    if action in {"open", "catalog", "declaration"}:
        # Workers can hold the short session. Only the native process can
        # fetch deployment declarations or grant a turn.
        keys = request.headers.getlist("x-device-key")
        if len(keys) != 1 or not device_auth.secret_matches(client, keys[0]):
            raise HTTPException(401, "此连接器操作需要本机设备凭据")
    # Manual bounded decoding avoids sending invalid credentials back in a
    # validation error. Reject duplicate JSON keys before deciding the scope.
    try:
        if (request.query_params or request.headers.get("content-type", "").split(";")[0].strip().lower()
                != "application/json"):
            raise ValueError()
        raw = bytearray()
        async for part in request.stream():
            if len(raw) + len(part) > 8192:
                raise ValueError()
            raw.extend(part)
        body = decode(raw)
    except (ValueError, RecursionError):
        result = {"ok": False, "code": "INVALID_ARGUMENT"}
    else:
        if not hasattr(request.app.state, "connector_reads"):
            request.app.state.connector_reads = Channel()
        result = await request.app.state.connector_reads.dispatch(session, client, action, body)
    return JSONResponse(result, headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})
