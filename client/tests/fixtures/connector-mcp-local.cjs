'use strict';

const assert = require('node:assert/strict');
const desktop = require('./connector-scope.cjs');
const tls = require('./connector-https.cjs');
const { personalKey } = desktop;
const version = '2026-07-28';
const prefix = 'io.modelcontextprotocol/';
const call = { slot: 'sky', tool: 'list_observations', args: { limit: 1 } };
const text = '查询天文观测记录';
const observation = { id: 71, status: 'STABLE', station: 'North ridge' };
const methods = ['server/discover', 'tools/list', 'tools/call'];

function advertised() {
  return structuredClone(require('../../../docs/superpowers/plans/connector-platform/observations.tool.example.json'));
}

function example() {
  const { toolDigest } = require('../../main/connector-platform/local-mcp.cjs');
  const spec = require('../../../docs/superpowers/plans/connector-platform/observations.mcp.connector.json');
  return { spec, call, text, target: 'https://archive.invalid/mcp', fields: ['status', 'station'], resources: [71, 91],
    scope: () => ({ fields: ['status'], resources: [71], purpose: 'Show observation status' }),
    mcp: { protocolVersion: version, toolDigest: toolDigest(advertised()),
      mirrors: [{ path: ['limit'], type: 'integer', suffix: 'Limit' }] } };
}

function setup(t, worker, config = example()) {
  const saved = process.env.SODUWORK_CONNECTOR_LOCAL_MCP;
  process.env.SODUWORK_CONNECTOR_LOCAL_MCP = '1';
  t.after(() => {
    if (saved === undefined) delete process.env.SODUWORK_CONNECTOR_LOCAL_MCP;
    else process.env.SODUWORK_CONNECTOR_LOCAL_MCP = saved;
  });
  return desktop.setup(t, worker, config);
}

function response({ id, method }) {
  const result = { resultType: 'complete',
    _meta: { [prefix + 'serverInfo']: { name: 'fixture-observatory', version: '1.0.0' } } };
  if (method !== 'tools/call') Object.assign(result, { ttlMs: 0, cacheScope: 'private' });
  switch (method) {
    case 'server/discover':
      result.supportedVersions = [version];
      result.capabilities = { tools: {} };
      break;
    case 'tools/list':
      result.tools = [advertised()];
      break;
    case 'tools/call':
      result.content = [{ type: 'text', text: 'private-mcp-note' }];
      result.structuredContent = { observations: [{ ...observation }] };
      result.isError = false;
      break;
    default: throw Error('Unexpected JSON-RPC request');
  }
  return { jsonrpc: '2.0', id, result };
}

// Only the TLS peer and DNS route are synthetic. Count HTTP admissions and
// decoded requests separately so that an interrupted request is observable.
async function serve(t, { respond } = {}) {
  const requests = [], errors = [];
  async function handle(res, req) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = JSON.parse(Buffer.concat(chunks));
    requests.push(request);
    const reply = response(request);
    await respond?.({ request, reply, res });
    if (!res.writableEnded && !res.destroyed) res.end(JSON.stringify(reply));
  }
  const peer = await tls.serve(t, (res, req) => {
    handle(res, req).catch(error => { errors.push(error); res.destroy(); });
  });
  t.after(() => { if (errors.length) throw errors[0]; });
  function verify(expected = methods) {
    assert.deepEqual(requests.map(request => request.method), expected);
    assert.equal(peer.calls.length, expected.length);
    for (const [index, request] of requests.entries()) {
      const { path, method, sni, headers } = peer.calls[index];
      assert.equal(method, 'POST');
      assert.equal(path, '/mcp');
      assert.equal(sni, 'archive.invalid');
      assert.equal(headers.authorization, 'Bearer ' + personalKey);
      assert.equal(headers['mcp-protocol-version'], version);
      assert.equal(headers['mcp-method'], request.method);
      assert.match(headers['content-type'], /^application\/json/);
      assert.match(headers.accept, /application\/json/);
      assert.match(headers.accept, /text\/event-stream/);
      assert.equal(request.jsonrpc, '2.0');
      assert.equal(request.params._meta[prefix + 'protocolVersion'], version);
      assert.ok(!JSON.stringify(request).includes(personalKey));
      const business = request.method === 'tools/call';
      assert.equal(headers['mcp-name'], business ? call.tool : undefined);
      const mirrored = Object.keys(headers).filter(key => key.startsWith('mcp-param-'));
      assert.deepEqual(mirrored, business ? ['mcp-param-limit'] : []);
      assert.equal(headers['mcp-param-limit'], business ? String(call.args.limit) : undefined);
      if (business) {
        assert.equal(request.params.name, call.tool);
        assert.deepEqual(request.params.arguments, call.args);
      }
    }
  }
  return { ...peer, requests, verify };
}

module.exports = { setup, serve, example, call, text, methods, personalKey };
