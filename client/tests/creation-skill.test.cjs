'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const fixture = require('./fixture/pi-skill-model.cjs');

function packageDir(root, name, description, instructions) {
  const dir = path.join(root, 'packages', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), ['---', 'name: ' + name, 'description: ' + description,
    '---', instructions].join('\n'));
  return dir;
}

test('Pi supplies enabled descriptions and loads a guide only on the model’s actual read', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'soduwork-creation-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // A broad name is insufficient to select a workflow with narrower prerequisites.
  const marker = 'Fixture instructions for converting existing images only.';
  const avatar = packageDir(root, 'imagegen', 'Convert existing images into square avatars for profile pictures.', marker);
  const unrelated = packageDir(root, 'my-report', 'Reconcile monthly payments.', 'Unrelated fixture instructions.');
  const requests = ['生成一个可爱的小女孩', '请把工作目录里的 source.png 转成头像。', '请解释这种图像转换的原理。'];
  const reads = [];
  let turn = 0;
  const { session } = await fixture.open(t, root, {
    skillDirs: [avatar, unrelated], optionalSkillDirs: [avatar, unrelated],
  }, { respond(body) {
    const last = body.messages.at(-1);
    if (last.role === 'tool') {
      assert.ok(JSON.stringify(last.content).includes(marker));
      reads.push(turn);
      return;
    }
    assert.equal(last.role, 'user');
    assert.ok(JSON.stringify(last.content).includes(requests[turn]));
    assert.ok(!JSON.stringify(last.content).includes(marker));
    const system = JSON.stringify(body.messages.filter(row => row.role === 'system' || row.role === 'developer'));
    assert.match(system, /Convert existing images into square avatars/);
    assert.match(system, /所需输入和交付物都符合/);
    assert.ok(!system.includes(marker));
    if (turn === 1) return { index: 0, finish_reason: 'tool_calls', delta: { role: 'assistant',
      tool_calls: [{ index: 0, id: 'selected-by-model', type: 'function', function: { name: 'read',
        arguments: JSON.stringify({ path: path.join(avatar, 'SKILL.md') }) } }] } };
  } });
  for (const text of requests) {
    if (turn === 1) {
      const source = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPgMvoAAAF2AS0I82MqAAAAAElFTkSuQmCC', 'base64');
      fs.writeFileSync(path.join(root, 'work', 'source.png'), source);
    }
    const result = await session.submit(text).completion;
    assert.equal(result.ok, true, result.reason);
    turn++;
  }
  assert.deepEqual(reads, [1]);
  assert.deepEqual(session.snapshot().messages.filter(msg => msg.role === 'user').map(msg => msg.text), requests);
});

test('a Pi model without tool calls still receives an ordinary request with desktop capabilities enabled', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'soduwork-text-only-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let calls = 0;
  const { session } = await fixture.open(t, root, { skillDirs: [], capabilityIds: ['browser', 'office'] }, {
    model: { capabilityProfile: { toolCalling: { state: 'unsupported' } } },
    respond(body) {
      calls++;
      assert.equal(body.tools?.length || 0, 0);
      assert.match(JSON.stringify(body.messages.at(-1)), /写一首春天的短诗/);
    },
  });
  const reply = await session.submit('写一首春天的短诗').completion;
  assert.equal(reply.ok, true, reply.reason);
  assert.equal(calls, 1);
});
