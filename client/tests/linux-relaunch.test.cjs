'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { schedule } = require('../main/linux-relaunch.cjs');

test('the restart helper receives literal arguments, never a command string', () => {
  const args = ['--ozone-platform=x11', '--', 'a file.txt', '$(ignored)'];
  const child = new EventEmitter();
  child.pid = 123;
  let released = false;
  child.unref = () => { released = true; };
  schedule({ execPath: '/opt/app', args }, { python: '/opt/python', launch(file, argv, options) {
    assert.equal(file, '/opt/python');
    assert.deepEqual(argv.slice(0, 3), ['-I', '-S', '-c']);
    assert.deepEqual(argv.slice(4), [String(process.pid), '/opt/app', ...args]);
    assert.deepEqual(options, { detached: true, stdio: 'ignore' });
    return child;
  } });
  assert.equal(released, true);
});

test('Linux restart waits for parent exit and inherits the original process policy',
  { skip: process.platform !== 'linux' }, async t => {
    const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'restart-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const output = path.join(root, 'result');
    const script = path.join(root, 'parent.cjs');
    fs.writeFileSync(script, `
      const fs = require('node:fs');
      const [modulePath, output] = process.argv.slice(2);
      require(modulePath).schedule({
        execPath: process.execPath,
        args: ['-e', "const fs=require('node:fs'), out=process.argv[1];" +
          "fs.writeFileSync(out+'.tmp',fs.readFileSync('/proc/self/status'));fs.renameSync(out+'.tmp',out)", output]
      }, { python: '/usr/bin/python3' });
      setTimeout(() => { if (fs.existsSync(output)) process.exitCode = 1; }, 250);
    `);
    const result = spawnSync(process.execPath, [script, require.resolve('../main/linux-relaunch.cjs'), output],
      { encoding: 'utf8', timeout: 5000 });
    assert.equal(result.status, 0, result.stderr);
    const policy = file => fs.readFileSync(file, 'utf8').match(/^NoNewPrivs:\s*(\d+)/m)[1];
    const deadline = Date.now() + 5000;
    while (!fs.existsSync(output) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(policy(output), policy('/proc/self/status'));
  });
