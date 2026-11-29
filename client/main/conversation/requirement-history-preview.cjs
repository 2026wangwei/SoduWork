'use strict';

const access = require('./history-access');
const { epoch } = require('./message-time');
const changed = () => Object.assign(Error('会话历史已更新，请重新打开'), { code: 'REQUIREMENT_PREVIEW_CHANGED' });

function taskIds(row) {
  return [...new Set([row.taskId, row.taskRef, row.activeTaskId, row.acceptanceReview?.taskRef,
    ...(Array.isArray(row.taskIds) ? row.taskIds : []),
    ...(Array.isArray(row.taskBindings) ? row.taskBindings.map(binding => binding?.taskId) : [])]
    .filter(id => typeof id === 'string' && id && id.length <= 320 && !Object.hasOwn(Object.prototype, id) && id !== 'prototype'))];
}
function eligible(row) {
  return row && !row.deleted && !row.cached && !row.cloud && !row.accountConversation &&
    !row.remoteProjection && !row.accountProjection && !row.source && !row.deviceTransferId &&
    !row.importedHistory && !row.importDigest && !row.sourceSessionId && !row.sourceClientId && !row.sourceLocalId &&
    (!row.location || row.location === 'local') && (!row.locationMode || row.locationMode === 'local') &&
    row.adapterId !== 'account-sync' && (taskIds(row).length > 0 || Boolean(row.acceptanceReview || row.requirementContext));
}

// Called in the SQLite worker after verifying the checksum of the stored bytes.
// Only a bounded display window crosses into the main process.
function window(body, limit, before) {
  if (!body?.snapshot || body.imported) return null;
  const { messages, tools } = body.snapshot;
  const end = Math.min(before ?? messages.length, messages.length);
  let start = Math.max(0, end - limit);
  const slice = require('./native-agent-source.cjs').restoreRunnerSources({
    messages: messages.slice(start, end), tools: tools.filter(tool => {
      const index = Number(tool.after || 0);
      return index >= start && index < end;
    }),
  }, body.coverage?.sources || []);
  const groups = new Map();
  for (const tool of slice.tools) {
    const index = Number(tool.after || 0);
    if (!groups.has(index)) groups.set(index, []);
    groups.get(index).push(tool);
  }
  const items = [];
  let bytes = 2;
  for (let index = end - 1; index >= start; index--) {
    const item = { ...slice.messages[index - start], historyTools: groups.get(index) || [] };
    const size = Buffer.byteLength(JSON.stringify(item));
    if (size > 2 * 1024 * 1024) throw Error('单条历史消息过大，请在原执行底座查看完整内容');
    if (bytes + size + 1 > 8 * 1024 * 1024) break;
    bytes += size + 1;
    items.push(item);
  }
  items.reverse();
  start = end - items.length;
  let userIndex;
  for (let index = start - 1; index >= 0; index--) {
    if (messages[index].role === 'user') { userIndex = index; break; }
  }
  return { items, start, end, total: messages.length, bytes, digest: body.digest, userIndex,
    partial: !body.coverage?.complete || Boolean(body.nativeConflict || body.nativeReadError),
    modelName: body.snapshot.modelSelection?.name,
    userSubmissionId: messages[userIndex]?.submissionId, turnStartedAt: epoch(messages[userIndex]?.sentAt),
    nextIsUser: messages[end]?.role === 'user' };
}

