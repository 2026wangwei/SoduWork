'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { EventEmitter } = require('node:events');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { Context } = require('@cordisjs/core');
const { mount } = require('../main/connector-platform/installer.cjs');
const { connectionScope } = require('../main/platform-connections/runtime.cjs');
const { vault } = require('../main/personal-connectors/vault.cjs');
const journal = require('../main/conversation/file-change-journal');
const history = require('../main/conversation/device-history-artifacts.cjs');
const storage = require('../main/conversation/device-artifact-archive.cjs');
const versions = require('../main/conversation/artifact-versions.cjs');
const runtime = require('../main/conversation/artifact-runtime');
const drafts = require('../main/conversation/connector-draft.cjs');
const examples = path.resolve(__dirname, '../../docs/superpowers/plans/connector-platform');
const fixture = name => fs.readFileSync(path.join(examples, name + '.connector.json'));
const product = fixture('ppm.product-only');
const erp = fixture('erp');

function actor(uid, clientId = 'example-device', hub = 'https://hub.example.invalid') {
  const iat = Math.floor(Date.now() / 1000);
  const claims = JSON.stringify({ uid, cid: clientId, typ: 'device', iat, exp: iat + 1800 });
  return { hub, clientId, session: Buffer.from(claims).toString('base64url') + '.' + 'a'.repeat(64) };
}

function setup(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'definition-')));
  const cwd = path.join(root, 'chat'), profile = path.join(root, 'profile');
  fs.mkdirSync(cwd);
  fs.mkdirSync(profile);
  const app = { getPath: () => profile };
  const state = { identity: actor('alice'), auth: new AbortController(), time: 10, enabled: true,
    path: path.join(root, 'connector.json'), unlocked: true };
  fs.writeFileSync(state.path, product);
  const keys = new Map();
  const safeStorage = {
    isEncryptionAvailable: () => state.unlocked,
    encryptString(value) { const key = randomUUID(); keys.set(key, value); return Buffer.from(key); },
    decryptString(value) { return keys.get(value.toString()); },
  };
  const identityOf = () => state.identity;
  const ipc = new Map();
  const ipcMain = {
    handle(key, handler) { assert.equal(ipc.has(key), false); ipc.set(key, handler); },
    removeHandler(key) { ipc.delete(key); },
  };
  const sender = new EventEmitter();
  sender.isDestroyed = () => false;
  sender.getURL = () => pathToFileURL(path.resolve(__dirname, '../desk.html')).href;
  sender.mainFrame = {};
  const win = { webContents: sender, isDestroyed: () => false };
  const event = { sender, senderFrame: sender.mainFrame };
  const BrowserWindow = { fromWebContents: () => win };
  const dialog = { showOpenDialog: async () => ({ canceled: false, filePaths: [state.path] }) };
  const handle = { id: 'studio', cwd, attachedWindow: win, adapterId: 'pi', inFlight: () => false };
  const session = { get: ref => ref === handle.id ? handle : undefined };
  const context = new Context();
  const options = { app, identityOf, safeStorage, context, session, ipcMain, BrowserWindow, dialog,
    signalOf: () => state.auth.signal, enabled: () => state.enabled, now: () => state.time };
  const start = () => mount(options);
  const scope = start();
  t.after(async () => { await context.stop(); fs.rmSync(root, { recursive: true, force: true }); });
  const expected = { uid: 'alice', hub: state.identity.hub, clientId: state.identity.clientId };
  const invoke = (action, input = {}, auth = expected) => ipc.get('connector-definitions')(event, action, input, auth);
  const directory = () => path.join(profile, 'platform-connections', 'definitions');
  const file = () => path.join(directory(), connectionScope(state.identity) + '.bin');
  const saved = () => fs.existsSync(file());
  const list = async () => (await invoke('list')).items;
  const install = ticket => invoke('install', { ticket });
  return { state, scope, start, context, app, cwd, profile, expected, sender, event, handle, session, ipc, dialog,
    list, invoke, saved, file, install, legacy: vault(options) };
}

