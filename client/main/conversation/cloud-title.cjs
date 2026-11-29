'use strict';

const { messageTitle } = require('../pi-session/history-state');

function directoryTitle(row, previous) {
  // A private cloud title can already be known from creation, a local rename or an earlier page.
  if (row.titleFromContent && previous?.title && !previous.titleFromContent)
    return { title: previous.title, titleFromContent: false };
  return { title: String(row.title || '云端会话').slice(0, 200), titleFromContent: row.titleFromContent === true };
}

function pageTitle(record, items) {
  if (!record?.titleFromContent || !Array.isArray(items)) return null;
  const first = items.find(item => item?.kind === 'user');
  if (!first) return null;
  const title = messageTitle({ messages: [{ role: 'user', text: first.full || first.text }] });
  return title ? { title, titleFromContent: false } : null;
}

module.exports = { directoryTitle, pageTitle };
