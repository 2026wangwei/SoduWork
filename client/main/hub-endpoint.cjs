'use strict';

const fs = require('node:fs');
const path = require('node:path');
const PRODUCTION_HUB = require('./default-hub.cjs').bundledDefaultHub();
const SOURCE_HUB = 'http://127.0.0.1:18989';
const connections = new WeakMap();

const BAD_HUB = '后台地址应为不带路径的 http:// 或 https:// 地址';
// The installer origin is embedded before signing. Only source runs consult local preferences.
function normalizeHub(raw) {
  const value = String(raw || '').trim();
  if (/^(?:https?:\/\/)?\d+\.?(?=[:/?#]|$)/i.test(value)) {
    throw new Error('主机名不能只包含数字，请填写完整 IP 地址或域名');
  }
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
function loadSavedHub(app) {
  try { return normalizeHub(JSON.parse(fs.readFileSync(savedFile(app), 'utf8')).hub); }
  catch (_) { return ''; }
}
function saveHub(app, hub) {
  fs.writeFileSync(savedFile(app), JSON.stringify({ hub }), { encoding: 'utf8', mode: 0o600 });
}
function initialize(app, env = process.env, distributionProfile = require('./distribution.cjs').current()) {
  const source = app.isPackaged === false;
  let hub = source ? SOURCE_HUB : distributionProfile.hubOrigin;
  let internalTest = false, editable = false;
  const testHub = env.SODUWORK_TEST_HUB_URL;
  const testProfile = env.SODUWORK_USER_DATA;
  if (source && testHub) {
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
  } else if (source) {
    editable = true;
    const saved = loadSavedHub(app);
    if (saved) hub = saved;
  }
  const connection = Object.freeze({ hub, internalTest, editable });
  connections.set(app, connection);
  return connection;
}

function current(app) { return connections.get(app) || null; }
function accepts(app, hub) { const connection = current(app); return !connection || connection.hub === hub; }
// Fixed connections accept only their own origin. Source runs can persist a selection.
function prepare(app, rawHub) {
  const connection = current(app);
  if (!connection || !connection.editable) {
    return accepts(app, rawHub) ? { ok: true } : { ok: false, error: '此客户端使用固定的 SoduWork 服务' };
  }
  let target;
  try { target = normalizeHub(rawHub); } catch (error) { return { ok: false, error: error.message }; }
  if (target !== connection.hub) {
    try { saveHub(app, target); }
    catch (_) { return { ok: false, error: '无法保存服务地址，请检查本机存储空间或权限' }; }
    connections.set(app, Object.freeze({ hub: target, internalTest: false, editable: true }));
  }
  return { ok: true, hub: target };
}
module.exports = { PRODUCTION_HUB, initialize, current, accepts, prepare };
