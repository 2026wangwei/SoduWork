'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const access = require('./history-access');
const runtime = require('../platform-connections/runtime.cjs');
const { assertNoLinks } = require('../plugin-resources');
const { accountId } = require('../device-auth-request');
const { conversationTranscriptEntries } = require('./conversation-transcript.cjs');

const prefix = 'rq-ordinary-';
const pending = new Map();
const directories = new Map();
function catalog(app) {
  const root = app.getPath('userData'), directory = path.join(root, 'requirement-chat-partitions');
  try {
    assertNoLinks(root, directory);
    const stat = fs.statSync(directory, { bigint: true }), stamp = [stat.ino, stat.mtimeNs, stat.ctimeNs].join(':');
    const cached = directories.get(directory);
    if (cached?.stamp === stamp) return cached.keys;
    const keys = new Set(fs.readdirSync(directory).filter(name => /^[a-f0-9]{64}\.json$/.test(name)).map(name => name.slice(0, -5)));
    directories.set(directory, { stamp, keys }); return keys;
  } catch (error) {
    if (error.code === 'ENOENT') return new Set();
    throw error;
  }
}
function hash(id) { return crypto.createHash('sha256').update(id).digest('hex'); }
function location(app, key) {
  const root = app.getPath('userData'), file = path.join(root, 'requirement-chat-partitions', key + '.json');
  assertNoLinks(root, file);
  return file;
}
function read(app, id) {
  if (typeof id !== 'string' || !id || !app?.getPath) return null;
  const match = /^rq-(?:ordinary|view)-([a-f0-9]{64})$/.exec(id);
  const key = match ? match[1] : hash(id);
  try {
    const file = location(app, key);
    if (fs.statSync(file).size > 4096) throw Error();
    const row = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (row.version !== 1 || typeof row.logicalId !== 'string' || hash(row.logicalId) !== key ||
        row.ordinaryId !== prefix + key || typeof row.hub !== 'string' || !/^[a-f0-9]{32}$/.test(row.owner)) throw Error();
    return row;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw Error('需求会话分段记录无法读取，请检查本地存储。');
  }
}
function persist(app, row) {
  const file = location(app, hash(row.logicalId)), temp = file + '.' + crypto.randomUUID() + '.tmp';
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    fs.writeFileSync(temp, JSON.stringify(row), { mode: 0o600, flag: 'wx' });
    const saved = read(app, row.logicalId);
    if (saved && (saved.owner !== row.owner || saved.hub !== row.hub)) throw Error('需求会话归属已变化');
    if (!saved) require('../verified-file-replace.cjs').replaceFileSync(temp, file);
  } finally { fs.rmSync(temp, { force: true }); }
}
function forOwner(part, actor) {
  return Boolean(actor?.owner && part.hub === actor.identity?.hub && (part.owner === actor.owner || runtime.scopeMatches(part.owner, actor.identity, actor.candidates)));
}
function physicalId(app, id, actor, business = false) {
  const part = read(app, id);
  return part && part.logicalId === id && (!forOwner(part, actor) || !business && part.ordinaryActive) ? part.ordinaryId : id;
}
function emptyOrdinarySeed(app, row, partition) {
  // Older clients indexed an empty local transcript even for conversations
  // created directly from a requirement. Only a continued branch, or one
  // containing pre-requirement dialogue, is a conversation in its own right.
  return row?.id?.startsWith(prefix) && (row.count ?? row.messageCount) === 0 && !(partition || read(app, row.id))?.ordinaryActive;
}
function visibleRows(app, rows, actor) {
  const keys = catalog(app);
  return (rows || []).flatMap(row => {
    if (typeof row?.id !== 'string') return [row];
    const backing = row.id.startsWith(prefix);
    if (!backing && !keys.has(hash(row.id))) return [row];
    const part = read(app, row.id);
    if (!part) return backing ? [] : [row];
    const showPrivate = forOwner(part, actor) && !part.ordinaryActive;
    if (!backing) return showPrivate ? [row] : [];
    if (showPrivate || emptyOrdinarySeed(app, row, part)) return [];
    return [{ ...row, id: part.logicalId, historyAliasIds: [], originIds: [],
      ...(row.sessionId === row.id ? { sessionId: part.logicalId } : {}),
      ...(row.sourceSessionId === row.id ? { sourceSessionId: part.logicalId } : {}) }];
  });
}
// Once someone has continued the clean branch, ordinary navigation opens
// that shared timeline for everyone. The original owner's explicit business
// entry still opens the private branch, with the same logical ID.
function markOrdinaryActive(app, id) {
  const part = read(app, id);
  if (!part || id !== part.ordinaryId || part.ordinaryActive) return;
  const file = location(app, hash(part.logicalId)), temp = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, JSON.stringify({ ...part, ordinaryActive: true }), { mode: 0o600, flag: 'wx' });
    require('../verified-file-replace.cjs').replaceFileSync(temp, file);
  } finally { fs.rmSync(temp, { force: true }); }
}
function ensure({ app, handle, identity, store, workRoot, assertCurrent }) {
  const id = handle?.sessionId;
  if (id?.startsWith(prefix)) return Promise.reject(Error('请从需求入口打开账号的执行段'));
  if (!id || !store?.saveDeviceHistory || handle.localReplica) return Promise.resolve();
  const row = handle.historyRow?.();
  if (!row || row.id !== id || row.cloud || row.cached || row.accountConversation || row.accountProjection ||
      row.remoteProjection || row.source || row.deviceTransferId || handle.snapshot?.()?.cloudHandoff) return Promise.resolve();
  const previous = read(app, id);
  if (previous) {
    if (!forOwner(previous, access.actor(app, identity))) return Promise.reject(Error('请切回获取这项需求的账号与服务。'));
    return Promise.resolve();
  }
  const key = location(app, hash(id));
  if (pending.has(key)) return pending.get(key).then(async () => {
    await assertCurrent();
    if (!forOwner(read(app, id), access.actor(app, identity))) throw Error('请切回获取这项需求的账号与服务。');
  });
  const job = save().finally(() => pending.delete(key));
  pending.set(key, job);
  return job;

  async function save() {
    const part = { version: 1, logicalId: id, ordinaryId: prefix + hash(id), owner: runtime.scope(identity), hub: identity.hub };
    const existing = await store.get(id);
    await assertCurrent();
    const current = handle.historyRow?.();
    if (!current || current.id !== id) throw Error('会话已变化，请重新打开需求');
    // A previously mixed native archive cannot establish which turns are safe.
    // Copy text only from a currently ordinary, settled native history. Never
    // transfer prompts, filenames, credentials, tool outputs, skills or grants.
    const evidence = existing && require('./history-evidence.cjs').mergeNativeEvidence(existing, current);
    const ordinary = evidence && !handle.inFlight?.() && !handle.requirementContext && !handle.acceptanceSession &&
      !handle.taskRef && !handle.taskIds?.length && !handle.taskBindings?.length &&
      access.usesDeviceChatContext(app, { chatId: id }, evidence);
    const messages = ordinary ? conversationTranscriptEntries(handle.snapshot().messages)
      .map(({ role, text }) => ({ role, text })) : [];
    if (!messages.length) {
      persist(app, part);
      return;
    }
    const cwd = path.join(workRoot(), 'temp', part.ordinaryId);
    assertNoLinks(workRoot(), cwd);
    fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
    const at = Date.now();
    const [backing] = await store.register([{ id: part.ordinaryId, title: '本地对话', at, cwd, adapterId: 'pi',
      workOwner: part.owner, creator: { account: accountId(identity), hub: identity.hub },
      state: 'idle', count: messages.length, location: 'local' }]);
    const saved = await store.saveDeviceHistory(part.ordinaryId, { requirementOrdinarySeed: true, savedAt: at,
      snapshot: { messages, tools: [] }, coverage: { complete: true, sources: [], unresolvedTools: [] } },
      { expectedRevision: backing.replicaRevision, expectedHistoryDigest: null });
    if (!saved.ok && !(await store.deviceHistory(part.ordinaryId))?.requirementOrdinarySeed)
      throw Error('本地普通会话分段未保存，请重试。');
    await assertCurrent();
    persist(app, part);
  }
}
module.exports = { read, ensure, forOwner, physicalId, visibleRows, emptyOrdinarySeed, markOrdinaryActive };
