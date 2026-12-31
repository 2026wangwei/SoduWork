'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');

// Electron's Chromium relauncher sets NoNewPrivs on its child. A desktop
// restart must inherit the caller's policy unchanged, including restrictions
// already imposed by the system. Wait for the single-instance lock to go away.
const WAIT_FOR_EXIT = `
import os, sys, time
parent = int(sys.argv[1])
deadline = time.monotonic() + 60
while os.getppid() == parent:
    if time.monotonic() >= deadline:
        sys.exit(1)
    time.sleep(0.05)
os.execv(sys.argv[2], sys.argv[2:])
`;

function schedule({ execPath, args }, {
  python = path.join(process.resourcesPath, 'python/bin/python3'), launch = spawn,
} = {}) {
  const child = launch(python, ['-I', '-S', '-c', WAIT_FOR_EXIT, String(process.pid), execPath, ...args],
    { detached: true, stdio: 'ignore' });
  child.once('error', () => console.warn('[startup] Linux restart helper unavailable'));
  if (!child.pid) throw new Error('Linux restart helper unavailable');
  child.unref();
}

function relaunch(app, options) {
  if (process.platform !== 'linux' || !app.isPackaged || !process.resourcesPath) {
    return app.relaunch(options);
  }
  try {
    schedule({ execPath: options?.execPath || process.execPath, args: options?.args || process.argv.slice(1) });
  } catch {
    // Older installations may lack the bundled interpreter.
    return app.relaunch(options);
  }
}

module.exports = { relaunch, schedule };
