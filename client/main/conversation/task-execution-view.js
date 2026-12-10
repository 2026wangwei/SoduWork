'use strict';

// Resolve a formal requirement through its authoritative execution, not a
// same-title local creation/review conversation. This never dispatches work.
const PREFIX = 'task-execution:';
const text = value => String(value || '').trim();
function workflowRecovery(page, runId, ref) {
  const recovery = page?.workflowRecovery;
  if (!runId || !ref || recovery?.runId !== runId || recovery.ref !== ref ||
      !text(recovery.nodeKey) || recovery.canRetry !== true) return null;
  return { runId, ref, nodeKey: recovery.nodeKey, canRetry: true, reason: text(recovery.reason) };
}
function workflowAttempt(page) {
  const attempt = page?.workflowAttempt;
  if (!attempt || !Number.isSafeInteger(attempt.attempt) || attempt.attempt < 2) return null;
  return { attempt: attempt.attempt, state: text(attempt.state), latestRef: text(attempt.latestRef) };
}
function taskId(sessionId) {
  if (!String(sessionId || '').startsWith(PREFIX)) return '';
  const id = String(sessionId).slice(PREFIX.length);
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw Error('需求执行记录标识无效');
  return id;
}
async function resolve(sessionId, identity, request, directoryRef = '') {
  const id = taskId(sessionId);
  if (!id) return null;
  const route = '/tasks/' + encodeURIComponent(id);
  const task = await request(identity, route);
  const context = task?.workRouting?.executionContext || {};
  const issue = task?.workRouting?.issueDelivery;
  const runId = issue?.state === 'started' ? text(issue.runId) : '';
  const runnerId = text(context.runner?.runnerId);
  if (task?.id !== id || task.canViewExecution === false || (directoryRef && !runId) ||
      !['requirement', 'bug', 'ticket', 'improvement', 'other'].includes(task.kind) ||
      (runId ? task.archivedAt || task.status === 'cancel' || (context.location?.mode && context.location.mode !== 'remote')
        : context.location?.mode !== 'remote' || !runnerId)) {
    throw Error('这条需求的远程执行位置已变化或无权查看，请刷新需求后重试');
  }
  const ref = runId ? text(directoryRef) : '';
  const page = await request(identity, route + '/ai-session?since=0&limit=1' +
    (ref ? '&ref=' + encodeURIComponent(ref) : ''));
  const frozen = page?.executionContext || {};
  const actualRunner = text(page?.runnerId);
  if (!page || page.ok === false || page.taskId !== id || !text(page.ref) ||
      !actualRunner || (runnerId && actualRunner !== runnerId) || frozen.location?.mode !== 'remote' ||
      (runId && (page.workflowRunId !== runId || frozen.strategy !== 'workflow' ||
        text(frozen.runner?.runnerId) !== actualRunner || !identity.clientId ||
        text(page.runnerClientId) !== identity.clientId ||
        (frozen.runner?.clientId && frozen.runner.clientId !== identity.clientId) ||
        (ref && ref !== page.ref)))) {
    throw Error('远程执行记录尚未就绪或归属不一致，请稍后重试');
  }
  const workflow = Boolean(page.workflowRunId || task.workRouting?.selectedStrategy === 'workflow');
  return {
    sessionId, taskId: id, ref: page.ref, title: task.title,
    at: page.updatedAt || page.createdAt, adapterId: page.engine || frozen.agent?.cli || 'pi',
    model: page.model || '', remoteState: page.status,
    activeExecutionSelection: page.activeExecutionSelection,
    ...(runId ? { issueExecution: true, ownerClientId: identity.clientId, workflowRunId: runId,
      workflowRecovery: workflowRecovery(page, runId, page.ref), workflowAttempt: workflowAttempt(page) } : {}),
    workflow, canSend: page.canSend === true && !workflow,
    canContinue: page.canSend === true && !workflow,
    target: { runnerId: actualRunner, runnerName: page.host || frozen.runner?.host || context.runner?.host || actualRunner,
      // The session owner client may be the requesting mobile device. Only
      // the frozen runner binding identifies a personal work computer.
      runnerKind: text(frozen.runner?.clientId) ? 'work-computer' : 'cloud', agentId: page.engine || frozen.agent?.cli || 'pi',
      model: page.model || '' },
  };
}
module.exports = { taskId, resolve, workflowRecovery, workflowAttempt };
