'use strict';

// Exercise the production Pi lifecycle and SDK against a loopback model. Only
// provider responses are synthetic; file writes, reads and delivery gates run.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resultState } = require('../main/pi-session/task-turn');

function messageText(message) {
  if (Array.isArray(message?.blocks)) return message.blocks.filter(block => block.kind === 'text')
    .map(block => block.text || '').join('\n');
  return typeof message?.content === 'string' ? message.content
    : (message?.content || []).map(part => part.text || '').join('\n');
}
function promptFacts(body) {
  const prompt = messageText(body.messages.findLast(message => message.role === 'user'));
  return JSON.parse(prompt.slice(prompt.indexOf('{'), prompt.lastIndexOf('}') + 1));
}
function isolatedRole(body) {
  const system = body.messages.filter(message => message.role === 'system').map(messageText).join('\n');
  if (system.includes('[SoduWork Independent Delivery Verifier]')) return 'review';
  if (system.includes('[SoduWork Delivery Presenter]')) return 'present';
  return 'worker';
}
function reviewReply(facts, repair) {
  return { text: JSON.stringify({
    verdict: repair ? 'repair' : 'pass',
    summary: repair ? '请重新读取文档核对正文。' : '成果与完成标准一致。',
    scores: facts.qualityDimensions.map(dimension => ({
      dimension: dimension.key, score: 95, reason: '隔离样本符合完成标准。',
      action: '', evidence: ['已核对提供的真实文件与工具证据。'],
    })),
    gaps: repair ? [{ check: 'acceptance_1', reason: '需要再次读取正文核对。', action: '仅重新读取已有文档，再次提供同一文件链接。' }] : [],
    evidence: ['内容已经核对。'], deliverables: [],
  }) };
}
function presentationReply(facts) {
  return { text: JSON.stringify({
    title: facts.status === 'completed' ? '成果已完成' : '成果需要处理',
    summary: facts.status === 'completed' ? '已完成约定成果，可直接使用。' : '已有成果仍有验收缺口。',
    deliverables: facts.deliverables,
    verification: ['已核对实际内容。'], limitations: facts.limitations,
  }) };
}
async function fixture(t, goal, acceptance) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'soduwork-goal-document-'));
  const f = await require('../e2e/fixtures/resumed-pi.cjs').create(root);
  t.after(async () => { await f.close(); fs.rmSync(root, { recursive: true, force: true }); });
  // A repository-root Markdown file must be accepted from this goal's explicit
  // reply and byte receipt, rather than a standalone workspace inference.
  fs.mkdirSync(path.join(f.cwd, '.git'));
  await f.open({ resumePath: '', intent: 'goal', goal, acceptance });
  return f;
}

