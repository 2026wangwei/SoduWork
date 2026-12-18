'use strict';

const fs = require('node:fs');
const path = require('node:path');
const access = require('./history-access');
const { conversationTranscriptMessages } = require('./conversation-transcript.cjs');
const { cut } = require('./local-fork-text.cjs');
const { digest } = require('./local-fork-store.cjs');

function unavailable() { throw Error('请从本人已完成的本机普通聊天创建分支。'); }

function workspace(app, workRoot, row) {
  if (!path.isAbsolute(row.cwd || '')) unavailable();
  const relative = path.relative(path.resolve(workRoot, 'temp'), row.cwd);
  if (relative && !relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative)) return null;
  if (!relative || process.env.SODUWORK_FORK_SHARED !== '1') unavailable();
  const folders = require('../pi-session/resume-cwd');
  const binding = folders.read(app, row.id);
  if (!binding || !folders.samePath(binding.cwd, row.cwd)) unavailable();
  folders.check(binding, row.cwd);
  return { cwd: row.cwd, binding };
}

function verifyOwner(app, actor, id) {
  const file = path.join(app.getPath('userData'), 'session-memory-bindings', digest(id) + '.json');
  const binding = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (binding.owner !== actor.owner || binding.hub !== new URL(actor.identity.hub).origin ||
      !Array.isArray(binding.ids) || binding.ids.length || binding.historyProtection) unavailable();
}

function select({ snapshot, coverage, localBusyRunnerIds }, saved, through, inherited, anchor) {
  if (!coverage.complete || coverage.unresolvedTools?.length || localBusyRunnerIds?.length ||
      coverage.sources?.length !== 1 || coverage.sources[0].adapterId !== 'pi' || snapshot.goal ||
      snapshot.historyRecovery || saved.some(item => item.done === false)) unavailable();
  const messages = snapshot.messages;
  const transcript = conversationTranscriptMessages(messages);
  if (saved.length && JSON.stringify(transcript) !== JSON.stringify(conversationTranscriptMessages(saved))) unavailable();
  const selected = !messages.length && inherited.length && through === undefined
    ? { turns: inherited, offset: 0, sendFrom: 0, through: -1 }
    : cut(messages, through, inherited);
  if (through !== undefined && (anchor !== selected.turns.at(-1)[1] || !anchor)) unavailable();
  return { ...selected, revision: digest(JSON.stringify([transcript, coverage.sources])) };
}

async function read({ app, session, history, workRoot, actor, id, through, inherited, positions, anchor }) {
  if (!id || typeof id !== 'string' || id.length > 512) unavailable();
  const row = await history.store.get(id);
  if (row?.id !== id || row.cached || row.deleted || row.archived || row.workOnly || row.cloud ||
      row.accountProjection || row.remoteProjection || row.accountConversation || row.taskId ||
      row.historyAliasIds?.length || row.continuedSavedCopy || row.adapterId && row.adapterId !== 'pi' ||
      require('./runtime-segments').read(app, id)) unavailable();
  function guard(native) {
    access.assertCurrent(app, actor);
    if (session.findBySessionId(id)?.inFlight?.() || session.deviceTransfer?.()?.blocked(id) ||
        native && (native.id !== id || native.historyNativeOwners?.length) ||
        !access.usesDeviceChatContext(app, { chatId: id }, row, native)) unavailable();
    access.assertReadable(app, id, actor, native ? { ...row, ...native } : row);
  }
  guard();
  verifyOwner(app, actor, id);
  const native = await require('./device-history-native.cjs').read({ app, session, row, guard });
  const saved = await history.store.conversationTranscript(id, { includeDraftState: true });
  const latest = await history.store.get(id);
  guard();
  if (JSON.stringify(row) !== JSON.stringify(latest)) unavailable();
  verifyOwner(app, actor, id);
  const sourceTitle = require('./titles').decorate(app, row).title || '未命名对话';
  const pick = select(native, saved, through, inherited, anchor);
  return { parent: id, sourceTitle, directory: workspace(app, workRoot(), row), ...pick,
    origins: require('./local-fork-materials.cjs').origins(id, native.snapshot.messages, pick, positions) };
}

module.exports = { read, select, verifyOwner, workspace };
