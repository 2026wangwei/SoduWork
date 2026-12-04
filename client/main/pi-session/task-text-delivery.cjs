'use strict';
const crypto = require('node:crypto');
const {resultState} = require('./task-turn');
const {requiresFiles, asksForReplyText} = require('./task-clarification.cjs');

const end = '<!-- /soduwork-delivery-text -->';
const start = id => '<!-- soduwork-delivery-text:' + id + ' -->';
const limit = 20000;

function eligible(task, turn, {mode, infer, needsFiles}) {
  const route = task?.workRouting || {}, contract = route.outputContract || {};
  const submission = mode || route.executionSubmissionMode;
  return turn?.executor === 'native' && route.executionSubmissionChoice !== 'manual' && !needsFiles && !task.artifactUrl &&
    !['manual','url','files'].includes(contract.deliveryForm) &&
    !['production-release','repository-change'].includes(contract.kind) &&
    !requiresFiles(task, contract) && (submission === 'auto' || !mode && (infer || route.executionSubmissionChoice === 'infer'));
}

function prompt(id) {
  return '仅当本轮约定的成品就是对话中的完整正文时，将正文原样放在两个独占行的隐藏标记之间：\n' +
    start(id) + '\n（完整成品正文）\n' + end +
    '\n不要用代码围栏或附加说明。若要求文件或链接、需要澄清、仅汇报进度、未完成或无法交付，不得使用这些标记。';
}

function extract(result, id) {
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(id) || result?.ok !== true || resultState(result) !== 'completed') return '';
  const messages = result.snapshot?.messages;
  if (!Array.isArray(messages) || messages.findLast(row => row?.role === 'user')?.submissionId !== id) return '';
  const reply = messages.at(-1);
  if (reply?.role !== 'assistant' || reply.done === false) return '';
  const raw = typeof reply.text === 'string' && reply.text ? reply.text : (Array.isArray(reply.blocks) ? reply.blocks : [])
    .filter(block => block?.kind === 'text' && typeof block.text === 'string').map(block => block.text).join('\n');
  const block = raw.replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd();
  if (!(block.startsWith(start(id) + '\n') || block.startsWith(start(id) + '\r\n')) || !block.endsWith('\n' + end)) return '';
  const text = block.slice(start(id).length, -end.length).trim();
  if (!text || text.includes('<!-- soduwork-delivery-text:') || text.includes(end) || asksForReplyText(text)) return '';
  if (text.length > limit * 2 || text.length > limit && [...text].length > limit)
    throw Error('正文超过 20000 个字符，尚未提交验收。请分段整理或交付文件。');
  if (/[\0\uD800-\uDFFF]/u.test(text) || /^[\u001C-\u001F\u0085]|[\u001C-\u001F\u0085]$/u.test(text))
    throw Error('正文含无法保存的字符，尚未提交验收。请清理正文后重交，或交付文件。');
  return text;
}

function acknowledged(turn, scope, text) {
  const saved = turn?.textDelivery;
  return turn?.executor === 'native' && turn.state === 'completed' && turn.turnId === scope.turnId &&
    turn.conversationId === scope.conversationId && typeof saved?.versionId === 'string' && !!saved.versionId.trim() &&
    typeof saved.requestId === 'string' && !!saved.requestId.trim() &&
    saved.sha256 === crypto.createHash('sha256').update(text).digest('hex');
}

function matchesResumeScope(turn, scope) {
  return Boolean(scope?.ownerScope && Number.isSafeInteger(scope.requirementVersion) && scope.requirementVersion > 0 &&
    ['conversationId', 'turnId', 'ownerScope', 'requirementVersion'].every(key => scope[key] === turn[key]));
}

module.exports = {eligible, prompt, extract, acknowledged, matchesResumeScope};
