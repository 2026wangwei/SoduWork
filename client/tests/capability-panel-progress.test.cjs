'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../components/panels/panels-capabilities.js'), 'utf8');

function setup(capabilities, services = {}) {
  const listeners = new Map();
  const context = {
    window: { addEventListener: (name, fn) => listeners.set(name, fn) },
    document: { getElementById: () => null },
    SoduWorkSkillCatalogSync: { runtimeApi: () => ({ capabilities }), runtimeMap: rows => new Map(rows) },
    ...services,
  };
  Object.assign(context.window, services, { SoduWorkSkillCatalogSync: context.SoduWorkSkillCatalogSync });
  vm.runInNewContext(source.replace('  window.openSkillPanel =', `
    window.fixture = {
      refreshRuntime, inventory: () => Array.from(runtimeSkills.keys()),
      load, loadCurrent, render, connectorDirectoryContext, setLoader: loader => { loadCurrent = loader; },
      renderEmptySkills(content) { data = { skills: [] }; renderSkills(content); }
    };
    window.openSkillPanel =`), context);
  return { api: context.window.fixture, listeners };
}

function connectorPanel() {
  const selection = {};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../components/panels/connector-selection.js'), 'utf8'), selection);
  const clicks = {}, reads = [], renders = [], writes = [];
  const panel = {
    classList: { contains: () => true, remove() {} }, contains: () => false,
    querySelector: selector => selector === '.sch-head' ? { querySelector: () => null } : null,
    querySelectorAll: () => ['plugins', 'connections'].map(tab => ({
      getAttribute: () => tab, addEventListener: (_, click) => { clicks[tab] = click; },
    })),
  };
  const nodes = { capPanel: panel, capBody: {}, capContent: { querySelector: () => null } };
  const { api, listeners } = setup(null, {
    document: { documentElement: { dataset: {} }, getElementById: id => nodes[id], querySelector: () => null },
    SoduWorkAPI: {
      taskStorageKey: () => 'fixture',
      myMcpServers: () => new Promise(resolve => reads.push(resolve)),
      selectMcpServers: changes => new Promise((resolve, reject) => writes.push({ changes, resolve, reject })),
    },
    SoduWorkConnectorSelection: selection.SoduWorkConnectorSelection,
    SoduWorkConnectorDirectory: { count: () => 0, render: (_, ctx) => renders.push(ctx.getMcp()), sync() {}, dispose() {} },
    SoduWorkSkillCatalogSync: { create: () => ({ sync() {}, stop() {} }) },
    SoduWorkCapabilityPlugins: { hasCompleteCatalog: () => false },
    SoduWorkPluginCatalogSync: { create: () => ({ start() {}, stop() {} }) },
  });
  api.render();
  return { clicks, reads, renders, writes, listeners, directory: api.connectorDirectoryContext };
}

const directory = name => ({ company: [{ id: 'shared', name }], enabledCompany: [], personal: [] });
const settle = () => new Promise(resolve => setImmediate(resolve));

test('connector tab entry reuses an active read and refreshes the catalog when revisited', async () => {
  const f = connectorPanel();
  const initial = f.directory().refresh();
  f.clicks.connections();
  assert.equal(f.reads.length, 1);
  f.reads[0](directory('first'));
  await initial;
  f.clicks.connections();
  assert.equal(f.reads.length, 1, 'clicking the active tab is not a new entry');
  f.clicks.plugins();
  f.clicks.connections();
  f.clicks.plugins();
  f.clicks.connections();
  assert.equal(f.reads.length, 2);
  f.reads[1](directory('published'));
  await settle();
  assert.equal(f.renders.at(-1).company[0].name, 'published');
  f.clicks.plugins();
  f.clicks.connections();
  const count = f.renders.length;
  f.reads[2](directory('published'));
  await settle();
  assert.equal(f.renders.length, count, 'unchanged results keep the mounted controls');
  assert.equal(f.writes.length, 0);
});

test('connector tab refresh cannot undo an edit or cross an account switch', async () => {
  const f = connectorPanel();
  const initial = f.directory().refresh();
  f.reads[0](directory('service'));
  await initial;
  f.clicks.connections();
  f.directory().onTagsSaved('company', 'shared', ['today']);
  f.reads[1](directory('stale'));
  await settle();
  assert.equal(f.directory().getMcp().company[0].tags[0], 'today');
  f.clicks.plugins();
  f.clicks.connections();
  f.listeners.get('soduwork-data-scope-changed')();
  const next = f.directory().refresh();
  f.reads[3](directory('new-account'));
  await next;
  f.reads[2](directory('old-account'));
  await settle();
  assert.equal(f.directory().getMcp().company[0].name, 'new-account');
});

