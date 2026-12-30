const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { mkdtempSync, rmSync, readFileSync, existsSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { exchanges } = require('../../docs/superpowers/plans/connector-platform/mcp-http.examples.json');
const bridge = path.resolve(__dirname, '../../skills/mcp-tools/scripts/mcp.mjs');
const peer = path.join(__dirname, 'fixtures/mcp-stdio-read-peer.cjs');
const tools = exchanges[1].response.result.tools;
const call = exchanges[2].request.params;
const probe = 'server/discover';

async function run(t, mode, options = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'stdio-read-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const trace = path.join(root, 'trace');
  const spec = { type: 'stdio', command: process.execPath, args: [peer, mode, trace],
    env: { FIXTURE_VALUE: 'fixture-private-data' }, allowedTools: [call.name], toolTimeoutSeconds: 3, ...options.spec };
  const read = { server: 'fixture', tools, ...options.read };
  const plan = { stdioServer: spec, stdioRead: read, arguments: call.arguments, ...options.plan };
  const argv = [bridge, ...(options.list ? ['list', 'fixture'] : ['call', 'fixture', call.name])];
  const env = { ...process.env, SODUWORK_MCP_PLAN_STDIN: '1', SODUWORK_MCP_JSON: '1',
    SODUWORK_CONNECTOR_MCP: options.disabled ? '0' : '1', UNRELATED_HOST_ENV: 'unrelated',
    SODUWORK_MCP_SERVERS_JSON: '{"servers":{}}' };
  if (options.existingPlan) {
    plan.servers = { fixture: { ...spec, stdioRead: read } };
    delete plan.stdioServer;
    delete plan.stdioRead;
  }
  let stdout = '', stderr = '';
  const code = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, argv, { env, shell: false, windowsHide: true });
    const timer = setTimeout(() => { child.kill(); reject(Error('Bridge still running')); }, 8000);
    child.on('error', reject);
    child.stdin.on('error', reject);
    child.stdout.on('data', bytes => { stdout += bytes; });
    child.stderr.on('data', bytes => { stderr += bytes; });
    child.on('close', code => { clearTimeout(timer); resolve(code); });
    child.stdin.end(JSON.stringify(plan));
  });
  assert.doesNotMatch(stdout + stderr, /fixture-private/);
  const rows = existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n').map(s => JSON.parse(s)) : [];
  if (!options.existingPlan) assert.ok(rows.every(r => r.envOK));
  const messages = rows.map(r => r.message);
  const methods = messages.map(m => m.method);
  const calls = methods.filter(m => m === 'tools/call').length;
  assert.ok(calls <= 1);
  if (options.error) {
    assert.equal(code, 1, mode + ' ' + stderr);
    assert.equal(stdout, '');
    const error = JSON.parse(stderr);
    assert.equal(error.dispatched, !!options.dispatched, mode);
    assert.equal(calls, Number(error.dispatched), mode);
    assert.equal(error.code, options.error, mode);
  } else {
    assert.equal(code, 0, mode + ' ' + stderr);
    assert.equal(stderr, '');
    assert.equal(calls, options.list ? 0 : 1);
    assert.deepEqual(JSON.parse(stdout), options.list ? { tools } :
      { structuredContent: exchanges[2].response.result.structuredContent });
  }
  return { methods, messages };
}

test('approved dual-era stdio uses per-request metadata and one call after full discovery', async t => {
  const { methods, messages } = await run(t, 'dual');
  assert.deepEqual(methods, [probe, 'tools/list', 'tools/list', 'tools/call']);
  for (const [index, message] of messages.entries()) {
    assert.equal(message.id, index + 1);
    assert.deepEqual(Object.keys(message).sort(), ['id', 'jsonrpc', 'method', 'params']);
    assert.deepEqual(message.params._meta, {
      'io.modelcontextprotocol/protocolVersion': '2026-07-28',
      'io.modelcontextprotocol/clientCapabilities': {},
      'io.modelcontextprotocol/clientInfo': { name: 'soduwork', version: '1.0' },
    });
  }
  assert.equal(messages[2].params.cursor, ' cursor ');
  assert.deepEqual(messages[3].params.arguments, call.arguments);
  const list = await run(t, 'dual', { list: true });
  assert.deepEqual(list.methods, [probe, 'tools/list', 'tools/list']);
});

