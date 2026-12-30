'use strict';

// Opt-in. Point SODUWORK_TEST_MODEL_URL at http://127.0.0.1:<port>/v1 and
// SODUWORK_TEST_MODEL at an offline, tool-capable model. Run with Node.
// Optional: --app /extracted/app --resources /installed/resources.
// The Pi process, connector grant, projection and references are real.
// The managed review, account, business records and HTTP proxy are fixtures.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { randomUUID } = require('node:crypto');
// For an extracted app.asar, resolve the main process code there and point
// its worker at the SDK in the same installed package. No source patch hooks.
const args = process.argv.slice(2);
const packaged = args.length !== 0;
if (packaged) {
  assert.ok(args.length === 4 && args[0] === '--app' && path.isAbsolute(args[1]) &&
    args[2] === '--resources' && path.isAbsolute(args[3]), 'Expected --app /extracted/app --resources /installed/resources');
  const resources = fs.realpathSync(args[3]);
  assert.ok(fs.statSync(path.join(resources, 'pi/node_modules/@earendil-works/pi-coding-agent/dist/index.js')).isFile());
  Object.defineProperty(process, 'resourcesPath', { value: resources });
}
const appRoot = packaged ? fs.realpathSync(args[1]) : path.resolve(__dirname, '..');
const load = require('node:module').createRequire(path.join(appRoot, 'package.json'));
const { createProcessHost } = load('./main/agent-runtime/process-host');
const { createHostAuth } = load('./main/agent-runtime/process-auth');
const { createPiSessionBridge } = load('./main/agent-runtime/pi-session-bridge');
const { connectionScope } = load('./main/platform-connections/runtime.cjs');
const access = load('./main/access-control/policy');
const { preflight } = load('./main/connector-platform/declaration.cjs');
const { create } = load('./main/connector-platform/read-service.cjs');
const { options } = load('./main/connector-platform/read-host.cjs');
const examples = path.resolve(__dirname, '../../docs/superpowers/plans/connector-platform');
const flow = require(path.join(examples, 'agent-read.examples.json'));
const methods = ['search', 'describe', 'call', 'result'].map(name => 'soduwork_connector_' + name);
const endpoint = process.env.SODUWORK_TEST_MODEL_URL;
const model = process.env.SODUWORK_TEST_MODEL;

// Buffer one local completion before feeding the SDK its SSE frames. Forward
// only the four read tools and deny all other function names before execution.
async function complete(body, run) {
  assert.ok(++run.requests <= 18, 'model turn exceeded the request budget');
  const tools = (body.tools || []).filter(tool => methods.includes(tool.function.name));
  assert.deepEqual(tools.map(tool => tool.function.name).sort(), run.expected);
  run.toolBytes = tools.length ? Buffer.byteLength(JSON.stringify(tools)) : 0;
  const messages = body.messages;
  const input = JSON.stringify(messages);
  assert.ok(!/Fixture member|Fixture owner|commentsCount|private-instance|attachments\\?":/.test(input));
  assert.ok(!input.includes(run.sessionKey));
  const response = await fetch(endpoint + '/chat/completions', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(45000),
    headers: { 'content-type': 'application/json', authorization: 'Bearer local-fixture' },
    body: JSON.stringify({ model, messages, ...(tools.length ? { tools } : {}), temperature: 0,
      max_tokens: 1024, stream: false, reasoning_effort: 'none' }),
  });
  assert.equal(response.status, 200);
  const { choices } = await response.json();
  const { message, finish_reason } = choices[0];
  const delta = { role: 'assistant', content: message.content };
  if (message.tool_calls?.length) {
    delta.tool_calls = message.tool_calls.map((call, index) => {
      assert.ok(run.expected.includes(call.function.name), 'model requested a tool outside the read surface');
      return { index, id: call.id, type: 'function', function: call.function };
    });
  } else {
    assert.equal(finish_reason, 'stop');
    run.answer = message.content;
  }
  return delta;
}

