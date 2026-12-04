"""Account projection of work handoffs and sender-side delivery receipts."""
import json

from fastapi import HTTPException
from sqlalchemy import and_, case, func, literal, or_, select, union_all
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from .. import models
from ..schemas import _ms
from . import client_domain_events, mate_messages, plugin_lifecycle_notifications

Notice, Message, Task = models.AccountNotice, models.MateMessage, models.Task
RECEIPT = "mate_receipt_"
PHASE = {"accepted": 1, "delivered": 2, "read": 3}
HANDOFF = {"doing": "handoff.started", "done": "handoff.done"}
CONVERSATION_ORIGINS = ("cloud-conversation", "conversation-handoff")


def event_id(task, status):
    stamp = task.actual_start_at if status == "doing" else task.actual_end_at
    if task.status == status:
        stamp = stamp or vars(task).get("updated_at")
    if not stamp or status not in HANDOFF:
        return None
    key = [task.id, HANDOFF[status], status, _ms(stamp)]
    return "handoff:" + json.dumps(key, separators=(",", ":")), stamp


async def _upsert(session, uid, key, kind, task_id, at, read=0, dismissed=0):
    insert = pg_insert if session.get_bind().dialect.name == "postgresql" else sqlite_insert
    stmt = insert(Notice).values(user_id=uid, id=key, kind=kind, task_id=task_id, at=at,
                                 read_level=read, dismissed_level=dismissed)
    def highest(column, value):
        return case((column < value, value), else_=column)
    result = await session.execute(stmt.on_conflict_do_update(index_elements=[Notice.user_id, Notice.id],
        set_={"read_level": highest(Notice.read_level, read),
              "dismissed_level": highest(Notice.dismissed_level, dismissed)},
        where=or_(Notice.read_level < read, Notice.dismissed_level < dismissed)))
    return bool(result.rowcount)


async def record_transition(session, task, previous, status):
    # A task edited on its own computer does not notify its local executor.
    if previous in ("done", status) or status not in HANDOFF or task.origin in CONVERSATION_ORIGINS:
        return
    recipients = {x for x in (task.created_by, task.requester_user_id) if x}
    for uid in recipients:
        if uid == task.owner_user_id and not await session.scalar(select(models.Client.id).where(
                models.Client.user_ref == uid, models.Client.id != task.owner_client_id,
                models.Client.auth_state == "active").limit(1)):
            continue
        event = event_id(task, status)
        if event and await _upsert(session, uid, event[0], HANDOFF[status], task.id, event[1]):
            client_domain_events.after_commit_account_changed(session, uid, "team-messages")


def _feed(uid):
    phase = case((Message.read_at.is_not(None), 3), (Message.delivered_at.is_not(None), 2), else_=1)
    key = literal(RECEIPT) + Message.id
    receipts = select(key.label("id"),
        func.coalesce(Message.read_at, Message.delivered_at, Message.created_at).label("at"),
        literal("mate_receipt").label("kind"), (func.coalesce(Notice.read_level, 0) >= phase).label("read")
    ).select_from(Message).outerjoin(Notice, and_(Notice.user_id == uid, Notice.id == key)).where(
        Message.sender_id == uid, func.coalesce(Notice.dismissed_level, 0) < phase,
        ~and_(Message.conversation_id.startswith(plugin_lifecycle_notifications.PREFIX),
              Message.client_message_id.startswith(plugin_lifecycle_notifications.PREFIX)))
    handoffs = select(Notice.id, Notice.at, Notice.kind, (Notice.read_level >= 1).label("read")
    ).outerjoin(Task, Task.id == Notice.task_id).where(Notice.user_id == uid, Notice.task_id.is_not(None),
        Notice.dismissed_level < 1,
        or_(Task.id.is_(None), and_(
            func.coalesce(Task.origin, "").not_in(CONVERSATION_ORIGINS),
            or_(Task.created_by == uid, Task.requester_user_id == uid))))
    return union_all(handoffs, receipts).subquery()


async def _user(session, client):
    user = await session.get(models.User, client.user_ref) if client.user_ref else None
    if user is None or not user.is_active or user.account_deleted_at:
        raise HTTPException(403, "Sign in to view account notifications")
    return user


