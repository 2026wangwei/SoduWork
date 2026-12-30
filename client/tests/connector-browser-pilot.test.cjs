'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { Context } = require('@cordisjs/core');
const { connectionScope } = require('../main/platform-connections/runtime.cjs');
const { createDesktopPlugins } = require('../main/desktop-plugins/manager.cjs');
const host = require('../main/connector-platform/read-host.cjs');
const { create, request, permits, configured } = require('../main/connector-platform/browser-pilot.cjs');

const denied = { code: 'SCOPE_DENIED' };
const query = '查询 #webppm 当前视图的缺陷统计';
const model = 'example-model';
const rule = { site: 'ppm', model, provider: 'example' };
const frame = () => ({ site: 'ppm', subject: 'A', result: {
  coverage: 'selection', partial: true, observedRows: 2, counts: { '待处理': 1, '已关闭': 1 },
} });

function env(t, name, value) {
  const previous = process.env[name];
  process.env[name] = value;
  t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
}

function setup(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'browser-pilot-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const iat = Math.floor(Date.now() / 1000);
  const claims = { uid: randomUUID(), typ: 'device', cid: randomUUID(), iat, exp: iat + 3600 };
  const identity = { hub: 'https://fixture.example.invalid', clientId: claims.cid,
    session: Buffer.from(JSON.stringify(claims)).toString('base64url') + '.' + 'a'.repeat(64) };
  const login = new AbortController(), plugin = new AbortController(), keys = new Map();
  const owner = connectionScope(identity);
  const state = { owner, identity, login, plugin, keys, root, time: 1000, prompt: [], collections: 0,
    next: frame(), allow: true, valid: true, current: identity };
  const options = {
    app: { isPackaged: false, getPath: () => root }, signal: plugin.signal,
    now: () => state.time, identityOf: () => state.current, signalOf: () => login.signal,
    allowed: () => state.allow, safeStorage: {
      isEncryptionAvailable: () => !state.locked,
      encryptString(value) { const ref = randomUUID(); keys.set(ref, value); return Buffer.from(ref); },
      decryptString: id => keys.get(id.toString()),
    },
    dialog: { async showMessageBox(win, prompt) {
      state.prompt.push(prompt);
      return state.decide ? state.decide(prompt) : { response: 1, checkboxChecked: !!state.remember };
    } },
    async collect(input) {
      state.collections++;
      if (state.collect) return state.collect(input);
      return state.next;
    },
  };
  const service = create(options);
  t.after(() => service.close());
  const window = { isDestroyed: () => !!state.destroyed };
  return Object.assign(state, { options, window, service, open: () => service.open({
    ...rule, owner, window, current: () => state.valid, sessionId: 'session', turnId: randomUUID(), signal: login.signal,
  }) });
}

test('only the requested slot and an explicit operator policy can enable model summaries', t => {
  assert.equal(request('汇总普通文本'), undefined);
  assert.equal(request('#ppm 查询产品'), undefined);
  assert.deepEqual(request(query), { site: 'ppm' });
  for (const prompt of ['#webppm #weberp', '查询 #webppm 密码', '#webppm 账号: 甲', '#webppm https://example.invalid',
    '查询 #webppm token=fixture', '查询 #webppm #other', '查询 #webppm OTP=000000', '查询 #webppm MFA 000000',
    '查询 #webppm verification code 000000', '查询 #webppm account=fixture', '查询 #webppm https：//example.invalid'])
    assert.deepEqual(request(prompt), denied);
  env(t, 'SODUWORK_BROWSER_READS', '0');
  env(t, 'SODUWORK_BROWSER_MODEL_POLICY', JSON.stringify([rule]));
  assert.equal(permits('ppm', model, 'example'), false);
  process.env.SODUWORK_BROWSER_READS = '1';
  assert.equal(permits('ppm', model, 'example'), true);
  assert.equal(configured('ppm'), true);
  assert.equal(configured('erp'), false);
  for (const args of [['erp', model, 'example'], ['ppm', 'other', 'example'], ['ppm', model, 'different']])
    assert.equal(permits(...args), false);
  for (const config of ['', '[]', 'null', 'malformed', JSON.stringify([rule, { ...rule, raw: true }])]) {
    process.env.SODUWORK_BROWSER_MODEL_POLICY = config;
    assert.equal(permits('ppm', model, 'example'), false);
  }
});

