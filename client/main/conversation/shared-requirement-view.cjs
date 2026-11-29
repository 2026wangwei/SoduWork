'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const access = require('./history-access');
const partitions = require('./requirement-partitions.cjs');
const sources = new WeakMap();
const isViewId = id => typeof id === 'string' && /^rq-view-[0-9a-f]{64}$/.test(id);
const viewId = id => 'rq-view-' + crypto.createHash('sha256').update(id).digest('hex');

function descriptor(row) {
  if (!row || typeof row.id !== 'string' || isViewId(row.id) || row.id.startsWith('rq-ordinary-') ||
      row.deleted || row.cached || row.cloud || row.accountProjection || row.accountConversation || row.remoteProjection ||
      row.source || row.sourceSessionId || row.sourceClientId || row.sourceLocalId || row.deviceTransferId || row.importedHistory ||
      row.importDigest || row.adapterId === 'account-sync' || (row.location && row.location !== 'local') ||
      (row.locationMode && row.locationMode !== 'local') || (row.taskIds && !Array.isArray(row.taskIds)) ||
      (row.taskBindings && !Array.isArray(row.taskBindings))) return null;
  const tasks = [row.taskId, row.taskRef, row.activeTaskId, ...(row.taskIds || []),
    ...(row.taskBindings || []).map(binding => binding?.taskId), row.acceptanceReview?.taskRef].filter(Boolean);
  if (!tasks.every(id => typeof id === 'string' && id.length <= 320)) return null;
  return tasks.length ? 'task' : 'native';
}

function candidate(app, row, actor, requirement, classification) {
  if (!requirement || !actor.authenticated || !actor.readScope || !actor.identity?.session || row.deleted) return null;
  const evidence = classification || access.classifyLocal(app, row.id, row);
  if (evidence.kind !== 'protected' || evidence.invalid || evidence.clouds.length ||
      (requirement !== 'task' && !evidence.hasRequirementCard)) return null;
  let part;
  try { part = partitions.read(app, row.id); } catch { return null; }
  if (part && part.logicalId !== row.id) return null;
  const creator = row.creator?.account && crypto.createHash('sha256').update('soduwork-account\0' + row.creator.account).digest('hex').slice(0, 32);
  const owner = row.workOwner || part?.owner || creator || evidence.authority[0];
  if (!owner || owner === actor.owner || (part && (owner !== part.owner || partitions.forOwner(part, actor)))) return null;
  if (part && part.hub !== actor.identity.hub) return null;
  if (row.creator && (row.creator.hub !== actor.identity.hub || creator !== owner)) return null;
  if (evidence.authority.some(binding => binding !== owner)) return null;
  let provenHub = Boolean(part || row.creator);
  try {
    if (access.nativeOwners(row).some(binding => binding !== owner)) return null;
    for (const id of evidence.ids) {
      const { records, legacy } = evidence.ownership(id);
      if (legacy && !access.validLegacyOwner(legacy, id)) return null;
      for (const record of [...records, ...(legacy ? [legacy] : [])]) {
        if (record.owner !== owner || (record.hub && record.hub !== actor.identity.hub)) return null;
        if (record.hub) provenHub = true;
      }
    }
  } catch { return null; }
  if (!provenHub) return null;
  const id = viewId(row.id);
  let known = sources.get(app);
  if (!known) { known = new Map(); sources.set(app, known); }
  if (known.size >= 2000 && !known.has(id)) known.delete(known.keys().next().value);
  known.set(id, row.id);
  return { id, owner, archived: row.archived === true };
}

function presentation(item, row) {
  return { id: item.id, title: row.title || row.taskTitle || '需求会话', sharedRequirementHistory: true,
    adapterId: row.adapterId || 'pi', localReplica: true, archived: item.archived, at: row.replicaUpdatedAt ?? row.at, state: 'idle' };
}

