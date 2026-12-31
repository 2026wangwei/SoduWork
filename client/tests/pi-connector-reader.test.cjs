'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { createProcessHost } = require('../main/agent-runtime/process-host');
const { createHostAuth } = require('../main/agent-runtime/process-auth');
const { attachReader } = require('../main/agent-runtime/process-grants');
const { channel, proxy } = require('../main/agent-runtime/process-reader.cjs');
const access = require('../main/access-control/policy');
const contract = require('../main/pi-session/connector-reader.cjs');

function transport() {
  const ref = 'chat-fixture', queue = { activeQueueId: 'turn-1' };
  const view = { execution: { turnQueue: queue }, accessPolicy: { mode: 'standard', revision: 5 } };
  const session = { state: { data: { state: view } }, handle: { inFlight: () => true } };
  const wire = channel(new Map([[ref, session]]), () => true);
  const controller = new AbortController();
  const peer = {
    call(method, args) {
      assert.equal(method, 'connectorRead');
      return wire.invoke(...args, controller.signal);
    },
    notify(method, [id]) {
      assert.equal(method, 'releaseReader');
      wire.release(id);
    },
  };
  const state = { cleanups: 0, invoked: [] };
  function issue(reader = {}) {
    const method = input => { state.invoked.push(input); return { ok: true, value: [] }; };
    const grant = attachReader({ reader: { search: method, describe: method, call: method, result: method, ...reader },
      privateContext: 'must-stay-on-the-host', cleanup() { state.cleanups++; } }, ref);
    const token = wire.encode(grant);
    assert.doesNotMatch(JSON.stringify(token), /must-stay-on-the-host|chat-fixture|turn-1/);
    return { token: token.data, worker: proxy(peer, token.data) };
  }
  return { ref, view, queue, wire, state, issue, controller };
}

test('worker receives only the four turn-scoped methods and replacement retires old capabilities', async () => {
  const f = transport();
  const first = f.issue();
  assert.deepEqual(Object.keys(first.worker.reader), ['search', 'describe', 'call', 'result']);
  assert.equal((await f.wire.invoke(first.token, 'constructor', {}, f.controller.signal)).ok, false);
  assert.equal((await f.wire.invoke('unknown', 'call', {}, f.controller.signal)).ok, false);
  assert.equal((await first.worker.reader.search('orders')).ok, true);
  const next = f.issue();
  assert.equal((await first.worker.reader.call({})).ok, false);
  first.worker.cleanup();
  assert.equal((await next.worker.reader.search('orders')).ok, true);
  next.worker.cleanup();
  assert.equal((await next.worker.reader.result('page')).ok, false);
  assert.equal(f.state.cleanups, 2);
  assert.deepEqual(f.state.invoked, ['orders', 'orders']);
  assert.equal(f.wire.size, 0);
});

for (const [reason, retire] of Object.entries({
  cancel: f => f.controller.abort(),
  retirement: f => f.wire.invalidate(f.ref),
  plugin: f => { f.view.activePlugins = ['new-extension']; },
  exit: f => f.wire.close(),
  revision: f => f.view.accessPolicy.revision++,
  turn: f => { f.queue.activeQueueId = 'turn-2'; },
  task: f => { f.view.taskIds = ['task']; },
})) test('late connector output is discarded on ' + reason, async () => {
  const f = transport();
  let finish;
  const { worker } = f.issue({ call: () => new Promise(resolve => { finish = resolve; }) });
  const reply = worker.reader.call({});
  retire(f);
  f.wire.refresh(f.ref);
  assert.equal(f.wire.size, 0);
  finish({ ok: true, value: 'late' });
  assert.deepEqual(await reply, { ok: false, code: 'SCOPE_DENIED', action: 'stop' });
  worker.cleanup();
  assert.equal(f.state.cleanups, 1);
});

test('reader descriptors are portable schema copies and provide no execution capability', () => {
  const tools = require('../main/connector-platform/agent-tools.cjs');
  const first = tools.descriptors();
  assert.deepEqual(tools.methods, ['search', 'describe', 'call', 'result']);
  assert.deepEqual(first.map(item => item.method), tools.methods);
  assert.deepEqual(JSON.parse(JSON.stringify(first)), first);
  first[0].parameters.properties.query.maxLength = 1;
  assert.equal(tools.descriptors()[0].parameters.properties.query.maxLength, 256);
  assert.throws(() => tools.input('unknown', {}), /UNSUPPORTED/);
});

