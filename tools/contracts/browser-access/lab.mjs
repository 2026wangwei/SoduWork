// Isolated Chrome for Testing lab. No desktop profile or global host registration.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const root = import.meta.dirname;
const name = 'com.soduwork.browser_p0';
const mime = { html: 'text/html', js: 'text/javascript', css: 'text/css' };

async function serve(site, servers, traffic, acceptance = false) {
  const files = new Map([site + '.html', 'site.js', 'site.css'].map(file =>
    ['/' + file, readFileSync(join(root, 'fixtures', file))]));
  if (acceptance) {
    for (const file of ['selection.js', 'selection.css', 'selection.html']) {
      files.set(file === 'selection.html' ? '/ppm.html' : '/' + file, readFileSync(join(root, 'fixtures', file)));
    }
  }
  const server = createServer((req, res) => {
    const path = req.url;
    if (req.headers.host !== '127.0.0.1:' + server.address().port || req.method !== 'GET' ||
        (!files.has(path) && path !== '/favicon.ico')) {
      traffic.unexpected++;
      res.writeHead(404).end();
      return;
    }
    if (path === '/favicon.ico') return res.writeHead(204).end();
    traffic.assets++;
    res.writeHead(200, {
      'Content-Type': mime[path.split('.').at(-1)] + '; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'"
    }).end(files.get(path));
  });
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

function register(profile, id, origins) {
  if (!/^[a-p]{32}$/.test(id)) throw new Error('Unexpected extension id');
  const quote = s => "'" + s.replaceAll("'", "'\\''") + "'";
  const path = join(profile, 'start-host');
  writeFileSync(path, [
    '#!/bin/sh',
    ...(process.versions.electron ? ['export ELECTRON_RUN_AS_NODE=1'] : []),
    'export SW_P0_EXTENSION_ID=' + id,
    'export SW_P0_ORIGINS=' + quote(JSON.stringify(origins)),
    'exec ' + quote(process.execPath) + ' ' + quote(join(root, 'native', 'host.cjs')) + ' "$@"', ''
  ].join('\n'), { mode: 0o700 });
  const hosts = join(profile, 'NativeMessagingHosts');
  mkdirSync(hosts, { recursive: true });
  writeFileSync(join(hosts, name + '.json'), JSON.stringify({
    name, path, type: 'stdio', description: 'SoduWork P0 fixture host',
    allowed_origins: ['chrome-extension://' + id + '/']
  }));
}

// The test runner speaks CDP only to the child over anonymous pipes.
function protocol(child) {
  const pending = new Map();
  let seq = 0;
  let buffer = '';
  function finish(id, error, value) {
    const entry = pending.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.delete(id);
    if (error) entry.reject(new Error(entry.method + ' ' + error.message));
    else entry.resolve(value);
  }
  function fail(error) {
    for (const id of pending.keys()) finish(id, error);
  }
  child.on('error', fail);
  child.on('exit', () => fail(new Error('Chrome exited')));
  child.stdio[3].on('error', fail);
  child.stdio[4].setEncoding('utf8').on('error', fail).on('data', chunk => {
    const packets = (buffer + chunk).split('\0');
    buffer = packets.pop();
    for (const packet of packets) {
      const { id, result, error } = JSON.parse(packet);
      if (id) finish(id, error, result);
    }
  });
  return (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => finish(id, new Error('timed out')), 12000);
    pending.set(id, { resolve, reject, timer, method });
    child.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
  });
}

export async function launch(options = {}) {
  return start(options);
}

// The optional operator check is the only networked use of this lab. A
// dedicated profile gets no native host, pilot secret or additional adapter.
// Never let a page URL, profile or launch options reach the desktop pilot.
export async function verifyLoginBoundary(input, signal) {
  if (typeof input !== 'string' || input.length > 270 ||
      !/^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}\/login\/?$/.test(input))
    throw Error('INVALID_LOGIN_PAGE');
  const { hostname, href } = new URL(input);
  if (input !== href || /\.(?:localhost|local)$/.test(hostname)) throw Error('INVALID_LOGIN_PAGE');
  const { observe, verifyTab } = await import('./observe.mjs');
  const lab = await start({ observe, signal }, hostname);
  try { return await verifyTab(lab, input); }
  finally { await lab.close(); }
}

