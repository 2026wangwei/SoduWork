'use strict';

// Run with Node. The existing editor fixture records preflight, probe and save in memory.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repo = path.resolve(__dirname, '../../..');
const client = path.join(repo, 'client');
const examples = ['ppm.product-only', 'ppm', 'ppm.extended', 'erp'];
const previous = 'https://previous.example.invalid/mcp';
const replacement = 'https://replacement.example.invalid/mcp';

function launch() {
  // Resolve the already installed binary without triggering Electron's download fallback.
  const pkg = path.join(client, 'node_modules/electron');
  const binary = path.join(pkg, 'dist', fs.readFileSync(path.join(pkg, 'path.txt'), 'utf8').trim());
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'connector-editor-'));
  try {
    const env = { HOME: root, CFFIXED_USER_HOME: root, USERPROFILE: root,
      TEMP: root, TMP: root, TMPDIR: root, APPDATA: root, LOCALAPPDATA: root, XDG_CONFIG_HOME: root };
    for (const key of ['PATH', 'SystemRoot', 'LANG', 'DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'XAUTHORITY']) {
      if (process.env[key]) env[key] = process.env[key];
    }
    const child = spawnSync(binary, [__filename, root], { env, stdio: 'inherit', timeout: 60000 });
    if (child.error) throw child.error;
    process.exitCode = child.status ?? 1;
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

// This function runs in the isolated renderer. Simulate a paste without using the system clipboard.
async function exercise(text, oldUrl, newUrl) {
  const get = selector => document.querySelector(selector);
  async function until(condition) {
    for (let i = 0; i < 200; i++) {
      if (condition()) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw Error('Editor did not reach ' + condition);
  }
  await until(() => get('[data-cap-tab="connections"]'));
  window.openConnector();
  await until(() => get('.connector-toolbar-menu summary'));
  get('.connector-toolbar-menu summary').click();
  get('[data-connector-custom]').click();
  await until(() => get('#capMcpQuickConfig'));
  const input = get('#capMcpQuickConfig');
  function paste(value) {
    const data = new DataTransfer();
    data.setData('text/plain', value);
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }));
    input.value = value;
    input.dispatchEvent(new InputEvent('input', { inputType: 'insertFromPaste', bubbles: true }));
  }
  paste(JSON.stringify({ name: 'old', url: oldUrl, headers: { 'X-Fixture': 'previous' } }));
  await until(() => get('#capMcpUrl').value === oldUrl && get('#capMcpHeaders').value === 'X-Fixture=previous');
  paste(text);
  await until(() => get('#capMcpAutoFillStatus').textContent.includes('apiVersion'));
  const save = get('#capMcpSave');
  if (save.disabled) throw Error('The save action could not be exercised');
  save.click();
  await new Promise(resolve => setTimeout(resolve, 0));
  const rejected = {
    requests: window.requests.length, saved: window.saved.length,
    oldHeadersIntact: get('#capMcpHeaders').value === 'X-Fixture=previous',
    visible: get('#capMcpAutoFillStatus').checkVisibility(),
  };
  paste(newUrl);
  await until(() => get('#capMcpUrl').value === newUrl);
  save.click();
  await until(() => window.saved.length > 0);
  return { rejected, errors: window.errors.length, saved: window.saved.length,
    steps: window.requests.map(({ action, spec }) => [action, spec.url, spec.approvedTarget, spec.headers]) };
}

if (!process.versions.electron) {
  launch();
} else {
  const { app, BrowserWindow } = require('electron');
  const root = process.argv[2];
  assert.ok(root && root === process.env.HOME && path.basename(root).startsWith('connector-editor-'));
  app.setPath('userData', path.join(root, 'profile'));
  app.setPath('sessionData', path.join(root, 'session'));
  app.disableHardwareAcceleration();
  app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false, webPreferences: {
      contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false,
    } });
    let network = 0;
    win.webContents.session.webRequest.onBeforeRequest((request, done) => {
      const cancel = !/^(file|data|blob|devtools):/.test(request.url);
      if (cancel) network++;
      done({ cancel });
    });
    for (const name of examples) {
      const file = path.join(repo, 'docs/superpowers/plans/connector-platform', name + '.connector.json');
      const args = JSON.stringify([fs.readFileSync(file, 'utf8'), previous, replacement]);
      await win.loadFile(path.join(client, 'e2e/fixtures/connector-editor.html'));
      const result = await win.webContents.executeJavaScript('(' + exercise + ')(...' + args + ')', true);
      assert.deepEqual(result.rejected, { requests: 0, saved: 0, oldHeadersIntact: true, visible: true }, name);
      assert.deepEqual(result.steps, ['preflight', 'probe', 'save'].map(action => [action, replacement, replacement, {}]), name);
      assert.equal(result.saved, 1, name);
      assert.equal(result.errors, 0, name);
      assert.equal(network, 0, name);
      console.log('PASS', name, 'blocked before preflight, legacy recovery succeeded');
    }
    app.exit(0);
  }).catch(error => { console.error(error); app.exit(1); });
}
