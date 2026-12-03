'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os');
const path = require('node:path'), { pathToFileURL } = require('node:url'), vm = require('node:vm');
const { installedPages, installedRole, waitForRenderer, captureInstalledWindow } = require('../../tools/ci/installed-client-inspection.cjs');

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

const screenshotPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNQaHD4DwADhAHgG0PjMwAAAABJRU5ErkJggg==';
function captureFixture(t, role, visible) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'installed-window-capture-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'page.png'), targetId = 'fixture-page', pageUrl = role === 'workspace' ? desk : overlay;
  const observed = { url: pageUrl, role, initialized: true, overlayHealthy: role === 'overlay', localStoragePreserved: true };
  const contents = { id: 42, isDestroyed: () => false, getURL: () => pageUrl };
  const owner = { id: 3, webContents: contents, isDestroyed: () => false, isVisible: () => visible };
  const electron = {
    webContents: { fromDevToolsTargetId: id => id === targetId ? contents : undefined },
    BrowserWindow: { fromWebContents: wc => wc === contents ? owner : null },
    nativeImage: { createFromPath: name => {
      assert.equal(name, file); assert.deepEqual(fs.readFileSync(name), Buffer.from(screenshotPng, 'base64'));
      return { getSize: () => ({ width: 1, height: 1 }) };
    } },
  };
  const main = expression => vm.runInNewContext(expression, { process: {
    mainModule: { require: name => { assert.equal(name, 'electron'); return electron; } },
  } });
  const calls = [];
  const capture = async (method, params) => {
    calls.push(method); assert.equal(method, 'Page.captureScreenshot'); assert.equal(params.format, 'png');
    return { data: screenshotPng };
  };
  return { observed, owner, contents, electron, calls, file,
    run: (call = capture, id = targetId, options) => captureInstalledWindow(observed, id, file, main, call, options) };
}

test('only a verified hidden overlay omits the screenshot and retains its readiness evidence', async t => {
  const f = captureFixture(t, 'overlay', false);
  await f.run();
  assert.deepEqual(f.calls, []);
  assert.equal(f.observed.screenshotStatus, 'hidden-overlay');
  assert.equal(f.observed.screenshot, null);
  assert.equal(f.observed.nativeWindow.visible, false);
  assert.equal(f.observed.localStoragePreserved, true);
  assert.equal(fs.existsSync(f.file), false);
  for (const field of ['overlayHealthy', 'initialized', 'localStoragePreserved']) {
    const broken = captureFixture(t, 'overlay', false);
    broken.observed[field] = false;
    await assert.rejects(broken.run(), /Required installed window is hidden/);
  }
  await assert.rejects(captureFixture(t, 'workspace', false).run(), /Required installed window is hidden/);
});

test('visibility must come from the exact live target, URL and owning window', async t => {
  const f = captureFixture(t, 'overlay', false);
  await assert.rejects(f.run(undefined, 'wrong-target'), /target changed/);
  f.contents.getURL = () => desk;
  await assert.rejects(f.run(), /target changed/);
  f.contents.getURL = () => overlay; f.owner.webContents = {};
  await assert.rejects(f.run(), /owning window/);
  f.owner.webContents = f.contents; f.owner.isDestroyed = () => true;
  await assert.rejects(f.run(), /owning window/);
  f.owner.isDestroyed = () => false; f.owner.isVisible = () => undefined;
  await assert.rejects(f.run(), /visibility is unavailable/);
  f.owner.isVisible = () => { throw Error('native query failed'); };
  await assert.rejects(f.run(), /native query failed/);
  assert.deepEqual(f.calls, []);
});