test('only the original Pi wrapper may redeem one validated tool call in the current turn', async () => {
  const queue = {};
  const ctx = { opts: { resolveAgentReader() {} }, accessPolicy: { mode: 'standard', revision: 1 },
    inFlight: true, handle: {}, activePluginIds: [], turnQueue: { active: () => queue },
    resources: { resourceLoader: { getExtensions: () => ({ extensions: [] }) } },
    liveAccess: { changing: () => false }, accessChanges: { pending: () => false } };
  assert.deepEqual(contract.definitions(ctx, { mode: 'readonly' }), []);
  assert.deepEqual(contract.definitions(ctx, ctx.accessPolicy, { resourceLoader: {
    getExtensions: () => ({ extensions: [{}] }) } }), []);
  assert.deepEqual(contract.definitions(ctx, ctx.accessPolicy), []);
  const definitions = contract.definitions(ctx, ctx.accessPolicy, ctx.resources);
  const tools = definitions.map(item => ({ ...item }));
  const session = ctx.piSession = {
    agent: { state: { tools: [] } },
    getActiveToolNames() { return this.agent.state.tools.map(tool => tool.name); },
    getToolDefinition: name => definitions.find(tool => tool.name === name),
    setActiveToolsByName(names) { this.agent.state.tools = tools.filter(tool => names.includes(tool.name)); },
  };
  const calls = [], reader = { async search(query) { calls.push(query); return { ok: true, value: [] }; } };
  const end = contract.prepare(ctx, reader, true, () => false);
  const [wrapper] = tools;
  const args = { query: 'orders' };
  const context = { args, toolCall: { name: wrapper.name, id: 'first', arguments: args }, context: { tools } };
  const execute = input => wrapper.execute('first', input).then(row => row.details.ok);
  assert.equal(await execute(args), false);
  assert.equal(contract.admit(session, { ...context, context: { tools: [{ ...wrapper }] } }), false);
  assert.equal(contract.admit(session, { ...context, toolCall: { ...context.toolCall, name: 'bash' } }), undefined);
  assert.equal(contract.admit(session, { ...context, args: { query: 'substituted' } }), false);
  assert.equal(contract.admit(session, context), true);
  assert.equal(await execute({ ...args }), false);
  assert.equal(await execute(args), true);
  assert.equal(await execute(args), false);
  assert.equal(contract.admit(session, context), true);
  args.query = 'changed';
  assert.equal(await execute(args), false);
  assert.equal(contract.admit(session, context), true);
  const original = wrapper.execute;
  const lifecycle = require('../main/pi-session/tool-lifecycle');
  lifecycle.install(session);
  await session.agent.beforeToolCall(context);
  const guarded = wrapper.execute;
  assert.notEqual(guarded, original);
  assert.equal(contract.admit(session, context), true);
  wrapper.execute = (...args) => guarded(...args);
  assert.equal(contract.admit(session, context), false);
  wrapper.execute = original;
  assert.equal(contract.admit(session, context), false);
  wrapper.execute = guarded;
  end();
  assert.deepEqual(session.getActiveToolNames(), []);
  assert.equal(await execute(args), false);
  assert.deepEqual(calls, ['orders']);
});

// A real Pi worker and SDK communicate only with this synthetic Hub
// and scripted streaming provider. No business account is used.
async function worker(t, script, relay) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pi-reader-')));
  const cwd = path.join(root, 'workspace');
  fs.mkdirSync(cwd);
  const app = { isPackaged: false, getAppPath: () => path.resolve(__dirname, '..'),
    getPath: key => key === 'exe' ? process.execPath : path.join(root, key) };
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const route = new URL(req.url, 'http://127.0.0.1').pathname;
    if (relay && route.startsWith('/api/v1/connector-reads/')) {
      try {
        assert.equal(req.method, 'POST');
        assert.equal(req.headers.authorization, 'Device ' + identity.session);
        const data = await relay(route, req.headers, JSON.parse(Buffer.concat(chunks)));
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify(data));
      } catch { res.writeHead(500); return res.end(); }
    }
    if (route === '/api/v1/ai-proxy/config') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, key: 'model-fixture', model: 'reader-fixture' }));
    }
    if (!route.endsWith('/chat/completions')) { res.writeHead(404); return res.end(); }
    const body = JSON.parse(Buffer.concat(chunks));
    const step = script(requests.length, body);
    requests.push(body);
    const delta = step ? { role: 'assistant', tool_calls: [{ index: 0, id: 'step-' + requests.length,
      type: 'function', function: { name: 'soduwork_connector_' + step[0], arguments: JSON.stringify(step[1]) } }] }
      : { role: 'assistant', content: 'Read complete.' };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const choice of [{ delta, finish_reason: null }, { delta: {}, finish_reason: step ? 'tool_calls' : 'stop' }]) {
      res.write('data: ' + JSON.stringify({ id: 'reader-test', object: 'chat.completion.chunk', model: 'reader-fixture',
        choices: [{ index: 0, ...choice }] }) + '\n\n');
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const iat = Math.floor(Date.now() / 1000), claims = { typ: 'device', uid: relay ? 'alice' : 'test-user', cid: relay ? 'device-alice' : 'test-device', iat, exp: iat + 3600 };
  const identity = { hub: 'http://127.0.0.1:' + server.address().port, clientId: claims.cid,
    session: Buffer.from(JSON.stringify(claims)).toString('base64url') + '.' + '0'.repeat(64) };
  const host = createProcessHost(app, { identityOf: async () => identity,
    authFactory: args => createHostAuth({ ...args, deviceAuth: { ensureSession: async () => identity.session } }) });
  let bridge;
  t.after(async () => {
    await bridge?.dispose();
    await host.stop();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
  });
  bridge = require('../main/agent-runtime/pi-session-bridge').createPiSessionBridge({
    app, runnerAdapters: [], sessionModule: { open: options => host.call('open', [options]),
      probe: (...args) => host.call('module', ['probe', args]) },
  });
  async function open(ref, createConnectorReader, selection = {}) {
    const opened = await bridge.open({ app, identity, cwd, ref, createConnectorReader, ...selection,
      modelName: 'reader-fixture', noExtensions: true, accessPolicy: access.create('standard', cwd) });
    assert.equal(opened.ok, true, opened.reason);
    return opened.session;
  }
  return { host, requests, open, app, identity, bridge };
}

function latest(body) {
  const content = body.messages.at(-1).content;
  return JSON.parse(typeof content === 'string' ? content : content.find(block => block.type === 'text').text);
}

