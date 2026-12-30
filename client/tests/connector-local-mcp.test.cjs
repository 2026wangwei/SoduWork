'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { review, checkCatalog, execute, toolDigest } = require('../main/connector-platform/local-mcp.cjs');
const { exchanges, reviewedMirrors, protocolVersion } =
  require('../../docs/superpowers/plans/connector-platform/mcp-http.examples.json');

function fixture() {
  const responses = exchanges.map(ex => structuredClone(ex.response));
  const [discovery, listing, business] = responses.map(reply => reply.result);
  const [remote] = listing.tools;
  const tool = { name: remote.name, access: 'read', inputs: {
    limit: { type: 'integer', required: true }, region: { type: 'string', required: false },
  }, output: { items: 'orders', key: 'id', fields: { id: { type: 'integer', required: true },
    status: { type: 'string', required: true } }, expose: ['status'] } };
  const mcp = { protocolVersion, toolDigest: toolDigest(remote), mirrors: structuredClone(reviewedMirrors) };
  const args = { limit: 1, region: '华东' };
  const sent = [];
  const post = async exchange => { sent.push(exchange); return responses[exchange.request.id - 1]; };
  const read = () => execute({ tool, mcp, args, post });
  return { tool, mcp, remote, args, sent, post, read, responses, discovery, listing, business };
}

async function refused(f, code, count) {
  await assert.rejects(f.read(), { code, message: code });
  assert.equal(f.sent.length, count);
}

test('the published HTTP examples agree with all three modern requests and only structured data returns', async () => {
  const f = fixture();
  f.business.content = [{ type: 'text', text: 'untrusted alternate output' }];
  assert.deepEqual(await f.read(), { orders: [{ id: 71, status: 'pending' }] });
  assert.equal(f.sent.length, 3);
  for (const [i, { request, headers }] of f.sent.entries()) {
    const expected = structuredClone(exchanges[i].request);
    expected.params._meta['io.modelcontextprotocol/clientInfo'] = { name: 'soduwork', version: '1.0' };
    assert.deepEqual(request, expected);
    assert.deepEqual(headers, Object.fromEntries(Object.entries(exchanges[i].headers).filter(([k]) => /^mcp-/i.test(k))));
  }
  f.remote.description = 'Catalog changed';
  await refused(f, 'SCHEMA_CHANGED', 5);
  assert.equal(f.sent.filter(row => row.request.method === 'tools/call').length, 1);
});

test('the immutable review pins a canonical tool and a separate complete header approval', () => {
  const { tool, remote, mcp } = fixture();
  assert.equal(toolDigest(remote), '5f23f65c5638f0f532e78931037701115ab8b0e5200073e08c740b422d882421');
  const approved = review(tool, mcp);
  assert.deepEqual(approved, mcp);
  assert.ok([approved, approved.mirrors, approved.mirrors[0], approved.mirrors[0].path].every(Object.isFrozen));
  mcp.mirrors[0].path[0] = 'forged';
  assert.equal(approved.mirrors[0].path[0], 'limit');
  assert.ok(checkCatalog(tool, approved, Object.fromEntries(Object.entries(remote).reverse())));
  assert.throws(() => checkCatalog(tool, { ...approved, mirrors: [] }, remote), { code: 'SCHEMA_CHANGED' });
});

test('malformed policy, unsupported dependencies and invalid argument types never reach discovery', async () => {
  for (const change of [
    f => { f.mcp.protocolVersion = '2025-06-18'; },
    f => { f.mcp.toolDigest = '*'; },
    f => { f.mcp.credential = 'private'; },
    f => { f.mcp.mirrors[0].suffix = 'liMiT'; f.mcp.mirrors[1].suffix = 'Limit'; },
    f => { f.mcp.mirrors[0].suffix = 'Limit\nOther'; },
    f => { f.mcp.mirrors[0].suffix = 'Api_Key'; },
    f => { f.mcp.mirrors[0].path = ['region', 'extra']; },
    f => { f.mcp.mirrors[0].type = 'string'; },
    f => { f.mcp.mirrors[0].optional = true; },
    f => { f.tool.access = 'write'; },
    f => { f.tool.name = 'read\r\nOther'; },
    f => { f.tool.inputs.limit.fromRef = true; },
    f => { f.tool.inputs.region.selection = {}; },
    f => { f.tool.output.links = []; },
    f => { f.tool.output.checks = []; },
    f => { f.tool.output.fields.id.type = 'number'; },
    f => { delete f.tool.output.key; },
  ]) {
    const f = fixture();
    change(f);
    await refused(f, 'AUTH_POLICY_REQUIRED', 0);
  }
  for (const args of [{}, { limit: true }, { limit: 1, region: null }, { limit: 1, slot: 'forged' }]) {
    const f = fixture();
    f.read = () => execute({ ...f, args });
    await refused(f, 'INVALID_ARGUMENT', 0);
  }
});

