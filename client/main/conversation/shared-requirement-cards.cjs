'use strict';

// The SQLite worker reads the original form. Attachment data and editable
// state never enter the renderer just to display a historical business card.
function readCards(root, sessionId, owner) {
  const forms = require('./work-conversation-cards');
  const file = forms.location({ getPath: () => root }, sessionId);
  let record;
  try {
    const snapshot = require('./metadata-snapshot.cjs').read(root, file, { maxBytes: forms.MAX_STORE_BYTES });
    record = JSON.parse(snapshot.bytes.toString('utf8'));
  } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  if (record.version !== 1 || record.sessionId !== sessionId || !owner || record.owner !== owner || !Array.isArray(record.cards))
    throw Error('本机需求卡片归属不匹配');
  return record.cards.filter(card => card?.actionId === 'work.requirement.create').map(card => {
    const state = card.state || {}, draft = state.draft || {}, receipt = state.receipt || {};
    const checks = Array.isArray(draft.check) ? draft.check.filter(item => typeof item === 'string' && item) : [];
    const description = [draft.note || card.prompt, checks.length ? '验收标准\n' + checks.join('\n') : ''].filter(Boolean).join('\n\n');
    const anchor = card.seed?.transcriptAnchor;
    const linked = typeof receipt.id === 'string' && receipt.id.length <= 320 && !/[\x00-\x1f]/.test(receipt.id);
    return { key: card.id, id: state.phase === 'succeeded' && !receipt.gone && linked ? receipt.id : '',
      title: receipt.title || draft.title || '需求草稿', description, status: receipt.status || '',
      ...(Number.isSafeInteger(anchor?.after) ? { anchor: { after: anchor.after, messageKey: String(anchor.messageKey || '') } } : {}) };
  });
}

async function localRecords(app, row, store) {
  const ids = require('./requirement-history-preview.cjs').taskIds(row);
  const cards = await store.sharedRequirementCards(app.getPath('userData'), row.id, row.workOwner);
  // A successful form can predate the first execution binding. Its receipt
  // is a link to a business detail that checks the viewer on opening.
  for (const id of ids) if (!cards.some(card => card.id === id)) {
    const binding = row.taskBindings?.find(item => item.taskId === id);
    cards.push({ key: id, id, title: binding?.title || (id === row.taskId && row.taskTitle) || '需求',
      description: '', status: binding?.status || '' });
  }
  return cards;
}

module.exports = { localRecords, readCards };