test('refusal and bad handoffs never create a binding or allow a second route', async t => {
  const f = setup(t);
  f.decide = () => ({ response: 0, checkboxChecked: true });
  assert.deepEqual(await f.open(), denied);
  assert.equal(f.collections, 0);
  f.decide = p => ({ response: p.buttons[1] === '打开验证页' ? 1 : 0, checkboxChecked: true });
  assert.deepEqual(await f.open(), denied);
  for (const extra of [{ subject: 'unknown' }, { site: 'erp' }, { private: 'private-marker' },
    { result: { ...frame().result, rows: ['private-marker'] } }]) {
    f.next = { ...frame(), ...extra };
    assert.deepEqual(await f.open(), denied);
  }
  assert.equal(f.prompt.length, 7);
  assert.doesNotMatch(JSON.stringify(f.prompt), /private-marker/);
  assert.equal(fs.readdirSync(f.root).length, 0);
});

test('account pin never remembers consent, blocks account changes, and forgetting retires cached results', async t => {
  const f = setup(t);
  f.remember = true;
  const first = await f.open();
  const page = await first.reader.call({ slot: 'webppm', tool: 'view_summary', args: {} });
  assert.equal(page.ok, true);
  assert.equal(f.prompt[1].checkboxChecked, false);
  assert.match(f.prompt[1].detail, /另有分页/);
  assert.match(f.prompt[1].detail, /本轮提问会发送给模型/);
  const again = await f.open();
  assert.ok(again.reader);
  assert.equal(f.prompt.length, 4);
  assert.equal(f.prompt[3].checkboxLabel, undefined);
  again.cleanup();
  f.next.subject = 'B';
  assert.deepEqual(await f.open(), denied);
  assert.match(f.prompt.at(-1).message, /不符/);
  f.decide = () => ({ response: 2 });
  assert.deepEqual(await f.open(), denied);
  assert.equal(f.prompt.at(-1).buttons[2], '忘记绑定');
  assert.equal((await first.reader.result(page.value.resultRef)).code, 'SCOPE_DENIED');
  first.cleanup();
  f.decide = undefined;
  const changed = await f.open();
  assert.ok(changed.reader);
  changed.cleanup();
});

test('saving either site retires outstanding readers under the same account', async t => {
  const f = setup(t);
  const first = await f.open();
  assert.ok(first.reader);
  f.next = { site: 'erp', subject: 'B', result: { coverage: 'selection', partial: false,
    observedRows: 1, counts: { '待审批': 1 } } };
  f.remember = true;
  const other = await f.service.open({ ...rule, site: 'erp', owner: f.owner, window: f.window,
    current: () => true, sessionId: 'another', turnId: randomUUID(), signal: f.login.signal });
  assert.ok(other.reader);
  assert.equal((await first.reader.search('webppm')).code, 'SCOPE_DENIED');
  first.cleanup();
  other.cleanup();
});

test('locked storage cannot downgrade an explicit save or a previous binding', async t => {
  const f = setup(t);
  f.remember = true;
  f.locked = true;
  assert.deepEqual(await f.open(), denied);
  assert.equal(fs.readdirSync(f.root).length, 0);
  f.locked = false;
  const grant = await f.open();
  f.locked = true;
  assert.equal((await grant.reader.search('webppm')).ok, false);
  const prior = f.collections;
  assert.deepEqual(await f.open(), denied);
  assert.equal(f.collections, prior);
  grant.cleanup();
});

test('abort, close, timeout, account replacement and policy changes beat pending consent', async t => {
  for (const cancel of [
    f => f.login.abort(), f => f.plugin.abort(), f => f.service.close(), f => { f.valid = false; },
    f => { f.time += 120000; }, f => { f.allow = false; }, f => { f.destroyed = true; },
    f => { f.current = null; },
  ]) {
    const f = setup(t);
    f.decide = prompt => {
      if (prompt.buttons[1] === '仅本轮允许') cancel(f);
      return { response: 1, checkboxChecked: true };
    };
    assert.deepEqual(await f.open(), denied);
    assert.equal(f.keys.size, 0);
  }
});

test('a pending browser launch is exclusive and is stopped when a turn is detached', { timeout: 5000 }, async t => {
  const f = setup(t);
  const started = Promise.withResolvers();
  f.collect = async ({ signal }) => {
    started.resolve(signal);
    await once(signal, 'abort');
    return frame();
  };
  const attempt = f.open(), signal = await started.promise;
  assert.deepEqual(await f.open(), denied);
  f.valid = false;
  // Keep the isolated test process running until the watchdog fires.
  const keepAlive = setTimeout(() => {}, 3000);
  try { assert.deepEqual(await attempt, denied); } finally { clearTimeout(keepAlive); }
  assert.equal(signal.aborted, true);
  assert.equal(f.prompt.length, 1);
});

