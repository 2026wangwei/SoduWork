'use strict';

// Primary delivery formats and their supported Markdown and OpenDocument variants.
const deliveryExtensions = new Set('zip 7z rar tar gz pdf doc docx xls xlsx ppt pptx md markdown txt html htm csv json png jpg jpeg webp gif svg mp3 wav mp4 mov odt ods odp'.split(' '));

function namedDelivery(value) {
  const name = value.trim().replace(/\\/g, '/');
  if (name.length > 1200 || [...name].length > 600) return false;
  const extension = /\.([a-zA-Z0-9]+)$/.exec(name);
  if (!extension || !deliveryExtensions.has(extension[1].toLowerCase())) return false;
  const parts = name.slice(0, extension.index).split('/');
  // A relative directory distinguishes a filename with spaces from a prose sentence ending in one.
  const leaf = parts.pop();
  const words = parts.length ? leaf.split(/ +/) : [leaf];
  return [...parts, ...words].every(part => /^[\p{L}\p{N}_-][\p{L}\p{M}\p{N}_.-]*$/u.test(part));
}

// Prose deliverables describe the result; only an explicit file form or filename requires bytes.
function requiresFiles(task, contract) {
  if (!contract || typeof contract !== 'object') return false;
  if (String(task?.artifactUrl || '').trim() || ['repository-change', 'production-release'].includes(contract.kind)) return false;
  if (contract.deliveryForm === 'files') return true;
  if (['text', 'manual', 'url'].includes(contract.deliveryForm)) return false;
  return [contract.deliverables, contract.expectedArtifacts, contract.outputs].some(rows => Array.isArray(rows) &&
    rows.some(item => typeof item === 'string' ? namedDelivery(item) :
      [item?.path, item?.entry].some(value => typeof value === 'string' && value.trim())));
}

function lastUser(messages) {
  return Array.isArray(messages) ? messages.findLast(message => message?.role === 'user') : undefined;
}

function asksForInput(result, submissionId, previousUser) {
  const messages = result?.snapshot?.messages;
  const user = lastUser(messages);
  if (!user || result.ok === false || !submissionId) return false;
  const index = messages.lastIndexOf(user);
  if (user.submissionId) {
    if (user.submissionId !== submissionId) return false;
  } else {
    // An older adapter may omit IDs. Its prior user must precede this new user in the settled transcript.
    const prior = lastUser(messages.slice(0, index));
    if (!previousUser || !prior) return false;
    if (previousUser.submissionId ? prior.submissionId !== previousUser.submissionId :
        !(prior.sentAt || prior.at) || (prior.sentAt || prior.at) !== (previousUser.sentAt || previousUser.at) ||
        prior.text !== previousUser.text) return false;
  }
  const reply = messages.slice(index + 1).findLast(message => message?.role === 'assistant');
  if (!reply || reply.done === false) return false;
  const text = typeof reply.text === 'string' && reply.text ? reply.text : Array.isArray(reply.blocks)
    ? reply.blocks.filter(block => block?.kind === 'text' && typeof block.text === 'string').map(block => block.text).join('\n') : '';
  return asksForReplyText(text);
}

function asksForReplyText(text) {
  const lines = text.trimEnd().split(/\r\n?|\n/);
  // Keep the real closing line even for long replies, and never interpret a quoted example or code block as a receipt.
  let fence = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const delimiter = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (delimiter && delimiter[1][0] === fence[0] && delimiter[1].length >= fence.length && !delimiter[2].trim()) fence = '';
      lines[i] = '';
    } else if (delimiter) {
      fence = delimiter[1]; lines[i] = '';
    } else if (/^\s*>|^(?: {4}|\t)/.test(line)) lines[i] = '';
  }
  const closing = lines.at(-1).trim();
  if (!closing) return false;
  if (/^(?:等待需求补充|Waiting for requirement input)\s*[:：]\s*\S/i.test(closing)) return true;
  // A legacy reply must ask the user and leave the assistant's own work waiting for their answer.
  const tail = lines.join('\n').trim().slice(-2000);
  const request = /请(?:先|您|你|您先|你先)?(?:确认|告诉|提供|选择|补充)|(?:想|希望)(?:写|采用|使用|面向).{0,32}[?？]|\b(?:please|could you) (?:confirm|specify|provide)\b/i;
  if (!request.test(tail)) return false;
  const ending = tail.match(/[^。！？!?\n.]+[。！？!?.]?$/)?.[0] || '';
  const deferred = /(?:确认|回答|回复|补充|明确|确定)(?:以后|之后|后|了)[，,\s]*(?:我|我们)(?:就|会|再|可以|才能|将)*.{0,12}(?:开始|继续|写|撰写|生成|动笔|完成)|\bonce you (?:confirm|answer|provide)\b.{0,80}\b(?:I|we)(?:['’]ll| (?:will|can))\b/i;
  const beforeWork = /(?:动笔|写作|撰写|着手)(?:之)?前|(?:我|我们)(?:开始|继续)(?:之)?前|\bbefore (?:I|we) (?:can |start|begin|proceed)/i;
  return deferred.test(ending) || (beforeWork.test(tail) && (/[?？]$/.test(closing) ||
    (beforeWork.test(ending) && request.test(ending))));
}

function binding(requested, task, conversationId, turnId, nativeFollowUp) {
  const fields = [
    ['expectedClarificationTurnId', 'clarificationOf', 'awaiting_input'],
    ['expectedCompletedTurnId', 'continuationOf', 'completed'],
  ].filter(([key]) => Object.hasOwn(requested, key));
  if (!fields.length) return null;
  const [[key, receiptKey, state]] = fields;
  const id = requested[key], current = task.workRouting?.conversationTurn || {};
  const retry = requested.retryOfTurnId;
  const matches = retry ? current.turnId === retry && current[receiptKey] === id && ['failed','cancelled'].includes(current.state)
    : current.turnId === id && current.state === state;
  const duplicate = current.turnId === turnId && current.state === 'queued' && current[receiptKey] === id &&
    current.retryOfTurnId === retry;
  if (!nativeFollowUp || fields.length !== 1 || typeof id !== 'string' || !id || id.length > 120 || id === turnId ||
      current.conversationId !== conversationId || current.executor !== 'native' || task.status !== 'doing' ||
      task.archivedAt || task.reviewedAt || task.workRouting?.reworkPending || current.reworkRequestId || (!matches && !duplicate))
    throw Error('需求执行状态已变化，请重新打开需求后继续');
  return {prepare: {[key]:id, ...(retry ? {retryOfTurnId:retry} : {})}, receiptKey, id};
}

module.exports = { asksForInput, asksForReplyText, lastUser, requiresFiles, binding };
