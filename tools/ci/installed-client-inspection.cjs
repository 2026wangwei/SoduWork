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
async function inspectRenderer(role, entryUrl, checkStorage) {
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
  if (checkStorage) dom.localStoragePreserved = localStorage.getItem('soduwork-install-acceptance-marker-' + role) === 'preserved';
  return dom;
}

async function readRenderer(call, role, entryUrl, checkStorage = false) {
  const value = await call('Runtime.evaluate', { returnByValue: true, awaitPromise: true,
    expression: '(' + inspectRenderer.toString() + ')(...' + JSON.stringify([role, entryUrl, checkStorage]) + ')' });
  assert.equal(value.exceptionDetails, undefined);
  return value.result.value;
}

function rendererReady(dom, role) {
  return dom.ready === 'complete' && dom.scripts > 0 && dom.bridge === 'object' && dom.initialized === true &&
    (role === 'overlay' ? dom.overlayHealthy === true : Boolean(dom.body?.trim()));
}

async function waitForRenderer(call, { appPath, role, pageUrl, timeoutMs = 30000, pollMs = 250, deadline = Date.now() + timeoutMs }) {
  assert.ok(['workspace', 'overlay'].includes(role), 'Unrecognized installed renderer');
  const entryUrl = (pageUrl || pathToFileURL(path.join(appPath, role === 'workspace' ? 'desk.html' : 'index.html')).href).split(/[?#]/, 1)[0];
  let lastState;
  do {
    const dom = await readRenderer(call, role, entryUrl);
    assert.equal(installedRole(dom.url, appPath), role, 'Installed page changed during inspection');
    lastState = JSON.stringify({ ready: dom.ready, scripts: dom.scripts, bodyChars: dom.body?.length || 0,
      url: dom.url, bridge: dom.bridge, initialized: dom.initialized, overlayHealthy: dom.overlayHealthy });
    if (rendererReady(dom, role)) return dom;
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

async function captureInstalledWindow(observed, targetId, destination, evaluateMain, call, { deadline = Date.now(), pollMs = 250 } = {}) {
  const expression = '(' + nativeWindowState.toString() + ')(' + JSON.stringify(targetId) + ',' +
    JSON.stringify(observed.url) + ',process.mainModule.require("electron"))';
  async function visibility(remainingMs) {
    const current = await evaluateMain(expression, remainingMs);
    assert.equal(typeof current?.visible, 'boolean', 'Installed window visibility is unavailable');
    const previous = observed.nativeWindow;
    if (previous) assert.ok(previous.windowId === current.windowId && previous.webContentsId === current.webContentsId,
      'Installed window changed during capture');
    observed.nativeWindow = current;
    return current.visible;
  }
  function recordHidden(reason) {
    assert.ok(observed.role === 'overlay' && observed.initialized === true &&
      observed.overlayHealthy === true && observed.localStoragePreserved === true, 'Required installed window is hidden');
    observed.screenshotStatus = 'hidden-overlay';
    observed.screenshotReason = reason;
    observed.screenshot = null;
  }
  const remainingMs = deadline - Date.now();
  let visible = await visibility(observed.role === 'workspace' && remainingMs > 0 ? remainingMs : undefined);
  while (!visible && observed.role === 'workspace') {
    // DOM readiness can precede ready-to-show. Share the renderer deadline with the native mapping check.
    const remaining = deadline - Date.now();
    assert.ok(remaining > 0, 'Required installed window is hidden');
    await delay(Math.min(pollMs, remaining));
    const budget = deadline - Date.now();
    assert.ok(budget > 0, 'Required installed window is hidden');
    visible = await visibility(budget);
  }
  if (!visible) return recordHidden('hidden-before-capture');
  let shot;
  try {
    shot = await call('Page.captureScreenshot', { format: 'png' });
  } catch (error) {
    if (observed.role !== 'overlay' || error.code !== 'CDP_COMMAND_TIMEOUT' || error.method !== 'Page.captureScreenshot') throw error;
    // An older release can hide its greeting while the compositor is capturing it.
    if (await visibility()) throw error;
    const current = await readRenderer(call, 'overlay', observed.url.split(/[?#]/, 1)[0], true);
    assert.ok(current.url === observed.url && rendererReady(current, 'overlay') && current.localStoragePreserved === true,
      'Hidden overlay could not be revalidated after capture timed out');
    if (await visibility()) throw error;
    return recordHidden('hidden-during-capture');
  }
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