// Project the display fields inside the SQLite worker. Raw calls, workspace
// paths, file capabilities and execution grants never become view properties.
function displayWindow(body, limit, before) {
  if (!body?.snapshot || body.imported || !Array.isArray(body.snapshot.messages)) return null;
  const { messages } = body.snapshot, end = Math.min(before ?? messages.length, messages.length);
  let start = Math.max(0, end - limit);
  const groups = new Map();
  for (const tool of body.snapshot.tools || []) {
    const index = Number(tool.after || 0);
    if (index < start || index >= end) continue;
    if (!groups.has(index)) groups.set(index, []);
    groups.get(index).push({ name: String(tool.name || ''), state: String(tool.state || ''), isError: tool.isError === true });
  }
  const items = []; let bytes = 0;
  for (let pos = end - 1; pos >= start; pos--) {
    const m = messages[pos];
    const item = { id: 'message-' + pos, role: m.role, text: typeof m.text === 'string' ? m.text : '',
      blocks: (m.blocks || []).filter(b => ['text', 'thinking'].includes(b?.kind)).map(b => ({ kind: b.kind, text: String(b.text || '') })),
      attachments: (m.attachments || []).map(a => ({ name: path.win32.basename(String(a?.name || a?.path || '附件')) })),
      historyTools: groups.get(pos) || [] };
    for (const key of ['sentAt', 'completedAt', 'submissionId']) if (typeof m[key] === 'string' || typeof m[key] === 'number') item[key] = m[key];
    const size = Buffer.byteLength(JSON.stringify(item));
    if (size > 2 * 1024 * 1024) throw Error('单条历史消息过大，请在原执行底座查看完整内容');
    if (bytes + size > 8 * 1024 * 1024) break;
    bytes += size; items.push(item);
  }
  start = end - items.length;
  let userIndex;
  for (let i = start - 1; i >= 0; i--) if (messages[i].role === 'user') { userIndex = i; break; }
  const artifacts = artifactLabels(body.localArtifactHistory);
  return { start, end, total: messages.length, bytes, digest: body.digest, items: items.reverse(), artifacts,
    userIndex, userSubmissionId: messages[userIndex]?.submissionId, turnStartedAt: messages[userIndex]?.sentAt,
    nextIsUser: messages[end]?.role === 'user' };
}

function artifactLabels(history) {
  const { processRoles } = require('./delivery-selection');
  return (history?.items || []).map(row => row.metadata || row).filter(item => item.primary === true && !item.processEvidence && !processRoles.has(item.role))
    .map(item => ({ name: path.win32.basename(String(item.relative || item.name || '')), title: String(item.title || ''),
      ...(typeof item.submissionId === 'string' ? { submissionId: item.submissionId } : {}),
      ...(/^[a-f0-9]{64}$/i.test(item.sha256 || '') ? { sha256: item.sha256.toLowerCase() } : {}) })).filter(item => item.name);
}

