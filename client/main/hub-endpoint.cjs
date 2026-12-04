'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const PRODUCTION_HUB = require('./default-hub.cjs').bundledDefaultHub();
const SOURCE_HUB = 'http://127.0.0.1:18989';
const connections = new WeakMap();

const BAD_HUB = '后台地址应为不带路径的 http:// 或 https:// 地址';
// Source runs default to the local Hub; packaged clients default to the hosted Hub.
// Installed builds restore choices made with the same bundled default. Source runs
// also accept the launcher's unscoped address in their separate development profile.
// The isolated integration harness keeps a fixed connection:
// - an unpackaged, separately profiled integration harness may opt into its own
//   loopback backend (SODUWORK_TEST_HUB_URL; internalTest, never editable);
// Both packaged and source clients may select a self-hosted Hub at login.
function normalizeHub(raw) {
  const value = String(raw || '').trim();
  let parsed;
  try { parsed = new URL(/^https?:\/\//i.test(value) ? value : 'http://' + value); }
  catch (_) { throw new Error(BAD_HUB); }
  if (!/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password ||
      parsed.search || parsed.hash || (parsed.pathname && parsed.pathname !== '/')) {
    throw new Error(BAD_HUB);
  }
  return parsed.origin;
}
function savedFile(app) { return path.join(app.getPath('userData'), 'hub-endpoint.json'); }
function saveHub(app, hub, packageHub) {
  const file = savedFile(app);
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temporary, JSON.stringify({ hub, packageHub }), { flag: 'wx', mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}
function loadSavedHub(app, packageHub) {
  try {
    const saved = JSON.parse(fs.readFileSync(savedFile(app), 'utf8'));
    if (packageHub && saved.packageHub !== packageHub) {
      // Record the switch even when the user keeps this build's default. Otherwise
      // switching back could resurrect a custom selection from the previous build.
      saveHub(app, packageHub, packageHub);
      return packageHub;
    }
    return normalizeHub(saved.hub);
  } catch (_) {
    // A missing, invalid or unwritable preference must permit startup at the default.
    return '';
  }
}
function initialize(app, env = process.env, distributionProfile = require('./distribution.cjs').current()) {
  const packageHub = app.isPackaged === false ? undefined : distributionProfile.hubOrigin;
  let hub = packageHub || SOURCE_HUB;
  let internalTest = false, editable = false;
  const testHub = env.SODUWORK_TEST_HUB_URL;
  const testProfile = env.SODUWORK_USER_DATA;
  if (!app.isPackaged && testHub) {
    const value = new URL(testHub);
    const profile = path.resolve(app.getPath('userData'));
    const installedNames = ['SoduWork', 'soduwork', distributionProfile.userDataName, distributionProfile.linuxPackageName].filter(Boolean);
    const reserved = installedNames.map(name => path.resolve(app.getPath('appData'), name).toLowerCase());
    if (!['http:', 'https:'].includes(value.protocol) ||
        !['127.0.0.1', '[::1]', 'localhost'].includes(value.hostname) ||
        value.username || value.password || value.search || value.hash || value.pathname !== '/' ||
        !testProfile || path.resolve(testProfile) !== profile || reserved.includes(profile.toLowerCase())) {
      throw new Error('Internal Hub tests require a loopback URL and an isolated SODUWORK_USER_DATA directory');
    }
    hub = value.origin; internalTest = true;
  } else {
    editable = true;
    const saved = loadSavedHub(app, packageHub);
    if (saved) hub = saved;
  }
  const connection = Object.freeze({ hub, internalTest, editable });
  connections.set(app, { connection, packageHub });
  return connection;
}

function current(app) { return connections.get(app)?.connection || null; }
function accepts(app, hub) { const connection = current(app); return !connection || connection.hub === hub; }
// Commit a self-hosted service selection. Fixed test connections only
// ever accept their own hub, and an invalid editable address changes nothing.
function prepare(app, rawHub) {
  const connection = current(app);
  if (!connection || !connection.editable) {
    return accepts(app, rawHub) ? { ok: true } : { ok: false, error: '此客户端使用固定的 SoduWork 服务' };
  }
  let target;
  try { target = normalizeHub(rawHub); } catch (error) { return { ok: false, error: error.message }; }
  if (target !== connection.hub) {
    const state = connections.get(app);
    try { saveHub(app, target, state.packageHub); }
    catch (_) { return { ok: false, error: '无法保存服务地址，请检查本机存储空间或权限' }; }
    state.connection = Object.freeze({ hub: target, internalTest: false, editable: true });
  }
  return { ok: true, hub: target };
}
module.exports = { PRODUCTION_HUB, initialize, current, accepts, prepare };
