'use strict';

const { createHash } = require('node:crypto');
const { previewPath } = require('../pi-session/attachment-contract');

function openable(file) {
  const name = file?.name || file?.filename || '';
  return typeof name === 'string' && Boolean(name) && file?.kind !== 'dir';
}
function sameSize(recorded, actual) {
  // Legacy public records used zero when the source size was unknown.
  return actual === undefined || !recorded || recorded === actual;
}
function contains(messages, token, size) {
  if (typeof token !== 'string' || !previewPath(token)) return false;
  return messages.some(message => message.role === 'user' && Array.isArray(message.attachments) &&
    message.attachments.some(file => file?.previewRef === token && openable(file) && sameSize(file.size, size)));
}
const digest = token => createHash('sha256').update(token).digest('base64url');
function create() {
  const refs = new Map();
  return {
    remember(messages) {
      let present = false;
      for (const message of messages) {
        if (message.role !== 'user' || !Array.isArray(message.attachments)) continue;
        for (const file of message.attachments) {
          if (!openable(file) || typeof file.previewRef !== 'string' || !previewPath(file.previewRef)) continue;
          refs.set(digest(file.previewRef), file.size);
          present = true;
        }
      }
      return present;
    },
    has(token, size) {
      if (typeof token !== 'string' || !previewPath(token)) return false;
      const key = digest(token);
      return refs.has(key) && sameSize(refs.get(key), size);
    },
    clear: () => refs.clear(),
  };
}
module.exports = { openable, contains, sameSize, create };
