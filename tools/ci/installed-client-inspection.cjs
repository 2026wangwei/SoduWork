'use strict';
const assert = require('node:assert/strict');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

const path = require('node:path');
const fs = require('node:fs');
const { fileURLToPath, pathToFileURL } = require('node:url');

function installedRole(value, appPath) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'file:' || url.host || path.basename(appPath) !== 'app.asar') return null;
    const file = fileURLToPath(url), archive = path.dirname(file), entry = path.basename(file);
    if (path.basename(archive) !== 'app.asar') return null;
    let role;
    if (entry === 'index.html') role = 'overlay';
    else if (entry === 'desk.html' && url.searchParams.get('panel') === 'workspace') role = 'workspace';
    else return null;
    if (!path.relative(appPath, archive)) return role;
    // Electron and the inspector may spell the same archive using a short path or a system symlink.
    // A standalone Node process can resolve the archive itself, but cannot traverse its HTML entries.
    if (!path.relative(fs.realpathSync.native(appPath), fs.realpathSync.native(archive))) return role;
  } catch { /* Ignore unrelated DevTools targets. */ }
  return null;
}

function installedPages(targets, appPath) {
  const pages = targets.filter(page => page.type === 'page' && installedRole(page.url, appPath));
  // The overlay opens independently and may appear before the workspace.
  return ['workspace', 'overlay'].every(role => pages.some(page => installedRole(page.url, appPath) === role)) ? pages : [];
}

// Executed in the installed renderer. All probes are observational.
async function inspectRenderer(role, entryUrl) {
  const api = window.soduWorkAPI;
  const dom = { title: document.title, url: location.href, ready: document.readyState,
    body: document.body?.innerText.slice(0, 800) || '', scripts: document.scripts.length, bridge: typeof api };
  if (dom.url.split(/[?#]/, 1)[0] !== entryUrl) return dom;
  if (role === 'workspace') {
    const visible = element => element?.checkVisibility({ visibilityProperty: true, opacityProperty: true });
    const shell = document.querySelector('.workspace-shell');
    const login = document.querySelector('.soduwork-auth-gate:not(.is-restoring) .soduwork-auth-form');
    const account = login?.querySelector('#soduWorkAuthAccount'), submit = login?.querySelector('button[type=submit]');
    if (visible(login) && visible(account) && !account.disabled && visible(submit)) dom.workspaceView = 'sign-in';
    else if (visible(shell) && shell.innerText.trim()) dom.workspaceView = 'workspace';
    dom.initialized = typeof window.WorkspaceShell?.mount === 'function' && typeof api?.conversationSession?.open === 'function' &&
      Boolean(dom.workspaceView);
  } else {
    // The overlay intentionally has no rendered text when all desktop widgets are hidden.
    dom.initialized = typeof _initialPaintDone !== 'undefined' && _initialPaintDone === true &&
      typeof render === 'function' && Boolean(document.querySelector('.stage #pet') && document.querySelector('.stage #petBubble'));
    if (dom.initialized && typeof api?.getOverlayShape === 'function' && typeof api?.isEmergency === 'function') {
      const shape = await api.getOverlayShape();
      dom.overlayHealthy = Boolean(shape && shape.bounds?.width > 0 && shape.bounds?.height > 0 &&
        (shape.supported === false || shape.supported === true && shape.reported === true) && await api.isEmergency() === false);
    }
  }
  return dom;
}

async function waitForRenderer(call, { appPath, role, pageUrl, timeoutMs = 30000, pollMs = 250 }) {
  assert.ok(['workspace', 'overlay'].includes(role), 'Unrecognized installed renderer');
  const entryUrl = (pageUrl || pathToFileURL(path.join(appPath, role === 'workspace' ? 'desk.html' : 'index.html')).href).split(/[?#]/, 1)[0];
  const deadline = Date.now() + timeoutMs;
  let lastState;
  do {
    const value = await call('Runtime.evaluate', { returnByValue: true, awaitPromise: true,
      expression: '(' + inspectRenderer.toString() + ')(' + JSON.stringify(role) + ',' + JSON.stringify(entryUrl) + ')' });
    assert.equal(value.exceptionDetails, undefined);
    const dom = value.result.value;
    assert.equal(installedRole(dom.url, appPath), role, 'Installed page changed during inspection');
    lastState = JSON.stringify({ ready: dom.ready, scripts: dom.scripts, bodyChars: dom.body?.length || 0,
      url: dom.url, bridge: dom.bridge, initialized: dom.initialized, overlayHealthy: dom.overlayHealthy });
    if (dom.ready === 'complete' && dom.scripts > 0 && dom.bridge === 'object' && dom.initialized &&
        (role === 'overlay' ? dom.overlayHealthy === true : dom.body?.trim())) return dom;
    await delay(pollMs);
  } while (Date.now() < deadline);
  throw Error('Installed renderer did not finish loading within ' + timeoutMs + 'ms; last state: ' + lastState);
}

// Executed in the installed Electron main process. Guest frames and sibling windows cannot attest visibility.
function nativeWindowState(targetId, url, electron) {
  if (typeof targetId !== 'string' || !targetId) throw Error('Missing renderer target ID');
  const contents = electron.webContents.fromDevToolsTargetId(targetId);
  if (!contents || contents.isDestroyed() || contents.getURL() !== url) throw Error('Installed renderer target changed');
  const owner = electron.BrowserWindow.fromWebContents(contents);
  if (!owner || owner.isDestroyed() || owner.webContents !== contents) throw Error('Installed renderer has no owning window');
  const visible = owner.isVisible();
  if (typeof visible !== 'boolean') throw Error('Installed window visibility is unavailable');
  return { windowId: owner.id, webContentsId: contents.id, visible };
}

async function captureInstalledWindow(observed, targetId, destination, evaluateMain, call) {
  const native = await evaluateMain('(' + nativeWindowState.toString() + ')(' + JSON.stringify(targetId) + ',' +
    JSON.stringify(observed.url) + ',process.mainModule.require("electron"))');
  assert.equal(typeof native?.visible, 'boolean', 'Installed window visibility is unavailable');
  observed.nativeWindow = native;
  if (!native.visible) {
    assert.ok(observed.role === 'overlay' && observed.initialized === true &&
      observed.overlayHealthy === true && observed.localStoragePreserved === true, 'Required installed window is hidden');
    // An intentionally unmapped transparent window has no visible surface to capture on X11.
    observed.screenshotStatus = 'hidden-overlay';
    observed.screenshot = null;
    return;
  }
  const shot = await call('Page.captureScreenshot', { format: 'png' });
  const png = Buffer.from(shot.data, 'base64');
  assert.ok(png.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
    png.subarray(-12).equals(Buffer.from('0000000049454e44ae426082', 'hex')), 'Incomplete screenshot PNG');
  fs.writeFileSync(destination, png);
  const size = await evaluateMain('process.mainModule.require("electron").nativeImage.createFromPath(' +
    JSON.stringify(destination) + ').getSize()');
  assert.ok(size?.width > 0 && size?.height > 0, 'Installed screenshot could not be decoded');
  observed.screenshot = destination;
  observed.screenshotSize = size;
  observed.screenshotStatus = 'captured';
}

module.exports = { installedRole, installedPages, waitForRenderer, captureInstalledWindow };
