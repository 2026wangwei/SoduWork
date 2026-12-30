'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { EventEmitter } = require('node:events');
const reader = require('../main/work-preview-app-reader.cjs');
const owner = require('../main/work-preview-app-owner.cjs');
const packages = require('../main/app-package-pages.cjs');
const personal = require('../main/personal-plugins');
const settings = require('../main/app-settings-store.cjs');
const recipient = { readPage: () => assert.fail('Unexpected connector dispatch') };
const { draft } = require('../e2e/fixtures/connector-page.cjs');
const request = { slot: 'projects', tool: 'list_projects', args: { limit: 3 } };
const result = { ok: true, value: { rows: [{ data: { title: 'Sample' } }] } };

function fixture(t, body = draft()) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-connector-page-'));
  const app = { getPath: () => root };
  const prior = process.env.SODUWORK_CONNECTOR_PAGE_READS;
  process.env.SODUWORK_CONNECTOR_PAGE_READS = '1';
  let account = 'synthetic/one', serve;
  settings.configure({ app, ownerOf: () => account, safeStorage: {
    isEncryptionAvailable: () => true, encryptString: text => Buffer.from(text),
    decryptString() { throw Error('Reader must not decrypt page settings'); },
  } });
  t.after(() => {
    if (prior === undefined) delete process.env.SODUWORK_CONNECTOR_PAGE_READS;
    else process.env.SODUWORK_CONNECTOR_PAGE_READS = prior;
    settings.configure(undefined);
    fs.rmSync(root, { recursive: true, force: true });
  });
  const pluginId = personal.create(app, body).plugin.pluginId;
  const deps = { app, readConnectorPage: input => recipient.readPage(input), identityOf: () => ({ account }), session: { fromPartition: () => ({
    setPermissionRequestHandler() {}, setPermissionCheckHandler() {},
    protocol: { handle(_scheme, handler) { serve = handler; } },
  }) } };
  const open = () => packages.prepare(deps, { pluginId, contributionId: 'main' });
  const principal = () => reader.principal(app, pluginId, 'main');
  const changeOwner = value => { account = value; };
  const document = async () => {
    const page = await open();
    const frame = { url: page.url }, wc = Object.assign(new EventEmitter(), {
      mainFrame: frame, getURL: () => frame.url, isDestroyed: () => false,
    });
    const item = { id: 'primary', view: { webContents: wc }, appBridge: page.bridge,
      appWindowRoot: { id: 'primary', appTabs: { active: () => item } } };
    owner.capture(item, deps);
    reader.bind(wc, page.readerPin);
    const commit = (url = page.url, status = 200) => wc.emit('did-navigate', {}, url, status);
    const read = (senderFrame = frame, signal) =>
      reader.read(item, { sender: wc, senderFrame }, request, deps, () => true, signal);
    return { page, frame, wc, item, commit, read };
  };
  return { app, pluginId, open, principal, changeOwner, document, fetch: url => serve(new Request(url)) };
}

test('package review is opt-in, local, owner-bound, single-capability and exact-entry only', async t => {
  const f = fixture(t);
  const pin = f.principal();
  assert.deepEqual(Object.keys(pin).sort(), ['digest', 'id', 'kind', 'origin']);
  assert.equal(pin.kind, 'page');
  assert.match(pin.digest, /^[0-9a-f]{64}$/);
  assert.throws(() => reader.principal(f.app, f.pluginId, 'other'));
  const packaged = await f.open();
  assert.deepEqual(packaged.readerPin.principal, pin);
  assert.equal(packaged.partition, 'sw-reader-' + pin.digest);
  assert.match((await f.fetch(packaged.url)).headers.get('content-security-policy'), /default-src 'none'/);
  assert.equal((await f.fetch(pin.origin + '/_app-files/dynamic.js')).status, 403);
  f.changeOwner('synthetic/two');
  assert.notEqual(f.principal().digest, pin.digest);
  assert.equal((await f.fetch(packaged.url)).status, 403);
  f.changeOwner('');
  assert.equal((await f.open()).readerPin, undefined);
  f.changeOwner('synthetic/one');
  delete process.env.SODUWORK_CONNECTOR_PAGE_READS;
  assert.equal((await f.open()).readerPin, undefined);
});