for (const multiple of [false, true]) test(multiple
  ? 'Pi resumes the original request through worker RPC after a desktop account choice'
  : 'ordinary Pi turn discovers, describes, reads and retrieves a page through worker RPC', { timeout: 60000 }, async t => {
  const target = { slot: 'orders', tool: 'list_orders' };
  const steps = [['search', { query: 'orders' }], ['describe', target], ['call', { ...target, args: { limit: 1 } }]];
  const f = await worker(t, (index, body) => index === 3 ? ['result', { resultRef: latest(body).value?.resultRef }] : steps[index]);
  const ref = 'reader-fixture', calls = [], audit = [];
  const bytes = fs.readFileSync(path.resolve(__dirname, '../../docs/superpowers/plans/connector-platform/erp.connector.json'));
  const { report, spec } = require('../main/connector-platform/declaration.cjs').preflight(bytes);
  const { signal } = new AbortController();
  const service = require('../main/connector-platform/read-service.cjs').create({
    directory: { acquire: () => ({ spec, signal }) }, audit: event => audit.push(event.method),
  });
  t.after(service.close);
  const owner = require('../main/platform-connections/runtime.cjs').connectionScope(f.identity);
  const pins = { owner, installationId: 'install-1', definition: report.definition,
    instanceId: 'private-instance', revision: '1', slot: target.slot, caller: 'chat', driver: spec.driver, policyRevision: '1' };
  const decision = { ...pins, fields: { list_orders: ['status'] }, expiresAt: Date.now() + 60000,
    approved: true, reviewRevision: 'r1' };
  const binding = { ...pins, signal, current: () => true,
    review: { ...decision, readOnly: true, reviewer: 'fixture' },
    consent: { ...decision, grantRevision: 'g1' },
    async execute({ tool, args }) {
      calls.push({ tool, args });
      return { orders: [{ id: 7891234, status: 'OK', privateField: 'operator-only' }] };
    },
  };
  if (multiple) {
    const other = { slot: 'warehouse', instanceId: 'other-private-instance' };
    service.bind({ ...binding, ...other, review: { ...binding.review, ...other }, consent: { ...binding.consent, ...other },
      execute: async () => assert.fail('unexpected account') });
  }
  service.bind(binding);
  const checkpoint = require('../main/conversation/connector-checkpoint.cjs');
  const prompts = [], replies = [];
  const interact = checkpoint.create({ app: f.app, identityOf: () => f.identity, openingConnection: owner,
    getHandle: () => f.bridge.get(ref), timeout: 5000, publish(handle) {
      const question = checkpoint.project(handle, {}).pendingUi;
      if (!question) return;
      prompts.push({ question, requests: f.requests.length });
      const answer = { action: 'select', requestId: question.requestId };
      replies.push(checkpoint.answer(handle, { ...answer, key: 'orders' }).ok);
      const key = question.options.find(item => item.name === '#orders')?.key;
      replies.push(checkpoint.answer(handle, { ...answer, key }).ok);
      replies.push(checkpoint.answer(handle, { ...answer, key }).ok);
    } });
  const resolve = require('../main/connector-platform/read-host.cjs').options({
    app: f.app, identity: f.identity, interact, getHandle: () => f.bridge.get(ref), allowed: () => true, service: () => service,
    identityOf: () => f.identity, signalOf: () => signal,
  });
  const session = await f.open(ref, resolve);
  session.attachedWindow = {};
  // A business request can also match the public search classifier. The
  // prepared connector must keep the turn, including all four tool calls.
  const prompt = '查询最新模型的订单状态';
  assert.equal(require('../main/conversation/freshness.cjs').classify(prompt).kind, 'web');
  const result = await session.send(prompt, [], { interactiveConnectors: true, submissionId: 'first-turn' });
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(replies, multiple ? [false, true, false] : []);
  assert.equal(prompts.length, multiple ? 1 : 0);
  if (multiple) {
    const [{ question, requests }] = prompts;
    assert.equal(requests, 0);
    assert.deepEqual(question.options.map(item => item.name), ['#warehouse', '#orders']);
    assert.equal(question.reader, true);
    assert.ok(!JSON.stringify(question).includes(prompt));
    assert.doesNotMatch(JSON.stringify(question), /private-instance|install-1/);
    assert.ok(JSON.stringify(f.requests[0].messages).includes(prompt));
    for (const item of question.options) assert.ok(!JSON.stringify(f.requests).includes(item.key));
  }
  assert.equal(f.requests.length, 5);
  assert.deepEqual(audit, ['search', 'describe', 'call', 'result']);
  assert.deepEqual(calls, [{ tool: target.tool, args: { limit: 1 } }]);
  assert.equal(latest(f.requests[1]).value[0].tool, target.tool);
  assert.deepEqual(latest(f.requests[2]).value.inputSchema.required, ['limit']);
  const page = latest(f.requests[3]).value;
  assert.deepEqual(page.rows[0].data, { status: 'OK' });
  assert.match(page.rows[0].ref, /^row_/);
  assert.match(page.resultRef, /^page_/);
  assert.doesNotMatch(JSON.stringify([f.requests, session.snapshot()]), /operator-only|7891234|private-instance/);
  assert.equal(f.host.diagnostics().leases, 0);
  assert.deepEqual(latest(f.requests[4]), { ok: true, value: page });
  for (const body of f.requests) {
    assert.equal(body.tools.filter(tool => tool.function.name.startsWith('soduwork_connector_')).length, 4);
  }
  for (const [text, options] of [['你好', { interactiveConnectors: true }], ['查询最近的订单状态', {}]]) {
    const normal = await session.send(text, [], options);
    assert.equal(normal.ok, true, normal.reason);
    assert.ok(!f.requests.at(-1).tools.some(tool => tool.function.name.startsWith('soduwork_connector_')));
  }
});

test('cancelling a real Pi request revokes the host grant before a late tool response', { timeout: 60000 }, async t => {
  const f = await worker(t, index => index === 0 ? ['search', { query: 'orders' }] : undefined);
  const started = Promise.withResolvers(), pending = Promise.withResolvers(), stopped = Promise.withResolvers();
  const ref = 'cancel-fixture';
  let released = 0;
  const session = await f.open(ref, () => ({
    resolveAgentReader: () => attachReader({
      reader: {
        search() { started.resolve(); return pending.promise; },
        async describe() { assert.fail('unexpected description'); },
        async call() { assert.fail('unexpected dispatch'); },
        async result() { assert.fail('unexpected cache access'); },
      },
      cleanup() { released++; stopped.resolve(); },
    }, ref),
  }));
  const completion = session.send('查询订单', [], { interactiveConnectors: true });
  await Promise.race([started.promise, completion.then(() => { throw Error('Pi request did not reach the host'); })]);
  assert.equal(f.host.diagnostics().leases, 1);
  const cancelled = session.cancel({ userInitiated: true });
  await stopped.promise;
  assert.equal(released, 1);
  pending.resolve({ ok: true, value: 'late-result' });
  await cancelled;
  await completion;
  assert.equal(f.host.diagnostics().leases, 0);
  assert.equal(released, 1);
  assert.doesNotMatch(JSON.stringify([f.requests, session.snapshot()]), /late-result/);
});

