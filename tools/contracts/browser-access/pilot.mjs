// Development only. No permanent browser registration or network listener.
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { open, maxFrame } from './native/delivery.cjs';
import { launch } from './lab.mjs';
import { openSite } from './chrome.mjs';

const denied = () => new Error('SCOPE_DENIED');

// A private directory and a fresh key separate concurrent requests. Reject
// unexpected peers, bad frames and late deliveries without echoing any bytes.
async function inbox(signal) {
  // macOS limits Unix socket path lengths even with an absolute TMPDIR.
  const dir = mkdtempSync(join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'sw-pilot-'));
  const path = join(dir, 'grant.sock');
  const key = randomBytes(32);
  let receive, connection, used = false;
  const message = new Promise(resolve => { receive = resolve; });
  const server = createServer({ allowHalfOpen: true }, socket => {
    if (used || signal.aborted) { socket.destroy(); return; }
    used = true;
    connection = socket;
    const fail = () => { receive(null); socket.destroy(); };
    let bytes = Buffer.alloc(0);
    socket.setTimeout(2500, fail);
    socket.once('error', fail);
    socket.once('close', () => receive(null));
    socket.on('data', chunk => {
      if (bytes.length + chunk.length > maxFrame) return fail();
      bytes = Buffer.concat([bytes, chunk]);
    });
    socket.once('end', () => {
      try {
        signal.throwIfAborted();
        const value = open(key, bytes);
        socket.end(Buffer.from([1]));
        receive(value);
      } catch { fail(); }
    });
  });
  let disposed = false;
  function close() {
    if (disposed) return;
    disposed = true;
    receive(null);
    key.fill(0);
    connection?.destroy();
    if (server.listening) server.close();
    rmSync(dir, { recursive: true, force: true });
  }
  try {
    chmodSync(dir, 0o700);
    server.listen(path);
    await once(server, 'listening');
    server.on('error', () => receive(null));
    return { message, close, address: { path, token: key.toString('base64url') } };
  } catch { close(); throw denied(); }
}

// The automated driver is supplied only by the source-tree test harness.
export async function collect({ site, signal }, drive) {
  if (!['ppm', 'erp'].includes(site) || signal.aborted || process.platform === 'win32') throw denied();
  const box = await inbox(signal);
  let lab, watch;
  const abort = () => box.close();
  try {
    signal.throwIfAborted();
    signal.addEventListener('abort', abort, { once: true });
    lab = await launch({ demo: !drive, signal, pilot: { ...box.address, site } });
    const closed = once(lab.child, 'exit').then(() => null);
    const page = await openSite(lab, site);
    // Closing the selected tab need not terminate Chrome on macOS.
    const lost = new Promise(resolve => {
      async function inspect() {
        try {
          const { targetInfo } = await lab.send('Target.getTargetInfo', { targetId: page.targetId });
          if (targetInfo.url !== page.url) return resolve(null);
          if (watch) watch = setTimeout(inspect, 300);
        } catch { resolve(null); }
      }
      watch = setTimeout(inspect, 300);
    });
    if (drive) await drive(lab, page, box.address);
    const value = await Promise.race([box.message, closed, lost]);
    if (!value || signal.aborted || lab.traffic.unexpected) throw denied();
    // Let Chrome receive the host acknowledgement before removing its profile.
    if (!drive) await delay(450, undefined, { signal });
    return value;
  } catch { throw denied(); }
  finally {
    clearTimeout(watch);
    watch = undefined;
    signal.removeEventListener('abort', abort);
    box.close();
    await lab?.close();
  }
}
