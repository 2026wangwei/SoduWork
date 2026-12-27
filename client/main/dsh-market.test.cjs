'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const { catalog } = require('./desktop-plugins/dsh-market-catalog.cjs');
const { createMarket, owner } = require('./desktop-plugins/dsh-market.cjs');

async function temporary(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'sw-market-test-'));
  t.after(() => fs.rm(home, { recursive: true, force: true, maxRetries: 3 }));
  return home;
}

test('the latest verified snapshot survives offline, rejects changed sources and invalid refreshes', async t => {
  const home = await temporary(t);
  const source = 'https://catalog.example/index.json';
  const signal = new AbortController().signal;
  let bytes = Buffer.from('{"title":"Testing"}');
  const open = () => catalog({ home, download: () => bytes, createIndex: async ({ data }) => ({
    search: () => ({ title: data.title, items: [] }), resolve: (name, version) => ({ name, version }),
  }) });
  const first = open();
  const a = await first.refresh({ source }, signal);
  assert.equal((await open().search()).title, 'Testing');
  const b = await first.refresh({ source: 'https://another.example/index.json' }, signal);
  assert.notEqual(a.revision, b.revision);
  await assert.rejects(first.resolve({ revision: a.revision }), { code: 'DSH_INDEX_STALE' });
  bytes = Buffer.from('{"corrupt"');
  await assert.rejects(first.refresh({ source }, signal));
  assert.equal((await open().header()).revision, b.revision);
  assert.deepEqual(await open().resolve({ ...b, name: 'example', version: '1.0.1' }), { name: 'example', version: '1.0.1' });
  await fs.appendFile(path.join(home, 'market.snapshot'), ' ');
  await assert.rejects(open().search(), { code: 'DSH_INDEX_STALE' });
});

test('the workspace can only install the pinned index target, denying concurrent changes and late approvals', async t => {
  const home = await temporary(t);
  let identity = { session: 'fake-session', clientId: 'dev', hub: 'https://test.invalid' };
  const target = { name: 'fixture', version: '1.0.1', spec: 'fixture@1.0.1', source: { type: 'npm' } };
  const payload = { name: 'fixture', version: '1.0.1', revision: 'first', spec: 'injected' };
  const writes = [];
  let choice = false;
  const adapter = createMarket({
    app: { getPath: () => home }, account: owner(identity), identityOf: () => identity,
    spawn: async () => ({
      async call(action, options) {
        if (action === 'resolve') {
          assert.deepEqual(options, { name: payload.name, version: payload.version, revision: payload.revision });
          return target;
        }
        assert.equal(action, 'install');
        writes.push(options);
      },
      close() {},
    }),
    async confirm(action, data) {
      assert.equal(action, 'install');
      assert.deepEqual(data, target);
      await assert.rejects(adapter.request('refresh', {}), { code: 'DSH_BUSY' });
      if (choice === 'logout') identity = null;
      return !!choice;
    },
  });
  t.after(() => adapter.dispose());
  await assert.rejects(adapter.request('install', payload), { code: 'DSH_CANCELLED' });
  choice = true;
  await adapter.request('install', payload);
  choice = 'logout';
  await assert.rejects(adapter.request('install', payload), { code: 'DSH_ACCOUNT_CHANGED' });
  assert.deepEqual(writes, [target]);
});

test('native IPC binds main frame and workspace; no raw installation target or plugin path is accepted', async () => {
  let handler;
  const mainFrame = { url: pathToFileURL(path.resolve(__dirname, '../desk.html')).href + '?panel=workspace' };
  const sender = { mainFrame };
  const workspace = { webContents: sender };
  const api = require('./desktop-plugins/dsh-market-ipc.cjs');
  const prompts = [];
  const confirm = api.install({ app: {}, ipcMain: { handle: (_, fn) => { handler = fn; } }, workspace: () => workspace,
    dialog: { showMessageBox: async (_window, data) => { prompts.push(data); return { response: 0 }; } } });
  const denied = await handler({ sender, senderFrame: { ...mainFrame } }, 'status');
  assert.equal(denied.ok, false);
  assert.deepEqual(await handler({ sender, senderFrame: mainFrame }, 'install', { spec: 'file:abc' }), denied);
  assert.deepEqual(await handler({ sender, senderFrame: mainFrame }, 'invoke', { args: '{}' }), denied);
  assert.deepEqual(await handler({ sender: { mainFrame }, senderFrame: mainFrame }, 'status'), denied);
  assert.notDeepEqual(await handler({ sender, senderFrame: mainFrame }, 'status'), denied);
  assert.equal(await confirm('invoke', { adapterId: 'pi', name: 'demo', args: '{"v":"\u202e"}' }), false);
  assert.match(prompts[0].detail, /\\u202e/);
  assert.equal(prompts[0].cancelId, prompts[0].defaultId);
});