async function create({ app, row, captured, currentActor, store, cache, attachments, materialize }) {
  if (!eligible(row) || !captured.readScope || !store.requirementHistoryWindow) return null;
  const authorize = () => access.assertReadable(app, row.id, currentActor(captured), row);
  authorize();
  let firstVersion = await store.previewGeneration(row.id);
  let unavailable = false;
  if (!firstVersion && materialize) {
    // Older sessions can have just their original journal. Materialization is
    // needed only once and cannot start a model or acquire business authority.
    try { await materialize(row.id); }
    catch (error) {
      if (!['NATIVE_HISTORY_MISSING', 'NATIVE_HISTORY_UNAVAILABLE', 'RUNNER_HISTORY_BUSY'].includes(error.code)) throw error;
      unavailable = true;
    }
    row = await store.get(row.id);
    if (!eligible(row)) throw Error('会话归属已变化，请重新打开');
    authorize();
    firstVersion = await store.previewGeneration(row.id);
  }
  const bodyMissing = !firstVersion;
  let openedDigest, partial = false, snapshotModel;
  const scope = captured.historyEpoch;
  async function readWindow(limit, before) {
    if (bodyMissing) return { items: [], start: 0, end: 0, total: 0 };
    const version = firstVersion || await store.previewGeneration(row.id);
    firstVersion = null;
    if (!version || openedDigest && version.digest !== openedDigest || version.catalog !== row.revision)
      throw changed();
    const generation = JSON.stringify(version);
    const key = JSON.stringify(['requirement', row.id, limit, before]);
    cache.select(scope);
    let page = cache.get(key, scope, generation)?.body;
    if (!page) {
      page = await store.requirementHistoryWindow(row.id, limit, before);
      if (!page || page.digest !== version.digest)
        throw changed();
      currentActor(captured);
      cache.set(key, scope, generation, page.bytes * 3, null, page);
    }
    openedDigest = page.digest;
    partial = page.partial;
    snapshotModel = page.modelName;
    const items = await Promise.all(page.items.map(async item => item.attachments?.length
      ? { ...item, attachments: await attachments(item) } : item));
    const latest = await store.previewGeneration(row.id);
    if (latest?.catalog !== version.catalog || latest?.digest !== version.digest || latest.external !== version.external)
      throw changed();
    authorize();
    return { ...page, items: cache.accepts(page.bytes * 3) ? structuredClone(items) : items };
  }
  const ids = taskIds(row);
  const record = require('./runtime-segments').read(app, row.id, true);
  const active = record?.active;
  const name = active?.modelName || require('./model-selection').preference(app, active?.sessionId || row.id).read() || row.modelName;
  const adapterId = active?.adapterId || row.adapterId || 'pi';
  let accessMode;
  if (row.cwd && (record?.accessPolicy || adapterId === 'pi')) {
    try {
      const workspaces = require('./workspace-binding.cjs'), stored = workspaces.read(app, row.id);
      if (!stored || workspaces.at(stored, row.cwd)) {
        const policy = adapterId === 'pi' ? await require('../pi-session/session').archivedAccessPolicy(app, active?.sessionId || row.id, row.cwd, stored)
          : require('../access-control/policy').normalize(workspaces.rebasePolicy(record.accessPolicy, stored), row.cwd);
        accessMode = policy?.mode;
      }
    } catch (_) { /* Execution revalidates permissions if the saved workspace has moved. */ }
  }
  const canContinue = !['claude', 'harness2'].includes(adapterId);
  const [view, requirementDeliveryReceipts] = await Promise.all([require('./local-history-view.cjs').create({
    row: { ...row, deviceHistory: true, historyContentState: bodyMissing ? 'missing' : 'available' },
    readWindow, historyPreview: true, allowContinuation: canContinue, requirementPreview: true,
    choice: { adapterId, name, label: name, accessMode }, historyOutputTaskIds: ids }),
    store.requirementOutputReceipts(app.getPath('userData'), captured.identity?.hub, captured.owner, row.id)]);
  if (row.cwd && record?.artifactHistory?.items?.length) {
    let closed = false;
    const guard = () => {
      if (closed) throw Error('会话已关闭，请重新打开成果');
      currentActor(captured);
    };
    const verify = async () => {
      const latest = await store.get(row.id);
      guard();
      if (!eligible(latest) || latest.cwd !== row.cwd) throw Error('会话成果来源已变化');
      access.assertReadable(app, row.id, currentActor(captured), latest);
    };
    view.historyArtifacts = require('./device-history-artifacts.cjs').view(row.cwd, record.artifactHistory, guard, verify);
    const close = view.close;
    view.close = async () => { closed = true; return close(); };
  }
  // A genuinely unstarted local form cannot already have published a turn.
  if (!bodyMissing && row.workOnly && !row.nativeSessionStarted && !record?.active?.started && !(row.count > 0) &&
      view.snapshot().history?.totalMessages === 0)
    for (const id of ids) if (!(requirementDeliveryReceipts.tasks[id]?.length) && !requirementDeliveryReceipts.indexedTaskIds.includes(id)) {
      requirementDeliveryReceipts.tasks[id] = [];
      requirementDeliveryReceipts.indexedTaskIds.push(id);
    }
  const bindings = (Array.isArray(row.taskBindings) ? row.taskBindings : []).filter(binding => ids.includes(binding?.taskId));
  const bound = new Set(bindings.map(binding => binding.taskId));
  const selectedTask = row.activeTaskId || row.taskId || row.taskRef || row.acceptanceReview?.taskRef || (ids.length === 1 ? ids[0] : '');
  for (const id of ids) if (!bound.has(id))
    bindings.push({ taskId: id, title: id === selectedTask ? row.taskTitle || '' : '' });
  // Keep business metadata on the display reply. The preview handle remains a
  // passive reader; the first action must acquire a separately authorized native handle.
  view.requirementPreview = { taskId: row.taskId || selectedTask, taskTitle: row.taskTitle || '',
    taskBindings: bindings, taskIds: ids, activeTaskId: selectedTask,
    collaboration: Boolean(ids.length), cwd: row.cwd || '',
    requirementContext: require('./requirement-context').publicContext(app, row.id),
    acceptanceSession: await require('./acceptance-session').attach(app, { sessionId: row.id, taskIds: ids },
      { resumed: true }, captured.identity) };
  currentActor(captured);
  for (const key of ['uiSnapshot', 'historyRow', 'snapshot']) {
    const read = view[key];
    view[key] = (...args) => {
      currentActor(captured);
      const value = read(...args);
      if (key === 'historyRow') return value;
      return { ...value, requirementDeliveryReceipts,
        ...(!name && snapshotModel ? { modelSelection: { name: snapshotModel, model: { id: snapshotModel, label: snapshotModel } } } : {}),
        ...(bodyMissing && unavailable ? { historyRecovery: { mode: 'metadata-only', incomplete: true,
          reason: '暂时无法读取这条需求会话的本地正文，可以查看已保存的需求卡片' } } : {}),
        ...(partial ? { historyRecovery: { mode: 'device-history', incomplete: true, reason: '已显示这台电脑上保存的部分记录' } } : {}) };
    };
  }
  return view;
}

module.exports = { taskIds, eligible, window, create };