test('manual preflight cannot write, grant, echo raw prose or enable a legacy connection', async t => {
  const f = setup(t);
  const result = await f.invoke('choose', { path: '/not-an-input', enabled: true });
  assert.equal(result.ok, true);
  assert.deepEqual(result.summary.configuration, ['managedPolicy', 'userOAuth']);
  assert.equal(result.summary.enabled, false);
  assert.deepEqual(result.summary.tools, ['product_list']);
  assert.doesNotMatch(JSON.stringify(result), /unresolved|\.json|example-device|members|purpose/);
  assert.equal(f.saved(), false);
  assert.equal((await f.invoke('cancel', { ticket: result.ticket })).ok, true);
  assert.equal((await f.install(result.ticket)).ok, false);
  assert.deepEqual(await f.list(), []);
  assert.equal(f.saved(), false);
  assert.equal((await f.invoke('install', { definition: result.summary.definition })).ok, false);
  const next = await f.invoke('choose');
  const attempts = await Promise.all([f.install(next.ticket), f.install(next.ticket)]);
  assert.equal(attempts.filter(row => row.ok).length, 1);
  const { summary } = attempts.find(row => row.ok);
  assert.ok(summary.installationId);
  assert.equal(summary.definition, result.summary.definition);
  assert.equal(summary.enabled, false);
  assert.deepEqual(await f.list(), [summary]);
  assert.doesNotMatch(fs.readFileSync(f.file(), 'utf8'), /example\.ppm|product_list|userOAuth/);
  assert.deepEqual(f.legacy.read(connectionScope(f.state.identity)).entries, []);
  assert.equal((await f.invoke('choose')).code, 'DUPLICATE_ID');
  fs.writeFileSync(f.state.path, fixture('ppm.extended'));
  assert.equal((await f.invoke('choose')).code, 'DUPLICATE_ID');
  assert.deepEqual(await f.list(), [summary]);
  assert.equal((await f.invoke('enable', { installationId: summary.installationId })).ok, false);
});

test('the directory survives a remount and rollback still permits listing and removal', async t => {
  const f = setup(t);
  fs.writeFileSync(f.state.path, erp);
  const reply = await f.invoke('choose');
  assert.deepEqual(reply.summary.configuration, ['target', 'personalKey']);
  const { summary } = await f.install(reply.ticket);
  assert.equal(summary.enabled, false);
  const pending = f.ipc.get('connector-definitions');
  await f.scope.dispose();
  assert.equal(f.ipc.size, 0);
  assert.equal((await pending(f.event, 'list', {}, f.expected)).ok, false);
  f.start();
  f.state.enabled = false;
  assert.equal((await f.invoke('choose')).code, 'IMPORT_DISABLED');
  assert.deepEqual(await f.list(), [summary]);
  assert.equal((await f.invoke('remove', { installationId: summary.id })).ok, false);
  assert.equal((await f.invoke('remove', { installationId: summary.installationId })).ok, true);
  assert.deepEqual(await f.list(), []);
  f.state.enabled = true;
  const second = await f.install((await f.invoke('choose')).ticket);
  assert.notEqual(second.summary.installationId, summary.installationId);
  assert.equal((await f.invoke('remove', { installationId: summary.installationId })).ok, false);
  assert.deepEqual(await f.list(), [second.summary]);
});

test('recheck the reviewed file bytes even if the portable digest has not changed', async t => {
  const f = setup(t);
  const prior = await f.invoke('choose');
  fs.appendFileSync(f.state.path, ' ');
  assert.equal((await f.install(prior.ticket)).code, 'STALE_REVIEW');
  assert.equal(f.saved(), false);
  const changed = await f.invoke('choose');
  assert.equal(changed.summary.definition, prior.summary.definition);
  fs.writeFileSync(f.state.path, erp);
  assert.equal((await f.install(changed.ticket)).ok, false);
  assert.equal((await f.install(changed.ticket)).ok, false);
  const first = await f.invoke('choose');
  const last = await f.invoke('choose');
  assert.equal((await f.install(first.ticket)).ok, false);
  f.state.time += 300000;
  assert.equal((await f.install(last.ticket)).ok, false);
  assert.equal(f.saved(), false);
});

test('reloading the desktop page invalidates both pending and consumed confirmations', async t => {
  const f = setup(t);
  const review = await f.invoke('choose');
  f.sender.emit('did-navigate');
  assert.equal((await f.install(review.ticket)).code, 'STALE_REVIEW');
  const next = await f.invoke('choose');
  const writing = f.install(next.ticket);
  f.sender.emit('did-navigate');
  assert.equal((await writing).code, 'STALE_REVIEW');
  assert.equal(f.saved(), false);
  assert.equal(f.sender.listenerCount('did-navigate'), 0);
});

test('stale snapshots, locked storage and invalid input leave the vault untouched', async t => {
  const f = setup(t);
  const preflight = await f.invoke('choose');
  f.state.unlocked = false;
  assert.equal((await f.install(preflight.ticket)).code, 'STORAGE_UNAVAILABLE');
  f.state.unlocked = true;
  const link = f.state.path + '.json';
  fs.linkSync(f.state.path, link);
  assert.equal((await f.invoke('choose')).ok, false);
  fs.unlinkSync(link);
  const spec = JSON.parse(product);
  spec.tools[0].purpose = 'Read from https://private.example.invalid';
  fs.writeFileSync(f.state.path, JSON.stringify(spec));
  const refusal = await f.invoke('choose');
  assert.equal(refusal.code, 'PRIVATE_DATA');
  assert.doesNotMatch(JSON.stringify(refusal), /private|\.invalid/);
  fs.writeFileSync(f.state.path, Buffer.alloc(1024 * 1024 + 1));
  assert.equal((await f.invoke('choose')).code, 'LIMIT_EXCEEDED');
  f.dialog.showOpenDialog = async () => ({ canceled: true });
  assert.equal((await f.invoke('choose')).code, 'CANCELLED');
  assert.equal(f.saved(), false);
});

