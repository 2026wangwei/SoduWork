'use strict';

const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { previewPath, previewRef } = require('../pi-session/attachment-contract');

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
function ordinaryRecovery(app, row, record) {
  return record?.deviceHistoryComplete && !record.deviceTransferId && !record.deviceShared &&
    record.historyRecovery?.mode === 'device-history' &&
    require('./history-access').usesDeviceChatContext(app, { chatId: record.id },
      { ...row, id: record.id, nativeHistory: true }, record.deviceHistoryContext);
}
function runnerIds(row, record, original) {
  const parts = record ? [...record.segments, record.active] : [];
  if (!record || original) parts.push({ sessionId: row.id, adapterId: record?.originAdapter || row.adapterId });
  return new Set(parts.filter(part => part?.adapterId && part.adapterId !== 'pi').map(part => part.sessionId));
}
// A rebuilt execution can have no retired segment for its original public Runner ID.
function ownsRunnerInputs(app, row, run) {
  if (!require('./requirement-history-preview.cjs').localRow(row)) return false;
  const record = require('./runtime-segments').read(app, row.id, true);
  if (record?.deviceTransferId || record?.deviceShared) return false;
  return runnerIds(row, record, run === row.id && ordinaryRecovery(app, row, record)).has(run);
}

// Only project paths from the verified recovery inventory in this owner's Runner archive.
// Keep the frozen transcript unchanged for replay, export and native checksum comparisons.
async function recoveredRunnerRefs(app, record, identity, readRow) {
  const files = record?.historyRecovery?.attachments;
  if (!Array.isArray(files) || !files.length || !identity?.session || !record.owner || record.deviceShared || record.deviceTransferId) return;
  let row;
  try {
    require('./runtime-segments').assertOwner(app, record, identity);
    row = await readRow();
    if (row?.id !== record.id || !require('./requirement-history-preview.cjs').localRow(row) || !ordinaryRecovery(app, row, record)) return;
  } catch { return; } // An unavailable ownership record must not prevent opening the dialogue.
  const runs = runnerIds(row, record, true), refs = new Map();
  const { runnerArchiveProfile, inputParts } = require('./runner-input-archive.cjs');
  const profile = app.getPath('userData');
  const physical = await fs.realpath(profile).catch(() => '');
  for (const source of new Set(files.map(file => file?.path))) {
    if (typeof source !== 'string' || !path.isAbsolute(source)) continue;
    const base = await runnerArchiveProfile(profile, physical, source);
    const parts = base && inputParts(base, source);
    if (parts && runs.has(parts[0])) refs.set(source, previewRef(source));
  }
  return refs.size ? refs : undefined;
}
module.exports = { openable, contains, sameSize, create, ownsRunnerInputs, recoveredRunnerRefs };