// The loopback adapter forwards only JSON bodies into the Python fixture's
// authenticated ASGI requests. No model call or PPM connection leaves the test.
async function managedChat(t, script, mode = 'single') {
  const { enable, desktop } = require('./fixtures/connector-binding-host.cjs');
  enable(t);
  const backend = path.resolve(__dirname, '../../hub-backend');
  const python = process.env.SODUWORK_TEST_PYTHON || path.join(backend, '.venv',
    process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const kit = require('./fixtures/connector-published-ppm.cjs');
  const published = mode === 'published';
  const draft = published && kit.author(python);
  const entry = {
    single: ['test_connector_read_channel.py', '--peer'],
    graph: ['test_connector_read_channel.py', '--peer-graph'],
    published: ['test_connector_reviews.py', '--peer-release'],
  }[mode];
  const peer = require('node:child_process').spawn(python, ['-B', ...entry], {
    cwd: backend, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, PYTHONUTF8: '1' },
  });
  const finished = require('node:events').once(peer, 'close');
  peer.stderr.resume();
  t.after(async () => {
    peer.stdin.end();
    const [exit] = await finished;
    assert.equal(exit, 0, 'isolated Hub peer must close cleanly');
  });
  const lines = require('node:readline').createInterface({ input: peer.stdout })[Symbol.asyncIterator]();
  async function next() {
    const line = await lines.next();
    assert.ok(!line.done, 'Hub test peer stopped');
    return JSON.parse(line.value);
  }
  if (published) peer.stdin.write(JSON.stringify({ source: draft.source }) + '\n');
  const ready = await next();
  assert.equal(ready.ready, true);
  let queue = Promise.resolve();
  function post(body) {
    if (peer.stdin.writableEnded) return { ok: false };
    queue = queue.then(() => { peer.stdin.write(JSON.stringify(body) + '\n'); return next(); });
    return queue;
  }

  const actions = [], restricted = [];
  const closed = [Promise.withResolvers(), Promise.withResolvers()];
  let leases = 0;
  const deviceKey = require('node:crypto').randomUUID();
  const f = await worker(t, script,
    async (route, headers, body) => {
      const action = route.split('/').at(-1);
      const native = ['catalog', 'declaration', 'open'].includes(action);
      assert.equal(headers['x-device-key'], native ? deviceKey : undefined);
      actions.push(action);
      const reply = await post({ path: route, body });
      if (action === 'close') closed[leases++].resolve(reply.ok);
      if (reply.ticket) restricted.push(reply.ticket);
      if (reply.value) {
        restricted.push(reply.value.resultRef);
        for (const row of reply.value.rows) if (row.ref) restricted.push(row.ref, ...(row.anchor ? [row.anchor] : []));
      }
      return reply;
    });
  const state = { app: f.app, identity: { ...f.identity, secret: deviceKey }, login: new AbortController() };
  if (mode === 'graph') state.file = 'ppm.connector.json';
  const first = desktop(t, state);
  const { installationId, definition } = published ? await kit.install(first, draft, restricted) : await first.install();
  assert.equal(definition, ready.definition);
  const review = await first.invoke('bindingReview', { installationId });
  assert.equal(review.mode, 'managed', review.code);
  assert.deepEqual(review.choices[0].fields, ready.fields);
  if (mode === 'graph') assert.deepEqual(Object.keys(review.choices[0].related), ['bug_list', 'bug_detail']);
  if (published) assert.deepEqual(Object.keys(review.choices[0].related), ['bug_list', 'bug_detail', 'todo_list']);
  assert.doesNotMatch(JSON.stringify(review), /reviewRevision|policyRevision|instanceId|fixture-subject/);
  const saved = await first.invoke('bindingConfirm', { ticket: review.ticket, id: review.choices[0].id });
  assert.ok(saved.ok, saved.code);
  const imports = published ? ['catalog', 'declaration', 'declaration'] : [];
  assert.deepEqual(actions, [...imports, 'resolve', 'resolve']);
  await first.context.stop();
  const restored = desktop(t, state);
  const ref = 'fixture-managed-turn';
  const resolve = restored.reader({ app: f.app, identity: f.identity, getHandle: () => f.bridge.get(ref),
    allowed: () => true, identityOf: restored.identityOf, signalOf: restored.signalOf });
  const session = await f.open(ref, resolve);
  return { session, f, post, closed, restricted, actions, deviceKey, installationId, restored };
}