test('a rejected selection can be discarded and reloaded without another write', async () => {
  const f = connectorPanel();
  const initial = f.directory().refresh();
  f.reads[0](directory('retired'));
  await initial;
  f.directory().toggle('company', 'retired');
  await settle();
  f.directory().discardAndRefresh();
  assert.equal(f.reads.length, 1, 'cannot discard an in-flight save');
  f.writes[0].reject(Object.assign(new Error('removed'), {status: 409}));
  await settle();
  const refresh = f.directory().discardAndRefresh();
  assert.equal(f.directory().state().pending, 0);
  assert.equal(f.directory().getMcp().enabledCompany.length, 0);
  f.reads[1](directory('replacement'));
  await refresh;
  assert.equal(f.directory().getMcp().company[0].name, 'replacement');
  assert.equal(f.writes.length, 1);
});

test('entering connectors preserves a failed selection until an explicit save retry', async () => {
  const f = connectorPanel();
  const initial = f.directory().refresh();
  f.reads[0](directory('service'));
  await initial;
  f.clicks.connections();
  f.directory().toggle('company', 'service');
  await settle();
  f.writes[0].reject(new Error('offline'));
  f.reads[1](directory('stale'));
  await settle();
  f.clicks.plugins();
  f.clicks.connections();
  await settle();
  assert.equal(f.writes.length, 1);
  assert.equal(f.reads.length, 2);
  assert.equal(f.directory().state().error, 'offline');
  assert.equal(f.directory().getMcp().enabledCompany[0], 'service');
  const retry = f.directory().retry();
  await settle();
  assert.equal(f.writes.length, 2);
  f.writes[1].resolve({ ...directory('service'), enabledCompany: ['service'] });
  assert.equal(await retry, true);
  assert.equal(f.directory().state().pending, 0);
});

test('the panel waits for a bound account before loading skills and connections', async () => {
  let user = null, visible = true, reads = 0, applied = 0, skillReads = 0, skillUpdates = 0;
  const panel = { classList: { contains: () => visible } };
  const { api, listeners } = setup(null, {
    document: { getElementById: id => id === 'capPanel' ? panel : null, querySelector: () => null },
    SoduWorkAPI: {
      clientAuthSnapshot: () => ({ user }),
      capabilityCatalog: async () => { skillReads++; return { skills: [] }; },
      myMcpServers: async () => { reads++; return { personal: [] }; },
    },
    SoduWorkSkillCatalogSync: { create: () => ({ sync() { skillUpdates++; } }) },
    SoduWorkConnectorSelection: { create: () => ({
      flush: async () => true, replace: () => { applied++; },
    }) },
  });
  await api.loadCurrent('skills');
  await api.loadCurrent('connections');
  assert.equal(skillReads, 0);
  assert.equal(reads, 0);
  const auth = listeners.get('soduwork-device-auth');
  auth({ detail: { user: { id: 'event-only' } } });
  assert.equal(skillReads, 0);
  assert.equal(reads, 0);
  user = { id: 'signed-in' };
  auth();
  auth();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 1);
  assert.equal(applied, 1);
  assert.equal(skillReads, 1);
  assert.equal(skillUpdates, 1);
  user = null;
  await api.loadCurrent('skills');
  await api.loadCurrent('connections');
  visible = false;
  user = { id: 'next' };
  auth();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 1, 'a hidden panel must not load on sign-in');
  assert.equal(skillReads, 1, 'a hidden panel must not load skills on sign-in');
});

test('skills renders a section with a real zero even before the runner replies', () => {
  const { api } = setup();
  const content = { querySelectorAll: () => [] };
  api.renderEmptySkills(content);
  assert.match(content.innerHTML, /可用技能/);
  assert.match(content.innerHTML, /<em>0 项<\/em>/);
});

test('a slow initial runtime response cannot overwrite a newer forced refresh', async () => {
  let finishInitial;
  const { api } = setup(options => options?.force
    ? Promise.resolve([['new', {}]])
    : new Promise(resolve => { finishInitial = resolve; }));
  const initial = api.refreshRuntime(false);
  await api.refreshRuntime(true);
  finishInitial([['old', {}]]);
  await initial;
  assert.deepEqual(Array.from(api.inventory()), ['new']);
});

test('switching scope discards an outstanding runtime response', async () => {
  let finish;
  const { api, listeners } = setup(() => new Promise(resolve => { finish = resolve; }));
  const pending = api.refreshRuntime(true);
  listeners.get('soduwork-data-scope-changed')();
  finish([['old-account', {}]]);
  await pending;
  assert.deepEqual(Array.from(api.inventory()), []);
});

for (const event of ['soduwork:plugins-changed', 'soduwork-plugin-policy', 'soduwork-locale-change']) {
  test(event + ' lets a reopened page load fresh data while an invalidated request is pending', async () => {
    const { api, listeners } = setup();
    const pending = [];
    api.setLoader(() => new Promise(resolve => pending.push(resolve)));
    const old = api.load();
    assert.equal(api.load(), old, 'normal opens coalesce');
    for (let i = 0; i < 100; i++) listeners.get(event)({ type: event });
    assert.equal(pending.length, 1, 'hidden invalidations perform no background fetch');
    const fresh = api.load();
    assert.notEqual(fresh, old);
    assert.equal(pending.length, 2);
    pending[0](); await old;
    assert.equal(api.load(), fresh, 'stale completion cannot clear a newer request');
    pending[1](); await fresh;
  });
}
