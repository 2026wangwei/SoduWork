'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');

const script = path.resolve(__dirname, '../main/companion_fullscreen.py');
const venv = path.resolve(__dirname, '../../hub-backend/.venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const python = process.env.SODUWORK_TEST_PYTHON ||
  (fs.existsSync(venv) ? venv : process.platform === 'win32' ? 'python' : 'python3');

function run(code, input = '') {
  const result = spawnSync(python, ['-I', '-B', '-c', 'import runpy, sys\nm = runpy.run_path(sys.argv[1])\n' + code, script],
    { encoding: 'utf8', input, timeout: 10000, windowsHide: true });
  assert.equal(result.status, 0, result.error?.message || result.stderr);
  return result.stdout.trim().split(/\r?\n/);
}

test('companion monitor requires coverage of the selected physical screen, returning one bit per request', () => {
  const output = run("m['serve'](lambda rect: m['covers'](rect, -1600, 0, 1600, 1000))",
    '-1600 0 1600 1000\n0 0 1920 1080\n-1600 0 1600 1040\n0 0 0 0\ninvalid\n-1600 0 1600 1000\n');
  assert.deepEqual(output, ['1', '0', '0', '0', '0', '1']);
});

test('Windows companion monitor excludes its owner, shell, normal maximization and other monitors', () => {
  const output = run(`
from unittest.mock import Mock, patch
user = Mock()
user.GetForegroundWindow.return_value = 21
user.GetShellWindow.return_value = 10
user.GetWindowLongW.return_value = 0x00C00000
user.IsZoomed.return_value = False
user.GetSystemMetrics.side_effect = lambda index: (1920, 1080)[index]
def write(target, **data):
    for key, value in data.items():
        setattr(target._obj, key, value)
    return 1
user.GetWindowThreadProcessId.side_effect = lambda h, p: write(p, value=pid)
user.GetClassNameW.side_effect = lambda h, p, size: setattr(p, "value", kind) or 1
user.GetClientRect.side_effect = lambda h, p: write(p, right=1920, bottom=height)
user.ClientToScreen.side_effect = lambda h, p: write(p, x=x, y=0)
with patch.object(m['c'], 'WinDLL', return_value=user, create=True):
    probe = m['windows'](123)
def check():
    print(int(bool(probe((0, 0, 1920, 1080)))))
pid, kind, height, x = 123, "Window", 1080, 0
check()
pid = 456
check()
print(int(bool(probe((0, 0, 1921, 1081)))))
user.IsZoomed.return_value = True
check()
user.GetWindowLongW.return_value = 0
check()
x = 1920
check()
x, height = 0, 1040
check()
height, kind = 1080, 'WorkerW'
check()
kind = 'Shell_TrayWnd'
check()
user.GetForegroundWindow.return_value = 10
check()
`);
  assert.deepEqual(output, ['0', '1', '1', '0', '1', '0', '0', '0', '0', '0']);
});