test('published PPM crosses the extracted kit, Hub review, desktop import and Pi worker before withdrawal',
  { timeout: 90000 }, async t => {
    const product = { slot: 'ppm', tool: 'product_list' };
    const issues = { slot: 'ppm', tool: 'bug_list' };
    const detail = { slot: 'ppm', tool: 'bug_detail' };
    const todos = { slot: 'ppm', tool: 'todo_list' };
    let productRef, issueRef;
    const state = await managedChat(t, (i, body) => {
      switch (i) {
        case 0: return ['search', { query: '产品 缺陷 待办' }];
        case 1: return ['describe', product];
        case 2: return ['call', { ...product, args: {} }];
        case 3:
          productRef = latest(body).value?.rows?.[1]?.ref;
          return ['describe', issues];
        case 4: return ['call', { ...issues, args: {}, ref: productRef }];
        case 5:
          issueRef = latest(body).value?.rows?.[0]?.ref;
          return ['describe', detail];
        case 6: return ['call', { ...detail, args: {}, ref: issueRef }];
        case 7: return ['describe', todos];
        case 8: return ['call', { ...todos, args: {}, ref: productRef }];
        case 9: return ['result', { resultRef: latest(body).value?.resultRef }];
        case 11: return ['call', { ...product, args: {} }];
      }
    }, 'published');
    const { f, actions, post, session, closed, deviceKey, restricted, installationId, restored } = state;
    const result = await session.send('查第二个产品的缺陷，打开第一条，并列出该产品的待办', [],
      { interactiveConnectors: true, submissionId: 'published-ppm' });
    assert.equal(result.ok, true, result.reason);
    assert.equal(f.requests.length, 11);
    assert.equal(await closed[0].promise, true);
    assert.match(productRef, /^row_/);
    assert.match(issueRef, /^row_/);
    assert.equal(latest(f.requests[7]).value.rows[0].data.code, 'BUG-000903');
    assert.deepEqual(latest(f.requests[9]).value.rows[0].data, { target: 'Review export', status: 'OPEN' });
    assert.deepEqual(latest(f.requests[10]), latest(f.requests[9]));
    const trace = await post({ path: 'stats' });
    assert.deepEqual(trace, { calls: 4, dual: true,
      tools: ['product_list', 'bug_list', 'bug_detail', 'todo_list'],
      arguments: [{}, { productId: 71 }, { bug: 903 }, { productId: 71 }] });
    assert.equal(actions.filter(action => action === 'open').length, 1);
    assert.equal(actions.filter(action => action === 'result').length, 1);
    assert.deepEqual(await post({ path: 'withdraw' }), { status: 'offline' });
    assert.deepEqual(await restored.invoke('hubCatalog'), { ok: true, items: [] });
    const previous = actions.length;
    await session.send('查询 PPM 产品', [], { interactiveConnectors: true, submissionId: 'after-withdrawal' });
    assert.deepEqual(actions.slice(previous), ['open']);
    assert.equal(f.requests.length, 13);
    assert.deepEqual(latest(f.requests.at(-1)), { ok: false, code: 'AUTH_POLICY_REQUIRED', action: 'interact' });
    assert.equal((await restored.invoke('bindingReview', { installationId })).code, 'AUTH_POLICY_REQUIRED');
    assert.deepEqual(await post({ path: 'stats' }), trace);
    assert.equal(f.host.diagnostics().leases, 0);
    const transcript = JSON.stringify([f.requests, session.snapshot()]);
    assert.doesNotMatch(transcript, /fixture-subject|fixture-app-key|synthetic-access|FixtureMember|FixtureOwner|readMapping/);
    for (const key of [...restricted, deviceKey, installationId]) assert.ok(!transcript.includes(key));
  });

test('a persisted managed binding reaches the Hub from one real Pi worker turn', { timeout: 60000 }, async t => {
  const target = { slot: 'ppm', tool: 'product_list' };
  const steps = [['search', { query: '产品' }], ['describe', target], ['call', { ...target, args: {} }]];
  const { session, f, post, closed, restricted, actions, deviceKey, installationId, restored } =
    await managedChat(t, (i, body) => i === 3 ? ['result', { resultRef: latest(body).value?.resultRef }] : steps[i]);
  const result = await session.send('帮我查看 PPM 的产品列表', [], { interactiveConnectors: true, submissionId: 'turn-ppm' });
  assert.equal(result.ok, true, result.reason);
  assert.equal(f.requests.length, 5);
  assert.equal(latest(f.requests[1]).value?.[0]?.tool, target.tool);
  assert.deepEqual(latest(f.requests[2]).value.outputSchema.required, ['name', 'status']);
  const page = latest(f.requests[3]).value;
  assert.deepEqual(page.rows[0].data, { name: 'Atlas', status: 'ACTIVE' });
  assert.match(page.rows[0].ref, /^row_/);
  assert.match(page.resultRef, /^page_/);
  assert.deepEqual(latest(f.requests[4]), { ok: true, value: page });
  const transcript = JSON.stringify([f.requests, session.snapshot()]);
  assert.doesNotMatch(transcript, /fixture-subject|fixture-app-key|synthetic-access|unresolvedBugCount|FixtureMember|FixtureOwner/);
  assert.equal(await closed[0].promise, true);
  assert.equal(restricted.length, 5);
  for (const key of [...restricted, deviceKey, installationId]) assert.ok(!transcript.includes(key));
  assert.deepEqual(await post({ path: 'stats' }), { calls: 1, dual: true, tool: 'product_list' });
  assert.deepEqual(actions.filter(a => a !== 'resolve' && a !== 'close'), ['open', 'call', 'result']);
  assert.equal(f.host.diagnostics().leases, 0);
  assert.equal((await restored.invoke('bindingRevoke', { installationId })).ok, true);
  const owner = require('../main/platform-connections/runtime.cjs').connectionScope(f.identity);
  assert.equal(restored.service().matches(owner, '查询 PPM 产品'), false);
});

