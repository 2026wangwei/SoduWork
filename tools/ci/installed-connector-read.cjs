'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Run inside the installed Electron main process, using only modules shipped
// with that app. The offline reader below has its own directory and executor.
// Never register a fixture with the running desktop, its IPC or its vault.
async function connectorProbe(input, runtime = process) {
  const { app } = runtime.mainModule.require('electron');
  const check = runtime.mainModule.require('node:assert/strict');
  const paths = runtime.mainModule.require('node:path');
  const { createRequire } = runtime.mainModule.require('node:module');
  check.equal(app.isPackaged, true);
  const root = app.getAppPath();
  const load = createRequire(paths.join(root, 'main/connector-platform/driver-catalog.cjs'));
  for (const name of ['ajv/dist/2020', '@cordisjs/core']) {
    const relative = paths.relative(runtime.resourcesPath, load.resolve(name));
    check.ok(relative && !relative.startsWith('..') && !paths.isAbsolute(relative), 'External dependency');
  }
  const { desktop } = load('../desktop-host.cjs');
  const { context, plugins } = desktop;
  check.ok(plugins, 'Desktop not mounted');
  const registry = context.get('soduWorkAgentRuntime');
  check.ok(registry, 'No desktop runtime');
  check.equal(registry, load('../agent-runtime/pi-session-bridge.js').registry, 'Wrong desktop root');
  const plugin = plugins.list().find(row => row.id === 'connector-reads');
  check.equal(plugin?.enabled, true, 'Read plugin not enabled');
  check.equal(plugin.status, 'active', 'Read plugin not active');
  for (const name of ['soduWorkConnectorDefinitions', 'soduWorkConnectorBindings', 'soduWorkConnectorReads'])
    check.ok(context.get(name), name);
  const { resources } = load('../mcp-studio-plugin.js').body(app);
  const studio = file => resources.find(row => row.path === 'references/mcp-studio/' + file);
  for (const name of ['rest-read.schema.json', 'mcp-read.schema.json', 'scripts/connector-platform/author-connector.cjs'])
    check.ok(studio(name)?.content, name);

  const { preflight } = load('./declaration.cjs');
  const bytes = value => Buffer.from(JSON.stringify(value));
  function inspect(spec) {
    const { report } = preflight(bytes(spec));
    check.equal(report.valid, true, report.code);
    check.equal(report.enabled, false);
    check.equal(report.code, 'AUTH_POLICY_REQUIRED');
    return report.definition;
  }
  const erp = inspect(input.erp);
  const gmail = inspect(load('./builtins/gmail.connector.json'));
  const ppm = inspect(input.ppm);
  const extended = inspect(input.extended);
  const { compare } = load('./declaration-changes.cjs');
  check.ok(compare(input.ppm, input.extended).changes.some(change => change.code === 'TOOL_ADDED'));
  const invalid = structuredClone(input.erp);
  invalid.tools[0].http.method = 'POST';
  check.equal(preflight(bytes(invalid)).report.valid, false);
  const { compile } = load('./author-connector.cjs');
  for (const example of input.authors) {
    const draft = compile(bytes(example.source), bytes(example.plan));
    check.equal(draft.report.ok, true, draft.report.code);
    check.equal(inspect(draft.spec), example.definition);
  }

  const lease = new AbortController();
  const directory = { acquire: () => ({ spec: input.erp, signal: lease.signal }) };
  const service = load('./read-service.cjs').create({ directory });
  const pins = { owner: 'a'.repeat(32), installationId: 'installation', definition: erp,
    instanceId: 'isolated', revision: '1', policyRevision: 'policy', driver: input.erp.driver,
    slot: 'orders', caller: 'chat' };
  const record = { ...pins, fields: { list_orders: ['status'] }, reviewRevision: 'review',
    approved: true, expiresAt: Date.now() + 60000 };
  let calls = 0;
  try {
    const revoke = service.bind({ ...pins, current: () => true, signal: lease.signal,
      review: { ...record, readOnly: true, reviewer: 'acceptance' },
      consent: { ...record, grantRevision: 'consent' },
      async execute() { calls++; return { orders: [{ id: 71, status: 'PAID' }] }; } });
    const turn = { owner: pins.owner, caller: pins.caller, sessionId: 'test', turnId: 'one',
      current: () => true, signal: lease.signal };
    check.equal(service.open({ ...turn, text: 'Hello' }), null);
    const { reader } = service.open({ ...turn, text: '查询 #orders 订单' });
    const request = { slot: pins.slot, tool: 'list_orders', args: { limit: 1 } };
    const tools = await reader.search(pins.slot);
    check.deepEqual(tools.value.map(row => row.tool), [request.tool]);
    check.equal((await reader.describe({ slot: pins.slot, tool: request.tool })).ok, true);
    check.equal(calls, 0);
    const page = await reader.call(request);
    check.equal(page.ok, true, page.code);
    check.deepEqual(page.value.rows[0].data, { status: 'PAID' });
    check.deepEqual(await reader.result(page.value.resultRef), page);
    revoke();
    check.equal((await reader.result(page.value.resultRef)).code, 'SCOPE_DENIED');
    check.equal((await reader.call(request)).code, 'SCOPE_DENIED');
    check.equal(calls, 1);
    return { erp, gmail, ppm, extended, plugin: plugin.status, studioResources: resources.length, generated: input.authors.length,
      isolatedCalls: calls, revoked: true };
  } finally {
    service.close();
    lease.abort();
  }
}

// Share one explicit input list with the optional Linux container mounts.
const sampleFiles = [
  'erp.connector', 'ppm.connector', 'ppm.extended.connector',
  'observatory.openapi.example', 'observatory.author.example',
  'observations.tool.example', 'observations.author.example', 'observations.policy.example',
].map(name => 'docs/superpowers/plans/connector-platform/' + name + '.json');

function samples() {
  const [erp, ppm, extended, openapi, restPlan, tool, mcpPlan, policy] = sampleFiles.map(file =>
    JSON.parse(fs.readFileSync(path.resolve(__dirname, '../..', file), 'utf8')));
  return { erp, ppm, extended, authors: [
    // The kit generates v1.1.0. The handwritten v1.0.0 fixture uses other argument aliases.
    { source: openapi, plan: restPlan, definition: 'b8e904f5df18bbb5a89f6499994bf23c4fc0350050f16979cac287b927dedee6' },
    { source: tool, plan: mcpPlan, definition: policy.bindings[0].definition },
  ] };
}

function connectorExpression() {
  return '(' + connectorProbe.toString() + ')(JSON.parse(' + JSON.stringify(JSON.stringify(samples())) + '))';
}

module.exports = { connectorExpression, connectorProbe, samples, sampleFiles };