test('denies inactive identities, other frames, reauthentication and stale UI', async t => {
  const f = setup(t);
  f.event.senderFrame = {};
  assert.equal((await f.invoke('choose')).code, 'SCOPE_DENIED');
  f.event.senderFrame = f.sender.mainFrame;
  const old = await f.invoke('choose');
  f.state.auth.abort();
  f.state.auth = new AbortController();
  assert.equal((await f.install(old.ticket)).ok, false);
  const next = await f.invoke('choose');
  f.event.senderFrame = f.sender.mainFrame = {};
  assert.equal((await f.install(next.ticket)).ok, false);
  f.state.identity = actor('bob');
  assert.equal((await f.invoke('list')).ok, false);
  assert.equal((await f.invoke('install', { ticket: next.ticket }, { ...f.expected, uid: 'bob' })).ok, false);
  assert.equal(f.saved(), false);
  f.state.identity = actor('alice');
  const review = await f.invoke('choose');
  const attempt = f.install(review.ticket);
  f.state.identity = actor('bob');
  assert.equal((await attempt).ok, false);
  f.state.identity = actor('alice');
  assert.equal(f.saved(), false);
  f.dialog.showOpenDialog = async () => {
    f.state.auth.abort();
    return { canceled: false, filePaths: [f.state.path] };
  };
  assert.equal((await f.invoke('choose')).ok, false);
});

test('a disabled package stays private to its account, Hub origin and device', async t => {
  const f = setup(t);
  const original = f.state.identity;
  const { summary } = await f.install((await f.invoke('choose')).ticket);
  for (const [uid, client, hub] of [['bob'], ['alice', 'other'], ['alice', undefined, 'https://b.example.invalid']]) {
    const id = f.state.identity = actor(uid, client, hub);
    const expected = { uid, hub: id.hub, clientId: id.clientId };
    assert.deepEqual((await f.invoke('list', {}, expected)).items, []);
    assert.equal((await f.invoke('remove', { installationId: summary.installationId }, expected)).ok, false);
  }
  f.state.identity = original;
  assert.deepEqual(await f.list(), [summary]);
  fs.writeFileSync(f.file(), '{"version":2}');
  assert.equal((await f.invoke('list')).ok, false);
  assert.equal((await f.invoke('choose')).ok, false);
  assert.equal(fs.readFileSync(f.file(), 'utf8'), '{"version":2}');
});

function studio(t) {
  const f = setup(t);
  const before = process.env.SODUWORK_CONNECTOR_IMPORT;
  process.env.SODUWORK_CONNECTOR_IMPORT = '1';
  t.after(() => {
    if (before === undefined) delete process.env.SODUWORK_CONNECTOR_IMPORT;
    else process.env.SODUWORK_CONNECTOR_IMPORT = before;
  });
  let previous;
  runtime.bindTurnArchives(f.handle, () => versions.readers(f.profile, f.handle.id, previous.archive, () => {}));
  async function deliver(i, bytes, flags = {}) {
    const snap = await journal.snapshot(f.cwd);
    fs.writeFileSync(path.join(f.cwd, 'connector.json'), bytes);
    const files = journal.compare(snap, await journal.snapshot(f.cwd), { turnId: 'turn-' + i });
    const captured = await history.capture({ row: f.handle, previous, verifiedTurn: true,
      journal: { ...files, userMessageIndex: i, mcpStudio: true, ...flags } });
    previous = await storage.preserve(f.profile, f.handle.id, captured, previous, () => {});
    return (await runtime.viewSnapshotAsync(f.handle)).items.filter(item => item.connectorDraft);
  }
  const review = item => f.invoke('review', { ref: f.handle.id, target: item.artifactId, revision: item.versionHash });
  return { ...f, deliver, review };
}