function receiptLabels(root, hub, owner, source) {
  const newest = new Map();
  const index = require('./requirement-delivery-index.cjs').read({ getPath: () => root }, hub, owner, source);
  for (const rows of Object.values(index.tasks)) for (const file of rows) {
    if (file.category !== 'primary' || file.role !== 'output') continue;
    const turn = file.evidenceMeta.submissionId || file.evidenceMeta.identifier;
    let relative = file.filename.trim();
    try { relative = decodeURIComponent(relative); } catch (_) { /* Keep literal percent signs in filenames. */ }
    relative = relative.replace(/\\/g, '/').replace(/^(?:file:\/+|sandbox:\/)/i, '').replace(/^\.\//, '').replace(/^\/+/, '');
    const key = JSON.stringify([file.taskId, turn, relative.toLowerCase()]);
    if (!newest.has(key) || file.createdAt >= newest.get(key).createdAt) newest.set(key, file);
  }
  return [...newest.values()].map(file => {
    const name = path.win32.basename(file.filename);
    return { name, title: name, submissionId: file.evidenceMeta.submissionId || file.evidenceMeta.identifier,
      ...(file.sha256 ? { sha256: file.sha256.toLowerCase() } : {}) };
  });
}
function outputs(receipts, native) {
  const turns = new Map(), versions = new Set();
  for (const file of receipts) {
    const turn = JSON.stringify([file.name, file.submissionId]);
    if (!turns.has(turn)) turns.set(turn, new Set());
    turns.get(turn).add(file.sha256 || '');
    if (file.sha256) versions.add(JSON.stringify([file.name, file.sha256]));
  }
  const extra = native.filter(item => {
    if (!item.submissionId) return !item.sha256 || !versions.has(JSON.stringify([item.name, item.sha256]));
    const hashes = turns.get(JSON.stringify([item.name, item.submissionId]));
    return !hashes || Boolean(item.sha256 && !hashes.has('') && !hashes.has(item.sha256));
  });
  return [...receipts, ...extra].map(({ sha256, ...label }) => label);
}

async function open({ app, id, actor, store, session, cache, cacheScope }) {
  const denied = () => Error('当前账号或服务无法查看这条本机需求会话');
  if (!isViewId(id) || !actor?.authenticated || !actor.readScope || !actor.identity?.session) throw denied();
  const source = sources.get(app)?.get(id) || partitions.read(app, id)?.logicalId || await store.sharedRequirementSource(id);
  if (!source || viewId(source) !== id) throw denied();
  const guard = () => access.assertCurrent(app, actor);
  let owner;
  const verify = async () => {
    const row = await store.get(source);
    guard();
    const target = row?.id === source && candidate(app, row, actor, descriptor(row));
    if (!target || target.id !== id || owner && target.owner !== owner) throw denied();
    owner = target.owner;
    return row;
  };
  const row = await verify(), item = { id, archived: row.archived === true };
  const [cards, published] = await Promise.allSettled([
    require('./shared-requirement-cards.cjs').localRecords(app, { ...row, workOwner: owner }, store),
    store.sharedRequirementOutputs(app.getPath('userData'), actor.identity.hub, owner, source),
  ]);
  guard();
  const records = cards.status === 'fulfilled' ? cards.value : [];
  const receipts = published.status === 'fulfilled' ? published.value : [];
  const cardsUnavailable = cards.status === 'rejected';
  const retained = artifactLabels(require('./runtime-segments').read(app, source, true)?.artifactHistory);
  let digest, legacy, artifacts = outputs(receipts, retained), missing = false;
  const formOnly = row.workOnly === true && !row.nativeSessionStarted && !(row.count > 0);
  const readWindow = async (limit, before) => {
    guard();
    if (formOnly) return { items: [], start: 0, end: 0, total: 0 };
    let page;
    if (legacy) page = displayWindow(legacy, limit, before);
    else if (cache) {
      const version = await store.previewGeneration(source);
      guard();
      if (version) {
        const key = JSON.stringify(['shared-requirement', source, limit, before]), generation = JSON.stringify(version);
        cache.select(cacheScope);
        page = cache.get(key, cacheScope, generation)?.body;
        if (!page) {
          page = await store.sharedRequirementWindow(source, limit, before);
          guard();
          if (page?.digest !== version.digest) throw Error('需求会话历史已更新，请重新打开');
          cache.set(key, cacheScope, generation, page.bytes * 3, null, page);
        }
      }
    } else page = await store.sharedRequirementWindow(source, limit, before);
    if (!page && !digest && !legacy && session && !missing) {
      try {
        legacy = await require('./device-history-native.cjs').read({ app, row, session, guard(native) {
          guard();
          if (!native) return;
          const observed = require('./history-evidence.cjs').mergeNativeEvidence(row, native);
          if (candidate(app, observed, actor, descriptor(observed))?.owner !== owner)
            throw Object.assign(denied(), {historyAccessFailure: true});
        } });
      } catch (error) {
        guard();
        legacy = error.history;
        if (!legacy && !['NATIVE_HISTORY_MISSING', 'NATIVE_HISTORY_UNAVAILABLE', 'NATIVE_SEGMENT_UNAVAILABLE'].includes(error.code)) throw error;
      }
      if (legacy) page = displayWindow(legacy, limit, before);
    }
    guard();
    if (!page && !digest) { missing = true; return { items: [], start: 0, end: 0, total: 0 }; }
    if (!page || digest && page.digest !== digest) throw Error('需求会话历史已更新，请重新打开');
    digest = page.digest; artifacts = outputs(receipts, page.artifacts.length ? page.artifacts : retained);
    return page;
  };
  const view = await require('./local-history-view.cjs').create({ row: { ...presentation(item, row), deviceHistory: true }, readWindow, historyPreview: true });
  await verify();
  const decorate = value => ({ ...value, ...(missing ? { historyRecovery: { bodyMissing: true, reason: '本机未找到这条会话的聊天记录' } } : {}),
    execution: { ...value.execution, sharedRequirementHistory: true, sharedRequirementRecords: records,
      sharedRequirementArtifacts: artifacts, ...(cardsUnavailable ? { sharedRequirementCardsUnavailable: true } : {}) } });
  const snapshot = view.snapshot, loadHistory = view.loadHistory;
  view.snapshot = view.uiSnapshot = () => { guard(); return decorate(snapshot()); };
  view.loadHistory = async options => {
    guard();
    const page = await loadHistory(options);
    await verify();
    return page ? decorate(page) : page;
  };
  return view;
}

module.exports = { isViewId, viewId, descriptor, candidate, presentation, displayWindow, receiptLabels, open };