test('unsupported revisions, missing capability and invalid cache facts cannot trigger a fallback', async () => {
  for (const patch of [{ supportedVersions: [] }, { supportedVersions: ['2025-06-18'] },
    { _meta: { 'io.modelcontextprotocol/protocolVersion': '2025-06-18' } }, { capabilities: {} }]) {
    const f = fixture();
    Object.assign(f.discovery, patch);
    await refused(f, 'UNSUPPORTED', 1);
  }
  for (const patch of [{ ttlMs: -1 }, { ttlMs: false }, { cacheScope: 'unknown' }, { resultType: 'input_required' }]) {
    const f = fixture();
    Object.assign(f.discovery, patch);
    await refused(f, 'SCHEMA_CHANGED', 1);
  }
});

test('catalog pins cannot authorize unknown constraints, conflicting hints or input/output schema drift', async () => {
  for (const change of [
    r => { r.annotations.readOnlyHint = false; },
    r => { r.annotations.destructiveHint = true; },
    r => { delete r.annotations; },
    r => { r.inputSchema.properties.region['x-mcp-header'] = 'East'; },
    r => { r.inputSchema.properties.limit.type = 'number'; },
    r => { r.inputSchema.properties.extra = { type: 'integer' }; },
    r => { r.inputSchema.required.push('region'); },
    r => { r.inputSchema.required.push('limit'); },
    r => { r.inputSchema.properties.limit.minimum = 11; },
    r => { r.inputSchema.properties.region.pattern = '.*'; },
    r => { r.inputSchema.properties.region.enum = ['north', 'north']; },
    r => { r.inputSchema.properties.region.$ref = '#'; },
    r => { r.inputSchema.additionalProperties = true; },
    r => { r.outputSchema.properties.orders.items.properties.id['x-mcp-header'] = 'Private'; },
    r => { r.outputSchema.properties.orders.items.required = ['id']; },
    r => { delete r.outputSchema.properties.orders.items.properties.status; },
    r => { delete r.outputSchema; },
  ]) {
    const f = fixture();
    change(f.remote);
    f.mcp.toolDigest = toolDigest(f.remote);
    await refused(f, 'SCHEMA_CHANGED', 2);
  }
});

test('incomplete and ambiguous catalogs refuse dispatch even if the selected tool appeared first', async () => {
  for (const change of [
    f => { f.listing.nextCursor = 'next'; },
    f => { f.listing.tools = []; },
    f => { f.listing.tools.push(f.remote); },
    f => { f.listing.tools.push({ name: 'a' }, { name: 'a' }); },
    f => { f.listing.tools = Array.from({ length: 501 }, (_, n) => ({ name: 'other' + n })); },
  ]) {
    const f = fixture();
    change(f);
    await refused(f, 'SCHEMA_CHANGED', 2);
  }
});

test('remote bounds and enums apply before dispatch and on the full business result', async () => {
  const f = fixture();
  f.args.limit = 11;
  await refused(f, 'INVALID_ARGUMENT', 2);
  f.args.limit = 1;
  f.remote.inputSchema.properties.region.enum = ['north'];
  f.mcp.toolDigest = toolDigest(f.remote);
  await refused(f, 'INVALID_ARGUMENT', 4);
  for (const change of [
    reply => { delete reply.structuredContent; },
    reply => { reply.isError = true; },
    reply => { reply.resultType = 'input_required'; },
    reply => { reply.structuredContent.orders[0].status = false; },
    reply => { reply.structuredContent.orders[0].id = 1.5; },
    reply => { reply.structuredContent.orders[0].other = 'extra'; },
    reply => { reply.structuredContent.orders = Array(11).fill({ id: 1, status: 'ok' }); },
    reply => { reply.structuredContent.redirect = 'other'; },
  ]) {
    const sample = fixture();
    change(sample.business);
    await refused(sample, 'RESULT_MISMATCH', 3);
  }
});