for (const repair of [false, true]) {
  test(repair ? 'Pi document goal retains its delivery across a read-only repair cycle'
    : 'Pi document goal delivers a new repository-root Markdown file on its first review',
  { timeout: 20000 }, async t => {
    const name = '春天文档.md', content = '# 春天\n\n春风吹暖大地。\n柳树长出嫩芽。\n燕子飞回屋檐。\n';
    const goal = `在当前项目根目录创建 Markdown 文档《${name}》，标题为“春天”，正文三句话，读取核对后用文件链接交付。`;
    const f = await fixture(t, goal, '文件真实存在、非空可读，回复提供文件链接。');
    const reviews = [], presentations = [], workerCalls = [];
    const actions = [
      { tool: 'write', args: { path: name, content } },
      { tool: 'read', args: { path: name } },
      { text: `已创建并读取核对：[${name}](${name})` },
      ...(repair ? [
        { tool: 'read', args: { path: name } },
        { text: `已再次读取核对，无需修改：[${name}](${name})` },
      ] : []),
    ];
    f.reply(body => {
      const role = isolatedRole(body);
      if (role === 'review') {
        const facts = promptFacts(body); reviews.push(facts);
        return reviewReply(facts, repair && reviews.length === 1);
      }
      if (role === 'present') {
        const facts = promptFacts(body); presentations.push(facts);
        return presentationReply(facts);
      }
      workerCalls.push(body);
      return actions.shift() || { text: `成果：[${name}](${name})` };
    });
    const result = await f.handle.submit(goal, [], { submissionId: 'document-goal' }).completion;
    assert.equal(resultState(result), 'completed', JSON.stringify(result.snapshot?.execution?.quality));
    const execution = f.handle.snapshot().execution;
    assert.equal(execution.quality.phase, 'reviewed');
    assert.equal(execution.quality.rounds, repair ? 2 : 1);
    assert.equal(execution.harness.state, 'completed');
    assert.equal(reviews.length, repair ? 2 : 1, 'file delivery reaches independent semantic review');
    assert.ok(reviews.every(review => review.machineEvidence.deliverableCount === 1));
    assert.equal(workerCalls.length, repair ? 5 : 3);
    assert.equal(actions.length, 0);
    assert.equal(presentations.length, 1);
    assert.deepEqual(presentations[0].deliverables.map(file => [file.path, file.kind]), [[name, 'document']]);
    assert.equal(fs.readFileSync(path.join(f.cwd, name), 'utf8'), content);
    assert.equal(fs.existsSync(path.join(f.cwd, '.soduwork', 'delivery.json')), false,
      'ordinary file delivery does not require a model-authored manifest');
    const tools = f.handle.snapshot().tools;
    assert.equal(tools.filter(tool => tool.name === 'write').length, 1, 'repair must not rewrite correct bytes');
    assert.equal(tools.filter(tool => tool.name === 'read').length, repair ? 2 : 1);
    const final = f.handle.snapshot().messages.findLast(message => message.role === 'assistant');
    assert.match(messageText(final), /春天文档\.md/);
  });
}

test('a general Pi goal can deliver a visible result without files or engineering gates', { timeout: 20000 }, async t => {
  const goal = '计算 7 加 5。';
  const f = await fixture(t, goal, '结果等于12。');
  let workerCalls = 0, reviews = 0;
  f.reply(body => {
    const role = isolatedRole(body);
    if (role === 'review') { reviews++; return reviewReply(promptFacts(body), false); }
    if (role === 'present') return presentationReply(promptFacts(body));
    workerCalls++;
    return { text: '7 + 5 = 12。' };
  });
  const result = await f.handle.submit(goal).completion;
  assert.equal(resultState(result), 'completed');
  assert.equal(f.handle.snapshot().execution.harness.workKind, 'general');
  assert.equal(f.handle.snapshot().execution.quality.phase, 'reviewed');
  assert.equal(workerCalls, 1);
  assert.equal(reviews, 1);
  assert.equal(f.handle.snapshot().tools.length, 0);
});

test('a conversational Pi goal preserves its exact answer without tools or a document audit', { timeout: 20000 }, async t => {
  const goal = '用一句话回答用户。';
  const f = await fixture(t, goal, '只输出“你好。”');
  f.reply(() => ({ text: '你好。' }));
  const result = await f.handle.submit(goal).completion;
  assert.equal(resultState(result), 'completed');
  assert.equal(f.handle.snapshot().execution.quality.phase, 'reviewed');
  assert.equal(f.requests.length, 1);
  assert.equal(f.handle.snapshot().tools.length, 0);
  assert.equal(messageText(f.handle.snapshot().messages.findLast(message => message.role === 'assistant')), '你好。');
});