async def page(session, client, limit, before):
    me = await _user(session, client)
    feed = _feed(me.id)
    unread = await session.scalar(select(func.count()).select_from(feed).where(feed.c.read.is_(False)))
    query = select(feed)
    if before:
        anchor = await session.scalar(select(feed.c.at).where(feed.c.id == before))
        if anchor is None:
            raise HTTPException(400, "Notification page changed; refresh the inbox")
        query = query.where(or_(feed.c.at < anchor, and_(feed.c.at == anchor, feed.c.id < before)))
    rows = (await session.execute(query.order_by(feed.c.at.desc(), feed.c.id.desc()).limit(limit + 1))).all()
    items = []
    page_rows = rows[:limit]
    messages = {row.id: row for row in await session.scalars(select(Message).where(Message.sender_id == me.id,
        Message.id.in_([r.id[len(RECEIPT):] for r in page_rows if r.kind == "mate_receipt"])))}
    recipients = {u.id: u for u in await session.scalars(select(models.User).where(
        models.User.id.in_({m.recipient_id for m in messages.values()})))}
    tasks = {key: task for key, task in await session.execute(select(Notice.id, Task).join(
        Task, Task.id == Notice.task_id).where(Notice.user_id == me.id,
        Notice.id.in_([r.id for r in page_rows if r.kind != "mate_receipt"])))}
    for row in page_rows:
        item = {"id": row.id, "kind": row.kind, "createdAt": _ms(row.at), "read": bool(row.read)}
        if row.kind == "mate_receipt":
            message = messages.get(row.id[len(RECEIPT):])
            if not message:
                continue
            public = mate_messages.public(message, me, recipients.get(message.recipient_id))
            name, status = public["recipientName"] or "对方", public["status"]
            prefix = {"read": f"{name}已读你发送的消息。", "delivered": f"{name}已收到你发送的消息。",
                      "accepted": f"已发送给{name}，等待对方接收。"}[status]
            summary = " ".join((message.text or "").split())
            item.update(status=status, sourceMessageId=message.id, recipientName=name,
                        attachments=public["attachments"], taskId=public["taskId"],
                        text=prefix + ("\n" + summary[:90] + ("…" if len(summary) > 90 else "") if summary else ""))
        else:
            task = tasks.get(row.id)
            if task is not None and me.id not in {task.created_by, task.requester_user_id}:
                continue
            title = (task.title or "需求") if task is not None else "已删除的需求"
            if row.kind == "handoff.done":
                text = f"你转出的「{title}」已完成" + ("，点击查看结果" if task is not None else "")
            else:
                text = f"「{title}」已开始执行"
            item.update(text=text, taskId=task.id if task is not None else None, attachments=[])
        items.append(item)
    return {"ok": True, "items": items, "unreadCount": int(unread or 0),
            "nextCursor": page_rows[-1].id if len(rows) > limit else ""}


async def apply_row(session, uid, row, *, import_legacy):
    key = row.get("id")
    if not isinstance(key, str) or len(key) > 256:
        return None
    if key.startswith(RECEIPT):
        msg = await session.scalar(select(Message).where(Message.id == key[len(RECEIPT):], Message.sender_id == uid))
        if msg is None or plugin_lifecycle_notifications.context(msg):
            return None
        current = 3 if msg.read_at else 2 if msg.delivered_at else 1
        status = row.get("status")
        phase = PHASE.get(status, 0) if isinstance(status, str) else 0
        if not 1 <= phase <= current:
            return None
        kind, tid, at = "mate_receipt", None, msg.created_at
    else:
        prior = await session.get(Notice, (uid, key))
        if not key.startswith("handoff:") or (not prior and not import_legacy):
            return None
        try:
            ref = json.loads(key[len("handoff:"):])
            if not isinstance(ref, list) or len(ref) != 4 or not all(isinstance(x, str) for x in ref[:3]):
                return None
            tid, kind, status, revision = ref
        except (ValueError, TypeError):
            return None
        task = await session.get(Task, tid)
        if (task is None and prior is None) or (task is not None and uid not in {task.created_by, task.requester_user_id}):
            return None
        if task is not None and task.origin in CONVERSATION_ORIGINS:
            # A verified conversation reference is neither an account notice nor a PC-only notice.
            return (False, False) if import_legacy else None
        if prior:
            at = prior.at
        else:
            event = event_id(task, status)
            if not event or event[0] != key:
                return None
            at = event[1]
        phase = current = 1
    changed = await _upsert(session, uid, key, kind, tid, at,
                  phase if row.get("read") is True else 0, phase if row.get("dismissed") is True else 0)
    return phase == current, changed


async def reconcile(session, client, body):
    me = await _user(session, client)
    rows = body.get("items")
    if not isinstance(rows, list) or len(rows) > 100 or not all(isinstance(r, dict) for r in rows):
        raise HTTPException(422, "Expected up to 100 notification references")
    local_only = []
    changed = False
    for row in rows:
        outcome = await apply_row(session, me.id, row, import_legacy=True)
        if outcome is not None:
            changed = outcome[1] or changed
        else:
            key = row.get("id")
            if isinstance(key, str) and len(key) <= 256:
                local_only.append(key)
    await session.commit()
    if changed:
        await client_domain_events.account_changed(session, me.id, "team-messages")
    return {"ok": True, "localOnly": local_only}


async def mark_read(session, client, body):
    me = await _user(session, client)
    result = await apply_row(session, me.id, {"id": body.get("id"), "status": body.get("status"), "read": True},
                             import_legacy=False)
    if result is None:
        raise HTTPException(404, "Notification not found")
    await session.commit()
    if result[1]:
        await client_domain_events.account_changed(session, me.id, "team-messages")
    return {"ok": True, "read": result[0]}