test('a parameterless catalog without header annotations needs no outbound parameter authority', async () => {
  const f = fixture();
  f.tool.inputs = {};
  f.args = {};
  f.remote.inputSchema = { type: 'object' };
  f.mcp.mirrors = [];
  f.mcp.toolDigest = toolDigest(f.remote);
  await execute(f);
  assert.deepEqual(f.sent[2].request.params.arguments, {});
  assert.deepEqual(Object.keys(f.sent[2].headers).sort(), ['MCP-Protocol-Version', 'Mcp-Method', 'Mcp-Name']);
});

test('a mirror exceeding a per-header or combined byte limit stops before any HTTP request', async () => {
  const f = fixture();
  f.args.region = '🌙'.repeat(512);
  for (const key of ['first', 'second', 'third']) {
    f.tool.inputs[key] = { type: 'string', required: true };
    f.mcp.mirrors.push({ type: 'string', path: [key], suffix: key });
    f.args[key] = '华'.repeat(1000);
  }
  await refused(f, 'LIMIT_EXCEEDED', 0);
  for (const key of ['first', 'second', 'third']) f.args[key] = 'ok';
  f.args.region = '华'.repeat(1024);
  await refused(f, 'LIMIT_EXCEEDED', 0);
});

test('RPC errors, invalid envelopes and transport errors are terminal and contain no peer diagnostics', async () => {
  for (const [code, status] of [[-32020, 'SCHEMA_CHANGED'], [-32021, 'UNSUPPORTED'], [-32022, 'UNSUPPORTED']]) {
    const f = fixture();
    f.responses[2] = { id: 3, jsonrpc: '2.0', error: { code, message: 'private' } };
    await refused(f, status, 3);
  }
  for (const patch of [{ id: '3' }, { method: 'initialize' }, { jsonrpc: '1.0' }, { error: {} }]) {
    const f = fixture();
    Object.assign(f.responses[2], patch);
    await refused(f, 'RESULT_MISMATCH', 3);
  }
  for (const [code, expected] of [['AUTH_REQUIRED', 'AUTH_REQUIRED'], ['private', 'OUTCOME_UNKNOWN']]) {
    const f = fixture();
    f.read = () => execute({ ...f, post: async request => {
      const reply = await f.post(request);
      if (reply.id === 3) throw Object.assign(Error('private message'), { code });
      return reply;
    } });
    await refused(f, expected, 3);
  }
});

test('mirrors use the exact scalar argument snapshot, preserve false and zero and omit absent fields', async () => {
  const f = fixture();
  f.tool.inputs.active = { type: 'boolean', required: false };
  f.mcp.mirrors.push({ path: ['active'], type: 'boolean', suffix: 'Active' });
  f.remote.inputSchema.properties.active = { type: 'boolean', 'x-mcp-header': 'Active' };
  f.remote.inputSchema.properties.limit.minimum = 0;
  f.mcp.toolDigest = toolDigest(f.remote);
  delete f.args.region;
  Object.assign(f.args, { active: false, limit: 0 });
  const pending = f.read();
  f.args.limit = 5;
  await pending;
  const { request, headers } = f.sent[2];
  assert.deepEqual(request.params.arguments, { active: false, limit: 0 });
  assert.equal(headers['Mcp-Param-Active'], 'false');
  assert.equal(headers['Mcp-Param-Limit'], '0');
  assert.ok(!Object.hasOwn(headers, 'Mcp-Param-Region'));
  for (const region of ['', ' padded ', '=?base64?abc?=', '🌙']) {
    f.args.region = region;
    await f.read();
    assert.equal(f.sent.at(-1).headers['Mcp-Param-Region'],
      region ? '=?base64?' + Buffer.from(region).toString('base64') + '?=' : '');
  }
});
