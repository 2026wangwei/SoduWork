'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createDshAdapter } = require('../main/agent-runtime/dsh-adapter.cjs');
const { _uuidV5 } = require('../main/agent-runtime/runner-adapter');
const { runnerDetected } = require('./fixture/runner-access.cjs');
const catalog = require('../main/agent-runtime/runtime-catalog');
const preparation = require('../main/agent-runtime/prepared-turn.cjs');
const pluginTurn = require('../main/pi-session/plugin-turn');
const intent = require('../main/conversation/connector-intent.cjs');
const { index, select } = require('../main/connector-platform/read-index.cjs');
const ppm = require('../../docs/superpowers/plans/connector-platform/ppm.product-only.connector.json');

const product = '请汇总产品清单';
const legacy = '查询最近的邮件';
const chat = { interactiveConnectors: true };

async function fixture(t, matchConnectorReader) {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'runner-discovery-')));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const ref = 'reader-test', app = { getPath: () => cwd };
  const id = _uuidV5('9af442c8-cd1d-4b91-a668-22da2b2635bf', 'chat:' + ref + ':dsh');
  const jobs = [], events = [], grants = [];
  const adapter = createDshAdapter({
    app, runtimeSpec: catalog.runtime('dsh'),
    modelConfig: { fetchModel: async () => ({ ok: true, model: { id: 'fixture', key: 'fixture' } }) },
    runnerRuntime: { async rpc(method, payload) {
      if (method === 'runtime.detect') return runnerDetected(payload.key);
      if (method === 'job.dispatch' || method === 'job.comment') {
        jobs.push({ method, payload });
        events.push({ seq: events.length + 1, kind: 'user', text: payload.ctx?.conversationUserText || payload.text });
        events.push({ seq: events.length + 1, kind: 'say', text: 'done' });
        return { ok: true, data: { ok: true, ref: id } };
      }
      if (method === 'job.session') return { ok: true, data: { ok: true, status: 'done',
        items: events.filter(event => event.seq > payload.since) } };
      if (method === 'job.stop') return { ok: true, data: { ok: true } };
      throw Error(method);
    } },
  });
  const session = await adapter.createSession({ native: { runner: { openOptions: {
    app, cwd, ref, identity: {}, matchConnectorReader,
    async resolveConnectors(query) {
      grants.push(query.text);
      return { guide: 'LEGACY-GUIDE', servers: [] };
    },
  } } } });
  t.after(() => session.dispose());
  const send = (text, options = {}) => session.send({ text, options: { ...chat, ...options } }).completion;
  return { grants, jobs, session, send };
}

test('DSH intercepts a first discovery before the plain-text path, without submitting a job', async t => {
  assert.equal(intent.requested(product), false);
  const fields = { product_list: ['name'] };
  const binding = { owner: 'alice', slot: 'ppm', live: () => true, catalog: index(ppm, 'ppm', fields, fields) };
  const f = await fixture(t, text => select([binding], 'alice', text).length > 0);
  const denied = await f.send(product, { submissionId: 'first', connectorTransport: 'pi' });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'UNSUPPORTED');
  assert.equal(denied.notSent, true);
  assert.equal(denied.retrySafe, false);
  const snapshot = f.session.snapshot();
  assert.equal(snapshot.execution.turnQueue.failure.code, 'UNSUPPORTED');
  assert.equal(snapshot.execution.terminalConfirmed, true);
  assert.deepEqual(snapshot.messages, []);
  assert.deepEqual(f.jobs, []);
  assert.deepEqual(f.grants, []);
  // A later unrelated turn must not inherit the failed turn's match.
  assert.equal((await f.send('你好')).ok, true);
  assert.deepEqual(f.jobs.map(job => job.method), ['job.dispatch']);
  assert.doesNotMatch(JSON.stringify(f.jobs), /connectorReaderMatched|connectorTransport|LEGACY-GUIDE/);
});