async function worker(t, state) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pi-connector-agent-')));
  // A process host inherits the invoking shell's profiles and proxies by default.
  const env = process.env;
  process.env = Object.fromEntries(['PATH', 'SystemRoot', 'LANG', 'WINDIR', 'PATHEXT', 'COMSPEC', 'SHELL']
    .filter(key => env[key]).map(key => [key, env[key]]));
  for (const key of ['HOME', 'USERPROFILE', 'CFFIXED_USER_HOME', 'APPDATA', 'LOCALAPPDATA', 'TMP', 'TEMP', 'TMPDIR',
    'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME']) process.env[key] = root;
  const cwd = path.join(root, 'workspace');
  fs.mkdirSync(cwd);
  const app = { isPackaged: packaged, getAppPath: () => appRoot,
    getPath: key => key === 'exe' ? process.execPath : path.join(root, key) };
  const key = randomUUID();
  let host, bridge;
  const server = http.createServer(async (req, res) => {
    try {
      const route = req.url.split('?')[0];
      if (route === '/api/v1/ai-proxy/config' && req.headers.authorization === 'Device ' + identity.session)
        return res.end(JSON.stringify({ ok: true, key, model: 'fixture-model' }));
      if (req.method !== 'POST' || !route.endsWith('/chat/completions')) return res.writeHead(404).end();
      if (req.headers.authorization !== 'Bearer ' + key || !state.run || state.error) return res.writeHead(403).end();
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const delta = await complete(JSON.parse(Buffer.concat(chunks)), state.run);
      const frame = (delta, finish_reason) => res.write('data: ' + JSON.stringify({
        id: 'local', model: 'fixture-model', object: 'chat.completion.chunk',
        choices: [{ index: 0, delta, finish_reason }],
      }) + '\n\n');
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      frame(delta, null);
      frame({}, delta.tool_calls ? 'tool_calls' : 'stop');
      res.end('data: [DONE]\n\n');
    } catch (error) { state.error ??= error; res.writeHead(400).end(); }
  });
  t.after(async () => {
    try {
      try { await bridge?.dispose(); } finally { await host?.stop(); }
    } finally {
      const stopped = new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
      await stopped;
      process.env = env;
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
    }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const iat = Math.floor(Date.now() / 1000);
  const claims = { typ: 'device', uid: 'test-user', cid: 'test-device', iat, exp: iat + 3600 };
  const identity = { hub: 'http://127.0.0.1:' + server.address().port, clientId: claims.cid,
    session: Buffer.from(JSON.stringify(claims)).toString('base64url') + '.' + '0'.repeat(64) };
  host = createProcessHost(app, { identityOf: async () => identity,
    authFactory: args => createHostAuth({ ...args, deviceAuth: { ensureSession: async () => identity.session } }) });
  bridge = createPiSessionBridge({
    app, runnerAdapters: [], sessionModule: { open: opts => host.call('open', [opts]),
      probe: (...args) => host.call('module', ['probe', args]) },
  });
  async function open(service, signal) {
    const ref = randomUUID();
    const createConnectorReader = options({
      app, identity, getHandle: () => bridge.get(ref), allowed: () => true,
      identityOf: () => identity, signalOf: () => signal, service: () => service,
    });
    const opened = await bridge.open({ app, identity, cwd, ref, createConnectorReader,
      modelName: 'fixture-model', noExtensions: true, accessPolicy: access.create('standard', cwd) });
    assert.ok(opened.ok, opened.reason);
    return opened.session;
  }
  return { open, owner: connectionScope(identity), host, sessionKey: identity.session };
}

function managed(t, owner, extended, state) {
  const filename = extended ? 'ppm.extended.connector.json' : flow.manifest;
  const { spec, report } = preflight(fs.readFileSync(path.join(examples, filename)));
  assert.ok(report.valid);
  const { signal } = new AbortController();
  const service = create({ authority: 'managed', directory: { acquire: () => ({ spec, signal }) },
    audit: event => state.run.audit.push(event) });
  t.after(service.close);
  const pins = { owner, slot: flow.slot, definition: report.definition, driver: spec.driver,
    installationId: 'installed', instanceId: 'private-instance', revision: 'v1', policyRevision: 'p1', caller: 'chat' };
  const fields = Object.fromEntries(spec.tools.map(tool => [tool.name, tool.output.expose]));
  const grant = { ...pins, fields, reviewRevision: 'r1', approved: true, expiresAt: Date.now() + 600000 };
  const steps = [...flow.steps, flow.extension.step].filter(step => step.op === 'call');
  const revoke = service.bind({ ...pins, signal, current: () => true, verify: () => true,
    review: { ...grant, readOnly: true, reviewer: 'fixture' }, consent: { ...grant, grantRevision: 'g1' },
    execute({ tool, args }) {
      state.run.calls.push({ name: tool, arguments: args });
      return structuredClone(steps.find(step => step.input.tool === tool).fixtureResponse);
    },
  });
  return { service, signal, revoke, expected: steps.slice(0, spec.tools.length).map(step => step.expectUpstream) };
}

test('local model independently selects and chains approved PPM reads in Pi', { timeout: 360000 }, async t => {
  assert.ok(/^http:\/\/127\.0\.0\.1:[0-9]{1,5}\/v1$/.test(endpoint || ''),
    'Set SODUWORK_TEST_MODEL_URL to http://127.0.0.1:<port>/v1');
  assert.ok(/^[a-zA-Z0-9_.:/-]{1,160}$/.test(model || ''), 'Set SODUWORK_TEST_MODEL to an offline model name');
  assert.ok(process.env.NODE_USE_ENV_PROXY !== '1' && ![...process.execArgv, process.env.NODE_OPTIONS || '']
    .some(arg => arg.includes('--use-env-proxy')), 'Run without proxy forwarding');
  const state = {};
  const f = await worker(t, state);
  async function send(session, scenario, prompt, active) {
    const run = state.run = { expected: active ? [...methods].sort() : [], sessionKey: f.sessionKey,
      requests: 0, calls: [], audit: [] };
    const started = performance.now();
    const result = await session.send(prompt, [], { interactiveConnectors: true, submissionId: randomUUID() });
    const actions = run.audit.map(({ method, tool, code }) => [method, tool, code].join('/'));
    console.log(JSON.stringify({ scenario, packaged, elapsedMs: Math.round(performance.now() - started),
      toolBytes: run.toolBytes || 0, requests: run.requests, actions, calls: run.calls.map(call => call.name) }));
    if (state.error) throw state.error;
    assert.equal(f.host.diagnostics().leases, 0);
    return { ...run, result };
  }
  for (const extended of [false, true]) {
    const fixture = managed(t, f.owner, extended, state);
    const session = await f.open(fixture.service, fixture.signal);
    if (!extended) {
      const chat = await send(session, 'unrelated', '只回复汉字“你好”。', false);
      assert.ok(chat.result.ok);
      assert.equal(chat.requests, 1);
      assert.equal(chat.audit.length, 0);
    }
    const prompt = flow.steps[0].input + '并告诉我它的编号和优先级。' +
      (extended ? '同时查看同一个产品的待办，返回待办原文。' : '');
    const run = await send(session, extended ? 'extended' : 'base', prompt, true);
    assert.ok(run.result.ok, run.result.reason);
    assert.ok(run.audit.every(item => item.code === 'OK'));
    assert.equal(run.audit[0]?.method, 'search');
    assert.ok(run.audit.some(item => item.method === 'describe'));
    // The to-do branch can run any time after its parent product was read.
    const byName = (a, b) => a.name.localeCompare(b.name);
    assert.deepEqual(run.calls.toSorted(byName), fixture.expected.toSorted(byName));
    assert.equal(run.calls[0].name, 'product_list');
    const order = run.calls.map(call => call.name);
    assert.ok(order.indexOf('bug_list') < order.indexOf('bug_detail'));
    assert.doesNotMatch(run.answer, /\b(?:row|page)_[a-zA-Z0-9_-]+/);
    assert.match(run.answer, /BUG-000903/);
    assert.match(run.answer, /P1/);
    if (extended) assert.match(run.answer, /Review export/);
    fixture.revoke();
    const denied = await send(session, 'revoked', '请帮我查看 #matrix 产品列表', false);
    assert.equal(denied.requests, 0);
    assert.equal(denied.result.ok, false);
    assert.equal(denied.calls.length, 0);
  }
});
