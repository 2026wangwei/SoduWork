'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const { identity } = require('./helpers/platform-session-fixture.cjs');
const runtime = require('../main/platform-connections/runtime.cjs');
const access = require('../main/conversation/history-access');
const partitions = require('../main/conversation/requirement-partitions.cjs');
const views = require('../main/conversation/shared-requirement-view.cjs');

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'requirement-view-')), app = { getPath: () => root };
  const owner = identity(), other = identity('two');
  let active = owner;
  t.mock.method(require('../main/conversation/requirement-context'), 'cachedIdentity', () => active);
  t.mock.method(global, 'fetch', () => { throw Error('local history contacted Hub'); });
  const store = require('../main/conversation/replica-store.cjs').create(path.join(root, 'history.sqlite'));
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const history = require('../main/conversation/history-scope.cjs').create({ app, store, identityOf: () => active });
  const raw = { id: 'requirement', taskId: 'task', adapterId: 'qwen', taskTitle: 'Local task', workOwner: runtime.scope(owner),
    creator: { account: 'one', hub: owner.hub }, title: 'Private title', at: 100, count: 3, location: 'local', historyProtection: 'account' };
  const [row] = store.register([raw]);
  await partitions.ensure({ app, identity: owner, handle: { sessionId: row.id, historyRow: () => row, snapshot: () => ({messages: []}) },
    store, workRoot: () => root, assertCurrent() {} });
  const saved = store.saveDeviceHistory(row.id, { historyProtection: 'account',
    snapshot: { messages: [{ role: 'user', text: 'question', attachments: [{ path: '/private/file' }] },
      { role: 'assistant', blocks: [{ kind: 'thinking', text: 'private thought' }, { kind: 'text', text: 'answer' }] }],
    tools: [{ name: 'bash', result: 'private command result' }] }, coverage: { complete: true, sources: [] } },
    { expectedRevision: row.replicaRevision });
  assert.equal(saved.ok, true);
  active = other;
  return { app, store, history, row, root, setIdentity: value => { active = value; },
    actor: () => access.actor(app, active), async open(id) { return views.open({ app, store, id, actor: this.actor() }); } };
}

test('a desktop account on the same Hub opens local requirement history and cards without a Hub request or native execution', async t => {
  const f = await fixture(t);
  const { chats, localCatalog } = await f.history.page({ desktopRequirements: true });
  assert.deepEqual(chats.map(r => r.title), ['Private title']);
  const id = chats[0].id;
  assert.ok(views.isViewId(id)); assert.deepEqual(localCatalog.items.map(r => r.id), [id]);
  assert.equal((await f.history.page({})).chats.length, 0, 'the remote/account index never acquires the desktop viewer');
  const view = await f.open(id), value = view.snapshot();
  assert.equal(value.messages[0].text, 'question');
  assert.deepEqual(value.messages[1].blocks.map(b => b.text), ['private thought', 'answer']);
  assert.deepEqual(value.messages[0].attachments, [{ name: 'file' }]);
  assert.ok(value.execution.sharedRequirementRecords.some(r => r.id === 'task'));
  assert.equal(value.execution.canContinueOnDevice, false);
  assert.equal((await view.send()).accepted, false);
  assert.doesNotMatch(JSON.stringify(value), /private command result|\/private\/file/);
  assert.equal(global.fetch.mock.callCount(), 0);
  f.setIdentity({ ...identity('two'), hub: 'https://other.invalid' });
  assert.throws(() => view.snapshot(), /账号|服务/);
  assert.deepEqual((await f.history.page({ desktopRequirements: true })).chats, []);
  await assert.rejects(f.open(id), /当前账号/);
  f.setIdentity(null);
  await assert.rejects(f.open(id), /当前账号/);
});

test('a legacy local requirement with automatic memory and no partition still exposes its actual historical replies under the same Hub', async t => {
  const f = await fixture(t);
  const name = crypto.createHash('sha256').update(f.row.id).digest('hex') + '.json';
  fs.unlinkSync(path.join(f.root, 'requirement-chat-partitions', name));
  const dir = path.join(f.root, 'session-memory-bindings');
  fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, name), JSON.stringify({ owner: f.row.workOwner,
    hub: f.row.creator.hub, ids: [], historyProtection: 'account' }));
  // Cold direct navigation from a saved local project can precede sidebar discovery.
  const id = views.viewId(f.row.id);
  const direct = await f.open(id);
  assert.equal(direct.snapshot().messages.length, 2);
  const [listed] = (await f.history.page({ desktopRequirements: true })).chats;
  assert.equal(listed.id, id);
  const view = await f.open(listed.id);
  assert.equal(view.snapshot().messages[1].blocks[1].text, 'answer');
  assert.equal(global.fetch.mock.callCount(), 0);
  f.setIdentity(identity());
  assert.throws(() => view.snapshot(), /账号/);
  await assert.rejects(f.open(id), /当前账号/);
});

