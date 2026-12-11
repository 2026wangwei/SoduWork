"""Bind an imported Issue's GitHub writes to its current authorized repository."""
import asyncio

from sqlalchemy import select

from .. import automation_models as am
from ..connectors import github_pull_requests
from ..connectors.github import GitHubConnectionError, GitHubHTTPError
from ..repository_issue_models import RepositoryIssueLink
from . import (
    artifact_version_guard,
    issue_auto_dispatch,
    release_control,
    repository_issue_sync,
)
from .repo_urls import remote_fingerprint


async def owns_delivery(session, task):
    if getattr(task, "origin", None) != "github_issue":
        return False
    # A manual claim of an imported Issue is still an ordinary task. Only the
    # importer's deterministic run owns the PR workflow, including its retries.
    run = await session.get(am.WorkflowRun, issue_auto_dispatch.execution_run_id(task.id))
    return bool(run and run.task_id == task.id)


async def source(session, task, repo):
    link = await session.scalar(select(RepositoryIssueLink).where(RepositoryIssueLink.task_id == task.id)
                                .execution_options(populate_existing=True))
    if (task.origin != "github_issue" or not link or repo is None or repo.id != task.repo_id
            or repo.project_id != task.project_id or link.catalog_id != repo.source_repository_id):
        raise ValueError("GitHub Issue does not match the task's frozen code repository")
    catalog, config = await repository_issue_sync.source(session, link.catalog_id, require_enabled=True)
    if (catalog.provider != "github" or catalog.integration_id != task.integration_id
            or task.external_id != f"{catalog.external_id}:{link.issue_iid}"
            or remote_fingerprint(repo.git_url) not in {
                remote_fingerprint(url) for url in (catalog.clone_url, catalog.ssh_url) if url}):
        raise ValueError("GitHub repository source no longer matches the imported Issue")
    mapping, _ = await issue_auto_dispatch.project_mapping(session, catalog)
    if not mapping or mapping.repo_id != repo.id or mapping.project_id != task.project_id:
        raise ValueError("GitHub Issue delivery project mapping no longer matches this task")
    return catalog, config, link


async def _active_run(session, task):
    await session.refresh(task)
    run = await session.get(am.WorkflowRun, issue_auto_dispatch.execution_run_id(task.id), populate_existing=True)
    if (task.archived_at or task.status == "cancel" or not run or run.task_id != task.id
            or run.state in {"cancelled", "canceled", "failed"}):
        raise ValueError("GitHub Issue delivery is no longer active")
    return run


async def _authorize_current(session, task, repo, artifact, input_identity, *, submitting):
    await artifact_version_guard.lock_task(session, task.id)
    run = await _active_run(session, task)
    if submitting and (task.status == "done" or run.state == "succeeded"):
        raise ValueError("A completed Issue task cannot merge a new pull request")
    current, allowed = await release_control.merge_authorization(session, task.id, require_human=True)
    if not allowed or current is None or current.id != artifact.id:
        raise ValueError("GitHub Issue merge approval changed while verifying the pull request")
    catalog, config, link = await source(session, task, repo)
    if (catalog.external_id, link.issue_id, link.issue_iid, config) != input_identity:
        raise ValueError("GitHub Issue source changed while verifying the pull request")


async def merge(session, task, repo, artifact):
    if task.id not in artifact.branch or artifact.branch in {repo.default_branch, repo.merge_branch}:
        return {"ok": False, "stage": "approval", "error": "GitHub Issue 需要独立的任务分支"}
    run = await _active_run(session, task)
    settled = task.status == "done" or run.state == "succeeded"
    catalog, config, link = await source(session, task, repo)
    input_identity = catalog.external_id, link.issue_id, link.issue_iid, config
    check = (artifact.manifest or {}).get("gitHubPullValidation")
    # A pending check may take hours. Release the DB transaction before querying
    # GitHub, and acquire the task write lock only for an actionable result.
    await session.commit()
    receipt = {}
    try:
        plan = await asyncio.to_thread(github_pull_requests.prepare, config, catalog.external_id, link.issue_iid,
                                       artifact.branch, artifact.target, artifact.commit_sha, issue_id=link.issue_id,
                                       validation=check, reconcile_only=settled)
        if not plan.get("ready") and not plan.get("ok"):
            return plan
        receipt = {"pullRequest": plan["pullRequest"]}
        await _authorize_current(session, task, repo, artifact, input_identity, submitting=bool(plan.get("ready")))
        if not plan.get("ready"):
            return plan  # GitHub independently confirmed a previously merged PR.
        if (artifact.manifest or {}).get("gitHubPullValidation") != plan["validation"]:
            # Persist the proof before GitHub can delete its synthetic test-merge ref.
            artifact.manifest = {**(artifact.manifest or {}), "gitHubPullValidation": plan["validation"]}
            await session.commit()
            await _authorize_current(session, task, repo, artifact, input_identity, submitting=True)
        # Hold the task lock through the actual merge so a replacement candidate
        # cannot inherit its approval. Cancellation may not interrupt an HTTP PUT.
        work = asyncio.create_task(asyncio.to_thread(github_pull_requests.submit, config, plan))
        try:
            return await asyncio.shield(work)
        except asyncio.CancelledError:
            await asyncio.gather(work, return_exceptions=True)
            raise
    except GitHubHTTPError as exc:
        if exc.code == 429 or exc.rate_limited:
            return {**receipt, "ok": False, "stage": "waiting_pull_request", "retryAfterSeconds": exc.retry_after,
                    "error": "等待 GitHub API 限流解除，再核验 PR 状态"}
        if exc.code != 408 and exc.code < 500:
            raise
        return {**receipt, "ok": False, "stage": "waiting_pull_request", "error": f"等待 GitHub 恢复（HTTP {exc.code}）"}
    except GitHubConnectionError:
        return {**receipt, "ok": False, "stage": "waiting_pull_request", "error": "等待 GitHub 连接恢复，再核验 PR 状态"}