test('Studio and manual import use one validator, with no earlier validation or legacy credential handoff', async t => {
  const f = studio(t);
  const module = require('../main/connector-platform/declaration.cjs');
  const check = t.mock.method(module, 'preflight');
  assert.deepEqual(await f.deliver(0, product, { mcpStudio: false }), []);
  assert.deepEqual(await f.deliver(1, 'malformed', { failedTurn: true }), []);
  const [invalid] = await f.deliver(2, '{');
  assert.deepEqual(invalid.connectorDraft, { type: 'declaration' });
  assert.equal(check.mock.callCount(), 0);
  assert.equal((await f.review(invalid)).ok, false);
  const [item] = await f.deliver(3, product);
  assert.deepEqual(item.connectorDraft, { type: 'declaration' });
  assert.equal(await drafts.read(f.session, f.handle.id, item.artifactId, item.versionHash), undefined);
  assert.equal((await f.review({ ...item, versionHash: '0'.repeat(64) })).ok, false);
  const manual = await f.invoke('choose');
  const fromCard = await f.review(item);
  assert.deepEqual(fromCard.summary, manual.summary);
  assert.ok(fromCard.ticket);
  assert.equal(f.saved(), false);
  const installed = await f.install(fromCard.ticket);
  assert.equal(installed.summary.definition, manual.summary.definition);
  assert.deepEqual(await f.list(), [installed.summary]);
});

test('a newer Studio receipt or a detached session invalidates the existing card', async t => {
  const f = studio(t);
  const [first] = await f.deliver(0, product);
  const pending = await f.review(first);
  assert.ok(pending.ticket);
  const [latest] = await f.deliver(1, erp);
  assert.equal((await f.install(pending.ticket)).ok, false);
  assert.equal((await f.review(first)).ok, false);
  const last = await f.review(latest);
  assert.ok(last.ticket);
  f.handle.detached = true;
  assert.equal((await f.install(last.ticket)).ok, false);
  assert.equal(f.saved(), false);
});

test('Studio switch rechecks archived version, deadline, session and incompatible changes before commit', async t => {
  const f = studio(t);
  const flag = 'SODUWORK_CONNECTOR_UPGRADES';
  const previous = process.env[flag];
  process.env[flag] = '1';
  t.after(() => { if (previous === undefined) delete process.env[flag]; else process.env[flag] = previous; });
  const { summary } = await f.install((await f.invoke('choose')).ticket);
  const newer = JSON.parse(fixture('ppm'));
  for (const [draft, code] of [
    [{ ...newer, version: summary.version }, 'VERSION_NOT_INCREASED'],
    [{ ...JSON.parse(erp), id: summary.id, version: newer.version }, 'UPGRADE_INCOMPATIBLE'],
    [{ ...JSON.parse(fixture('observations.mcp')), id: summary.id }, 'UPGRADE_INCOMPATIBLE'],
  ]) {
    fs.writeFileSync(f.state.path, JSON.stringify(draft));
    assert.equal((await f.invoke('choose')).code, code);
  }
  const [item] = await f.deliver(0, fixture('ppm'));
  let latest;
  for (const between of [
    () => { f.state.time += 300000; },
    () => { f.handle.detached = true; },
    async () => { [latest] = await f.deliver(1, fixture('ppm.extended')); },
  ]) {
    const review = await f.review(item);
    assert.equal(review.upgrade.requiresBinding, false);
    f.dialog.showMessageBox = async () => { await between(); return { response: 1 }; };
    assert.equal((await f.invoke('upgrade', { ticket: review.ticket })).code, 'STALE_REVIEW');
    f.handle.detached = false;
    assert.deepEqual(await f.list(), [summary]);
  }
  f.dialog.showMessageBox = async () => ({ response: 1 });
  const review = await f.review(latest);
  const result = await f.invoke('upgrade', { ticket: review.ticket });
  assert.equal(result.ok, true);
  assert.deepEqual(await f.list(), [result.summary]);
  assert.notEqual(result.summary.installationId, summary.installationId);
  assert.equal(result.summary.definition, review.summary.definition);
  assert.equal(result.summary.enabled, false);
  assert.equal((await f.invoke('remove', { installationId: summary.installationId })).ok, false);
  assert.deepEqual(await f.list(), [result.summary]);
  assert.equal((await f.invoke('remove', { installationId: result.summary.installationId })).ok, true);
  assert.deepEqual(await f.list(), []);
});

test('Studio makes read schemas available only for the opt-in author flow', t => {
  const f = studio(t);
  const maker = require('../main/mcp-studio-plugin');
  const names = () => maker.body(f.app).resources.map(resource => resource.path);
  assert.match(maker.body(f.app).instructions, /跳过 SKILL\.md.*不运行 mcp-config\.cjs.*outputs\/connector-v1\/connector\.json/);
  for (const name of ['mcp', 'rest']) assert.ok(names().includes('references/mcp-studio/' + name + '-read.schema.json'));
  delete process.env.SODUWORK_CONNECTOR_IMPORT;
  assert.ok(!names().some(name => name.endsWith('.schema.json')));
  assert.doesNotMatch(maker.body(f.app).instructions, /connector-v1\/connector\.json|仅旧配置流程适用/);
});