test('a local requirement draft with no task ID is readable without starting a runtime, while an automation-only form stays private', async t => {
  const f = await fixture(t), forms = require('../main/conversation/work-conversation-cards');
  const row = { ...f.row, id: 'form-draft', title: 'Draft', workOnly: true, nativeSessionStarted: false,
    taskId: '', count: 0, creator: null, workOwner: f.row.workOwner };
  f.store.register([row, { ...row, id: 'automation-draft' }]);
  for (const [id, actionId] of [[row.id, 'work.requirement.create'], ['automation-draft', 'work.automation.create']]) {
    const location = forms.location(f.app, id);
    fs.mkdirSync(path.dirname(location), { recursive: true });
    fs.writeFileSync(location, JSON.stringify({ version: 1, sessionId: id, owner: row.workOwner,
      cards: [{ id: 'form', actionId, state: { phase: 'draft', draft: { title: 'Draft task', note: 'Draft instructions' } } }] }));
    const bindings = path.join(f.root, 'session-memory-bindings');
    fs.mkdirSync(bindings, { recursive: true });
    fs.writeFileSync(path.join(bindings, path.basename(location)), JSON.stringify({ owner: row.workOwner, hub: f.row.creator.hub, ids: [] }));
  }
  const page = await f.history.page({ desktopRequirements: true });
  assert.ok(!page.chats.some(r => r.id === views.viewId('automation-draft')));
  const entry = page.chats.find(r => r.id === views.viewId(row.id));
  assert.ok(entry);
  const native = t.mock.fn(() => { throw Error('Tried to load a native archive for a form'); });
  const view = await views.open({ app: f.app, id: entry.id, actor: f.actor(), store: f.store, session: { historyEntry: native } });
  assert.deepEqual(view.snapshot().messages, []);
  assert.equal(view.snapshot().historyRecovery, undefined);
  assert.deepEqual(view.snapshot().execution.sharedRequirementRecords.map(r => [r.id, r.title, r.description]),
    [['', 'Draft task', 'Draft instructions']]);
  assert.equal(native.mock.callCount(), 0);
  assert.equal(global.fetch.mock.callCount(), 0);
});

test('historical deliverable labels use the recorded nested metadata and never expose paths or action handles', () => {
  const page = views.displayWindow({ snapshot: { messages: [], tools: [] }, localArtifactHistory: {
    items: [{ metadata: { name: 'output.html', relative: 'generated/output.html', title: 'Sky exploration',
      primary: true, submissionId: 'turn', actions: ['install'], path: '/private/dir' } },
      { metadata: { name: 'verification.png', processEvidence: true } }],
  } }, 100);
  assert.deepEqual(page.artifacts, [{ name: 'output.html', title: 'Sky exploration', submissionId: 'turn' }]);
});

test('a damaged form payload does not block an independently verified local transcript', async t => {
  const f = await fixture(t), id = views.viewId(f.row.id);
  t.mock.method(f.store, 'sharedRequirementCards', () => { throw Error('Damaged work-card payload'); });
  const snapshot = (await f.open(id)).snapshot();
  assert.equal(snapshot.messages[0].text, 'question');
  assert.deepEqual(snapshot.execution.sharedRequirementRecords, []);
  assert.equal(snapshot.execution.sharedRequirementCardsUnavailable, true);
});

test('the catalog and direct open reject inconsistent native owners and damaged legacy alias ownership', async t => {
  const f = await fixture(t), id = views.viewId(f.row.id), alias = 'retired-native';
  const listed = async () => (await f.history.page({ desktopRequirements: true })).chats.some(row => row.id === id);
  async function rejected() {
    assert.equal(await listed(), false);
    await assert.rejects(f.open(id), /当前账号/);
  }
  f.store.register([{ ...f.row, historyAliasIds: [alias], historyNativeOwners: [f.row.workOwner, f.actor().owner] }]);
  await rejected();
  f.store.register([{ ...f.row, historyAliasIds: [alias], historyNativeOwners: 'bad' }]);
  await rejected();
  f.store.register([{ ...f.row, historyAliasIds: [alias], historyNativeOwners: [f.row.workOwner] }]);
  const dir = path.join(f.root,'conversation-history-owners');
  const file = path.join(dir, crypto.createHash('sha256').update(alias).digest('hex') + '.json');
  fs.mkdirSync(dir, { recursive: true });
  const record = {version:1, sessionId:alias, owner:f.row.workOwner, hub:f.row.creator.hub};
  for (const invalid of [{...record, version:2}, {...record, sessionId:f.row.id}, {...record, owner:f.actor().owner}]) {
    fs.writeFileSync(file, JSON.stringify(invalid));
    await rejected();
  }
  fs.writeFileSync(file, '{');
  await rejected();
  fs.writeFileSync(file, JSON.stringify(record));
  assert.equal(await listed(), true);
  assert.equal((await f.open(id)).snapshot().messages.length, 2);
});

