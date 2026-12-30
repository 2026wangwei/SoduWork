'use strict';

// Run with Node 24. Optionally pass --app /absolute/path/to/extracted/app.
// Unpack app.asar beside a copy or link to Resources/node_modules.
// Exercise one encrypted local binding with the production Pi admission hooks.
// Session state, consent, keychain and DNS are fixtures. TLS is real and local.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { createRequire, registerHooks } = require('node:module');
const { pathToFileURL } = require('node:url');
const { mock } = require('node:test');
const { identity } = require('../tests/helpers/platform-session-fixture.cjs');

const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--app' || !path.isAbsolute(args[1])))
  throw Error('Usage: node connector-performance.cjs [--app /absolute/path/to/extracted/app]');
const appRoot = fs.realpathSync(args[1] || path.resolve(__dirname, '..'));
const load = createRequire(path.join(appRoot, 'package.json'));
const pi = load('./main/pi-session/connector-reader.cjs');
const turns = load('./main/pi-session/connector-turn.cjs');
const target = { slot: 'orders', tool: 'list_orders' };
const mounts = 30;
const idleChildren = () => process.getActiveResourcesInfo().filter(type => type === 'ProcessWrap').length;

// Keep the fixture harness in the checkout. Load its production dependencies
// from the same app as the admission hooks, including the TLS lookup function.
function fixtures() {
  const folder = pathToFileURL(path.resolve(__dirname, '../tests/fixtures')).href + '/';
  const hooks = registerHooks({ resolve(name, context, next) {
    if (context.parentURL?.startsWith(folder)) {
      if (name.startsWith('../../main/')) return next(load.resolve(name.replace('../../main/', './main/')), context);
      if (name === '@cordisjs/core') return next(load.resolve(name), context);
    }
    return next(name, context);
  } });
  try {
    return { ...require('../tests/fixtures/connector-binding-host.cjs'),
      ...require('../tests/fixtures/connector-https.cjs') };
  } finally { hooks.deregister(); }
}
const { enable, desktop, serve } = fixtures();
async function mounted(state, work) {
  const cleanup = [];
  try { return await work(desktop({ after: fn => cleanup.push(fn) }, state)); }
  finally { for (const close of cleanup.reverse()) await close(); }
}

async function bind(shell, root) {
  const { installationId, definition } = await shell.install();
  const policy = JSON.stringify({ version: 1, bindings: [{ definition, ...target,
    target: 'https://archive.invalid', fields: ['status'], resources: [71],
    reviewer: 'fixture', expiresAt: Date.now() + 300000 }] });
  const file = path.join(root, 'policy.json');
  fs.writeFileSync(file, policy);
  process.env.SODUWORK_CONNECTOR_LOCAL_POLICY = file;
  process.env.SODUWORK_CONNECTOR_LOCAL_POLICY_SHA256 = createHash('sha256').update(policy).digest('hex');
  const review = await shell.invoke('bindingReview', { installationId });
  assert.ok(review.ok, review.code);
  const personalKey = randomUUID();
  const grant = await shell.invoke('bindingConfirm', { ticket: review.ticket, id: review.choices[0].id, personalKey });
  assert.ok(grant.ok, grant.code);
  return { installationId, personalKey };
}

function session(shell, state) {
  const accessPolicy = { mode: 'standard', revision: 1 };
  const handle = { adapterId: 'pi', nativeSessionId: 'native', sessionId: 'chat' };
  let queue;
  const native = { ref: 'chat', sessionId: handle.nativeSessionId, inFlight: () => true,
    snapshot: () => ({ execution: { turnQueue: queue }, accessPolicy }) };
  const opts = shell.reader({ app: state.app, identity: state.identity, identityOf: shell.identityOf,
    signalOf: shell.signalOf, getHandle: () => handle, allowed: () => true })({
    adapterId: 'pi', supportsReader: true, getNative: () => native });
  const ctx = { opts, accessPolicy, handle, inFlight: true, activePluginIds: [], turnQueue: { active: () => queue },
    resources: { resourceLoader: { getExtensions: () => ({ extensions: [] }) } },
    liveAccess: { changing: () => false }, accessChanges: { pending: () => false } };
  const definitions = pi.definitions(ctx, accessPolicy, ctx.resources);
  const wrappers = definitions.map(item => ({ ...item }));
  const sdk = ctx.piSession = {
    agent: { state: { tools: [] } },
    getActiveToolNames() { return this.agent.state.tools.map(tool => tool.name); },
    getToolDefinition: name => definitions.find(tool => tool.name === name),
    setActiveToolsByName(names) { this.agent.state.tools = wrappers.filter(tool => names.includes(tool.name)); },
  };
  async function invoke(method, args) {
    const tools = sdk.agent.state.tools;
    const name = 'soduwork_connector_' + method, id = randomUUID();
    const toolCall = { name, id, arguments: args };
    assert.equal(pi.admit(sdk, { args, toolCall, context: { tools } }), true);
    const result = await tools.find(tool => tool.name === name).execute(id, args);
    assert.ok(result.details.ok, result.details.code);
    return result.details.value;
  }
  return async (text, read, options = opts) => {
    ctx.opts = options;
    queue = { activeQueueId: randomUUID(), previousCompletedId: queue?.activeQueueId, interactiveConnectors: true };
    const start = performance.now();
    const grant = await turns.prepare(options, undefined, [], { text, turn: queue });
    const end = pi.prepare(ctx, grant.reader, true, () => false);
    try {
      const ready = performance.now();
      assert.ok(end && !grant.blocked);
      const tools = sdk.agent.state.tools.map(({ name, description, parameters }) => ({ name, description, parameters }));
      assert.equal(tools.length, read ? 4 : 0);
      if (!read) return { ready: ready - start };
      const bytes = Buffer.byteLength(JSON.stringify(tools));
      const [hit] = await invoke('search', { query: '订单' });
      assert.equal(hit.tool, target.tool);
      const schema = await invoke('describe', target);
      assert.deepEqual(Object.keys(schema.outputSchema.properties), ['status']);
      const before = performance.now();
      const page = await invoke('call', { ...target, args: { limit: 1 } });
      const after = performance.now();
      const cached = await invoke('result', { resultRef: page.resultRef });
      const done = performance.now();
      assert.deepEqual(page.rows[0].data, { status: 'PAID' });
      assert.deepEqual(cached, page);
      return { ready: ready - start, throughRead: after - start, call: after - before, cache: done - after, bytes };
    } finally {
      end?.();
      grant.cleanup();
      assert.equal(sdk.getActiveToolNames().length, 0);
    }
  };
}

