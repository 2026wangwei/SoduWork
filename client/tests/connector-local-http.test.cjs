'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const { setup, serve, call, example, methods, personalKey } = require('./fixtures/connector-mcp-local.cjs');
const local = require('../main/connector-platform/local-read.cjs');
const { preflight } = require('../main/connector-platform/declaration.cjs');

test('an explicit v2 personal key policy is the only local MCP authority', async t => {
  const f = await setup(t);
  const { row, installationId } = f;
  const { spec } = example();
  const { mcp, definition } = row;
  const source = { definition, spec };
  const fresh = () => local.review(source);
  const reject = () => assert.throws(fresh, { code: 'AUTH_POLICY_REQUIRED' });
  const network = t.mock.method(https, 'request', () => assert.fail('Review must be offline'));
  assert.deepEqual(fresh().mcp, mcp);
  for (const target of [
    'http://archive.invalid/mcp', 'https://archive.invalid', 'https://archive.invalid:443/mcp',
    'https://archive.invalid:8443/mcp', 'https://worker@archive.invalid/mcp', 'https://archive.invalid/mcp?key=x',
    'https://archive.invalid/mcp#x', 'https://archive.invalid/a/../mcp', 'https://archive.invalid/%2fmcp',
    'https://archive.invalid//mcp', 'https://127.0.0.1/mcp', 'https://host.docker.internal/mcp',
  ]) {
    f.pin({ ...row, target });
    reject();
  }
  const simple = { ...row };
  delete simple.recipients;
  f.pin(simple);
  assert.deepEqual(fresh().mcp, mcp);
  f.pin(simple, 1);
  reject();
  delete simple.mcp;
  f.pin(simple);
  reject();
  for (const change of [{ protocolVersion: 'auto' }, { protocolVersion: '2025-06-18' }, { toolDigest: 'latest' },
    { endpoint: 'https://archive.invalid/other' }, { headers: { Authorization: 'private' } }, { mirrors: null }]) {
    f.pin({ ...row, mcp: { ...mcp, ...change } });
    reject();
  }
  for (const authNeeds of [['userOAuth'], ['userOAuth', 'personalKey'], ['organizationHeader', 'personalKey']]) {
    const altered = { ...spec, authNeeds };
    const { report } = preflight(Buffer.from(JSON.stringify(altered)));
    assert.ok(report.valid);
    f.pin({ ...row, definition: report.definition });
    assert.equal(local.supports(altered), false);
    assert.throws(() => local.review({ spec: altered, definition: report.definition }), { code: 'AUTH_POLICY_REQUIRED' });
  }
  f.pin();
  delete process.env.SODUWORK_CONNECTOR_LOCAL_MCP;
  reject();
  assert.equal((await f.invoke('bindingReview', { installationId })).code, 'DISABLED');
  assert.equal(network.mock.callCount(), 0);
});

function sse(response, data) {
  response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  response.end(data);
}

test('bounded per-request SSE accepts comments, a BOM, mixed line endings and multiline JSON over TLS', async t => {
  const f = await setup(t);
  const peer = await serve(t, { respond({ reply, res }) {
    const notification = { jsonrpc: '2.0', method: 'notifications/message', params: { data: 'private-notice' } };
    const framed = JSON.stringify(reply, null, 2).split('\n').map(line => 'data: ' + line).join('\n');
    sse(res, '\uFEFF: ping\r\n\r\ndata: ' + JSON.stringify(notification) + '\r\r: keepalive\n' + framed + '\n\n');
  } });
  const result = await f.chat().reader.call(call);
  assert.ok(result.ok, result.code);
  assert.deepEqual(result.value.rows[0].data, { status: 'STABLE', station: 'North ridge' });
  assert.doesNotMatch(JSON.stringify(result), /private-notice|private-mcp-note/);
  peer.verify();
});

test('no fallback from failed HTTP discovery or catalog, even if an error response resembles success', async t => {
  const f = await setup(t);
  assert.ok((await f.change('plugin')).ok);
  let send, phase;
  const peer = await serve(t, { respond({ request, reply, res }) {
    if (request.method === phase) send(res, reply);
  } });
  const expected = [];
  for (const [method, code, action] of [
    ['server/discover', 'AUTH_REQUIRED', res => res.writeHead(401).end()],
    ['server/discover', 'UNSUPPORTED', res => res.writeHead(400).end('{"jsonrpc":"2.0","error":{"code":-32022}}')],
    ['server/discover', 'UNSUPPORTED', res => res.writeHead(404).end('{"jsonrpc":"2.0","error":{"code":-32601}}')],
    ['server/discover', 'SCHEMA_CHANGED', (res, reply) => res.writeHead(400).end(JSON.stringify(reply))],
    ['tools/list', 'SCOPE_DENIED', res => res.writeHead(307, { Location: 'https://redirect.invalid/mcp' }).end()],
    ['tools/list', 'SCHEMA_CHANGED', res => res.end('{"jsonrpc":"2.0","id":2,"\\u0069d":2,"result":{}}')],
    ['tools/list', 'LIMIT_EXCEEDED', res => res.writeHead(200, { 'Content-Length': '1048577' }).end()],
    ['tools/list', 'SCHEMA_CHANGED', res => res.writeHead(200, { 'Content-Encoding': 'gzip' }).end('{}')],
  ]) {
    phase = method;
    send = action;
    assert.equal((await f.open('plugin').reader.call(call)).code, code);
    expected.push(...methods.slice(0, methods.indexOf(phase) + 1));
    peer.verify(expected);
  }
});

test('bad streams, reflected keys and ambiguous outcomes never publish or replay the business call', async t => {
  const f = await setup(t);
  assert.ok((await f.change('skill')).ok);
  let send;
  const peer = await serve(t, { respond({ request, reply, res }) {
    if (request.method === 'tools/call') send(res, JSON.stringify(reply));
  } });
  const expected = [];
  for (const [code, action] of [
    ['SCHEMA_CHANGED', (res, body) => sse(res, 'data: ' + body + '\n')],
    ['SCHEMA_CHANGED', (res, body) => sse(res, ('data: ' + body + '\n\n').repeat(2))],
    ['SCHEMA_CHANGED', (res, body) => sse(res, 'data: {"jsonrpc":"2.0","method":"sampling/createMessage","id":7}\n\ndata: ' + body + '\n\n')],
    ['SCHEMA_CHANGED', (res, body) => sse(res, 'data: ' + body + '\n\ndata: {"jsonrpc":"2.0","method":"notifications/message"}\n\n')],
    ['SCHEMA_CHANGED', res => res.writeHead(400).end('{"jsonrpc":"2.0","error":{"code":-32020}}')],
    ['RESULT_MISMATCH', (res, body) => res.end(body.replace('STABLE', personalKey))],
    ['RESULT_MISMATCH', (res, body) => res.end(body.replace('STABLE', Buffer.from(personalKey).toString('base64url')))],
    ['OUTCOME_UNKNOWN', res => res.destroy()],
  ]) {
    send = action;
    const result = await f.open('skill').reader.call(call);
    assert.deepEqual(result, { ok: false, code, action: code === 'SCHEMA_CHANGED' ? 'rediscover' : 'stop' });
    expected.push(...methods);
    peer.verify(expected);
  }
});