test('Cordis reload, plugin disable, model changes and opt-out revoke existing and new access',
  { skip: process.platform === 'win32' }, async t => {
    const f = setup(t);
    for (const flag of ['SODUWORK_CONNECTOR_READS', 'SODUWORK_CHAT_CONNECTOR_READS', 'SODUWORK_BROWSER_READS'])
      env(t, flag, '1');
    env(t, 'SODUWORK_BROWSER_MODEL_POLICY', JSON.stringify([rule]));
    const context = new Context(), plugins = createDesktopPlugins(context);
    t.after(async () => { await plugins.dispose(); await context.stop(); });
    host.install(plugins, { ...f.options, context, browserCollect: f.options.collect,
      ipcMain: { handle() {}, removeHandler() {} } });
    const session = { adapterId: 'pi', sessionId: 'public', nativeSessionId: 'native', attachedWindow: f.window };
    const activeModel = { id: model, providerId: 'example' };
    const queue = { activeQueueId: randomUUID() };
    const native = { sessionId: 'native', ref: 'ref', inFlight: () => true, snapshot: () => ({
      execution: { turnQueue: queue }, modelSelection: { activeModel }, accessPolicy: { revision: 2, mode: 'standard' },
    }) };
    const factory = host.desktop(context)({ ...f.options, identity: f.identity, getHandle: () => session, allowed: () => true });
    const invoke = factory({ adapterId: 'pi', supportsReader: true, getNative: () => native }).resolveAgentReader;
    const open = () => { queue.activeQueueId = randomUUID(); return invoke({ text: query, submissionId: '' }); };
    const first = await open();
    assert.ok(first.reader);
    assert.deepEqual(await invoke({ text: query, submissionId: '' }), denied);
    activeModel.providerId = 'another';
    assert.equal((await first.reader.search('webppm')).ok, false);
    first.cleanup();
    assert.deepEqual(await open(), denied);
    activeModel.providerId = 'example';
    const second = await open();
    plugins.reload('connector-browser-reads');
    assert.equal((await second.reader.search('webppm')).ok, false);
    second.cleanup();
    plugins.setEnabled('connector-browser-reads', false);
    assert.deepEqual(await open(), denied);
    plugins.setEnabled('connector-browser-reads', true);
    const third = await open();
    assert.ok(third.reader);
    process.env.SODUWORK_BROWSER_READS = '0';
    assert.equal((await third.reader.search('webppm')).ok, false);
    third.cleanup();
    assert.deepEqual(await open(), denied);
    session.adapterId = 'dsh';
    assert.equal(factory({ adapterId: 'dsh', getNative: () => native }).matchConnectorReader(query), true);
  });

test('cancellation before lease encoding is isolated from sibling sessions and the next turn', async () => {
  const wire = require('../main/agent-runtime/process-reader.cjs');
  const session = () => ({ handle: { inFlight: () => true }, state: { data: { state: {
    execution: { turnQueue: { activeQueueId: 'one' } }, accessPolicy: { revision: 1, mode: 'standard' },
  } } } });
  const a = session(), b = session();
  const channel = wire.channel(new Map([['a', a], ['b', b]]), () => true);
  const retired = [];
  function grant(name, signal) {
    const read = async () => ({ ok: true, name });
    return wire.attachReader({ reader: { search: read, call: read, describe: read, result: read },
      cleanup() { retired.push(name); } }, 'a', undefined, signal);
  }
  const first = wire.approvalSignal(a.handle, 'one');
  const sibling = wire.approvalSignal(b.handle, 'one');
  const old = grant('one', first);
  channel.invalidate('a');
  assert.equal(wire.approvalSignal(a.handle, 'one').aborted, true);
  assert.equal(sibling.aborted, false);
  assert.equal(channel.size, 0);
  const execution = a.state.data.state.execution;
  execution.turnQueue.activeQueueId = 'two';
  const next = wire.approvalSignal(a.handle, 'two');
  const id = channel.encode(grant('two', next)).data;
  assert.ok(id);
  assert.equal(channel.encode(old).data, null);
  assert.deepEqual(retired, ['one']);
  assert.equal((await channel.invoke(id, 'search', '', next)).name, 'two');
  const rpc = new AbortController().signal;
  const inFlight = channel.invoke(id, 'search', '', rpc);
  execution.queueImmediate = { pending: true };
  channel.refresh('a');
  assert.equal(next.aborted, true);
  assert.equal(channel.size, 0);
  assert.equal((await inFlight).code, 'SCOPE_DENIED');
  assert.equal((await channel.invoke(id, 'search', '', rpc)).code, 'SCOPE_DENIED');
  channel.close();
  assert.equal(sibling.aborted, true);
  assert.deepEqual(retired, ['one', 'two']);
});