test('an app with an enterprise source in an older version cannot receive a personal reader pin', t => {
  const f = fixture(t);
  assert.ok(f.principal());
  const file = path.join(f.app.getPath('userData'), 'personal-plugins.json');
  const catalog = JSON.parse(fs.readFileSync(file));
  const plugin = catalog.plugins.find(item => item.id === f.pluginId);
  const previous = structuredClone(plugin.versions[0]);
  previous.version = previous.body.version = '0.9.0';
  previous.body.sourcePluginId = 'enterprise-source';
  plugin.versions.push(previous);
  fs.writeFileSync(file, JSON.stringify(catalog));
  assert.throws(f.principal, /不符合本地连接器只读条件/);
});

test('mixed grants, external sources and declared network media never receive page pins', async t => {
  const mixed = draft();
  mixed.ui.contributions[0].source.bridge.capabilities.push('context.read');
  const f = fixture(t, mixed);
  assert.throws(f.principal);
  assert.equal((await f.open()).readerPin, undefined);
  const body = draft();
  const source = body.ui.contributions[0].source;
  source.mediaUrls = ['https://assets.example.org/project.jpg'];
  body.version = '1.0.1';
  personal.create(f.app, body);
  assert.throws(f.principal);
  Object.assign(source, { type: 'external', url: 'https://app.example.org/' });
  delete source.entry;
  delete source.mediaUrls;
  assert.throws(() => personal.create(f.app, body), /包内/);
});

test('a reviewed document must commit successfully and retain the primary frame and bridge', async t => {
  const f = fixture(t);
  const { page, read, frame, item, wc, commit } = await f.document();
  const mock = t.mock.method(recipient, 'readPage', async () => result);
  assert.equal((await read()).ok, false);
  commit(page.url, 403);
  assert.equal((await read()).ok, false);
  commit(page.url + '?alias');
  assert.equal((await read()).ok, false);
  commit();
  assert.equal((await read({ url: page.url })).ok, false);
  frame.url = page.url + '/extra';
  assert.equal((await read()).ok, false);
  frame.url = page.url;
  const origin = item.appBridge.origin;
  item.appBridge.origin = 'https://other.invalid';
  assert.equal((await read()).ok, false);
  item.appBridge.origin = origin;
  wc.mainFrame = { url: page.url };
  assert.equal((await read()).ok, false);
  wc.mainFrame = frame;
  assert.equal(mock.mock.callCount(), 0);
  assert.deepEqual(await read(), result);
  assert.equal(mock.mock.callCount(), 1);
  wc.emit('did-start-navigation');
  assert.equal((await read()).ok, false);
});

test('bridge cancellation stops its own read without retiring the installed document', async t => {
  const { read, commit, frame } = await fixture(t).document();
  commit();
  const bridge = new AbortController();
  const release = Promise.withResolvers();
  let lease;
  const mock = t.mock.method(recipient, 'readPage', input => {
    lease = input;
    return release.promise;
  });
  const pending = read(frame, bridge.signal);
  assert.equal(lease.current(), true);
  bridge.abort();
  assert.equal(lease.signal.aborted, true);
  assert.equal(lease.current(), false);
  release.resolve(result);
  assert.equal((await pending).ok, false);
  assert.equal((await read(frame, bridge.signal)).ok, false);
  assert.equal(mock.mock.callCount(), 1);
  assert.deepEqual(await read(frame, new AbortController().signal), result);
  assert.equal(mock.mock.callCount(), 2);
});