function timings(rows, names) {
  const result = { n: rows.length };
  for (const name of names) {
    const sorted = rows.map(row => row[name]).sort((a, b) => a - b);
    const percentile = p => +sorted[Math.ceil(p * sorted.length) - 1].toFixed(3);
    result[name] = { p50: percentile(.5), p95: percentile(.95) };
  }
  return result;
}

async function run(t, root) {
  const before = idleChildren();
  enable(t);
  const state = { app: { getPath: () => root }, login: new AbortController(), identity: identity(), file: 'erp.connector.json' };
  const { calls } = await serve(t);
  const { installationId, personalKey } = await mounted(state, shell => bind(shell, root));
  // Installation is deferred until the desktop has mounted.
  for (const entry of ['@cordisjs/core', './main/package-media-request.cjs', './main/connector-platform/installer.cjs',
    './main/connector-platform/read-host.cjs']) {
    assert.ok(require.cache[load.resolve(entry)], 'Fixture must load ' + entry + ' from the selected app');
  }
  const first = [], warm = [], unrelated = [], withoutResolver = [];
  const query = '查 #orders 最近一笔订单状态';
  for (let i = 0; i < mounts; i++) await mounted(state, async shell => {
    const turn = session(shell, state);
    first.push(await turn(query, true));
    for (let j = 0; j < 3; j++) {
      const sent = calls.length;
      unrelated.push(await turn('你好', false));
      withoutResolver.push(await turn('你好', false, {}));
      assert.equal(calls.length, sent);
      warm.push(await turn(query, true));
    }
    assert.equal(calls.length, first.length + warm.length);
    assert.equal(idleChildren(), before);
    if (i === mounts - 1) {
      assert.ok((await shell.invoke('bindingRevoke', { installationId })).ok);
      const owner = load('./main/platform-connections/runtime.cjs').connectionScope(state.identity);
      const blocked = shell.service().open({ caller: 'chat', owner, sessionId: 'chat', turnId: randomUUID(),
        current: () => true, signal: state.login.signal, text: query });
      assert.equal(blocked.code, 'SCOPE_DENIED');
    }
  });
  assert.equal(calls.length, first.length + warm.length);
  assert.ok(calls.every(row => row.method === 'GET' && row.path === '/orders?limit=1' &&
    row.headers.authorization === 'Bearer ' + personalKey));
  assert.equal(idleChildren(), before);
  const metrics = ['ready', 'throughRead', 'call', 'cache'];
  const bytes = first[0].bytes;
  assert.ok([...first, ...warm].every(row => row.bytes === bytes));
  return { node: process.version, platform: process.platform, arch: process.arch, app: args.length ? 'extracted' : 'source',
    boundary: 'First turn per Cordis remount, warm turns in the same host. One Node process, synthetic Pi session ' +
      'and keychain, loopback HTTPS. No SDK worker, model, UI or application startup.',
    ms: { first: timings(first, metrics), warm: timings(warm, metrics),
      unrelated: timings(unrelated, ['ready']), unrelatedWithoutResolver: timings(withoutResolver, ['ready']) },
    piToolJson: { fields: ['name', 'description', 'parameters'], count: 4, utf8Bytes: bytes, unrelatedCount: 0 },
    httpsReads: calls.length, idleChildHandles: { before, after: idleChildren() } };
}

async function main() {
  const cleanup = [];
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'connector-performance-')));
  try {
    const report = await run({ mock, after: fn => cleanup.push(fn) }, root);
    console.log(JSON.stringify(report, null, 2));
  } finally {
    mock.restoreAll();
    try { for (const fn of cleanup.reverse()) await fn(); }
    finally { fs.rmSync(root, { recursive: true, force: true }); }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
