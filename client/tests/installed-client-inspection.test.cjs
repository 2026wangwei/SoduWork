'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os');
const path = require('node:path'), { pathToFileURL } = require('node:url'), vm = require('node:vm');
const { installedPages, installedRole, waitForRenderer } = require('../../tools/ci/installed-client-inspection.cjs');

const appPath = path.resolve('test install', 'resources', 'app.asar');
const url = name => pathToFileURL(path.join(appPath, name)).href;
const desk = url('desk.html') + '?panel=workspace&view=create', overlay = url('index.html');
const options = { appPath, role: 'workspace', timeoutMs: 35, pollMs: 1 };
const workspace = { url: desk, ready: 'complete', scripts: 2, body: 'Rendered application', bridge: 'object', initialized: true };
const page = url => ({ type: 'page', url });

test('discovery waits for both installed windows and checks all their matching targets', () => {
  const foreign = pathToFileURL(path.join(path.dirname(appPath), 'different', 'app.asar', 'index.html')).href;
  const wrongPanel = url('desk.html') + '?panel=settings';
  for (const other of [foreign, wrongPanel, 'https://example.org/index.html', 'file://host/tmp/app.asar/index.html',
    url('assets/index.html'), 'about:blank', null]) assert.equal(installedRole(other, appPath), null);
  assert.deepEqual(installedPages([page(overlay), page(wrongPanel)], appPath), []);
  assert.deepEqual(installedPages([page(desk), page(foreign)], appPath), []);
  const windows = [page(overlay), page(desk), page(desk)];
  assert.deepEqual(installedPages([page(foreign), ...windows, { type: 'iframe', url: desk }], appPath), windows);
});

test('aliases of the actual installed archive are accepted without trusting a neighboring package', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'installed-page-origin-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const resources = path.join(root, 'resources'), alias = path.join(root, 'alias'), other = path.join(root, 'other');
  fs.mkdirSync(resources); fs.mkdirSync(other);
  const archive = path.join(resources, 'app.asar');
  fs.writeFileSync(archive, 'package'); fs.writeFileSync(path.join(other, 'app.asar'), 'other');
  fs.symlinkSync(resources, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const index = dir => pathToFileURL(path.join(dir, 'app.asar', 'index.html')).href;
  assert.equal(installedRole(index(alias), archive), 'overlay');
  assert.equal(installedRole(index(other), archive), null);
  assert.equal(installedRole(index(path.join(root, 'missing')), archive), null);
});

test('installed workspace waits through navigation and empty initial content', async () => {
  const states = [{ ready: 'loading' }, { ready: 'interactive' }, { scripts: 0 }, { body: '' }, { initialized: false }, {}];
  let calls = 0;
  const dom = await waitForRenderer(async (method, params) => {
    assert.equal(method, 'Runtime.evaluate'); assert.equal(params.awaitPromise, true);
    return { result: { value: { ...workspace, ...states[calls++] } } };
  }, { ...options, timeoutMs: 2000 });
  assert.equal(calls, states.length); assert.equal(dom.body, 'Rendered application');
});

test('a renderer that stays loading or displays only a startup shell fails with a bounded timeout', async () => {
  for (const state of [{ ready: 'loading' }, { body: '' }, { initialized: false }, { bridge: 'undefined' }]) {
    await assert.rejects(waitForRenderer(async () => ({ result: { value: { ...workspace, ...state } } }),
      options), /did not finish loading/);
  }
});

test('a renderer that navigates off the installed page or throws cannot pass', async () => {
  await assert.rejects(waitForRenderer(async () => ({ result: { value: { ...workspace, url: overlay } } }), options),
    /Installed page changed/);
  await assert.rejects(waitForRenderer(async () => ({ exceptionDetails: { text: 'DOM evaluation failed' } }), options),
    { code: 'ERR_ASSERTION' });
});

test('empty overlay needs its own completed render, native bridge, and healthy geometry', async () => {
  const shape = { bounds: { width: 1600, height: 900 }, supported: true, reported: true };
  for (const [name, fixture, accepts] of [
    ['hidden', {}, true], ['platform without native regions', { shape: { ...shape, supported: false, reported: false } }, true],
    ['no renderer', { render: undefined }, false], ['greeting without first paint', { painted: false, body: 'Greeting' }, false],
    ['missing bubble', { missingBubble: true }, false], ['foreign bridge sender', { shape: null }, false],
    ['missing preload', { bridge: false }, false], ['emergency', { emergency: true }, false],
    ['native shape pending', { shape: { ...shape, reported: false } }, false],
  ]) {
    const globals = { location: { href: overlay }, _initialPaintDone: fixture.painted ?? true,
      render: Object.hasOwn(fixture, 'render') ? fixture.render : () => {}, document: {
        readyState: 'complete', scripts: [{}], body: { innerText: fixture.body || '' },
        querySelector: sel => !(fixture.missingBubble && sel.endsWith('#petBubble')),
      }, window: { soduWorkAPI: fixture.bridge === false ? undefined : {
        getOverlayShape: async () => Object.hasOwn(fixture, 'shape') ? fixture.shape : shape,
        isEmergency: async () => fixture.emergency ?? false,
      } } };
    const result = waitForRenderer(async (_method, params) => ({
      result: { value: await vm.runInNewContext(params.expression, globals) },
    }), { ...options, role: 'overlay' });
    if (accepts) assert.equal((await result).overlayHealthy, true, name);
    else await assert.rejects(result, /did not finish loading/, name);
  }
});

test('workspace inspection needs a mounted workspace with visible content and the preload bridge', async () => {
  for (const [text, shell, bridge, accepts] of [['Workspace', true, true, true],
    [' ', true, true, false], ['Workspace', false, true, false], ['Workspace', true, false, false]]) {
    const globals = { location: { href: desk }, document: { readyState: 'complete', scripts: [{}],
      body: { innerText: 'Initial startup text' }, querySelector: sel => sel === '.workspace-shell' ? { innerText: text, checkVisibility: () => true } : null },
      window: { WorkspaceShell: shell ? { mount() {} } : null, soduWorkAPI: bridge ? { conversationSession: { open() {} } } : null } };
    const result = waitForRenderer(async (_method, params) => ({
      result: { value: await vm.runInNewContext(params.expression, globals) },
    }), options);
    if (accepts) assert.equal((await result).initialized, true);
    else await assert.rejects(result, /did not finish loading/);
  }
});

test('signed-out workspace requires the actual visible sign-in controls', async () => {
  for (const [accountVisible, submitVisible, disabled, accepts] of [
    [true, true, false, true], [false, true, false, false], [true, false, false, false], [true, true, true, false],
  ]) {
    const form = { checkVisibility: () => true, querySelector: sel => sel === '#soduWorkAuthAccount'
      ? { disabled, checkVisibility: () => accountVisible } : { checkVisibility: () => submitVisible } };
    const globals = { location: { href: desk }, document: { readyState: 'complete', scripts: [{}],
      body: { innerText: 'Sign in' }, querySelector: sel => sel === '.workspace-shell' ? null : form },
      window: { WorkspaceShell: { mount() {} }, soduWorkAPI: { conversationSession: { open() {} } } } };
    const result = waitForRenderer(async (_method, params) => ({
      result: { value: await vm.runInNewContext(params.expression, globals) },
    }), options);
    if (accepts) assert.equal((await result).workspaceView, 'sign-in');
    else await assert.rejects(result, /did not finish loading/);
  }
});
