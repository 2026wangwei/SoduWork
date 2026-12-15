'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { withTaskAccessDefault, supportsStandardSession } = require('../main/pi-session/task-access');

test('bot sessions keep the selected adapter and standard access up to queue start', () => {
  const session = (adapterId, changes) => ({ adapterId, snapshot: () => ({
    accessControl: { supported: true }, accessPolicy: { mode: 'standard' }, ...changes,
  }) });
  for (const id of ['pi', 'codex-harness', 'qwen']) assert.equal(supportsStandardSession(session(id), id), true);
  for (const id of ['cursor', 'freehand', 'unknown']) assert.equal(supportsStandardSession(session(id), id), false);
  assert.equal(supportsStandardSession(session('pi'), 'qwen'), false);
  for (const changes of [{ accessPolicy: { mode: 'full' } }, { nextAccessPolicy: { mode: 'full' } },
    { accessPolicy: { mode: 'readonly' } }, { accessControl: { supported: false } }, { accessControl: null }])
    assert.equal(supportsStandardSession(session('pi', changes), 'pi'), false);
});

test('new task conversations use standard access on each supported runtime', () => {
  for (const adapterId of ['pi', 'opencode', 'codex-harness', 'qwen', 'codex', 'dsh']) {
    const source = { taskRef: 'new-task', taskSession: true, adapterId };
    assert.equal(withTaskAccessDefault(source).accessMode, 'standard', adapterId);
    assert.equal(source.accessMode, undefined);
  }
});

test('a readonly task cannot gain standard access through the task fallback', () => {
  for (const adapterId of ['pi', 'qwen', 'cursor']) {
    const source = { taskRef: 'new-task', taskSession: true, adapterId, mode: 'readonly' };
    assert.equal(withTaskAccessDefault(source).accessMode, 'readonly', adapterId);
    assert.equal(source.accessMode, undefined);
  }
});

test('history, ordinary callers and explicit policies retain their existing semantics', () => {
  for (const source of [
    { taskRef: 't', taskSession: true, chatId: 'history' }, {},
    ...['readonly','full','standard'].map(accessMode=>({taskRef:'t',taskSession:true,accessMode})),
    ...['unknown-runtime'].map(adapterId=>({taskRef:'t',taskSession:true,adapterId})),
  ]) assert.equal(withTaskAccessDefault(source), source);
});
