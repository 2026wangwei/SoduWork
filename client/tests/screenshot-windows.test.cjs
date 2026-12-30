'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const main = path.resolve(__dirname, '../main');
const source = fs.readFileSync(path.join(main, 'screenshot-windows.cjs'), 'utf8');
const python = path.resolve(main, 'venv/Scripts/python.exe');
const displays = [
  { nativeOrigin: { x: 0, y: 0 }, bounds: { x: 0, y: 0, width: 2, height: 2 }, scaleFactor: 2 },
  { nativeOrigin: { x: -3, y: 0 }, bounds: { x: -3, y: 0, width: 3, height: 2 }, scaleFactor: 1.5 }
];
// On mixed-DPI Windows desktops even nativeOrigin can be expressed in DIP.
const screen = { dipToScreenRect: (_window, bounds) => bounds.x === -3
  ? { x: -4, y: 0, width: 4, height: 3 }
  : { x: 0, y: 0, width: 4, height: 4 } };

// Never call the real capture executable, even when the tests run on Windows.
function fixture({ processOverrides, available = true } = {}) {
  const calls = [];
  const child = Object.assign(new EventEmitter(), {
    stdin: Object.assign(new EventEmitter(), {
      commands: [], end(value) { this.commands.push(value); }, destroy() { this.destroyed = true; }
    }),
    stdout: Object.assign(new EventEmitter(), { destroy() { this.destroyed = true; } }),
    kill() { this.killed = true; }
  });
  const module = {};
  let timeout;
  vm.runInNewContext(source, {
    module, Buffer, __dirname: main,
    process: { platform: 'win32', env: { SODUWORK_SOURCE_RUNNER_PYTHON: python }, ...processOverrides },
    require: name => ({
      'node:path': path,
      'node:fs': { existsSync: () => available, readFileSync: fs.readFileSync },
      'node:child_process': { spawn(...args) { calls.push(args); return child; } }
    })[name],
    setTimeout: callback => { timeout = callback; }, clearTimeout: () => { timeout = null; }
  });
  return { calls, child, capture: module.exports.captureWindows, prepare: module.exports.prepareWindows,
    timeout: () => timeout() };
}

function packet() {
  const header = Buffer.alloc(36);
  [2, -4, 0, 4, 3, 0, 0, 4, 4].forEach((value, i) => header.writeInt32LE(value, i * 4));
  return Buffer.concat([header, Buffer.alloc(48, 23), Buffer.alloc(64, 42)]);
}

test('mixed-DPI monitors match physical origins across out-of-order, fragmented pipe writes', async () => {
  const { calls, child, capture } = fixture();
  assert.equal(calls.length, 0);
  const promise = capture(displays, screen);
  assert.equal(calls.length, 1);
  const [bin, args, options] = calls[0];
  assert.equal(bin, python);
  assert.deepEqual(Array.from(args), ['-I', '-S', '-B', '-c',
    fs.readFileSync(path.join(main, 'screenshot-windows.py'), 'utf8')]);
  assert.equal(options.windowsHide, true);
  assert.deepEqual(Array.from(options.stdio), ['pipe', 'pipe', 'ignore']);
  assert.deepEqual(child.stdin.commands, ['1']);
  const bytes = packet();
  for (let pos = 0; pos < bytes.length; pos += 11) child.stdout.emit('data', bytes.subarray(pos, pos + 11));
  child.emit('close', 0);
  const result = await promise;
  assert.deepEqual(Array.from(result, frame => [frame.width, frame.height]), [[4, 4], [4, 3]]);
  assert.deepEqual(result[0].bgra, Buffer.alloc(64, 42));
  assert.deepEqual(result[1].bgra, Buffer.alloc(48, 23));
  assert.notEqual(result[0].bgra.buffer, result[1].bgra.buffer);
  assert.equal(child.killed, undefined);
});

