'use strict';

// Start with Node. Use the installed Electron and Chrome for Testing binaries,
// a temporary desktop profile, and no system keychain or interactive dialog.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const client = path.resolve(__dirname, '../../../client');
function launch() {
  const pkg = path.join(client, 'node_modules/electron');
  const binary = path.join(pkg, 'dist', fs.readFileSync(path.join(pkg, 'path.txt'), 'utf8').trim());
  // Keep Unix socket paths short even if the caller's TMPDIR is deeply nested.
  const base = process.platform === 'darwin' ? '/tmp' : os.tmpdir();
  const root = fs.realpathSync(fs.mkdtempSync(path.join(base, 'sw-el-')));
  try {
    const env = { HOME: root, CFFIXED_USER_HOME: root, TMP: root, TEMP: root, TMPDIR: root,
      XDG_CONFIG_HOME: root, XDG_CACHE_HOME: root, XDG_DATA_HOME: root,
      SODUWORK_BROWSER_READS: '1', SODUWORK_BROWSER_MODEL_POLICY: JSON.stringify([{ site: 'ppm', model: 'fixture-model', provider: '' }]) };
    for (const name of ['CHROME_FOR_TESTING', 'PATH', 'LANG', 'DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'XAUTHORITY']) {
      if (process.env[name]) env[name] = process.env[name];
    }
    const child = spawnSync(binary, ['--use-mock-keychain', '--password-store=basic', '--disable-background-networking',
      '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND', __filename, root],
    { env, stdio: 'inherit', timeout: 60000 });
    if (child.error) throw child.error;
    process.exitCode = child.status ?? 1;
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 });
  }
}

async function exercise(app, win) {
  const { create } = require(path.join(client, 'main/connector-platform/browser-pilot.cjs'));
  const { connectionScope } = require(path.join(client, 'main/platform-connections/runtime.cjs'));
  const { collect } = await import('./pilot.mjs');
  const { action } = await import('./chrome.mjs');
  const iat = Math.floor(Date.now() / 1000);
  const claims = { typ: 'device', uid: 'fixture', cid: 'fixture-device', iat, exp: iat + 3600 };
  const identity = { hub: 'http://127.0.0.1', clientId: claims.cid,
    session: Buffer.from(JSON.stringify(claims)).toString('base64url') + '.' + '0'.repeat(64) };
  const keys = new Map();
  const safeStorage = {
    isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'fixture',
    encryptString(value) { const handle = randomUUID(); keys.set(handle, value); return Buffer.from(handle); },
    decryptString: handle => keys.get(handle.toString()),
  };
  const prompts = [];
  const dialog = {
    async showMessageBox(parent, options) {
      prompts.push({ parent, options });
      return { response: 1, checkboxChecked: prompts.length === 2 };
    },
  };

  let phase = 'opening desktop consent', chrome;
  const login = new AbortController(), plugin = new AbortController();
  const service = create({ app, dialog, safeStorage, identityOf: () => identity, signal: plugin.signal,
    async collect(input) {
      phase = 'launching Chrome';
      const delivery = await collect(input, async (lab, page) => {
        chrome = lab.child;
        phase = 'opening the extension';
        await page.click('login-a');
        const popup = await action(lab, page);
        await popup.waitState('select');
        await popup.click('date');
        await popup.click('preview');
        await popup.waitState('preview');
        phase = 'delivering from the native host';
        await popup.click('confirm');
        await popup.waitState('done');
        phase = 'receiving the desktop handoff';
      });
      phase = 'reviewing the approved projection';
      return delivery;
    },
  });
  let grant;
  try {
    grant = await service.open({ owner: connectionScope(identity), site: 'ppm', model: 'fixture-model',
      sessionId: randomUUID(), turnId: randomUUID(), window: win, current: () => true, signal: login.signal });
    assert.ok(grant.reader, 'Browser pilot denied while ' + phase);
    assert.ok(chrome && chrome.exitCode === 0, 'Chrome did not exit cleanly');
    assert.equal(prompts.length, 2);
    for (const { parent, options } of prompts) {
      assert.equal(parent, win);
      assert.equal(options.cancelId, 0);
      assert.equal(options.defaultId, 0);
    }
    assert.equal(prompts[0].options.buttons[1], '打开验证页');
    assert.equal(prompts[1].options.buttons[1], '仅本轮允许');
    const detail = prompts[1].options.detail;
    assert.ok(detail.includes('合成账号 A') && detail.includes('3 条') && detail.includes('发现日期') && detail.includes('fixture-model'));
    assert.ok(!/BUG-|HIDDEN-CANARY|5 条|https?:/.test(detail));
    assert.equal(keys.size, 1);
    const { reader } = grant;
    const target = { slot: 'webppm', tool: 'view_summary' };
    const data = { coverage: 'selection', partial: true, observedRows: 3, openCount: 1,
      inProgressCount: 1, pendingVerifyCount: 1, closedCount: 0, rejectedCount: 0, from: '2026-12-14', until: '2026-12-21' };
    const desc = (await reader.describe(target)).value;
    assert.deepEqual(Object.keys(desc.outputSchema.properties), Object.keys(data));
    const page = (await reader.call({ ...target, args: {} })).value;
    assert.match(page.resultRef, /^page_/);
    assert.deepEqual(page, { rows: [{ data }], resultRef: page.resultRef });
    assert.deepEqual((await reader.result(page.resultRef)).value, page);
    assert.equal((await reader.call({ ...target, args: { id: 'BUG-101' } })).code, 'INVALID_ARGUMENT');
    const pending = reader.result(page.resultRef);
    plugin.abort();
    const denied = { ok: false, code: 'SCOPE_DENIED', action: 'stop' };
    assert.deepEqual(await pending, denied);
    assert.deepEqual(await reader.result(page.resultRef), denied);
    assert.deepEqual(await reader.call({ ...target, args: {} }), denied);
    console.log('PASS Electron', process.versions.electron, 'Chrome native delivery, weekly summary and revocation');
  } finally {
    grant?.cleanup?.();
    service.close();
    keys.clear();
  }
}

if (!process.versions.electron) launch();
else {
  const { app, BrowserWindow } = require('electron');
  const root = process.argv.at(-1);
  assert.ok(root && root === process.env.HOME && path.basename(root).startsWith('sw-el-'));
  app.setPath('userData', path.join(root, 'profile'));
  app.setPath('sessionData', path.join(root, 'session'));
  app.disableHardwareAcceleration();
  app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false, webPreferences: {
      contextIsolation: true, nodeIntegration: false, sandbox: true,
    } });
    win.webContents.session.webRequest.onBeforeRequest((_, done) => done({ cancel: true }));
    await exercise(app, win);
    app.exit(0);
  }).catch(error => { console.error(error); app.exit(1); });
}