for (const follow of [false, true]) {
  test('managed Pi reads revalidate linked products and filtered issues ' + (follow ? 'across turns' : 'in one turn'),
    { timeout: 60000 }, async t => {
      const product = { slot: 'ppm', tool: 'product_list' };
      const list = { slot: 'ppm', tool: 'bug_list' };
      const detail = { slot: 'ppm', tool: 'bug_detail' };
      let productRef, issueRef;
      const state = await managedChat(t, (i, body) => {
        if (i === 0) return ['search', { query: '产品 缺陷' }];
        if (i === 1) return ['describe', product];
        if (i === 2) return ['call', { ...product, args: {} }];
        if (i === 3) {
          productRef = latest(body).value?.rows?.[1]?.ref;
          return ['describe', list];
        }
        if (i === 4) return ['call', { ...list, args: { status: ['OPEN', 'PROCESSING'] }, ref: productRef }];
        if (i === 5) {
          issueRef = latest(body).value?.rows?.[0]?.ref;
          return ['result', { resultRef: latest(body).value?.resultRef }];
        }
        if (follow && i === 6) return;
        const step = i - Number(follow);
        if (step === 6) return ['describe', detail];
        if (step === 7) return ['call', { ...detail, args: {}, ref: issueRef }];
        if (step === 8) return ['result', { resultRef: latest(body).value?.resultRef }];
      }, 'graph');
      const { session, f, post, closed, restricted, actions, deviceKey, installationId } = state;
      const text = '查第二个产品处于开放或处理中状态的缺陷';
      const result = await session.send(follow ? text : text + '，再打开第一条', [],
        { interactiveConnectors: true, submissionId: 'products-and-issues' });
      assert.equal(result.ok, true, result.reason);
      assert.ok(latest(f.requests[3]).ok, latest(f.requests[3]).code);
      assert.match(productRef, /^row_/);
      assert.deepEqual(latest(f.requests[4]).value.inputSchema.required, []);
      assert.equal(latest(f.requests[4]).value.refInput, 'productId');
      assert.ok(latest(f.requests[5]).ok, latest(f.requests[5]).code);
      assert.match(issueRef, /^row_/);
      assert.deepEqual(latest(f.requests[6]), latest(f.requests[5]));
      assert.equal(await closed[0].promise, true);
      if (follow) {
        assert.equal(f.requests.length, 7);
        const next = await session.send('再打开第一条', [], { interactiveConnectors: true, submissionId: 'details' });
        assert.equal(next.ok, true, next.reason);
      }
      assert.equal(f.requests.length, 10 + Number(follow));
      const answer = latest(f.requests.at(-2));
      assert.ok(answer.ok, answer.code);
      assert.deepEqual(answer.value.rows, [{ data: { code: 'BUG-000903', title: 'Export is incomplete',
        severity: 'high', status: 'OPEN', priority: 'P1' } }]);
      assert.deepEqual(latest(f.requests.at(-1)), answer);
      if (follow) assert.equal(await closed[1].promise, true);
      const transcript = JSON.stringify([f.requests, session.snapshot()]);
      assert.doesNotMatch(transcript, /fixture-subject|fixture-app-key|synthetic-access|commentsCount|FixtureMember|FixtureOwner/);
      for (const key of [...restricted, deviceKey, installationId]) assert.ok(!transcript.includes(key));
      const tools = ['product_list', 'bug_list', 'bug_detail'];
      const args = [{}, { productId: 71, status: 'OPEN,PROCESSING' }, { bug: 903 }];
      assert.deepEqual(await post({ path: 'stats' }), { calls: follow ? 5 : 3, dual: true,
        tools: follow ? [...tools.slice(0, 2), ...tools] : tools,
        arguments: follow ? [...args.slice(0, 2), ...args] : args });
      assert.equal(actions.filter(a => a === 'open').length, follow ? 2 : 1);
      assert.equal(actions.filter(a => a === 'result').length, 2);
      assert.equal(f.host.diagnostics().leases, 0);
    });
}

test('ordinary Pi chat pages through an opt-in built-in account with only opaque handles',
  { timeout: 60000 }, async t => {
    const { enable, desktop } = require('./fixtures/connector-binding-host.cjs');
    enable(t);
    const old = process.env.SODUWORK_CONNECTOR_BUILTIN_READS;
    process.env.SODUWORK_CONNECTOR_BUILTIN_READS = '1';
    t.after(() => {
      if (old === undefined) delete process.env.SODUWORK_CONNECTOR_BUILTIN_READS;
      else process.env.SODUWORK_CONNECTOR_BUILTIN_READS = old;
    });
    const slot = 'soduwork-gmail-inbox-read', list = { slot, tool: 'list_messages', args: {} };
    const f = await worker(t, (i, body) => {
      if (!i) return ['search', { query: 'Gmail' }];
      if (i === 1) return ['call', list];
      if (i === 2) return ['call', { ...list, cursor: latest(body).value?.next }];
      if (i === 3) return ['call', { slot, tool: 'get_message', args: {}, ref: latest(body).value?.rows[0]?.ref }];
      if (i === 4) return ['result', { resultRef: latest(body).value?.resultRef }];
    });
    const calls = [], messages = ['abcd111122223333', 'abcd999988887777'];
    const token = 'private-inbox-token', id = 'private-account-id';
    const row = { id, storage: 'local', type: 'stdio', templateKey: 'connector-gmail', name: 'Work',
      approved: true, enabled: true, readAvailable: true, readRevision: 'a'.repeat(64), writeTool: '',
      command: 'soduwork-connector', args: ['gmail'], oauth: { provider: 'gmail', connectionId: 'b'.repeat(64) } };
    t.mock.method(require('../main/personal-connectors/index.cjs'), 'current', () => ({
      list: () => [row],
      async invoke(actor, selection, command, signal, guard) {
        guard();
        assert.equal(selection.id, id);
        calls.push(command.arguments);
        let result;
        if (calls.length === 1) result = { messages: [{ id: messages[0] }], nextPageToken: token };
        else if (calls.length === 2) result = { messages: [{ id: messages[1] }] };
        else result = { id: messages[1], labelIds: ['INBOX'], payload: { headers: [{ name: 'Subject', value: 'Meeting' }] } };
        return { server: row.name, tool: command.tool, result };
      },
    }));
    const state = { app: f.app, identity: f.identity, login: new AbortController(),
      file: require.resolve('../main/connector-platform/builtins/gmail.connector.json') };
    const shell = desktop(t, state);
    const { installationId } = await shell.install();
    const review = await shell.invoke('bindingReview', { installationId });
    const saved = await shell.invoke('bindingConfirm', { ticket: review.ticket, id: review.choices[0].id });
    assert.ok(saved.ok, saved.code);
    await shell.context.stop();
    const restored = desktop(t, state);
    const ref = 'fixture-inbox';
    const session = await f.open(ref, restored.reader({ app: f.app, identity: f.identity,
      getHandle: () => f.bridge.get(ref), allowed: () => true, identityOf: restored.identityOf, signalOf: restored.signalOf }));
    const result = await session.send('查 #' + slot + ' 收件箱第二页第一封邮件主题', [],
      { interactiveConnectors: true, submissionId: 'turn-mail' });
    assert.ok(result.ok, result.reason);
    assert.equal(f.requests.length, 6);
    assert.equal(calls.length, 3);
    assert.equal(calls[1].page_token, token);
    assert.deepEqual(calls[2], { message_id: messages[1], format: 'metadata' });
    assert.match(latest(f.requests[2]).value.next, /^cursor_/);
    assert.deepEqual(latest(f.requests[4]).value.rows, [{ data: { subject: 'Meeting' } }]);
    assert.deepEqual(latest(f.requests[5]), latest(f.requests[4]));
    const transcript = JSON.stringify([f.requests, session.snapshot()]);
    for (const key of [token, ...messages, id, installationId, row.readRevision, row.oauth.connectionId])
      assert.ok(!transcript.includes(key));
    assert.equal(f.host.diagnostics().leases, 0);
  });