test('a prepared helper receives no command until requested, and can only run once', async () => {
  const { child, prepare } = fixture();
  const request = prepare(displays, screen);
  assert.deepEqual(child.stdin.commands, []);
  const promise = request();
  assert.equal(request(), null);
  assert.deepEqual(child.stdin.commands, ['1']);
  child.stdout.emit('data', packet());
  child.emit('close', 0);
  assert.equal((await promise).length, 2);
  assert.equal(request(), null);
});

test('expired or prematurely closed helpers cannot supply pixels or be started later', () => {
  for (const mode of ['abort', 'stdout', 'close', 'stdin']) {
    const { child, prepare } = fixture(), controller = new AbortController();
    const request = prepare(displays, screen, { signal: controller.signal });
    if (mode === 'abort') controller.abort();
    if (mode === 'stdout') child.stdout.emit('data', packet());
    if (mode === 'close') child.emit('close', 1);
    if (mode === 'stdin') child.stdin.emit('error', new Error('pipe closed'));
    assert.equal(request(), null);
    assert.deepEqual(child.stdin.commands, []);
    assert.equal(child.stdin.destroyed, true);
  }
});

test('incomplete, extra, mismatched or duplicate monitor data never reaches an editor', async () => {
  for (const invalid of [
    packet().subarray(0, -1), Buffer.concat([packet(), Buffer.alloc(1)]),
    packet().fill(0, 0, 4), packet().fill(0, 4, 8), packet().fill(1, 8, 12),
    packet().fill(255, 12, 16), packet().fill(0, 16, 20), packet().fill(9, 28, 29)
  ]) {
    const { child, capture } = fixture();
    const promise = capture(displays, screen);
    child.stdout.emit('data', invalid);
    child.emit('close', 0);
    assert.equal(await promise, null);
  }
});

test('without DIP conversion only exact physical native origins are accepted', async () => {
  for (const x of [-3, -4]) {
    const { child, capture } = fixture();
    const promise = capture([displays[0], { ...displays[1], nativeOrigin: { x, y: 0 } }], {});
    child.stdout.emit('data', packet());
    child.emit('close', 0);
    const result = await promise;
    if (x === -3) assert.equal(result, null);
    else assert.deepEqual(result[1].bgra, Buffer.alloc(48, 23));
  }
});

test('timeout, cancellation and helper failure discard all received bytes', async () => {
  for (const event of ['timeout', 'abort', 'error', 'pipe', 'exit']) {
    const { child, capture, timeout } = fixture();
    const controller = new AbortController();
    const promise = capture(displays, screen, { signal: controller.signal });
    child.stdout.emit('data', packet());
    if (event === 'abort') controller.abort();
    if (event === 'timeout') timeout();
    if (event === 'error') child.emit('error', new Error('spawn failed'));
    if (event === 'pipe') child.stdout.emit('error', new Error('pipe failed'));
    if (event === 'exit') child.emit('close', 1);
    assert.equal(await promise, null);
    assert.equal(child.stdout.destroyed, true);
    if (event !== 'exit') assert.equal(child.killed, true);
  }
});

test('unavailable, oversized and pre-cancelled captures skip the helper', async () => {
  for (const options of [{ processOverrides: { platform: 'linux' } }, { available: false },
    { processOverrides: { env: { SODUWORK_SOURCE_RUNNER_PYTHON: 'python.exe' } } }]) {
    const { calls, capture } = fixture(options);
    assert.equal(await capture(displays, screen), null);
    assert.equal(calls.length, 0);
  }
  const { calls, capture } = fixture();
  assert.equal(await capture(displays, screen, { signal: AbortSignal.abort() }), null);
  assert.equal(await capture([{ ...displays[1], nativeOrigin: null }], {}), null);
  assert.equal(await capture([{ ...displays[0], bounds: { width: 3840, height: 2160 } }], screen), null);
  assert.equal(calls.length, 0);
});

test('packaged app only runs the bundled interpreter', async () => {
  const resourcesPath = path.join(main, 'resources');
  const { calls, child, capture } = fixture({ processOverrides: { resourcesPath } });
  const promise = capture(displays, screen);
  assert.equal(calls[0][0], path.join(resourcesPath, 'python/python.exe'));
  child.emit('close', 1);
  assert.equal(await promise, null);
});