test('a legacy archive with conflicting owner evidence in the native bytes cannot be served', async t => {
  const f = await fixture(t), id = views.viewId(f.row.id);
  t.mock.method(f.store, 'sharedRequirementWindow', () => null);
  const reader = t.mock.method(require('../main/conversation/device-history-native.cjs'), 'read', ({guard}) => {
    guard({id:f.row.id,historyNativeOwners:[f.actor().owner]});
    throw Error('Archive ownership conflict was ignored');
  });
  await assert.rejects(views.open({app:f.app, id, actor:f.actor(), store:f.store, session:{}}), /当前账号/);
  assert.equal(reader.mock.callCount(), 1);
});

test('only source-matching local published outputs appear, anchored by the original turn even when filenames recur', async t => {
  const f = await fixture(t), receipts = require('../main/conversation/requirement-delivery-index.cjs');
  const { id, creator, workOwner } = f.row;
  const file = (attachment, turn, category, source = id) => ({ id: attachment, taskId: 'task', role: 'output',
    filename: 'results/report.html', sourceRef: 'conversation:' + source, evidenceMeta: {
      conversationId: source, identifier: turn, submissionId: turn, category, sha256: 'a'.repeat(64) } });
  receipts.save(f.app, creator.hub, workOwner, id, 'task', [file('a', 'first', 'primary'), file('b', 'second', 'primary'),
    file('c', 'first', 'supporting'), file('d', 'other', 'primary', 'other-source')], true);
  const saved = f.store.deviceHistory(id);
  f.store.saveDeviceHistory(id, { ...saved, localArtifactHistory: { items: [
    { metadata: { name: 'report.html', title: 'Also in the native archive', primary: true, submissionId: 'first' } },
    { metadata: { name: 'report.html', title: 'Different turn', primary: true, submissionId: 'third' } },
  ] } }, { expectedRevision: f.row.replicaRevision, expectedHistoryDigest: saved.digest });
  const view = await f.open(views.viewId(id));
  assert.deepEqual(view.snapshot().execution.sharedRequirementArtifacts.map(file => [file.name, file.submissionId]), [
    ['report.html', 'first'], ['report.html', 'second'], ['report.html', 'third'],
  ]);
  assert.doesNotMatch(JSON.stringify(view.snapshot().execution.sharedRequirementArtifacts), /sourceRef|results\/|sha256/);
  assert.equal(global.fetch.mock.callCount(), 0);
});

test('sharing keeps the newest receipt per task, turn and full relative path across delivery retries', async t => {
  const f = await fixture(t), receipts = require('../main/conversation/requirement-delivery-index.cjs');
  const {id, creator, workOwner} = f.row;
  const file = (taskId, name, turn, createdAt, letter) => ({id: letter, taskId, role:'output', filename:name, createdAt,
    sourceRef:'conversation:' + id, evidenceMeta:{conversationId:id, identifier:turn, category:'primary', sha256:letter.repeat(64)}});
  receipts.save(f.app, creator.hub, workOwner, id, 'first', [
    file('first','site/PAGE.html','turn',20,'a'), file('first','./site\\page.html','turn',10,'b'),
    file('first','alternative/PAGE.html','turn',30,'c'), file('first','site/PAGE.html','later',40,'d')]);
  receipts.save(f.app, creator.hub, workOwner, id, 'second', [file('second','site/PAGE.html','turn',50,'e')]);
  const labels = views.receiptLabels(f.app.getPath('userData'), creator.hub, workOwner, id);
  assert.deepEqual(labels.map(item => [item.name, item.submissionId, item.sha256[0]]), [
    ['PAGE.html','turn','a'], ['PAGE.html','turn','c'], ['PAGE.html','later','d'], ['PAGE.html','turn','e']]);
});
