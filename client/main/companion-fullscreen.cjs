'use strict';

const path = require('node:path');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');

// One request at a time. The helper only reads foreground geometry and ownership,
// and exits on EOF even when Electron exits without running its shutdown hooks.
function watchFullscreen({ app, bounds, update, timers = globalThis, launch = spawn }) {
  const windows = process.platform === 'win32';
  if (!windows && (process.platform !== 'linux' || !process.env.DISPLAY || process.env.WAYLAND_DISPLAY)) return () => {};
  const python = app.isPackaged
    ? path.join(process.resourcesPath, 'python', windows ? 'python.exe' : 'bin/python3')
    : process.env.SODUWORK_TEST_PYTHON || (windows ? 'python' : 'python3');
  const script = path.join(app.isPackaged ? process.resourcesPath : __dirname, 'companion_fullscreen.py');
  let child;
  try {
    child = launch(python, ['-I', '-B', script, String(process.pid)],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  } catch { return () => {}; }
  const lines = createInterface({ input: child.stdout });
  let stopped = false, timer;
  function stop() {
    if (stopped) return;
    stopped = true;
    timers.clearTimeout(timer);
    lines.close();
    child.stdin.destroy();
    if (child.exitCode == null) child.kill();
  }
  function failed() {
    if (stopped) return;
    stop();
    update(false);
  }
  function sample() {
    if (stopped) return;
    try {
      const { x, y, width, height } = bounds();
      timer = timers.setTimeout(failed, 5000);
      child.stdin.write([x, y, width, height].map(Math.round).join(' ') + '\n');
    } catch { failed(); }
  }
  child.on('error', failed);
  child.stdin.on('error', failed);
  child.stdout.on('error', failed);
  child.once('exit', failed);
  lines.on('line', value => {
    if (stopped) return;
    if (value !== '0' && value !== '1') return failed();
    timers.clearTimeout(timer);
    timer = timers.setTimeout(sample, 400);
    update(value === '1');
  });
  sample();
  return stop;
}

module.exports = { watchFullscreen };
