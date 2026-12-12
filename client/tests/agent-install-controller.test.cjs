const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
require('../components/panels/agent-install-controller.js');

const target = () => ({
  runnerId: 'office', label: 'Office', execution: 'runner', scope: 'current-instance', online: true,
  env: { node: 'v24', npm: '11', ok: true },
  agents: [{ key: 'fixture', name: 'Fixture', installer: 'npm', setupState: 'missing', installed: false }],
});
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { resolve, reject, promise };
}
function fixture(t, changes = {}) {
  const m = target(), calls = [], updates = [];
  const events = new EventEmitter();
  const ctx = { scope: 'owner-A', canAct: true };
  const api = {
    taskStorageKey: () => ctx.scope,
    localAgentSetup: async () => ({ machines: [m] }),
    agentSetup: async rid => { assert.equal(rid, m.runnerId); return { machines: [m] }; },
    agentInstall: async (...args) => { calls.push(args); return { jobId: 'runner|office|job' }; },
    agentProbe: async (...args) => { calls.push(args); return { jobId: 'runner|office|probe' }; },
    agentJob: async () => ({ state: 'done', ok: true }),
    ...changes,
  };
  const controller = globalThis.AgentInstallController.create({ api, pollMs: 1,
    canAct: () => ctx.canAct, onChange: update => { updates.push(update); events.emit('state:' + update.state, update); } });
  t.after(() => controller.reset());
  return { api, ctx, m, calls, updates, controller, next: state => new Promise(resolve => events.once('state:' + state, resolve)),
    prepare: () => controller.prepare(m.runnerId, m.agents[0].key, m.scope) };
}

test('old Hub responses never turn a preferred, unbound or offline machine into the selected local Runner', async t => {
  const f = fixture(t);
  for (const mutant of [{ runnerId: 'other' }, { execution: 'backend' }, { scope: 'personal-cloud' },
    { scope: undefined, isCurrentDevice: false, label: 'Current device' }]) {
    f.api.localAgentSetup = async () => ({ agents: f.m.agents, machines: [{ ...f.m, ...mutant }] });
    await assert.rejects(f.controller.prepare('office', 'fixture', 'current-instance'));
  }
  f.api.localAgentSetup = async () => ({ agents: f.m.agents });
  assert.deepEqual((await f.controller.discover()).machines, []);
  f.api.localAgentSetup = async () => ({ machines: [{ ...f.m, scope: undefined, isCurrentDevice: true }] });
  const card = await f.prepare();
  assert.equal(card.state, 'confirm');
  assert.deepEqual(card.env, { node: 'v24', npm: '11' });
  assert.deepEqual(f.calls, []);
});

test('concurrent prepare and confirm requests share one job, and the chat receives no raw Runner output', async t => {
  const pending = deferred();
  const f = fixture(t, { agentJob: () => pending.promise });
  const [a, b] = await Promise.all([f.prepare(), f.prepare()]);
  assert.equal(a.id, b.id);
  const before = f.controller.confirm(a.id, 'install');
  await f.controller.confirm(b.id, 'install');
  await before;
  assert.equal((await f.prepare()).id, a.id);
  assert.deepEqual(f.calls, [['fixture', 'install', 'office']]);
  const completed = f.next('done');
  pending.resolve({ state: 'done', ok: true, lines: ['SENSITIVE-VENDOR-LOG'], detail: 'SENSITIVE-VENDOR-LOG' });
  await completed;
  assert.equal(f.controller.get(a.id).state, 'done');
  assert.equal(JSON.stringify(f.updates).includes('SENSITIVE-VENDOR-LOG'), false);
});

test('manual, unsupported, unrecognized and remote-service setup never POST an install', async t => {
  const f = fixture(t);
  for (const agent of [{ installer: 'manual' }, { installSupported: false }, { key: 'museapp' }, { installer: '' }]) {
    f.m.agents[0] = { ...target().agents[0], ...agent };
    const card = await f.prepare();
    assert.equal(card.state, 'guide');
    await f.controller.confirm(card.id, 'install');
  }
  assert.deepEqual(f.calls, []);
});

