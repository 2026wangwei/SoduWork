'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHarness } = require('./native-composer-harness.cjs');

test('voice release sends the matching transcript through the normal composer', async t => {
  const f = await createHarness(t);
  const text = '帮我整理这份会议记录';
  await f.command({ action: 'edit', edit: 1, text, start: text.length, end: text.length, composing: false });
  await f.command({ action: 'send-voice', value: '已经过期的识别结果' });
  assert.equal(f.calls.filter(x => x.method === 'send').length, 0);
  await f.command({ action: 'send-voice', value: text });
  await f.until(() => f.calls.some(x => x.method === 'send'));
  const requests = f.calls.filter(x => x.method === 'send');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].args.text, text);
  assert.ok(requests[0].args.messageId);
  await f.command({ action: 'send-voice', value: text });
  assert.equal(f.calls.filter(x => ['send', 'say', 'stop'].includes(x.method)).length, 1);
});

test('empty, composing and disabled voice drafts cannot submit', async t => {
  const f = await createHarness(t);
  await f.command({ action: 'send-voice', value: '' });
  const text = '请保留草稿';
  await f.command({ action: 'edit', edit: 1, text, start: 0, end: 0, composing: true });
  await f.command({ action: 'send-voice', value: text });
  await f.command({ action: 'edit', edit: 2, text, start: 0, end: 0, composing: false });
  f.doc.querySelector('#nchatSend').disabled = true;
  await f.command({ action: 'send-voice', value: text });
  assert.equal(f.doc.querySelector('#nchatInput').value, text);
  assert.equal(f.calls.filter(x => ['send', 'say', 'stop'].includes(x.method)).length, 0);
});

test('voice stop reaches the accepted task while history is slow; stale stop never sends a draft', async t => {
  let acknowledgeSend, releaseHistory, stopped = false, attempts = 0;
  const f = await createHarness(t, {respond(method) {
    if (method === 'send') return new Promise(resolve => { acknowledgeSend = resolve; });
    if (method === 'stop') {
      if (++attempts === 1) return {ok:false, reason:'Runner unavailable'};
      stopped = true;
      return {ok:true};
    }
    if (method === 'poll') {
      if (!releaseHistory) return new Promise(resolve => { releaseHistory = resolve; });
      return {ok:true, status:stopped ? 'stopped' : 'running', items:[]};
    }
  }});
  const button = () => f.latest().toolbar.find(row => row.slot === 'send');
  const text = '误识别的语音';
  await f.command({action:'edit', edit:1, text, start:text.length, end:text.length, composing:false});
  await f.command({action:'send-voice', value:text});
  await f.until(() => acknowledgeSend);
  await f.until(() => button().stop && !button().disabled);
  const id = button().id;
  await f.command({action:'stop', id, stopRequest:1});
  await f.until(() => button().busy && button().disabled);
  assert.equal(f.latest().stopRequest, 1);
  assert.equal(attempts, 0, 'the Runner cannot receive a stop without an accepted task');
  acknowledgeSend({ok:true, taskId:'voice-stop-task'});
  await f.until(() => attempts === 1 && button().stop && !button().disabled);
  await f.command({action:'stop', id:button().id, stopRequest:2});
  await f.until(() => attempts === 2 && button().busy);
  assert.deepEqual(f.calls.filter(x => x.method === 'stop').map(x => x.args.taskId), ['voice-stop-task', 'voice-stop-task']);
  releaseHistory({ok:true, status:'stopped', items:[]});
  await f.until(() => !button().busy && !button().stop);
  const next = '先保留这句话';
  await f.command({action:'edit', edit:2, text:next, start:next.length, end:next.length, composing:false});
  await f.command({action:'stop', id, stopRequest:3});
  await f.until(() => f.latest().stopRequest === 3);
  assert.deepEqual(f.calls.filter(x => ['send','say','stop'].includes(x.method)).map(x => x.method), ['send','stop','stop']);
  assert.equal(f.doc.querySelector('#nchatInput').value, next);
});
