'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const lifecycle = require('../main/pi-session/tool-lifecycle');

test('automatic acceptance blocks report writes outside the client path', async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'soduwork-report-guard-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const session = { cwd, agent: { beforeToolCall: async () => undefined } };
  lifecycle.install(session);
  const expected = path.join(cwd, '验收报告-fixed.json');
  const clear = lifecycle.setAcceptanceReportPath(session, expected);
  const wrong = path.join(cwd, 'other', '验收报告-other.json');
  assert.equal((await session.agent.beforeToolCall({ toolCall: { name: 'write' },
    args: { path: wrong, content: '{}' } })).block, true);
  assert.equal(await session.agent.beforeToolCall({ toolCall: { name: 'write' },
    args: { path: expected, content: '{}' } }), undefined);
  assert.equal((await session.agent.beforeToolCall({ toolCall: { name: 'bash' },
    args: { command: 'rm "' + expected + '"' } })).block, true);
  assert.equal((await session.agent.beforeToolCall({ toolCall: { name: 'bash' },
    args: { command: 'ls -la "' + expected + '" && python3 -c "import json; json.load(open(\'' + expected + '\'))"' } })), undefined);
  clear();
  assert.equal(await session.agent.beforeToolCall({ toolCall: { name: 'write' },
    args: { path: wrong, content: '{}' } }), undefined);
});