test('an explicit confirm rechecks lookup, permissions and the exact repair action before posting', async t => {
  const f = fixture(t);
  const a = await f.prepare();
  f.m.agents[0].setupState = 'broken';
  const repair = await f.controller.confirm(a.id, 'install');
  assert.equal(repair.state, 'confirm');
  assert.deepEqual(f.calls, []);
  const post = f.controller.confirm(repair.id, 'install');
  f.ctx.canAct = false;
  await post;
  assert.deepEqual(f.calls, []);
  f.ctx.canAct = true;
  const fresh = await f.prepare();
  await f.controller.confirm(fresh.id, 'install');
  assert.deepEqual(f.calls, [['fixture', 'update', 'office']]);
});

test('account switches invalidate in-flight discovery and accepted jobs without redirecting requests', async t => {
  const f = fixture(t), info = deferred();
  f.api.localAgentSetup = () => info.promise;
  const first = f.prepare();
  f.ctx.scope = 'owner-B';
  info.resolve({ machines: [f.m] });
  await assert.rejects(first);
  const a = await f.prepare(), started = deferred();
  f.api.agentInstall = () => started.promise;
  const result = f.controller.confirm(a.id, 'install');
  await new Promise(resolve => setImmediate(resolve));
  f.controller.reset();
  started.resolve({ jobId: 'runner|office|old-job' });
  await assert.rejects(result);
  assert.equal(f.controller.get(a.id), null);
});

test('expired and unreachable jobs reconcile without retrying POST or accepting another Runner job id', async t => {
  let polls = 0;
  const f = fixture(t, { agentJob: async () => {
    if (++polls === 1) throw Object.assign(Error('Runner offline'), { status: 404 });
    throw Object.assign(Error('expired'), { status: 410 });
  } });
  const a = await f.prepare();
  const expired = f.next('lost');
  await f.controller.confirm(a.id, 'install');
  await expired;
  assert.equal(f.controller.get(a.id).state, 'lost');
  assert.equal(f.calls.length, 1);
  f.api.agentInstall = async () => ({ jobId: 'runner|another|job' });
  const retry = await f.prepare();
  assert.equal((await f.controller.confirm(retry.id, 'install')).state, 'lost');
  assert.equal((await f.prepare()).id, retry.id);
  assert.equal(polls, 2);
});

test('model connectivity from a private local probe is distinct from a full execution test', async t => {
  const f = fixture(t);
  Object.assign(f.m.agents[0], { installed: true, setupState: 'ready' });
  f.api.agentProbe = async (key, model, runner) => {
    assert.deepEqual([key, model, runner], ['fixture', '', 'office']);
    return { localOnly: true, probeKind: 'model-connectivity', ok: true };
  };
  const a = await f.prepare();
  assert.equal(a.state, 'installed');
  await f.controller.confirm(a.id, 'install');
  assert.equal(f.calls.length, 0);
  const result = await f.controller.confirm(a.id, 'probe');
  assert.equal(result.probeKind, 'model-connectivity');
  assert.equal(result.state, 'done');
  assert.match(result.detail, /模型连接/);
});

test('an installed private toolchain is rechecked on the selected machine before offering a separate probe', async t => {
  const f = fixture(t);
  f.m.env.ok = false;
  f.m.agents[0].dependencyEnvironment = { scope: 'agent', runtime: 'python', version: '3.12.15', supported: true };
  const a = await f.prepare();
  assert.equal(a.agent.dependencyEnvironment.runtime, 'python');
  const installed = f.next('installed');
  await f.controller.confirm(a.id, 'install');
  Object.assign(f.m.agents[0], { setupState: 'ready', installed: true });
  assert.equal((await installed).completedAction, 'install');
  assert.equal(f.controller.get(a.id).action, 'probe');
  assert.equal(f.calls.length, 1);
  const tested = f.next('done');
  await f.controller.confirm(a.id, 'probe');
  assert.equal((await tested).probeKind, 'agent-execution');
  assert.deepEqual(f.calls, [['fixture', 'install', 'office'], ['fixture', '', 'office']]);
});

test('cloud setup checks enrollment and current cloud management rights again before confirmation', async t => {
  const f = fixture(t);
  f.m.scope = 'personal-cloud';
  let allowed = true;
  f.api.cloudEnvironments = async () => ({ environments: [{ id: 'office', online: true, canManage: allowed }] });
  f.api.localAgentSetup = () => { throw Error('must not fall back to local'); };
  const a = await f.prepare();
  allowed = false;
  await f.controller.confirm(a.id, 'install');
  assert.deepEqual(f.calls, []);
  allowed = true;
  const b = await f.prepare();
  await f.controller.confirm(b.id, 'install');
  assert.deepEqual(f.calls, [['fixture', 'install', 'office']]);
});
