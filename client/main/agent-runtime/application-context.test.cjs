'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { Context } = require('@cordisjs/core');
const { AgentRuntimeRegistry } = require('./registry');
const { createCordisHost, startCordisHost } = require('./cordis-host');
const bridge = require('./pi-session-bridge');
const catalog = require('./runtime-catalog');
const { createDshAdapter } = require('./dsh-adapter.cjs');

function installDirectory(root) {
  const calls = [];
  root.plugin({
    name: 'fixture-directory',
    apply(ctx) {
      ctx.provide('fixtureDirectory');
      ctx.set('fixtureDirectory', { read: () => 'available' });
      ctx.on('dispose', () => calls.push('directory'));
    },
  });
  return calls;
}

function sessionOptions(context) {
  return {
    context,
    sessionModule: {
      async open() { throw Error('No provider required'); },
      async probe() { return { ok: true }; },
    },
    runnerAdapters: [],
  };
}

test('one public registry can remount without leaving duplicate adapters or stopping sibling services', async () => {
  const root = new Context();
  const calls = installDirectory(root);
  const baseline = root.registry.size;
  const adapter = { id: 'fixture', displayName: 'Fixture', capabilities: [], detect() {}, createSession() {} };
  assert.throws(() => createCordisHost(new AgentRuntimeRegistry(), root, []), TypeError);
  for (let i = 0; i < 3; i++) {
    const host = createCordisHost(new AgentRuntimeRegistry(), root);
    host.register(adapter);
    assert.equal(root.soduWorkAgentRuntime, host.registry);
    assert.equal(root.soduWorkAgentRuntime.get(adapter.id), adapter);
    assert.throws(() => createCordisHost(new AgentRuntimeRegistry(), root), { code: 'RUNTIME_SERVICE_CONFLICT' });
    assert.equal(await host.dispose(), true);
    assert.equal(await host.dispose(), false);
    assert.equal(host.registry.get(adapter.id), null);
    assert.ok(!root.soduWorkAgentRuntime);
    assert.equal(root.registry.size, baseline);
    assert.equal(root.get('fixtureDirectory').read(), 'available');
    assert.deepEqual(calls, []);
  }
  await root.stop();
  assert.deepEqual(calls, ['directory']);
});

test('private hosts shut down their own Cordis root once, including the async loader', async () => {
  for (const host of [createCordisHost(new AgentRuntimeRegistry()), await startCordisHost()]) {
    const calls = installDirectory(host.context);
    await host.dispose();
    await host.dispose();
    assert.deepEqual(calls, ['directory']);
  }
});

test('failed adapter registration unwinds only the partially assembled bridge', async () => {
  const root = new Context();
  const calls = installDirectory(root);
  const options = sessionOptions(root);
  const baseline = root.registry.size;
  const duplicate = { id: 'pi', displayName: 'Second Pi', capabilities: [], detect() {}, createSession() {} };
  const registry = new AgentRuntimeRegistry();
  const other = { ...duplicate, id: 'other' };
  registry.register(other);
  const dsh = createDshAdapter({ runtimeSpec: catalog.runtime('dsh') });
  assert.throws(() => bridge.createPiSessionBridge({ ...options, registry, runnerAdapters: [dsh, duplicate] }),
    { code: 'DUPLICATE_ADAPTER' });
  assert.equal(root.registry.size, baseline);
  assert.ok(!root.soduWorkAgentRuntime && !root.soduWorkDsh);
  assert.deepEqual(registry.list().map(row => row.id), ['other']);
  const replacement = bridge.createPiSessionBridge({ ...options, registry, runnerAdapters: [dsh] });
  assert.equal(root.soduWorkDsh.descriptor.id, 'dsh');
  assert.ok(replacement.registry.get('pi'));
  await replacement.dispose();
  assert.equal(root.registry.size, baseline);
  assert.deepEqual(calls, []);
  await root.stop();
});

