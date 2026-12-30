// Synthetic stdio peer. Record method order and wire metadata only.
const { appendFileSync } = require('node:fs');
const { createInterface } = require('node:readline');
const { exchanges } = require('../../../docs/superpowers/plans/connector-platform/mcp-http.examples.json');
const [, , mode, trace] = process.argv;
const discover = exchanges[0].response.result;
const page = exchanges[1].response.result;
const output = exchanges[2].response.result;
let legacy = false, firstId;
const emit = value => process.stdout.write(JSON.stringify(value) + '\n');

createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line);
  const { method, id, params } = message;
  const envOK = !process.env.SODUWORK_MCP_PLAN_STDIN && !process.env.SODUWORK_MCP_SERVERS_JSON &&
    !process.env.SODUWORK_CONNECTOR_MCP && !process.env.UNRELATED_HOST_ENV;
  appendFileSync(trace, JSON.stringify({ message, envOK }) + '\n');
  const ok = result => emit({ jsonrpc: '2.0', id, result });
  const error = code => emit({ jsonrpc: '2.0', id, error: {
    code, message: 'fixture-private-diagnostic', data: { supported: ['2025-06-18'] },
  } });
  if (method === 'server/discover') {
    firstId = id;
    if (mode === 'silent' || mode === 'late') return;
    if (mode === 'exit') return process.exit(1);
    if (mode === 'truncated') return process.stdout.write('{');
    if (mode === 'partial-utf8') return process.stdout.write(Buffer.from([0xe4]));
    if (mode === 'malformed') return process.stdout.write('fixture-private-diagnostic\n');
    if (mode === 'bad-utf8') return process.stdout.write(Buffer.from([0xff, 0x0a]));
    if (mode === 'bad-id') return emit({ jsonrpc: '2.0', id: String(id), result: discover });
    if (mode === 'bad-error') return emit({ jsonrpc: '2.0', id, error: { code: -32601 } });
    if (mode === 'reverse') return emit({ jsonrpc: '2.0', id, method: 'ping' });
    if (mode === 'no-version') return ok({ ...discover, supportedVersions: ['2025-06-18'] });
    if (mode === 'no-tools') return ok({ ...discover, capabilities: {} });
    if (mode === 'bad-scope') return ok({ ...discover, cacheScope: 'other' });
    if (mode.startsWith('error=')) return error(Number(mode.slice(6)));
    if (mode.startsWith('legacy')) return error(-32801);
    return ok(discover);
  }
  if (id === undefined) return;
  if (method === 'initialize') {
    if (mode === 'late') emit({ jsonrpc: '2.0', id: firstId, result: discover });
    legacy = true;
    return ok({ protocolVersion: mode === 'legacy-invalid' ? '1990-01-01' : '2024-11-05',
      capabilities: { tools: {} } });
  }
  if (method === 'tools/list') {
    const base = legacy ? {} : { ...page };
    if (mode === 'bad-ttl') return ok({ ...base, ttlMs: -1 });
    if (mode === 'schema-change') page.tools[0].outputSchema.required = [];
    if (mode === 'cycle' || !params.cursor) {
      return ok({ ...base, tools: [{ name: 'unapproved' + id }], nextCursor: ' cursor ' });
    }
    return ok({ ...base, tools: page.tools });
  }
  if (method !== 'tools/call') return error(-32601);
  if (mode === 'disconnect') return process.exit(3);
  if (mode === 'hung') return;
  if (mode === 'call-error') return error(-32022);
  if (mode === 'duplicate') return process.stdout.write(
    '{"jsonrpc":"2.0","id":' + id + ',"result":{"resultType":"input_required","result\\u0054ype":"complete"}}\n');
  if (mode === 'input') return ok({ ...output, resultType: 'input_required' });
  if (mode === 'tool-error') return ok({ ...output, isError: true });
  if (mode === 'extra-field') output.structuredContent.orders[0].private = 'fixture-private-diagnostic';
  if (mode === 'reflect') output.structuredContent.orders[0].status = process.env.FIXTURE_VALUE;
  if (legacy || mode === 'missing-type') delete output.resultType;
  output.content[0].text = 'fixture-private-diagnostic';
  ok(output);
});
