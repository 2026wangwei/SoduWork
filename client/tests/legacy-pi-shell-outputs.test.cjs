'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { outputTurns } = require('../main/conversation/legacy-pi-output-evidence.cjs');
const { capture } = require('../main/conversation/device-history-artifacts.cjs');
const { workbook } = require('../e2e/fixtures/legacy-pi-deliverables.cjs');

test('script-generated files in a legacy Pi allocation retain their exact producing turn without a saved ref', async t => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pi-shell-artifacts-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, 'temp', 'chat-abcdef-1234');
  fs.mkdirSync(cwd, { recursive: true });
  const row = { id: 'original-session', adapterId: 'pi', cwd };
  const entries = [{ type: 'session', id: row.id, cwd }], owners = new Map();
  function message(message, when = Date.now()) {
    const entry = { type: 'message', timestamp: new Date(when).toISOString(), message };
    entries.push(entry);
    return entry;
  }
  function beginTurn() {
    const user = message({ role: 'user', content: 'generate the files' });
    owners.set(user, { turnId: user.timestamp + '-' + entries.length, userMessageIndex: owners.size * 4 });
    return owners.get(user).turnId;
  }
  function call(name, args, start, end, isError = false) {
    const id = 'call-' + entries.length;
    message({ role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id, name, arguments: args }] }, start);
    message({ role: 'toolResult', toolName: name, toolCallId: id, isError, content: [] }, end);
  }
  const endReply = text => message({ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text }] });
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aGZsAAAAASUVORK5CYII=';
  const bytes = workbook();
  const producer = 'const {writeFileSync} = require("node:fs");\n' +
    'writeFileSync("icon.png", Buffer.from("' + png + '","base64"));\n' +
    'writeFileSync("预算.xlsx", Buffer.from("' + bytes.toString('base64') + '","base64"));';
  const run = 'render.cjs';
  const staleTurn = beginTurn();
  fs.writeFileSync(path.join(cwd, run), producer);
  call('write', { path: run, content: producer }, Date.now()-9000, Date.now()-8000);
  call('bash', { command: 'node render.cjs' }, Date.now()-7000, Date.now()-6000);
  endReply('`预算.xlsx`');
  const owner = beginTurn();
  call('write', { path: run, content: producer });
  const start = Date.now()-1;
  execFileSync(process.execPath, [run], { cwd });
  const end = Date.now();
  call('bash', { command: 'node render.cjs' }, start, end);
  fs.writeFileSync(path.join(cwd, 'unproven.xlsx'), bytes);
  endReply('已生成 `预算.xlsx`，还有 `unproven.xlsx`。\n\n```soduwork-media\n{"type":"gallery","items":[{"url":"icon.png"}]}\n```');
  const turns = outputTurns(entries, cwd, owners);
  async function inspect(options = {}) {
    const pending = new Set();
    const items = (await capture({ row, workRoot: root, piOutputTurns: turns, pendingOutputs: pending, ...options }))?.items || [];
    return { found: items.map(item => [item.metadata.relative, item.source.turnId]).sort(), pending };
  }
  const { found, pending } = await inspect();
  assert.deepEqual(found, [['icon.png', owner], ['预算.xlsx', owner]]);
  assert.deepEqual(pending, new Set([JSON.stringify([staleTurn, '预算.xlsx']), JSON.stringify([owner, 'unproven.xlsx'])]));
  fs.writeFileSync(path.join(cwd, '预算.xlsx'), 'later different workbook');
  fs.utimesSync(path.join(cwd, '预算.xlsx'), (end + 1000) / 1000, (end + 1000) / 1000);
  assert.deepEqual((await inspect()).found, [['icon.png', owner]]);
  assert.deepEqual((await inspect({ workRoot: cwd })).found, []);
  fs.writeFileSync(path.join(cwd, run), 'overwritten script');
  assert.deepEqual((await inspect()).found, []);
});