for (const [role, action] of [
  ['review', 'cancel'], ['present', 'cancel'], ['review', 'pauseGoal'], ['present', 'disableGoal'],
]) {
  test(action + ' interrupts the Pi ' + (role === 'review' ? 'verifier' : 'presenter') + ' without publishing or retrying', { timeout: 20000 }, async t => {
    const goal = '计算 7 加 5。';
    const f = await fixture(t, goal, '结果等于12。');
    const held = Promise.withResolvers(), closed = Promise.withResolvers();
    const calls = [];
    f.reply(body => {
      const current = isolatedRole(body);
      calls.push(current);
      if (current === role) return { respond(response) {
        response.once('close', closed.resolve);
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.flushHeaders();
        held.resolve();
      } };
      if (current === 'review') return reviewReply(promptFacts(body), false);
      return { text: '7 + 5 = 12。' };
    });
    // Cover the direct send path used for goal continuation as well as the queue.
    const completion = role === 'review' ? f.handle.submit(goal, [], { submissionId: 'stop-' + role }).completion
      : f.handle.send(goal, [], { internal: true, goalMode: true });
    await held.promise;
    if (action === 'cancel') {
      const stop = await f.handle.cancel({ userInitiated: true });
      assert.equal(stop.stopped, true);
      assert.equal(f.handle.inFlight(), false);
    } else assert.equal(f.handle[action]().ok, true);
    assert.equal(resultState(await completion), action === 'pauseGoal' ? 'waiting' : 'stopped');
    await closed.promise;
    assert.deepEqual(calls, role === 'review' ? ['worker', 'review'] : ['worker', 'review', 'present']);
    const snap = f.handle.snapshot();
    assert.equal(snap.status, 'aborted');
    assert.equal(snap.messages.some(m => m.scope === 'goal-final'), false);
    if (action === 'disableGoal') {
      assert.equal(snap.execution.quality.phase, 'cancelled');
      assert.equal(snap.execution.canContinue, false);
      return;
    }
    assert.equal(snap.execution.harness.state, 'paused');
    assert.equal(snap.execution.quality.phase, 'paused');
    assert.equal(snap.execution.canContinue, true);
    const resumePath = f.handle.resumeLocation();
    f.handle.close();
    const restored = await f.open({ resumePath, resumeCwd: f.cwd });
    assert.equal(restored.snapshot().execution.harness.state, 'paused');
    assert.equal(restored.snapshot().execution.canContinue, true);
    assert.equal(restored.snapshot().messages.some(m => m.scope === 'goal-final'), false);
  });
}

test('Pi records every private review and presenter attempt once across reopen', { timeout: 20000 }, async t => {
  const goal = '计算 7 加 5。';
  const f = await fixture(t, goal, '结果等于12。');
  const calls = [];
  let facts;
  f.reply(body => {
    const role = isolatedRole(body);
    calls.push(role);
    if (role === 'worker') return { text: '7 + 5 = 12。' };
    if (calls.filter(r => r === role).length === 1) {
      if (role === 'review') facts = promptFacts(body);
      return { text: 'private malformed helper reply' };
    }
    return role === 'review' ? reviewReply(facts, false) : presentationReply(promptFacts(body));
  });
  const result = await f.handle.submit(goal).completion;
  assert.equal(resultState(result), 'completed');
  assert.deepEqual(calls, ['worker', 'review', 'review', 'present', 'present']);
  const ledger = handle => handle.snapshot().usageReceipts.map(r =>
    [r.at, r.agent, r.provider, r.model, r.usage.total ?? r.usage.totalTokens]);
  const live = ledger(f.handle);
  assert.equal(live.length, calls.length);
  assert.ok(live.every(([at, agent, provider, model, tokens]) =>
    at > 0 && agent === 'pi' && provider === 'soduwork' && model === 'fixture-model' && tokens === 28));
  const resumePath = f.handle.resumeLocation();
  f.handle.close();
  assert.doesNotMatch(fs.readFileSync(resumePath, 'utf8'), /private malformed helper reply/);
  const restored = await f.open({ resumePath, resumeCwd: f.cwd });
  assert.deepEqual(ledger(restored), live);
  assert.doesNotMatch(JSON.stringify(restored.uiSnapshot()), /private malformed helper reply|usageReceipts/);
  await restored.submit('Thanks.').completion;
  assert.equal(ledger(restored).length, live.length + 1);
});
