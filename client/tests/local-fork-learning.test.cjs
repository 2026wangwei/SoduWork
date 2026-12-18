'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { summary, observe, matches } = require('../main/conversation/local-fork-learning.cjs');

function snap(question = 'make a mobile website') {
  return { status: 'idle', messages: [{ role: 'user', text: 'create desktop site' },
    { role: 'assistant', text: 'desktop built', done: true, stopReason: 'stop' },
    { role: 'user', text: question },
    { role: 'assistant', text: 'mobile built', done: true, stopReason: 'stop' }] };
}
test('only the latest completed pair is learned, never inherited work or a partial answer', () => {
  assert.deepEqual(summary(snap(), 'B', []), { goal: 'make a mobile website', result: 'mobile built' });
  assert.equal(summary(snap('继续'), 'B', []), undefined);
  assert.equal(summary(snap(), 'B', [['make a mobile website', 'mobile built']]), undefined);
  const failed = snap();
  failed.messages.at(-1).stopReason = 'error';
  assert.equal(summary(failed, 'B', []), undefined);
});

test('no backfill at attach or close and only one write per new completion', () => {
  const writes = [];
  let send;
  const session = { sessionId: 'B', ui: {}, snapshot: snap, on(fn) { send = kind => fn({ kind }); } };
  observe(session, row => writes.push(row), []);
  send('settled');
  assert.equal(writes.length, 0);
  send('started'); send('turn-finished'); send('settled');
  assert.equal(writes.length, 1);
  send('started'); send('cancelled'); send('settled');
  session.ui.memorySubscription();
  assert.equal(writes.length, 1);
});

test('unpromoted statements remain searchable by source and position after 80 messages', () => {
  const messages = [{ role: 'user', text: '南区仓库的收货窗口是周二上午。' }];
  for (let i = 0; i < 100; i++) messages.push({ role: 'user', text: 'unrelated task ' + i });
  assert.equal(matches(messages, '收货窗口', 'B')[0].turn, 1);
  assert.equal(matches(messages, '南区仓库', 'B')[0].tier, 'evidence');
  assert.equal(matches(messages, '南区仓库', 'B')[0].sessionId, 'B');
});