for (const mode of ['navigation', 'renderer exit', 'closed', 'settings', 'reinstall', 'modified content', 'account', 'disabled']) {
  test('deny a second read and discard a pending result after ' + mode, async t => {
    const f = fixture(t);
    const { read, commit, wc } = await f.document();
    const pin = f.principal();
    let resolve, lease;
    t.mock.method(recipient, 'readPage', input => {
      lease = input;
      return new Promise(done => { resolve = done; });
    });
    commit();
    const pending = read();
    assert.equal(lease.current(), true);
    assert.deepEqual(lease.principal, pin);
    assert.equal((await read()).ok, false);
    switch (mode) {
      case 'navigation': wc.emit('did-start-navigation'); break;
      case 'renderer exit': wc.emit('render-process-gone'); break;
      case 'closed': wc.emit('destroyed'); break;
      case 'account': f.changeOwner('other/user'); break;
      case 'disabled': delete process.env.SODUWORK_CONNECTOR_PAGE_READS; break;
      case 'settings': settings.update({ pluginId: f.pluginId, origin: pin.origin }, { values: { theme: 'light' } }); break;
      case 'reinstall': personal.create(f.app, draft()); break;
      case 'modified content': {
        const file = path.join(f.app.getPath('userData'), 'personal-plugins.json');
        const state = JSON.parse(fs.readFileSync(file, 'utf8'));
        state.plugins[0].versions[0].body.resources[0].content = Buffer.from('Changed').toString('base64');
        fs.writeFileSync(file, JSON.stringify(state));
      }
    }
    if (['navigation', 'renderer exit', 'closed'].includes(mode)) assert.equal(lease.signal.aborted, true);
    if (['settings', 'reinstall', 'modified content', 'account'].includes(mode)) assert.notEqual(f.principal().digest, pin.digest);
    assert.equal(lease.current(), false);
    resolve(result);
    const reply = await pending;
    assert.equal(reply.ok, false);
    assert.equal(reply.value, undefined);
  });
}

test('public SDK and the forwarding parent both refuse connector requests from child frames', async () => {
  const source = fs.readFileSync(require.resolve('../sdk/soduwork-app.js'), 'utf8');
  const origin = 'https://page.example', frame = { postMessage: assert.fail };
  let receive;
  const window = { soduWorkAppBridge: { request: assert.fail }, addEventListener(name, fn) { if (name === 'message') receive = fn; } };
  window.parent = window;
  const run = target => require('node:vm').runInNewContext(source, {
    window: target, location: { origin, href: origin + '/' }, URL,
    document: { referrer: origin, querySelectorAll: () => [{ src: origin, contentWindow: frame }] },
  });
  run(window);
  await receive({ source: frame, origin, data: { channel: 'soduwork.app/v1', type: 'request',
    id: 'read', method: 'connector.read', params: request } });
  const child = { parent: window, addEventListener() {} };
  run(child);
  await assert.rejects(child.soduWorkApp.connector.read(request), /顶层/);
});

test('strict request shape rejects caller, transport, credential, reference and unbounded input fields', () => {
  const contract = require('../main/soduwork-app-bridge-contract.cjs');
  const normalize = params => contract.normalizeRequest({ id: 'r', method: 'connector.read', params }).params;
  assert.deepEqual(normalize(request), request);
  for (const change of [{ principal: {} }, { url: 'https://example.org' }, { ref: 'r' }, { token: 'secret' },
    { slot: '#projects' }, { tool: 'other.tool' }, { args: { limit: 1.5 } }, { args: { token: 1 } },
    { args: { data: {} } }, { args: [] }, { args: new Date() }, { args: { principal: 1 } }, { args: { constructor: 1 } }, { args: { limit: Infinity } },
    { args: Object.fromEntries(Array.from({ length: 17 }, (_, i) => ['a' + i, i])) }]) {
    assert.throws(() => normalize({ ...request, ...change }));
  }
});
