'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { createRequire } = require('node:module');
const { connectorProbe, samples } = require('../../tools/ci/installed-connector-read.cjs');

// Supply only the Electron and Cordis surface. Exercise the real schemas,
// author compilers, discovery, projection and revocation on every test run.
function runtime(options = {}) {
  const root = path.resolve(__dirname, '..');
  const local = createRequire(path.join(root, 'main/connector-platform/driver-catalog.cjs'));
  const registry = options.desktop?.context.get('soduWorkAgentRuntime') || {};
  const context = { get(service) {
    if (service === options.missing) return;
    if (service === 'soduWorkAgentRuntime') return registry;
    return ['soduWorkConnectorDefinitions', 'soduWorkConnectorBindings', 'soduWorkConnectorReads'].includes(service);
  } };
  const plugins = { list: () => [{ id: 'connector-reads', enabled: true, status: 'active', ...options.plugin }] };
  function load(name) {
    if (name === '../desktop-host.cjs') return { desktop: options.desktop || { context, plugins: options.unmounted ? undefined : plugins } };
    if (name === '../agent-runtime/pi-session-bridge.js') return { registry: options.wrongRoot ? {} : registry };
    if (name === '../agent-runtime/application-context.cjs') assert.fail('Obsolete root');
    if (name === '../mcp-studio-plugin.js')
      return { body() {
        const original = process.env.SODUWORK_CONNECTOR_IMPORT;
        process.env.SODUWORK_CONNECTOR_IMPORT = '1';
        try { return local(name).body({ isPackaged: false }); }
        finally {
          if (original === undefined) delete process.env.SODUWORK_CONNECTOR_IMPORT;
          else process.env.SODUWORK_CONNECTOR_IMPORT = original;
        }
      } };
    return local(name);
  }
  load.resolve = name => options.external ? path.resolve(root, '../external', name) : local.resolve(name);
  const app = { getAppPath: () => root, isPackaged: !options.source };
  return { resourcesPath: root, mainModule: { require(name) {
    if (name === 'electron') return { app };
    if (name === 'node:module') return { createRequire: () => load };
    return require(name);
  } } };
}

test('installation probe compiles both author samples and revokes the single fixture read', async () => {
  const value = await connectorProbe(samples(), runtime());
  assert.equal(value.plugin, 'active');
  assert.equal(value.generated, 2);
  assert.equal(value.isolatedCalls, 1);
  assert.equal(value.revoked, true);
  assert.equal(new Set([value.erp, value.gmail, value.ppm, value.extended]).size, 4);
  assert.doesNotMatch(JSON.stringify(value), /PAID|row_|page_/);
});

test('installation probe refuses a source app, external dependencies and missing registrations', async () => {
  for (const options of [
    { source: true }, { external: true }, { unmounted: true }, { wrongRoot: true },
    { missing: 'soduWorkAgentRuntime' }, { missing: 'soduWorkConnectorDefinitions' },
    { missing: 'soduWorkConnectorBindings' }, { missing: 'soduWorkConnectorReads' },
    { plugin: { id: 'another-plugin' } }, { plugin: { enabled: false } },
    { plugin: { status: 'waiting' } }, { plugin: { status: 'failed' } },
  ])
    await assert.rejects(connectorProbe(samples(), runtime(options)), { code: 'ERR_ASSERTION' });
});

test('installation probe follows the actual desktop read plugin through suspension and restart', async t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'soduwork-connector-probe-'));
  const desktop = require('../main/desktop-host.cjs').createDesktopHost();
  const keys = ['SODUWORK_CONNECTOR_READS', 'SODUWORK_CHAT_CONNECTOR_READS'];
  const previous = keys.map(key => process.env[key]);
  t.after(async () => {
    keys.forEach((key, i) => {
      if (previous[i] === undefined) delete process.env[key];
      else process.env[key] = previous[i];
    });
    await desktop.close(() => {});
    fs.rmSync(folder, { recursive: true, force: true });
  });
  for (const key of keys) process.env[key] = '1';
  desktop.context.provide('soduWorkAgentRuntime');
  desktop.context.set('soduWorkAgentRuntime', {});
  desktop.mount((context, plugins) => require('../main/connector-platform/read-host.cjs').install(plugins, {
    context, app: { getPath: () => folder }, ipcMain: { handle() {}, removeHandler() {} }, safeStorage: {},
  }));
  const host = runtime({ desktop });
  await desktop.plugins.idle();
  assert.equal((await connectorProbe(samples(), host)).plugin, 'active');
  desktop.plugins.setEnabled('connector-reads', false);
  await desktop.plugins.idle();
  await assert.rejects(connectorProbe(samples(), host), /Read plugin not enabled/);
  desktop.plugins.setEnabled('connector-reads', true);
  await desktop.plugins.idle();
  assert.equal((await connectorProbe(samples(), host)).plugin, 'active');
  assert.deepEqual(fs.readdirSync(folder), []);
});

test('installation probe catches drift of generated content and the PPM extension', async () => {
  const host = runtime();
  const changed = samples();
  changed.authors[0].plan.version = '1.1.1';
  await assert.rejects(connectorProbe(changed, host), { code: 'ERR_ASSERTION' });
  const missing = samples();
  missing.extended = { ...missing.ppm, version: '1.0.1' };
  await assert.rejects(connectorProbe(missing, host), { code: 'ERR_ASSERTION' });
});
