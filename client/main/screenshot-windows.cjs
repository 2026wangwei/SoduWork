'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const MAX_BYTES = 64 * 1024 * 1024;
const TIMEOUT_MS = 1500;

function pythonPath() {
  if (process.resourcesPath && !process.defaultApp) return path.join(process.resourcesPath, 'python', 'python.exe');
  return process.env.SODUWORK_SOURCE_RUNNER_PYTHON ||
    path.resolve(__dirname, '../../hub-backend/.venv/Scripts/python.exe');
}

function displayGeometry(display, screen) {
  const { bounds, scaleFactor = 1 } = display;
  // Electron on Windows may expose nativeOrigin in DIPs, even at 200% scale.
  // Use Chromium's monitor-aware conversion (including negative origins).
  const origin = screen.dipToScreenRect?.(null, bounds) ?? display.nativeOrigin;
  if (![origin.x, origin.y].every(Number.isInteger) ||
      ![bounds.width, bounds.height, scaleFactor].every(n => Number.isFinite(n) && n > 0)) {
    throw new Error('Unknown display geometry');
  }
  return { x: origin.x, y: origin.y, width: bounds.width * scaleFactor,
    height: bounds.height * scaleFactor, tolerance: Math.ceil(scaleFactor) };
}

// Little endian: count, then a physical x, y, width, height for each monitor.
// Win32 enumeration order need not match Electron's. A rounded DIP rectangle
// may span one extra DIP, so retain the exact size of the corresponding DIB.
function matchFrames(header, geometry) {
  if (header.readUInt32LE() !== geometry.length) return null;
  const ordered = [], incoming = [];
  let budget = MAX_BYTES;
  for (let i = 0; i < geometry.length; i++) {
    const start = 4 + i * 16;
    const x = header.readInt32LE(start), y = header.readInt32LE(start + 4);
    const width = header.readUInt32LE(start + 8), height = header.readUInt32LE(start + 12);
    const index = geometry.findIndex(item => item.x === x && item.y === y);
    const expected = geometry[index];
    if (!expected || ordered[index] || !width || !height || width > 32768 || height > 32768 ||
        Math.abs(width - expected.width) > expected.tolerance ||
        Math.abs(height - expected.height) > expected.tolerance) return null;
    const size = width * height * 4;
    if (size > budget) return null;
    budget -= size;
    // Keep each IPC payload in its own backing store, isolated from other screens.
    const frame = { width, height, bgra: Buffer.allocUnsafeSlow(size) };
    ordered[index] = frame;
    incoming.push(frame);
  }
  return { ordered, incoming };
}

function prepareReader(child, geometry, signal) {
  let request;
  const result = new Promise(resolve => {
    const header = Buffer.alloc(4 + 16 * geometry.length);
    let frames, index = 0, offset = 0, requested = false, settled = false, timer;
    request = () => {
      if (settled || requested) return null;
      requested = true;
      timer = setTimeout(cancel, TIMEOUT_MS);
      try { child.stdin.end('1'); } catch (_) { cancel(); }
      return result;
    };
    function finish(result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      if (!result) {
        child.stdin.destroy();
        child.stdout.destroy();
        if (child.exitCode == null) child.kill();
      }
      resolve(result);
    }
    function cancel() { finish(null); }
    child.once('error', cancel);
    child.stdin.once('error', cancel);
    child.stdout.once('error', cancel);
    child.once('close', code => finish(code === 0 && frames && index === geometry.length ? frames.ordered : null));
    child.stdout.on('data', chunk => {
      if (settled) return;
      if (!requested) return cancel();
      let start = 0;
      while (start < chunk.length) {
        const target = frames ? frames.incoming[index]?.bgra : header;
        if (!target) return cancel();
        const copied = chunk.copy(target, offset, start);
        start += copied;
        offset += copied;
        if (offset === target.length) {
          offset = 0;
          if (frames) index++;
          else {
            frames = matchFrames(header, geometry);
            if (!frames) return cancel();
          }
        }
      }
    });
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
  });
  return request;
}

function prepareWindows(displays, screen, { signal } = {}) {
  if (process.platform !== 'win32' || signal?.aborted || !Array.isArray(displays) ||
      !displays.length || displays.length > 16) return null;
  try {
    const geometry = displays.map(display => displayGeometry(display, screen));
    if (geometry.reduce((sum, item) => sum + item.width * item.height * 4, 0) > MAX_BYTES) return null;
    const python = pythonPath();
    if (!path.isAbsolute(python) || !fs.existsSync(python)) return null;
    // Reading the fixed script also works inside app.asar. Never invoke a shell
    // or pass user content. All pixels travel over a private, short-lived pipe.
    const script = fs.readFileSync(path.join(__dirname, 'screenshot-windows.py'), 'utf8');
    const child = spawn(python, ['-I', '-S', '-B', '-c', script], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']
    });
    return prepareReader(child, geometry, signal);
  } catch (_) { return null; }
}

async function captureWindows(displays, screen, options) {
  const request = prepareWindows(displays, screen, options);
  return request ? request() : null;
}

module.exports = { captureWindows, prepareWindows };