test('a visible workspace or overlay must produce an actual decodable PNG', async t => {
  for (const role of ['workspace', 'overlay']) {
    const f = captureFixture(t, role, true);
    await f.run();
    assert.deepEqual(f.calls, ['Page.captureScreenshot']);
    assert.equal(f.observed.screenshotStatus, 'captured');
    assert.equal(f.observed.screenshot, f.file);
    assert.equal(f.observed.screenshotSize.width, 1);
    for (const failure of [
      () => { throw Error('Page.captureScreenshot timed out'); },
      () => ({ data: Buffer.from('not a PNG').toString('base64') }),
    ]) {
      const broken = captureFixture(t, role, true);
      await assert.rejects(broken.run(failure), /timed out|Incomplete screenshot PNG/);
      assert.equal(broken.observed.screenshotStatus, undefined);
      assert.equal(broken.observed.nativeWindow.visible, true);
    }
    const undecodable = captureFixture(t, role, true);
    undecodable.electron.nativeImage.createFromPath = () => ({ getSize: () => ({ width: 0, height: 0 }) });
    await assert.rejects(undecodable.run(), /could not be decoded/);
    assert.equal(undecodable.observed.screenshotStatus, undefined);
  }
});

test('a workspace can map after DOM readiness within the same deadline', async t => {
  const f = captureFixture(t, 'workspace', false);
  let reads = 0;
  f.owner.isVisible = () => ++reads >= 3;
  await f.run(undefined, undefined, { deadline: Date.now() + 1000, pollMs: 1 });
  assert.equal(reads, 3);
  assert.equal(f.observed.screenshotStatus, 'captured');
  const stale = captureFixture(t, 'workspace', false);
  await assert.rejects(stale.run(undefined, undefined, { deadline: Date.now() - 1 }), /Required installed window is hidden/);
  assert.deepEqual(stale.calls, []);
  const replaced = captureFixture(t, 'workspace', false);
  let queried = false;
  replaced.owner.isVisible = () => { if (queried) replaced.owner.id++; queried = true; return false; };
  await assert.rejects(replaced.run(undefined, undefined, { deadline: Date.now() + 1000, pollMs: 1 }), /window changed/);
});

test('only the same healthy overlay going hidden during a CDP capture timeout can omit its screenshot', async t => {
  for (const reason of ['dismissed', 'still-visible', 'changed-url', 'changed-window', 'closed', 'emergency',
    'lost-marker', 'lost-target', 'reopened', 'untyped-error', 'wrong-command', 'invalid-png']) {
    const f = captureFixture(t, 'overlay', true);
    const methods = [];
    const request = async (method, params) => {
      methods.push(method);
      if (method === 'Page.captureScreenshot') {
        f.owner.isVisible = () => reason === 'still-visible';
        if (reason === 'changed-url') f.contents.getURL = () => desk;
        if (reason === 'changed-window') f.owner.id++;
        if (reason === 'closed') f.contents.isDestroyed = () => true;
        if (reason === 'lost-target') f.electron.webContents.fromDevToolsTargetId = () => undefined;
        if (reason === 'invalid-png') return { data: 'dHJ1bmNhdGVk' };
        const error = Error('Page.captureScreenshot timed out');
        if (reason !== 'untyped-error') Object.assign(error, { code: 'CDP_COMMAND_TIMEOUT',
          method: reason === 'wrong-command' ? 'Runtime.evaluate' : method });
        throw error;
      }
      assert.equal(method, 'Runtime.evaluate');
      if (reason === 'reopened') f.owner.isVisible = () => true;
      const globals = { location: { href: overlay }, _initialPaintDone: true, render() {},
        document: { readyState: 'complete', scripts: [{}], body: { innerText: '' }, querySelector: () => ({}) },
        window: { soduWorkAPI: { getOverlayShape: async () => ({ supported: true, reported: true, bounds: { width: 10, height: 10 } }),
          isEmergency: async () => reason === 'emergency' } }, localStorage: {
          getItem: key => key === 'soduwork-install-acceptance-marker-overlay' && reason !== 'lost-marker' ? 'preserved' : null,
        } };
      return { result: { value: await vm.runInNewContext(params.expression, globals) } };
    };
    if (reason === 'dismissed') {
      await f.run(request);
      assert.equal(f.observed.screenshotStatus, 'hidden-overlay');
      assert.equal(f.observed.screenshotReason, 'hidden-during-capture');
      assert.equal(f.observed.screenshot, null);
      assert.deepEqual(methods, ['Page.captureScreenshot', 'Runtime.evaluate']);
    } else {
      await assert.rejects(f.run(request), /timed out|target changed|window changed|revalidated|Incomplete screenshot PNG/, reason);
      assert.equal(f.observed.screenshotStatus, undefined, reason);
    }
  }
});
