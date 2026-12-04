"""Freeze an explicitly delivered conversation reply under the task and turn lock."""
import hashlib

from fastapi import HTTPException
from sqlalchemy import select

from ..models import TaskEvent
from . import (
    ai_exec,
    code_delivery,
    delivery_manifest,
    release_control,
    task_events,
    task_notifications,
)
from .artifact_version_guard import next_artifact_round
from .scm_support import RetiredScmError


def normalize(value, padding):
    if not isinstance(value, str):
        raise HTTPException(422, "交付正文无效")
    text = value.strip(padding)
    if not text or len(text) > 20000 or "\x00" in text or text != text.strip():
        raise HTTPException(422, "请提交完整且不超过 20000 字符的有效正文")
    try:
        return text, hashlib.sha256(text.encode("utf-8")).hexdigest()
    except UnicodeEncodeError as error:
        raise HTTPException(422, "交付正文包含无效字符") from error


async def freeze(session, task, turn, delivery, actor, submission_mode):
    routing = task.work_routing or {}
    contract = routing.get("outputContract") or {}
    choice = routing.get("executionSubmissionChoice")
    if (choice == "manual" or (submission_mode != "auto" and choice != "infer")
            or not isinstance(contract, dict) or contract.get("deliveryForm") in ("files", "url", "manual")
            or contract.get("kind") in ("repository-change", "production-release")
            or routing.get("selectedStrategy") == "workflow" or task.artifact_url
            or await code_delivery.managed_by_active_workflow(session, task.id)):
        raise HTTPException(409, "当前需求的提交方式不支持正文交付")

    try:
        repository = await code_delivery.repo_for(session, task)
    except RetiredScmError as error:
        raise HTTPException(409, str(error)) from error
    if repository is not None:
        raise HTTPException(409, "代码交付需使用对应仓库和审阅流程")

    ref = "conversation:" + turn["conversationId"]
    receipts = (await session.scalars(select(TaskEvent).where(
        TaskEvent.task_id == task.id, TaskEvent.kind.in_(ai_exec.KINDS_ARTIFACTS),
        TaskEvent.detail["ref"].as_string() == ref))).all()
    round_no = next_artifact_round(receipts, ref)
    text, digest = delivery
    manifest = {**delivery_manifest.build([], source_ref=ref), "complete": True, "text": text}
    try:
        artifact, _ = await release_control.ensure_output_candidate(
            session, task, manifest, source_ref=ref, who=actor, selected_url="", automatic_round=round_no)
        request = await release_control.ensure_request(session, task, artifact, "review")
    except ValueError as error:
        raise HTTPException(409, str(error)) from error
    if request.status != "pending":
        raise HTTPException(409, "该正文已有验收结论，请提交本轮修改后的正文")
    task_events.record(session, task.id, ai_exec.EV_ARTIFACTS, {
        "files": [], "identifier": turn["turnId"], "ref": ref, "round": round_no, "outcome": "completed",
    }, actor)
    task_notifications.enqueue(session, task, "task.updated", review_request_id=request.id)
    return {"versionId": artifact.id, "requestId": request.id, "sha256": digest}