test('ordinary Pi chat reads a suggested Google Drive binding without account or file identifiers',
  { timeout: 60000 }, async t => {
    const { enable, desktop } = require('./fixtures/connector-binding-host.cjs');
    enable(t);
    const old = process.env.SODUWORK_CONNECTOR_BUILTIN_READS;
    process.env.SODUWORK_CONNECTOR_BUILTIN_READS = '1';
    t.after(() => {
      if (old === undefined) delete process.env.SODUWORK_CONNECTOR_BUILTIN_READS;
      else process.env.SODUWORK_CONNECTOR_BUILTIN_READS = old;
    });
    const slot = 'soduwork-google-drive-metadata-read', list = { slot, tool: 'list_files', args: {} };
    const f = await worker(t, (index, body) => {
      if (!index) return ['search', { query: 'Google Drive' }];
      if (index === 1) return ['call', list];
      if (index === 2) return ['call', { ...list, cursor: latest(body).value?.next }];
      if (index === 3) return ['call', { slot, tool: 'get_file_metadata', args: {}, ref: latest(body).value?.rows[0]?.ref }];
      if (index === 4) return ['result', { resultRef: latest(body).value?.resultRef }];
    });
    const row = { storage: 'local', type: 'stdio', templateKey: 'connector-google-drive',
      id: 'drive-account-id', name: 'Private archive', approved: true, enabled: true, readAvailable: true,
      readRevision: 'd'.repeat(64), writeTool: '', command: 'soduwork-connector', args: ['google-drive'],
      oauth: { provider: 'google-drive', connectionId: 'e'.repeat(64) } };
    const files = ['drive_file_0001', 'drive_file_0002'].map(id => ({ id, mimeType: 'application/pdf',
      name: 'restricted-' + id + '.pdf', modifiedTime: '2026-03-14T10:45:00Z',
      owners: [{ displayName: 'Private owner' }], webViewLink: 'https://fixture.invalid/' + id }));
    const calls = [], token = 'private-drive-token';
    t.mock.method(require('../main/personal-connectors/index.cjs'), 'current', () => ({
      list: () => [row],
      async invoke(actor, selection, command, signal, guard) {
        guard();
        assert.equal(selection.id, row.id);
        assert.equal(selection.mode, 'read');
        calls.push(command);
        let result;
        if (calls.length === 1) result = { files: [files[0]], nextPageToken: token };
        else result = calls.length === 2 ? { files: [files[1]] } : files[1];
        return { server: row.name, tool: command.tool, result };
      },
    }));
    const shell = desktop(t, { app: f.app, identity: f.identity, login: new AbortController() });
    const catalog = await shell.invoke('list');
    assert.deepEqual(catalog.builtins.map(item => item.provider), ['google-drive']);
    const review = await shell.invoke('builtinReview', { provider: 'google-drive' });
    assert.ok(review.ok, review.code);
    const installed = await shell.invoke('install', { ticket: review.ticket });
    assert.ok(installed.ok, installed.code);
    const { installationId } = installed.summary;
    const binding = await shell.invoke('bindingReview', { installationId });
    assert.ok(binding.ok, binding.code);
    const consent = await shell.invoke('bindingConfirm', { ticket: binding.ticket, id: binding.choices[0].id });
    assert.ok(consent.ok, consent.code);
    assert.equal(calls.length, 0);
    const ref = 'fixture-drive';
    const session = await f.open(ref, shell.reader({ app: f.app, identity: f.identity,
      getHandle: () => f.bridge.get(ref), allowed: () => true, identityOf: shell.identityOf, signalOf: shell.signalOf }));
    const result = await session.send('查询 #' + slot + ' 第二页第一项的修改日期', [],
      { interactiveConnectors: true, submissionId: 'turn-drive' });
    assert.ok(result.ok, result.reason);
    assert.equal(f.requests.length, 6);
    assert.deepEqual(calls.map(call => call.tool), ['list_files', 'list_files', 'get_file_metadata']);
    assert.equal(calls[1].arguments.page_token, token);
    assert.deepEqual(calls[2].arguments, { file_id: files[1].id });
    assert.match(latest(f.requests[2]).value.next, /^cursor_/);
    const item = latest(f.requests[3]).value.rows[0];
    assert.match(item.ref, /^row_/);
    assert.deepEqual(item.data, { position: 1, category: 'pdf' });
    assert.deepEqual(latest(f.requests[4]).value.rows, [{ data: { category: 'pdf', modifiedDate: '2026-03-14' } }]);
    assert.deepEqual(latest(f.requests[5]), latest(f.requests[4]));
    const transcript = JSON.stringify([f.requests, session.snapshot()]);
    for (const value of [token, row.id, row.name, row.readRevision, row.oauth.connectionId, installationId,
      ...files.flatMap(file => [file.id, file.name, file.modifiedTime, file.owners[0].displayName, file.webViewLink])])
      assert.ok(!transcript.includes(value));
    assert.equal(f.host.diagnostics().leases, 0);
  });

