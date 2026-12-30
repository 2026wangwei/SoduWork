'use strict';

const { EventEmitter } = require('node:events');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const assert = require('node:assert/strict');
const { Context } = require('@cordisjs/core');
const { accountId } = require('../../main/device-auth-request');
const { createDesktopPlugins } = require('../../main/desktop-plugins/manager.cjs');
const host = require('../../main/connector-platform/read-host.cjs');

function enable(t) {
  for (const key of ['SODUWORK_CONNECTOR_READS', 'SODUWORK_CONNECTOR_BINDINGS',
    'SODUWORK_CHAT_CONNECTOR_READS', 'SODUWORK_CONNECTOR_IMPORT']) {
    const original = process.env[key];
    process.env[key] = '1';
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
  }
}

function desktop(t, state) {
  require('node:fs').mkdirSync(state.app.getPath('userData'), { recursive: true });
  const context = new Context();
  const sender = new EventEmitter();
  sender.mainFrame = {};
  const window = { webContents: sender, isDestroyed: () => false };
  const BrowserWindow = { fromWebContents: () => window };
  let handler;
  const ipcMain = { handle(name, fn) { assert.equal(name, 'connector-definitions'); handler = fn; },
    removeHandler() { handler = null; } };
  const dialog = {
    showOpenDialog: async () => ({ canceled: false, filePaths: [path.resolve(__dirname,
      '../../../docs/superpowers/plans/connector-platform', state.file || 'ppm.product-only.connector.json')] }),
    showMessageBox: async (_, options) => {
      assert.equal(options.cancelId, 0);
      return { response: state.confirm ? await state.confirm(options) : 1 };
    },
  };
  state.keys ??= new Map();
  const safeStorage = {
    isEncryptionAvailable: () => !state.locked,
    encryptString(value) { const id = randomUUID(); state.keys.set(id, value); return Buffer.from(id); },
    decryptString: key => state.keys.get(key.toString()),
  };
  const identityOf = () => state.identity, signalOf = () => state.login.signal;
  const reader = host.desktop(context);
  const plugins = createDesktopPlugins(context, { file: state.pluginStateFile });
  host.install(plugins, { app: state.app, context, ipcMain, identityOf, safeStorage, signalOf, BrowserWindow, dialog,
    trusted: event => event.sender === sender && event.senderFrame === sender.mainFrame, bindingRequest: state.request });
  t.after(async () => { await plugins.dispose(); await context.stop(); });
  function invoke(action, input = {}) {
    const { hub, clientId } = state.identity;
    return handler({ sender, senderFrame: sender.mainFrame }, action, input, { uid: accountId(state.identity), hub, clientId });
  }
  async function install() {
    const review = await invoke('choose');
    assert.ok(review.ok, review.code);
    const saved = await invoke('install', { ticket: review.ticket });
    assert.ok(saved.ok, saved.code);
    return saved.summary;
  }
  return { context, plugins, reader, invoke, sender, install, identityOf, signalOf,
    service: () => context.get('soduWorkConnectorReads') };
}

module.exports = { enable, desktop };
