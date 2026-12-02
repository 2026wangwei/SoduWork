'use strict';

// Passive text archives and runtime snapshots share the same renderer contract.
// Existing structured blocks remain authoritative; do not duplicate their prose.
function project(message) {
  if (message?.role !== 'assistant' || (Array.isArray(message.blocks) && message.blocks.length) ||
      typeof message.text !== 'string' || !message.text) return message;
  return { ...message, blocks: [{ index: 0, kind: 'text', text: message.text,
    done: message.done !== false, toolCall: null }] };
}

const MAX_MESSAGE_BYTES = 2 * 1024 * 1024;
const omission = '单条历史消息过大，请在原执行底座查看完整内容';
const bytes = value => Buffer.byteLength(JSON.stringify(value));

// Only the IPC projection is shortened. Continuation and export read the original journal.
function display(message, budget = MAX_MESSAGE_BYTES, toolDetailsAvailable = false) {
  let row = project(message);
  let size = bytes(row);
  if (size <= budget) return { row, size };
  // Ordinary native history can group full tool results (including images) on
  // a short answer. Preserve that answer and expose compact terminal receipts.
  if (row.historyTools?.length) {
    const { brief } = require('../pi-session/requirement-tool-page.cjs');
    const tools = [];
    let remaining = Math.floor(budget / 2);
    for (let i = row.historyTools.length - 1; i >= 0; i--) {
      const tool = row.historyTools[i];
      if (!tool) continue;
      let summary = tool, cost = bytes(tool) + 1;
      if (cost > 4096) {
        summary = brief(tool);
        if (!toolDetailsAvailable) {
          delete summary.detailsDeferred;
          summary.result = require('../native-locale.cjs').translate(omission);
        }
        cost = bytes(summary) + 1;
      }
      if (cost > remaining) break;
      remaining -= cost;
      tools.push(summary);
    }
    row = { ...row, historyTools: tools.reverse() };
    size = bytes(row);
    if (size <= budget && tools.length === message.historyTools.length) return { row, size };
  }
  const text = row.text || (Array.isArray(row.blocks) && row.blocks.find(block => block?.kind === 'text')?.text);
  const excerpt = typeof text === 'string' && text ? (text.length > 8192
    ? text.slice(0, 4096) + '\n…\n' + text.slice(-4096) : text) : '';
  const summary = { role: row.role === 'user' ? 'user' : 'assistant', done: true,
    text: excerpt, historyDisplayTruncated: true };
  for (const key of ['id', 'submissionId', 'sentAt', 'timestamp', 'completedAt', 'round', 'taskId', 'taskOutputKey', 'stopReason']) {
    const field = row[key];
    if (typeof field === 'string' && field.length <= 4096 || Number.isFinite(field)) summary[key] = field;
  }
  Object.assign(summary, require('./agent-source.cjs').fields(row.sourceAgent));
  if (Array.isArray(row.historyTools)) summary.historyTools = row.historyTools;
  const bounded = project(summary);
  if (Array.isArray(row.attachments) && bytes(row.attachments) + bytes(bounded) + 32 <= budget)
    bounded.attachments = row.attachments;
  if (row.role === 'user' && row.plugins?.length) {
    const plugins = require('./plugin-badges').publicBadges(row.plugins);
    if (plugins.length && bytes(plugins) + bytes(bounded) + 16 <= budget) bounded.plugins = plugins;
  }
  return { row: bounded, size: bytes(bounded) };
}

module.exports = { project, display, MAX_MESSAGE_BYTES };