test('DSH cannot reroute a hit to the old bridge after losing visibility, including on a follow-up', async t => {
  assert.equal(intent.requested(legacy), true);
  let visible = true;
  const f = await fixture(t, text => {
    if (text !== legacy || !visible) return false;
    visible = false;
    return true;
  });
  assert.equal((await f.send('你好')).ok, true);
  const denied = await f.send(legacy, { submissionId: 'second' });
  assert.equal(visible, false);
  assert.equal(denied.ok, false);
  assert.ok(['UNSUPPORTED', 'SCOPE_DENIED'].includes(denied.code));
  assert.equal(denied.notSent, true);
  assert.deepEqual(f.jobs.map(job => job.method), ['job.dispatch']);
  assert.deepEqual(f.grants, []);
  assert.equal((await f.send(legacy, { submissionId: 'third' })).ok, true);
  assert.deepEqual(f.grants, [legacy]);
  assert.deepEqual(f.jobs.map(job => job.method), ['job.dispatch', 'job.comment']);
  assert.match(f.jobs[1].payload.promptText, /LEGACY-GUIDE/);
});

test('a local connector refusal cannot mark earlier or uncertain Runner work as terminal', async () => {
  for (const pending of [{ started: true }, { turnSubmissionPending: true },
    { recoveryRequired: true }, { unconfirmedAdmissionKey: 'pending' }]) {
    const state = { started: false, terminalConfirmed: false, ...pending };
    const result = await preparation.send({
      state, opts: { connectorReaderMatched: true }, next: { options: {}, text: product },
      invalidateObservation() {}, emit() {},
      skillTurn: { prepareRunner: async () => ({ ok: true }) },
      pluginTurn: { requestedIds: () => [], prepare: async () => ({ ok: true, cleanup() {} }) },
    });
    assert.equal(result.notSent, true);
    assert.equal(result.code, 'UNSUPPORTED');
    assert.equal(state.terminalConfirmed, false);
  }
});

test('Runner discovery considers original user text only, excluding ineligible turns and stale policy', async t => {
  const opts = { matchConnectorReader: t.mock.fn(text => text === product) };
  const discover = (turn, text, state = {}) => pluginTurn.needsPreparation(
    preparation.discoveryOptions(state, opts), { ...chat, ...turn }, text);
  assert.equal(discover({ inputPreparation: { userText: product } }, 'rendered'), true);
  assert.equal(discover({ inputPreparation: { userText: '你好' } }, product), false);
  opts.matchConnectorReader.mock.resetCalls();
  for (const turn of [{ internal: true }, { goalMode: true }, { source: 'automation' }, { taskId: 'task' },
    { interactiveConnectors: false }, { skills: ['selected'] }, { pluginIds: ['selected'] }]) {
    discover(turn, product);
  }
  discover({}, product, { accessPolicy: { mode: 'standard' }, nextAccessPolicy: { mode: 'readonly' } });
  assert.equal(opts.matchConnectorReader.mock.callCount(), 0);
});

test('Runner refuses an uncertain local match without leaking its error to the legacy connector or transcript', async t => {
  const f = await fixture(t, () => { throw Error('private-index-diagnostic'); });
  const denied = await f.send(legacy);
  assert.equal(denied.code, 'UNSUPPORTED');
  assert.equal(denied.notSent, true);
  assert.deepEqual(f.jobs, []);
  assert.deepEqual(f.grants, []);
  assert.doesNotMatch(JSON.stringify([denied, f.session.snapshot()]), /private-index-diagnostic/);
});

test('Runner also rejects a matching request on the asynchronous attachment path', async t => {
  const f = await fixture(t, text => text === product);
  const denied = await f.session.send({ text: product, options: chat, attachments: [
    { name: 'fixture.txt', type: 'text/plain', data: Buffer.from('sample') },
  ] }).completion;
  assert.equal(denied.code, 'UNSUPPORTED');
  assert.equal(denied.notSent, true);
  assert.deepEqual(f.jobs, []);
  assert.deepEqual(f.grants, []);
});

test('Runner rejects and releases an unexpected local reader before dispatch', async t => {
  const cleanup = t.mock.fn();
  t.mock.method(pluginTurn, 'prepare', async () => ({
    ok: true, reader: { search() { throw Error('unreachable'); } }, cleanup,
  }));
  const f = await fixture(t, () => false);
  const denied = await f.send(legacy);
  assert.equal(denied.code, 'UNSUPPORTED');
  assert.equal(denied.notSent, true);
  assert.equal(cleanup.mock.callCount(), 1);
  assert.deepEqual(f.jobs, []);
});