for (const mode of ['legacy', 'error=-32602', 'silent', 'late']) {
  test('only one legacy handshake on ' + mode + ', with an independent RPC ID', async t => {
    const { methods, messages } = await run(t, mode);
    const silent = mode === 'silent' || mode === 'late';
    assert.deepEqual(methods, [probe, ...(silent ? ['notifications/cancelled'] : []),
      'initialize', 'notifications/initialized', 'tools/list', 'tools/list', 'tools/call']);
    if (silent) assert.equal(messages[1].params.requestId, messages[0].id);
    assert.deepEqual(messages.filter(m => m.id !== undefined).map(m => m.id), [1, 2, 3, 4, 5]);
    assert.ok(messages.slice(1).every(m => !m.params?._meta));
  });
}

test('existing stdio plans keep the original handshake even when a server tries to opt in', async t => {
  const { methods } = await run(t, 'legacy', { existingPlan: true, list: true });
  assert.deepEqual(methods, ['initialize', 'notifications/initialized', 'tools/list', 'tools/list']);
});

test('private admission, review and argument checks run before starting the process', async t => {
  for (const options of [
    { disabled: true, error: 'DISABLED' },
    { read: { server: 'elsewhere' } }, { read: { tools: [] } }, { plan: { servers: {} } },
    { spec: { type: 'http' } }, { spec: { command: 'soduwork-api' } }, { spec: { allowedTools: [] } },
    { spec: { command: 'node' } }, { spec: { env: { INVALID: 5 } } },
    { plan: { arguments: { limit: 0 } }, error: 'INVALID_ARGUMENTS' },
    { plan: { arguments: { limit: 1, region: 'fixture-private-data' } }, error: 'PRIVATE_ARGUMENT' },
    { read: { tools: [{ ...tools[0], outputSchema: { type: 'object', oneOf: [] } }] }, error: 'UNSUPPORTED_SCHEMA' },
  ]) assert.deepEqual((await run(t, 'dual', { error: 'SCOPE_DENIED', ...options })).methods, []);
});

test('modern discovery errors, malformed messages and early exits never trigger fallback', async t => {
  for (const [mode, error] of [
    ['error=-32020', 'HEADER_MISMATCH'], ['error=-32021', 'CAPABILITY_REQUIRED'],
    ['error=-32022', 'VERSION_UNSUPPORTED'], ['no-version', 'VERSION_UNSUPPORTED'],
    ['no-tools', 'CAPABILITY_REQUIRED'], ['bad-scope', 'INVALID_RESULT'],
    ['legacy', 'VERSION_UNSUPPORTED'], ['malformed'], ['bad-utf8'], ['bad-id'], ['bad-error'], ['reverse'], ['exit'],
  ]) {
    const result = await run(t, mode, { error: error || 'TRANSPORT_ERROR', read: { modernOnly: mode === 'legacy' } });
    assert.deepEqual(result.methods, [probe], mode);
  }
});

test('incomplete framing, unsupported handshake, invalid pages and review drift stop before dispatch', async t => {
  for (const [mode, error] of [
    ['truncated', 'TRANSPORT_ERROR'], ['partial-utf8', 'TRANSPORT_ERROR'], ['legacy-invalid', 'VERSION_UNSUPPORTED'],
    ['cycle', 'TRANSPORT_ERROR'], ['bad-ttl', 'INVALID_RESULT'], ['schema-change', 'REVIEW_REQUIRED'],
  ]) {
    const { methods } = await run(t, mode, { error });
    assert.equal(methods.includes('initialize'), mode === 'legacy-invalid');
  }
});

test('errors and unsafe content after dispatch produce no output and no retry', async t => {
  for (const [mode, error] of [
    ['disconnect', 'RESULT_UNKNOWN'], ['call-error', 'VERSION_UNSUPPORTED'], ['input', 'INPUT_REQUIRED'],
    ['missing-type', 'INVALID_RESULT'], ['duplicate', 'RESULT_UNKNOWN'], ['tool-error', 'TOOL_ERROR'],
    ['extra-field', 'RESULT_MISMATCH'], ['reflect', 'RESULT_MISMATCH'],
  ]) {
    const result = await run(t, mode, { error, dispatched: true });
    assert.deepEqual(result.methods, [probe, 'tools/list', 'tools/list', 'tools/call']);
  }
});

test('a timed-out read cancels only the in-flight request and reports the unknown outcome', async t => {
  const { messages, methods } = await run(t, 'hung', { error: 'RESULT_UNKNOWN', dispatched: true });
  assert.deepEqual(methods, [probe, 'tools/list', 'tools/list', 'tools/call', 'notifications/cancelled']);
  assert.equal(messages.at(-1).params.requestId, messages.at(-2).id);
});
