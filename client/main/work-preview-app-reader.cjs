'use strict';

// The renderer never chooses a caller. Only the installed package loader can
// bind a reviewed revision to a committed primary document in a private session.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const contract = require('../core/plugin-package-page.cjs');
const settings = require('./app-settings-store.cjs');
const appOwner = require('./work-preview-app-owner.cjs');
const documents = new WeakMap();
const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const enabled = () => require('./connector-platform/recipient-policy.cjs').enabled('page');

function registry(app) {
  const stat = fs.statSync(path.join(app.getPath('userData'), 'personal-plugins.json'), { bigint: true });
  return [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

// Run in the resource worker on a registry miss. Hash the installed content
// itself as well as its installation metadata, including replacements in place.
function fingerprint(plugin) {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  if (!plugin.pluginId?.startsWith('local:') || !uuid.test(plugin.pluginId.slice(6)) || !uuid.test(plugin.installationId) ||
      !plugin.enabled || plugin.builtIn || plugin.template !== 'app' || plugin.localDraft?.sourcePluginId ||
      !plugin.ui?.contributions?.some(row => row.source?.bridge?.capabilities?.includes('connector.read'))) return;
  return hash([plugin.pluginId, plugin.installationId, plugin.createdAt, plugin.updatedAt, plugin.version, plugin.checksum,
    plugin.ui, plugin.localDraft.resources]);
}

function capture(app, pluginId, { row, definition, revision }) {
  if (!definition.readerFingerprint || !pluginId.startsWith('local:') || row?.slot !== 'workspace.navigation' ||
      row.source?.type !== 'package' || row.source.mediaUrls?.length ||
      row.source.bridge?.capabilities?.length !== 1 || row.source.bridge.capabilities[0] !== 'connector.read') return;
  const origin = contract.origin(pluginId), entry = contract.entry(row.source.entry);
  const binding = { pluginId, origin };
  const scope = settings.scope(binding), generation = settings.generation(binding);
  const digest = hash(['package-reader-v1', definition.readerFingerprint, pluginId, row.id, entry, origin, scope, generation]);
  const current = () => {
    try { return registry(app) === revision && settings.scope(binding) === scope && settings.generation(binding) === generation; }
    catch { return false; }
  };
  if (!current()) return;
  return { principal: Object.freeze({ kind: 'page', id: pluginId, digest, origin }),
    contributionId: row.id, url: origin + '/' + entry, current };
}

// Trusted local review tooling only. No route in the SDK, renderer or agent.
function principal(app, pluginId, contributionId) {
  const revision = registry(app);
  const plugin = require('./personal-plugins').getInstalled(app, pluginId);
  const row = plugin.ui?.contributions?.find(item => item.id === contributionId);
  const pin = capture(app, pluginId, { row, definition: { readerFingerprint: fingerprint(plugin) }, revision });
  if (!pin) throw Error('即用入口不符合本地连接器只读条件');
  return pin.principal;
}

function bind(wc, pin) {
  const revoke = () => {
    const previous = documents.get(wc);
    documents.delete(wc);
    previous?.controller.abort();
  };
  wc.on('will-navigate', (event, url) => { if (url !== pin.url) event.preventDefault(); });
  wc.on('did-start-navigation', revoke);
  wc.on('did-navigate-in-page', revoke);
  wc.on('render-process-gone', revoke);
  wc.once('destroyed', revoke);
  // History mutations cannot turn another same-origin document into the entry.
  wc.on('did-navigate', (_event, url, status) => {
    revoke();
    if (url === pin.url && status === 200 && enabled() && pin.current()) {
      documents.set(wc, { pin, frame: wc.mainFrame, controller: new AbortController(), busy: false });
    }
  });
}

const denied = () => ({ ok: false, code: 'SCOPE_DENIED', reason: '当前即用页面无法读取该连接器' });
async function read(item, source, request, deps, live, bridgeSignal) {
  const wc = source?.sender, doc = documents.get(wc);
  if (!doc || doc.busy) return denied();
  const { pin, frame, controller } = doc;
  const signal = bridgeSignal ? AbortSignal.any([controller.signal, bridgeSignal]) : controller.signal;
  const current = () => {
    try {
      appOwner.assertCurrent(item);
      const root = item.appWindowRoot;
      return enabled() && !signal.aborted && documents.get(wc) === doc && live() &&
        root?.id === item.id && root.appTabs?.active() === item &&
        wc === item.view.webContents && wc.mainFrame === frame && frame.url === pin.url && wc.getURL() === pin.url &&
        item.appBridge.appId === 'plugin:' + pin.principal.id && item.appBridge.contributionId === pin.contributionId &&
        item.appBridge.origin === pin.principal.origin && item.appBridge.capabilities.includes('connector.read') && pin.current();
    } catch { return false; }
  };
  doc.busy = true;
  try {
    if (!frame || source.senderFrame !== frame || !current()) return denied();
    const result = await deps.readConnectorPage?.({
      identity: deps.identityOf(deps.app), principal: pin.principal,
      current, signal, request,
    });
    if (!current() || !result) return denied();
    if (!result.ok) return result.code === 'LIMIT_EXCEEDED' ? { ...denied(), code: result.code } : denied();
    return { ok: true, value: { rows: result.value.rows.map(({ data }) => ({ data })) } };
  } catch { return denied(); }
  finally { doc.busy = false; }
}
module.exports = { fingerprint, principal, enabled, capture, bind, read };
