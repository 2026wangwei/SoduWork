'use strict';
const errors = require('./model-errors');
// This is an explicit continuation, not another dispatch or an automatic retry
// loop. The original messages, attachment context and tool results stay intact.
const PROMPT = '<soduwork-internal-output-continue>\n用户已选择恢复上一轮未完成的请求。请从当前会话中最后一个已确认的工具结果继续完成原请求，不要从头重新执行任务，不要重复已有正文。已成功的写入、发送、提交和发布不得重复；结果不确定的操作先只读核验，无法核验时请向用户确认。\n</soduwork-internal-output-continue>';
function create({ beforeRetry } = {}) {
  let failed = null;
  function remember(item, result) {
    failed = null;
    const snapshot = result && result.snapshot || {};
    const completion = snapshot.completion || {};
    const modelUnavailable = result?.failureKind === 'model-unavailable' &&
      result?.retrySafe === true;
    const retryable = typeof completion.retryable === 'boolean'
      ? completion.retryable : errors.describe(completion.error).retryable;
    const authExpired = completion.authExpired === true || errors.describe(completion.error).authExpired;
    if (!item || item.options.controlled || result && (result.cancelled || result.paused || result.recovering)) return;
    const outputIncomplete = result?.failureKind === 'output-incomplete' &&
      ['reasoning-limit', 'missing-answer', 'length'].includes(completion.incompleteReason);
    const renewal = item.options.modelRecovery && !item.stopRequested && result?.notSent === true &&
      result.failureKind === 'model-ticket-renewal' && result.retrySafe === true;
    if (!renewal && !outputIncomplete && !modelUnavailable && (completion.reason !== 'error' || !retryable)) return;
    failed = { item, goalMode: Boolean(renewal ? item.options.goalMode : result.modelRecoveryGoal),
      authExpired: authExpired || Boolean(renewal), modelUnavailable,
      failedModelName: String(result.failedModelName || item.options.modelName || '') };
  }
  function allowsFollowUp(options) {
    if (!failed || failed.goalMode || failed.authExpired || failed.modelUnavailable) return false;
    const ordinary = turn => !turn?.taskId && !turn?.controlled && !turn?.goalMode &&
      !turn?.internal && turn?.source !== 'automation';
    return ordinary(failed.item.options) && ordinary(options) &&
      (!options?.submissionId || options.submissionId !== failed.item.options.submissionId);
  }
  function view() {
    return failed ? { id: failed.item.id, taskId: failed.item.options.taskId || '', available: true,
      requiresModelChange: failed.modelUnavailable, failedModelName: failed.failedModelName } : null;
  }
  function take(id, admit) {
    if (!failed || id !== failed.item.id) return null;
    const { item, goalMode, authExpired } = failed;
    const originalBeforeTurn = item.options.modelRecovery ? item.options.recoveryBeforeTurn : item.options.beforeTurn;
    const payload = { text: PROMPT, attachments: [], options: { ...item.options,
      retry: true, modelRecovery: true, continuing: true, goalMode,
      recoveryBeforeTurn: originalBeforeTurn,
      beforeTurn: async function (...args) {
        // Acquire the model ticket before opening a new requirement receipt.
        await beforeRetry?.({ authExpired, modelName: args[0]?.modelName });
        await item.options.beforeRetry?.(...args);
        await originalBeforeTurn?.apply(this, args);
      },
    } };
    // Queue rejection or a synchronous admission error must keep recovery available.
    if (admit && !admit(payload)) return null;
    failed = null;
    return payload;
  }
  return { remember, view, take, allowsFollowUp, clear: () => { failed = null; } };
}
module.exports = { create, PROMPT };