async function start({ demo = false, observe, signal, pilot, acceptance = false, review }, loginHost) {
  if (typeof acceptance !== 'boolean' || (acceptance && (pilot || loginHost))) throw Error('SCOPE_DENIED');
  // Author replay can only narrow one built-in fixture. These pins are
  // written by the lab, never taken from page content or native messages.
  if (review !== undefined && (pilot || acceptance || loginHost || demo || !review ||
      !['ppm', 'erp'].includes(review.site) || typeof review.dated !== 'boolean'))
    throw Error('SCOPE_DENIED');
  const scoped = acceptance || pilot?.site === 'ppm' || review?.site === 'ppm';
  const binary = realpathSync(process.env.CHROME_FOR_TESTING ||
    join(root, '../../../.local/browser-p0/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'soduwork-p0-')));
  const profile = join(temp, 'profile');
  const extension = join(temp, 'extension');
  const servers = [];
  const traffic = { assets: 0, unexpected: 0 };
  let child, send, closing;
  const close = () => closing ??= cleanup();
  const stop = () => { if (child?.pid) void close(); };
  signal?.addEventListener('abort', stop, { once: true });
  async function cleanup() {
    try {
      if (child?.pid && child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit');
        const kill = setTimeout(() => child.kill('SIGKILL'), 5000);
        send('Browser.close').catch(() => {});
        try { await exited; } finally { clearTimeout(kill); }
      }
    } finally {
      signal?.removeEventListener('abort', stop);
      for (const s of servers) {
        s.close();
        s.closeAllConnections();
      }
      rmSync(temp, { recursive: true, force: true, maxRetries: 4 });
    }
  }
  try {
    const origins = {
      ppm: await serve('ppm', servers, traffic, scoped),
      erp: await serve('erp', servers, traffic)
    };
    signal?.throwIfAborted();
    cpSync(join(root, 'extension'), extension, { recursive: true });
    if (scoped || pilot || review) {
      // The local report and Pi use the same independent page/row policy.
      const popup = join(extension, 'share.html');
      cpSync(join(extension, 'selection.cjs'), join(extension, 'selection.js'));
      writeFileSync(popup, readFileSync(popup, 'utf8').replace('<script type="module"',
        '<script src="selection.js"></script>\n<script type="module"'));
    }
    if (observe && !demo) {
      // Install a passive trace in the temporary popup before initialization.
      const popup = join(extension, 'share.html');
      writeFileSync(join(extension, 'observer.js'), '(' + observe.toString() + ')()');
      writeFileSync(popup, readFileSync(popup, 'utf8').replace('<script type="module"',
        '<script src="observer.js"></script>\n<script type="module"'));
    }
    const mode = pilot ? { pilot: true, pilotSite: pilot.site } : {};
    if (acceptance) mode.acceptance = true;
    writeFileSync(join(extension, 'origins.json'), JSON.stringify({ ...origins, ...mode, review }));
    mkdirSync(profile);
    child = spawn(binary, [
      '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check',
      '--use-mock-keychain', '--password-store=basic', '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE ' + (loginHost || '127.0.0.1'),
      '--disable-background-networking', '--disable-sync', '--disable-component-update',
      '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
      '--window-size=1360,900', ...(demo ? [] : ['--headless=new']),
      'about:blank'
    ], {
      env: {
        ...(review ? { SW_BROWSER_REVIEW_SITE: review.site, SW_BROWSER_REVIEW_DATED: String(Number(review.dated)) } : {}),
        ...(acceptance ? { SW_BROWSER_ACCEPTANCE: '1' } : {}),
        ...(pilot ? { SW_BROWSER_PILOT: '1', SW_BROWSER_PILOT_SITE: pilot.site, SW_BROWSER_PIPE: pilot.path, SW_BROWSER_HANDOFF: pilot.token } : {}),
        PATH: '/usr/bin:/bin', LANG: process.env.LANG, DISPLAY: process.env.DISPLAY,
        HOME: temp, TMPDIR: temp, CFFIXED_USER_HOME: temp, XDG_CONFIG_HOME: temp
      },
      stdio: ['ignore', 'ignore', !loginHost && process.env.P0_DEBUG ? 'inherit' : 'ignore', 'pipe', 'pipe']
    });
    send = protocol(child);
    const { product } = await send('Browser.getVersion');
    const { id } = await send('Extensions.loadUnpacked', { path: extension });
    signal?.throwIfAborted();
    if (!loginHost) register(profile, id, origins);
    return { send, id, product, origins, traffic, close, child };
  } catch (error) {
    await close();
    throw error;
  }
}

export async function until(fn, label, timeout = 5000) {
  const start = Date.now();
  do {
    const result = await fn();
    if (result) return result;
    await delay(25);
  } while (Date.now() - start < timeout);
  throw new Error('Timeout waiting for ' + label);
}