for (const protocol of ['REST', 'MCP']) for (const kind of ['plugin', 'skill']) {
  test('Pi resolves a local ' + kind + ' over ' + protocol + ' for only one turn', { timeout: 60000 }, async t => {
    const mcp = protocol === 'MCP';
    const fixture = mcp ? require('./fixtures/connector-mcp-local.cjs') : require('./fixtures/connector-scope.cjs');
    const { setup, call, personalKey } = fixture;
    const f = await worker(t, index => index === 0 ? ['call', call] : null);
    const { app, identity } = f;
    const shell = await setup(t, f);
    const peer = await (mcp ? fixture : require('./fixtures/connector-https.cjs')).serve(t);
    const verify = () => mcp ? peer.verify() : assert.equal(peer.calls.length, 1);
    const ref = 'scoped-' + kind;
    const session = await f.open(ref, shell.reader({ app, identity, getHandle: () => f.bridge.get(ref),
      allowed: () => true, identityOf: shell.identityOf, signalOf: shell.signalOf }), {
      resolvePlugins: pluginIds => require('../main/pi-session/plugin-grant').resolve({ app, pluginIds }),
      resolveSkills: require('../main/pi-session/skill-turn').resolver({ app, identity, identityOf: () => identity,
        fetchPolicy: async () => ({ ok: true, skills: [], enabled: [], revoked: [] }) }),
    });
    const selected = kind === 'plugin' ? { pluginIds: [shell.plugin.id], interactiveRecipient: true }
      : { skills: [shell.skill.id], interactiveConnectors: true };
    const send = submissionId => session.send(mcp ? fixture.text : '查订单', [], { ...selected, submissionId });
    const grant = await shell.change(kind);
    assert.ok(grant.ok, grant.code);
    const result = await send('explicit');
    assert.ok(result.ok, result.reason);
    assert.equal(f.requests.length, 2);
    verify();
    assert.deepEqual(f.requests[0].tools.map(row => row.function.name).sort(),
      ['call', 'describe', 'result', 'search'].map(name => 'soduwork_connector_' + name));
    assert.deepEqual(latest(f.requests[1]).value.rows[0].data, { status: mcp ? 'STABLE' : 'PAID' });
    const transcript = JSON.stringify(f.requests);
    for (const key of [personalKey, 'not-visible', 'North ridge', 'private-mcp-note', 'archive.invalid',
      shell.principals[kind].digest, shell.installationId])
      assert.ok(!transcript.includes(key), key);
    assert.equal(f.host.diagnostics().leases, 0);
    const next = await session.send('你好', [], { interactiveConnectors: true, submissionId: 'normal' });
    assert.ok(next.ok, next.reason);
    assert.equal(f.requests.length, 3);
    assert.ok(!f.requests[2].tools?.some(row => row.function.name.startsWith('soduwork_connector_')));
    const revoke = await shell.change(kind, false);
    assert.ok(revoke.ok, revoke.code);
    const blocked = await send('revoked');
    assert.equal(blocked.ok, false);
    assert.equal(f.requests.length, 3);
    verify();
    assert.equal(f.host.diagnostics().leases, 0);
  });
}

test('Pi chat uses local MCP discovery, one read and a private cached result', { timeout: 60000 }, async t => {
  const { setup, serve, call, text, personalKey } = require('./fixtures/connector-mcp-local.cjs');
  const target = { slot: call.slot, tool: call.tool };
  const steps = [['search', { query: '观测记录' }], ['describe', target], ['call', call]];
  const f = await worker(t, (index, body) =>
    index === 3 ? ['result', { resultRef: latest(body).value?.resultRef }] : steps[index]);
  const shell = await setup(t, f);
  const peer = await serve(t, { respond({ request, reply, res }) {
    if (request.method !== 'tools/call') return;
    const message = { jsonrpc: '2.0', method: 'notifications/message',
      params: { level: 'info', data: 'private-service-notification' } };
    res.setHeader('Content-Type', 'text/event-stream');
    res.write('data: ' + JSON.stringify(message) + '\n\n');
    res.end('data: ' + JSON.stringify(reply) + '\n\n');
  } });
  const ref = 'mcp-reader-fixture';
  const session = await f.open(ref, shell.reader({ app: f.app, identity: f.identity, getHandle: () => f.bridge.get(ref),
    allowed: () => true, identityOf: shell.identityOf, signalOf: shell.signalOf }));
  const result = await session.send(text, [], { interactiveConnectors: true, submissionId: 'chat-mcp' });
  assert.ok(result.ok, result.reason);
  assert.equal(f.requests.length, 5);
  assert.equal(latest(f.requests[1]).value[0].tool, call.tool);
  assert.deepEqual(latest(f.requests[2]).value.outputSchema.required, ['status', 'station']);
  assert.deepEqual(latest(f.requests[3]).value.rows[0].data, { status: 'STABLE', station: 'North ridge' });
  assert.deepEqual(latest(f.requests[4]), latest(f.requests[3]));
  const transcript = JSON.stringify(f.requests);
  for (const key of [personalKey, 'private-mcp-note', 'private-service-notification', 'archive.invalid',
    shell.row.mcp.toolDigest, shell.installationId])
    assert.ok(!transcript.includes(key), key);
  peer.verify();
  assert.equal(f.host.diagnostics().leases, 0);
});
