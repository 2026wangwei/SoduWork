'use strict';

// Real installer, protocol, SDK, preload, IPC, approval gate, reader and HTTPS.
// Synthetic identity, secure storage and dialogs. TLS stays on loopback.
const electron = require('electron');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const assert = require('node:assert/strict');

if (typeof electron === 'string') {
  for (const mode of ['Cordis', 'standalone']) for (const protocol of ['REST', 'MCP']) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'soduwork-connector-page-')));
    const env = { ...process.env, SODUWORK_CONNECTOR_PAGE_READS: '1' };
    for (const key of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'CHROME_CRASHPAD_PIPE_NAME', 'CHROME_CRASHPAD_PIPE_HANDLE']) delete env[key];
    try {
      const result = require('node:child_process').spawnSync(electron, [__filename, root, protocol, mode], { env, timeout: 30000, stdio: 'inherit' });
      if (result.error) throw result.error;
      if (result.status !== 0) {
        process.exitCode = result.status ?? 1;
        break;
      }
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  }
} else {
  const { app, BrowserWindow, WebContentsView, ipcMain } = electron;
  const root = process.argv[2];
  assert.ok(['REST', 'MCP'].includes(process.argv[3]));
  for (const key of ['appData', 'userData', 'sessionData', 'logs', 'crashDumps']) app.setPath(key, root);
  app.disableHardwareAcceleration();
  app.on('window-all-closed', () => {});
  const until = async check => {
    for (let n = 0; n < 200; n++) {
      if (await check()) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw Error('Package document did not become ready');
  };
  const cleanup = [];
  const test = { after: fn => cleanup.push(fn), mock: require('node:test').mock };
  app.whenReady().then(async () => {
    const mcp = process.argv[3] === 'MCP';
    const broker = mcp ? require('../tests/fixtures/connector-mcp-local.cjs') : require('../tests/fixtures/connector-scope.cjs');
    const { setup, call, personalKey } = broker;
    const fixture = await setup(test, { app, pageDraft: require('./fixtures/connector-page.cjs').draft() });
    const peer = await (mcp ? broker : require('../tests/fixtures/connector-https.cjs')).serve(test);
    const { calls } = peer;
    const pin = fixture.principals.page, pluginId = pin.id;
    const admissions = [];
    const preview = require('../main/work-preview');
    const desktop = process.argv[4] === 'Cordis';
    let context, plugins, waitForRelease;
    if (desktop) {
      const { Context } = require('@cordisjs/core');
      context = new Context();
      context.set('soduWorkAgentRuntime', { describe: () => undefined });
      plugins = require('../main/desktop-plugins/manager.cjs').createDesktopPlugins(context);
      test.after(async () => { await plugins.dispose(); await context.stop(); });
      require('../main/desktop-plugins/capability-service.cjs').register(plugins);
      require('../main/desktop-plugins/jiyong-bridge.cjs').register(plugins, preview.dispatchAppRequest);
      await plugins.idle();
      assert.ok(context.get('soduWorkAppBridge'));
    }
    const empty = path.join(root, 'host.html');
    fs.writeFileSync(empty, '<!doctype html><title>Host</title>');
    preview.install({ app, BrowserWindow, ipcMain, identityOf: fixture.identityOf,
      ...(desktop ? { capabilityContext: context } : {}),
      readConnectorPage(input) {
        admissions.push(input);
        if (waitForRelease) return waitForRelease.promise;
        return fixture.service().readPage(input);
      },
      shell: { openExternal: async () => { throw Error('External navigation'); } },
      WebContentsView: function(options) {
        const view = new WebContentsView(options);
        const load = view.webContents.loadFile.bind(view.webContents);
        view.webContents.loadFile = (file, opts) => load(path.basename(file) === 'desk.html' ? empty : file, opts);
        return view;
      } });
    const host = new BrowserWindow({ show: false, webPreferences: {
      preload: path.resolve(__dirname, '../preload.js'), contextIsolation: true, sandbox: true } });
    await host.loadFile(empty);
    const payload = { tabId: 'reader', label: 'Reader', package: { pluginId, contributionId: 'main' },
      bounds: { x: 0, y: 0, width: 700, height: 520 } };
    const opened = await host.webContents.executeJavaScript('soduWorkAPI.workPreview.showEmbedded(' + JSON.stringify(payload) + ')');
    assert.equal(opened.ok, true, opened.reason);
    const wc = host.contentView.children[1].webContents;
    const evaluate = script => wc.executeJavaScript(script);
    await until(() => evaluate('!!window.soduWorkApp'));
    assert.equal(wc.session.isPersistent(), false);
    assert.equal(wc.getURL(), pin.origin + '/ui/index.html');
    assert.equal(await evaluate('typeof require'), 'undefined');
    const read = (params = call) => evaluate('soduWorkApp.connector.read(' + JSON.stringify(params) + ')');
    assert.equal((await read({ ...call, principal: pin })).ok, false);
    assert.equal(admissions.length, 0);
    assert.equal((await read()).ok, false);
    assert.equal(calls.length, 0);
    assert.equal((await fixture.change('page')).ok, true);
    if (desktop) {
      // Revoke the bridge while a reader is waiting. The public call must
      // fail immediately, even if the provider ignores abort and resolves late.
      waitForRelease = Promise.withResolvers();
      const previous = admissions.length;
      const pending = read();
      await until(() => admissions.length === previous + 1);
      const active = admissions.at(-1);
      assert.equal(active.current(), true);
      plugins.setEnabled('jiyong-bridge', false);
      assert.equal(active.signal.aborted, true);
      assert.equal(active.current(), false);
      assert.equal((await pending).ok, false);
      waitForRelease.resolve({ ok: true, value: { rows: [{ data: { status: 'STALE' } }] } });
      waitForRelease = undefined;
      assert.equal((await read()).ok, false);
      assert.equal(admissions.length, previous + 1);
      assert.equal(calls.length, 0);
      plugins.setEnabled('jiyong-bridge', true);
      await plugins.idle();
    }
    const expected = { status: mcp ? 'STABLE' : 'PAID' };
    assert.deepEqual(await read(), { ok: true, value: { rows: [{ data: expected }] } });
    if (mcp) peer.verify();
    else {
      assert.equal(calls.length, 1);
      assert.equal(calls[0].method, 'GET');
      assert.equal(calls[0].headers.authorization, 'Bearer ' + personalKey);
    }
    const sent = calls.length;
    const lease = admissions.at(-1);
    assert.equal(lease.identity, fixture.state.identity);
    assert.deepEqual(lease.principal, pin);
    assert.deepEqual(lease.request, call);
    assert.equal(lease.current(), true);
    assert.equal((await fixture.change('page', false)).ok, true);
    assert.equal((await read()).ok, false);
    assert.equal(calls.length, sent);
    assert.equal((await fixture.change('page')).ok, true);
    assert.equal(await evaluate('window.open(location.href) === null'), true);
    await evaluate("history.pushState({}, '', '#other'); history.replaceState({}, '', location.pathname)");
    await until(() => lease.signal.aborted);
    assert.equal((await read()).ok, false);
    assert.equal(calls.length, sent);
    host.destroy();
    console.log('PASS', process.argv[4], 'installed connector page, SDK, IPC, consent, field projection and revocation via',
      mcp ? 'MCP discovery, list and one tools/call' : 'one HTTPS GET');
  }).finally(async () => {
    test.mock.restoreAll();
    for (const finish of cleanup.reverse()) await finish();
  }).then(() => app.exit(0), error => { console.error(error); app.exit(1); });
}
