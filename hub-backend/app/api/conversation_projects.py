"""Revision-checked sidebar edits; omission never deletes a project."""
import base64
import json
import re
from hashlib import sha256

from fastapi import APIRouter, Body, Depends, HTTPException
from sqlalchemy import false, select, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from ..account_conversation_models import AccountConversation, ConversationProject
from ..db import get_session
from ..deps import current_client, identity_only
from ..models import Client
from .account_conversations import _owner

router = APIRouter(prefix="/api/v1/conversation-projects", tags=["conversation-projects"])
_PROJECT_ID = re.compile(r"project-[\w-]{1,110}")


def _directory_revision(owner, items):
    rows = [[item["id"], item["revision"], item["deleted"], item["chatIds"]]
            for item in sorted(items, key=lambda item: item["id"])]
    return sha256(json.dumps([owner, rows], separators=(",", ":")).encode()).hexdigest()


async def _lock_project_writes(session, owner):
    # A directory check must share the writer lock with legacy single edits.
    if session.get_bind().dialect.name == "postgresql":
        await session.execute(
            text("SELECT pg_advisory_xact_lock(hashtextextended(:owner, 847139))"),
            {"owner": owner},
        )
    else:
        # A write statement acquires SQLite's writer lock even with no matches.
        await session.execute(update(ConversationProject).where(false()).values(
            revision=ConversationProject.revision))


async def _directory(session, owner):
    return list((await session.scalars(select(AccountConversation).where(
        AccountConversation.owner_user_id == owner))).all())

def _member_key(member):
    return "member:" + base64.urlsafe_b64encode(json.dumps(member, separators=(",", ":")).encode()).decode()

def _canonical(value, client, conversations, existing_members=()):
    if not isinstance(value, str) or not value or len(value) > 512:
        raise HTTPException(422, "会话标识无效")
    if value.startswith("member:"):
        # Opaque identities preserve unsynchronized members on another device.
        # Only identities already in this account's project may be retained.
        member = next((m for m in existing_members if _member_key(m) == value), None)
        if member is None:
            raise HTTPException(422, "项目会话引用已变化，请刷新")
        return member
    if value.startswith("account:"):
        row = next((r for r in conversations if r.id == value[8:]), None)
        if row is None:
            raise HTTPException(404, "会话不存在")
        return {"client": row.source_client_id, "session": row.source_session_id}
    if value.startswith("task:") or value.startswith("cloud-task:"):
        return {"client": "", "session": "cloud-task:" + value.split(":", 1)[1]}
    # PC submits its own native identity. It cannot assign another device's
    # unsynchronized session or obtain any execution authority from a group.
    return {"client": client.id, "session": value}

def _json(row, client, conversations):
    ids = []
    for member in json.loads(row.members):
        native, source = member["session"], member["client"]
        if source == client.id or not source:
            ids.append(native)
        elif native.startswith("cloud-task:"):
            ids.append(native)
        else:
            conversation = next((c for c in conversations if c.source_session_id == native
                                 and c.source_client_id == source), None)
            ids.append("account:" + conversation.id if conversation else _member_key(member))
    return {"id": row.id, "name": row.name, "revision": row.revision,
            "deleted": row.deleted, "chatIds": list(dict.fromkeys(ids))}

async def _project_items(session, owner, client, conversations):
    rows = (await session.scalars(select(ConversationProject).where(
        ConversationProject.owner_user_id == owner).order_by(ConversationProject.id))).all()
    return [_json(row, client, conversations) for row in rows]


@router.get("")
@identity_only
async def list_projects(client: Client = Depends(current_client), session: AsyncSession = Depends(get_session)):
    owner = _owner(client)
    conversations = await _directory(session, owner)
    items = await _project_items(session, owner, client, conversations)
    return {"items": items, "directoryRevision": _directory_revision(owner, items)}

@router.put("/{project_id}")
async def save_project(project_id: str, data: dict = Body(...), client: Client = Depends(current_client),
                       session: AsyncSession = Depends(get_session)):
    owner = _owner(client)
    try:
        await _lock_project_writes(session, owner)
        conversations = await _directory(session, owner)
        result = await _stage_project(session, owner, client, conversations, project_id, data)
        await session.commit()
    except HTTPException:
        await session.rollback()
        raise
    except IntegrityError as error:
        await session.rollback()
        raise HTTPException(409, "项目已在其他设备更新，请刷新后重试") from error
    from ..services.client_domain_events import account_changed
    await account_changed(session, owner, "conversation-projects")
    return result


@router.post("/batch")
async def save_projects(data: dict = Body(...), client: Client = Depends(current_client),
                        session: AsyncSession = Depends(get_session)):
    owner = _owner(client)
    revision, edits = data.get("directoryRevision"), data.get("edits")
    if (not isinstance(revision, str) or not re.fullmatch(r"[0-9a-f]{64}", revision)
            or not isinstance(edits, list) or not 1 <= len(edits) <= 5000
            or any(not isinstance(edit, dict) or not isinstance(edit.get("id"), str)
                   or not _PROJECT_ID.fullmatch(edit["id"]) for edit in edits)
            or len({edit["id"] for edit in edits}) != len(edits)):
        raise HTTPException(422, "项目批量编辑信息无效")
    try:
        await _lock_project_writes(session, owner)
        conversations = await _directory(session, owner)
        items = await _project_items(session, owner, client, conversations)
        if revision != _directory_revision(owner, items):
            raise HTTPException(409, "项目已在其他设备更新，请刷新后重试")
        results = [await _stage_project(session, owner, client, conversations, edit["id"], edit) for edit in edits]
        await session.commit()
    except HTTPException:
        await session.rollback()
        raise
    except IntegrityError as error:
        await session.rollback()
        raise HTTPException(409, "项目已在其他设备更新，请刷新后重试") from error
    from ..services.client_domain_events import account_changed
    await account_changed(session, owner, "conversation-projects")
    return {"items": results}


async def _stage_project(session, owner, client, conversations, project_id, data):
    if not _PROJECT_ID.fullmatch(project_id):
        raise HTTPException(422, "项目标识无效")
    name = str(data.get("name") or "").strip()
    if not name or len(name) > 120:
        raise HTTPException(422, "项目名称需要1至120个字")
    revision = data.get("revision")
    if type(revision) is not int or revision < 0:
        raise HTTPException(422, "缺少项目版本")
    values = data.get("chatIds", [])
    if not isinstance(values, list) or len(values) > 1000:
        raise HTTPException(422, "项目会话数量无效")
    existing = await session.get(ConversationProject, (owner, project_id))
    existing_members = json.loads(existing.members) if existing else []
    members = []
    for value in values:
        member = _canonical(value, client, conversations, existing_members)
        if member not in members:
            members.append(member)
    # Partial metadata edits preserve inaccessible/offline native identities.
    if existing and "chatIds" not in data:
        members = existing_members
    attrs = dict(name=name, revision=revision + 1, deleted=data.get("deleted") is True,
                 members=json.dumps(members, ensure_ascii=False))
    if existing:
        result = await session.execute(update(ConversationProject).where(
            ConversationProject.owner_user_id == owner, ConversationProject.id == project_id,
            ConversationProject.revision == revision).values(**attrs))
        if result.rowcount != 1:
            raise HTTPException(409, "项目已在其他设备更新，请刷新后重试")
    else:
        if revision != 0:
            raise HTTPException(409, "项目版本已变化，请刷新后重试")
        session.add(ConversationProject(owner_user_id=owner, id=project_id, **attrs))
    return _json(ConversationProject(owner_user_id=owner, id=project_id, **attrs), client, conversations)
