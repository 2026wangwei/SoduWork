'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { epoch } = require('../conversation/message-time');
const access = require('../conversation/history-access');
const workspaces = require('../conversation/workspace-binding.cjs');
const { localRow } = require('../conversation/requirement-history-preview.cjs');
const { mergeNativeEvidence } = require('../conversation/history-evidence.cjs');
const { isScratchDirectory } = require('../conversation/device-history-artifacts.cjs');

const unavailable = () => Error('未找到可核验的本机会话工作目录');
const relocated = '原工作目录已移动、被替换或无法验证，请重新定位工作目录';

function inSessionScratch(cwd) {
  // The work root may have changed since the archive was written. Walk the
  // verified native path so old allocations and their subdirectories stay private.
  for (let dir = cwd; dir !== path.dirname(dir); dir = path.dirname(dir)) {
    const candidateRoot = path.dirname(path.dirname(dir));
    if (isScratchDirectory(candidateRoot, dir, dir, path.basename(dir))) return true;
  }
  return false;
}

async function openArchive(app, session, id, actor, assertActive, openDirectory) {
  function authorize(row) {
    if (!localRow(row) || row.id !== id) throw unavailable();
    access.assertReadable(app, id, actor, row);
  }
  const row = await session.indexedHistoryRow(id);
  assertActive();
  if (row?.deviceTransferId) {
    // Only the local receiver's activated transfer can identify its workspace.
    if (row.id !== id || !localRow({ ...row, deviceTransferId: undefined })) throw unavailable();
    access.assertOwner(app, id, actor, row);
    const received = session.deviceTransfer?.()?.receivedWorkspace(id, row.deviceTransferId, actor.identity);
    const binding = workspaces.read(app, id);
    if (!received || !binding || !workspaces.matches(binding, received) || !workspaces.matches(binding, row.cwd)) throw unavailable();
    return openDirectory(binding);
  }
  authorize(row);
  const binding = workspaces.read(app, id);
  if (binding) return openDirectory(binding);

  // Older chats may predate directory bindings. Corroborate their catalog
  // entry with native archive metadata, without resuming or relocating them.
  const native = await session.archivedConversation(app, id, { nativeOnly: true, strict: true, metadataOnly: true });
  const latest = await session.indexedHistoryRow(id);
  assertActive();
  authorize(latest);
  if (!localRow(native) || native.id !== id || !path.isAbsolute(native.cwd || '') ||
      !path.isAbsolute(latest.cwd || '') || latest.cwd !== row.cwd || !workspaces.samePath(latest.cwd, native.cwd)) throw unavailable();
  const evidence = mergeNativeEvidence(latest, native);
  authorize(evidence);
  if (native.creator) authorize({ ...evidence, creator: native.creator });
  if (workspaces.read(app, id)) throw Error(relocated);
  const observed = workspaces.capture(native.cwd);
  if (!workspaces.samePath(observed.cwd, native.cwd)) throw Error(relocated);
  const indexedAt = epoch(latest.replicaUpdatedAt), nativeAt = epoch(native.at);
  if (indexedAt && nativeAt) {
    // Some Unix filesystems substitute ctime for an unavailable birth time.
    // Timestamps can rule a directory out, but can never grant access to it.
    const stat = fs.statSync(observed.cwd);
    const knownBirth = process.platform === 'darwin' || process.platform === 'win32' || stat.birthtimeMs !== stat.ctimeMs;
    if (knownBirth && stat.birthtimeMs > Math.max(indexedAt, nativeAt) + 2000) throw Error(relocated);
  }
  return openDirectory(observed);
}

function create({ app, session, shell, isRemote = () => false }) {
  return async (event, ref, purpose) => {
    try {
      const handle = session.get(ref);
      if (!handle) throw Error('会话不在了，请重新打开');
      const id = handle.sessionId, actor = access.actor(app);
      function assertActive() {
        if (session.get(ref) !== handle || handle.detached || handle.attachedWindow?.isDestroyed?.() ||
            event.sender?.isDestroyed?.() || !event.sender?.mainFrame || event.senderFrame !== event.sender.mainFrame ||
            handle.attachedWindow?.webContents !== event.sender) throw Error('会话已变化，请重新打开');
        access.assertLocalCurrent(app, actor);
        if (handle.passiveCloudView || handle.adapterId === 'account-sync' || isRemote(handle) || session.deviceTransfer?.()?.blocked(id))
          throw Error('此会话没有可打开的本机工作目录');
      }
      assertActive();
      async function openDirectory(binding, cwd = binding.cwd) {
        assertActive();
        workspaces.check(binding, cwd);
        if (purpose === 'new-chat') {
          if (!handle.localReplica || handle.snapshot().historyRecovery?.reasonCode !== 'HISTORY_TOO_LARGE')
            throw unavailable();
          if (inSessionScratch(binding.cwd)) return { ok: true };
          return { ok: true, cwd: binding.cwd };
        }
        try {
          if (!await shell.openPath(binding.cwd)) return { ok: true };
        } catch { /* The file manager can reject instead of returning an error string. */ }
        return { ok: false, reason: '系统文件管理器无法打开这个目录' };
      }
      if (handle.localReplica) return await openArchive(app, session, id, actor, assertActive, openDirectory);
      const cwd = handle.cwd;
      if (!path.isAbsolute(cwd || '')) throw unavailable();
      const binding = handle.workspaceBinding || workspaces.read(app, id) || workspaces.capture(cwd);
      return await openDirectory(binding, cwd);
    } catch (error) {
      if (error.code === 'WORKSPACE_RELOCATION_REQUIRED' || error.syscall) return { ok: false, reason: relocated };
      return { ok: false, reason: String(error.message || error) };
    }
  };
}

module.exports = { create };