test('the default bridge yields the desktop to its successor without remounting desktop IPC', async () => {
  const { desktop } = require('../desktop-host.cjs');
  const root = desktop.context;
  const calls = installDirectory(root);
  let mounts = 0;
  assert.equal(root.soduWorkAgentRuntime, bridge.registry);
  assert.equal(root.soduWorkDsh.descriptor.id, 'dsh');
  desktop.mount(() => { ++mounts; });
  await bridge.dispose();
  assert.ok(!root.soduWorkAgentRuntime && !root.soduWorkDsh);
  const replacement = bridge.createPiSessionBridge(sessionOptions(root));
  assert.equal(root.soduWorkAgentRuntime, replacement.registry);
  assert.equal(mounts, 1);
  assert.equal(root.get('fixtureDirectory').read(), 'available');
  assert.deepEqual(calls, []);
  const closing = desktop.close(() => replacement.dispose());
  assert.equal(desktop.close(() => assert.fail('duplicate shutdown')), closing);
  await closing;
  assert.deepEqual(calls, ['directory']);
  assert.throws(() => bridge.createPiSessionBridge(sessionOptions(root)), { code: 'RUNTIME_DISPOSED' });
});

test('a dynamic DSH activation and warmup probe only discover the adapter', async () => {
  const root = new Context(), calls = [];
  const initial = catalog.createRuntimeCatalog({ schemaVersion: 1, agents: [catalog.runtime('pi')] });
  const guest = bridge.createPiSessionBridge({ ...sessionOptions(root), catalog: catalog.mutableCatalog(initial),
    dynamicRunnerOptions: { runnerRuntime: { async rpc(method, data) {
      calls.push([method, data.key]);
      return { ok: true, data: { installed: true, state: 'ready' } };
    } } } });
  guest.addRuntime(catalog.runtime('dsh'));
  assert.equal(root.soduWorkDsh.descriptor.id, 'dsh');
  assert.deepEqual(calls, []);
  const result = await guest.availableRuntimes();
  assert.ok(result.availableRuntimes.some(row => row.id === 'dsh'));
  assert.deepEqual(calls, [['runtime.detect', 'dsh']]);
  assert.deepEqual(guest.list(), []);
  await guest.dispose();
  assert.ok(!root.soduWorkDsh);
  await root.stop();
});

test('concurrent shutdown drains the same work and rejects new views until remount', async () => {
  const root = new Context();
  const calls = installDirectory(root);
  const guest = bridge.createPiSessionBridge(sessionOptions(root));
  const closing = Promise.withResolvers();
  let closes = 0;
  guest.attachView({ ref: 'first', sessionId: 'active', close() { closes++; return closing.promise; } });
  const drain = guest.dispose();
  assert.equal(guest.dispose(), drain);
  assert.equal((await guest.open({})).ok, false);
  assert.throws(() => guest.addRuntime(catalog.runtime('dsh')), { code: 'RUNTIME_DISPOSED' });
  assert.throws(() => guest.attachView({ ref: 'second', sessionId: 'late' }), { code: 'RUNTIME_DISPOSED' });
  closing.resolve();
  await drain;
  assert.equal(closes, 1);
  assert.equal(guest.registry.get('pi'), null);
  assert.deepEqual(guest.list(), []);
  assert.deepEqual(calls, []);
  await root.stop();
});

test('a bridge observes a later shared service and disposes only its own dependent scope', async () => {
  const root = new Context();
  const baseline = root.registry.size;
  const host = createCordisHost(new AgentRuntimeRegistry(), root);
  const events = [];
  const adapter = { id: 'fixture', displayName: 'Fixture', capabilities: [], detect() {}, createSession() {} };
  host.register(adapter, ctx => ctx.plugin({
    name: 'fixture-client', inject: ['soduWorkAgentRuntime', 'fixtureDirectory'],
    apply(ctx) {
      events.push([ctx.soduWorkAgentRuntime, ctx.fixtureDirectory.read()]);
      ctx.on('dispose', () => events.push('detached'));
    },
  }));
  assert.deepEqual(events, []);
  const calls = installDirectory(root);
  assert.deepEqual(events, [[host.registry, 'available']]);
  await host.dispose();
  assert.equal(root.registry.size, baseline + 1, 'only the directory survives');
  const replacement = createCordisHost(new AgentRuntimeRegistry(), root);
  assert.deepEqual(events, [[host.registry, 'available'], 'detached']);
  await replacement.dispose();
  assert.deepEqual(calls, []);
  await root.stop();
  assert.deepEqual(calls, ['directory']);
});
