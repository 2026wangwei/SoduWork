'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const script = fs.readFileSync(path.join(__dirname, '../components/panels/dsh-extensions.js'), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
const page = {
  title: 'Public index', revision: 'snapshot1', total: 26, items: [
    { name: 'sample', title: '<img onerror=x>', version: '1.0.0', compatible: true, source: { type: 'npm' } },
    { name: 'newer', description: '<script>test</script>', version: '3.0.0', compatible: false,
      engines: { dsh: '>=9.0' }, source: { type: 'git', url: 'https://example.com/test', commit: 'a'.repeat(40) } },
  ],
};

function dialog({ state = {}, respond } = {}) {
  const nodes = new Map();
  function node(id) {
    if (!nodes.has(id)) nodes.set(id, {
      hidden: false, isConnected: true, innerHTML: '', value: '', contains: () => false,
      querySelector: node, closest: node, replaceChildren() { this.innerHTML = ''; },
      insertAdjacentHTML(_, html) { this.innerHTML += html; },
      setAttribute() {}, removeAttribute() {}, addEventListener(type, handler) { this[type] = handler; },
    });
    return nodes.get(id);
  }
  const context = { document: {}, URL, SoduWorkI18n: { getLocale: () => 'ja-JP' } };
  vm.runInNewContext(script, context);
  const calls = [];
  const root = node('root'), runtime = node('runtime');
  const ready = context.SoduWorkDshExtensions.mount(root, runtime, {
    async request(action, payload) {
      calls.push([action, structuredClone(payload)]);
      if (respond) return respond(action, payload);
      return { ok: true, data: action === 'status' ?
        { available: true, installed: [], version: '0.3.0', ...state } : page };
    },
  }, text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'));
  return {
    calls, ready, node, root, runtime, list: node('.dsh-scroll'),
    async click(action, row = 0) {
      const el = { dataset: { dsh: action }, closest: () => ({ dataset: { row } }) };
      root.click({ target: { closest: () => el } }); await tick();
    },
    async submit(form, value) {
      node('.dsh-controls').submit({ preventDefault() {}, target: { dataset: { form }, querySelector: () => ({ value }) } });
      await tick();
    },
  };
}

test('DSH discovery reads local status first, rejects credentials, and refreshes only on demand', async () => {
  const view = dialog();
  await view.ready;
  assert.equal(view.node('#dshSource').value, 'https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json');
  for (const bad of ['file:///local', 'http://localhost/a', 'https://user:secret@example.com/index.json',
    'https://example.com/?token=private', 'https://example.com/#fragment']) await view.submit('source', bad);
  assert.deepEqual(view.calls, [['status', {}]]);
  await view.submit('source', 'https://example.com/new.json');
  assert.deepEqual(view.calls.at(-1), ['refresh', { source: 'https://example.com/new.json', locale: 'ja-JP' }]);
  assert.match(view.list.innerHTML, /&lt;img/);
  assert.doesNotMatch(view.list.innerHTML, /<img|<script/);
  assert.match(view.list.innerHTML, /disabled>版本不兼容/);
  await view.submit('search', ' hello ');
  await view.click('next');
  assert.deepEqual(view.calls.at(-1), ['search', { query: 'hello', offset: 20, limit: 20, locale: 'ja-JP' }]);
});

test('an existing index is searchable offline and install passes only the pinned selection to native confirmation', async () => {
  const view = dialog({ state: { source: 'https://example.com/list', revision: 'snapshot1' } });
  await view.ready;
  assert.deepEqual(view.calls.map(([action]) => action), ['status', 'search']);
  await view.click('install', 1);
  assert.equal(view.calls.length, 2);
  await view.click('install');
  assert.deepEqual(view.calls.slice(-2), [
    ['install', { name: 'sample', version: '1.0.0', revision: 'snapshot1' }], ['status', {}],
  ]);
});

test('profile control is separate from installation and requires explicit removal confirmation', async () => {
  const view = dialog({ state: { installed: [{ name: 'sample', version: '1.0.0', enabled: false }] } });
  await view.ready;
  assert.match(view.runtime.innerHTML, /data-dsh="start" disabled/);
  await view.click('toggle');
  assert.deepEqual(view.calls.slice(-2), [['enable', { name: 'sample', enabled: true }], ['status', {}]]);
  await view.click('review');
  await view.click('cancel');
  assert.equal(view.calls.length, 3);
  await view.click('review');
  await view.click('remove');
  assert.deepEqual(view.calls.slice(-2), [['remove', { name: 'sample' }], ['status', {}]]);
});

test('late status response cannot replace a newly opened dialog', async () => {
  let finish;
  const view = dialog({ respond: () => new Promise(resolve => { finish = resolve; }) });
  view.root.isConnected = false;
  finish({ ok: true, data: { available: true, installed: [] } });
  await view.ready;
  assert.equal(view.runtime.innerHTML, '');
  assert.equal(view.node('.dsh-bar').innerHTML, '');
});

test('native prompts follow the desktop language without translating tool data or inventing an npm registry', async t => {
  const native = require('../main/native-locale.cjs');
  const before = native.getLocale();
  t.after(() => native.setLocale(before));
  const { pathToFileURL } = require('node:url');
  const frame = { url: pathToFileURL(path.resolve(__dirname, '../desk.html')).href + '?panel=workspace' };
  const win = { webContents: { mainFrame: frame } };
  let prompt, request;
  const confirm = require('../main/desktop-plugins/dsh-market-ipc.cjs').install({
    app: {}, ipcMain: { handle(_, fn) { request = fn; } }, workspace: () => win,
    dialog: { async showMessageBox(_, options) { prompt = options; return { response: 0 }; } },
  });
  const messages = new Set(), errors = new Set();
  for (const language of ['zh-CN', 'en-US', 'ja-JP', 'ko-KR']) {
    native.setLocale(language);
    const denied = await request({ sender: {}, senderFrame: frame }, 'status', {});
    assert.equal(denied.ok, false);
    errors.add(denied.error);
    assert.equal(await confirm('install', { name: 'sample', version: '1.2.3', source: { type: 'npm' } }), false);
    assert.match(prompt.detail, /pnpm/);
    assert.doesNotMatch(prompt.detail, /registry\.npmjs/);
    assert.equal(prompt.defaultId, 0);
    messages.add(prompt.message);
    const args = '{"value":"取消"}';
    await confirm('invoke', { name: 'calc', adapterId: 'pi', args });
    assert.ok(prompt.detail.endsWith(args));
  }
  assert.equal(messages.size, 4);
  assert.equal(errors.size, 4);
});
