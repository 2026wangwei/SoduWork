'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, serve, call, example, methods, personalKey } = require('./fixtures/connector-mcp-local.cjs');
const target = { slot: call.slot, tool: call.tool };
const visible = { status: 'STABLE' };
const denied = reply => assert.equal(reply?.ok, false);
function ok(reply) {
  assert.ok(reply?.ok, reply?.code);
  return reply.value;
}

test('MCP HTTP uses separate consent, schema and projections for four callers on a single binding', async t => {
  const service = await serve(t);
  const config = example();
  const status = config.scope();
  const station = { fields: ['station'], resources: [71], purpose: 'Find the assigned station' };
  config.scope = kind => kind === 'skill' ? station : status;
  const f = await setup(t, undefined, config);
  denied(f.open('plugin'));
  denied(f.open('skill'));
  denied(await f.page());
  const chat = f.chat().reader;
  assert.equal(ok(await chat.search('观测记录'))[0].tool, call.tool);
  assert.deepEqual(ok(await chat.describe(target)).outputSchema.required, ['status', 'station']);
  service.verify([]);
  const ordinary = ok(await chat.call(call));
  assert.deepEqual(ordinary.rows[0].data, { ...visible, station: 'North ridge' });
  assert.deepEqual(ok(await chat.result(ordinary.resultRef)), ordinary);
  assert.doesNotMatch(JSON.stringify(ordinary), /private-mcp-note/);
  service.verify();
  const sessions = [], dialogs = [];
  f.state.confirm = ({ detail }) => { dialogs.push(detail); return 1; };
  for (const kind of ['plugin', 'skill']) {
    denied(f.open(kind));
    ok(await f.change(kind));
    const { reader } = f.open(kind);
    const allowed = kind === 'plugin' ? visible : { station: 'North ridge' };
    assert.deepEqual(ok(await reader.describe(target)).outputSchema.required, Object.keys(allowed));
    assert.equal((await reader.result(ordinary.resultRef)).code, 'REF_EXPIRED');
    const page = ok(await reader.call(call));
    assert.deepEqual(page.rows[0].data, allowed);
    assert.deepEqual(ok(await reader.result(page.resultRef)), page);
    assert.doesNotMatch(JSON.stringify(page), kind === 'plugin' ? /private-mcp-note|North ridge/ : /private-mcp-note|STABLE/);
    sessions.push({ reader, ref: page.resultRef });
  }
  denied(await f.page());
  ok(await f.change('page'));
  assert.deepEqual(ok(await f.page()), { rows: [{ data: visible }] });
  assert.equal(dialogs.length, 3);
  for (const [index, kind] of ['plugin', 'skill', 'page'].entries()) {
    const detail = dialogs[index];
    assert.ok(detail.includes(f.principals[kind].digest));
    assert.ok(detail.includes(f.row.target));
    assert.ok(detail.includes(config.mcp.protocolVersion));
    assert.ok(detail.includes('limit → Mcp-Param-Limit'));
    assert.ok(detail.includes(call.tool + ' · ' + config.scope(kind).fields[0]));
    assert.ok(!detail.includes(personalKey));
  }
  const [plugin, skill] = sessions;
  ok(await f.change('plugin', false));
  denied(await plugin.reader.result(plugin.ref));
  denied(await plugin.reader.call(call));
  denied(f.open('plugin'));
  assert.deepEqual(ok(await skill.reader.result(skill.ref)).rows[0].data, { station: 'North ridge' });
  ok(await f.invoke('bindingRevoke', { installationId: f.installationId }));
  denied(await skill.reader.result(skill.ref));
  denied(await chat.result(ordinary.resultRef));
  denied(await f.page());
  service.verify(Array(4).fill(methods).flat());
});

test('MCP rechecks the advertised tool before the next read and retires cached rows after drift', async t => {
  const f = await setup(t);
  let drift = false;
  const peer = await serve(t, { respond({ request, reply }) {
    if (drift && request.method === 'tools/list') reply.result.tools[0].inputSchema.properties.limit.maximum = 99;
  } });
  ok(await f.change('skill'));
  const { reader } = f.open('skill');
  const page = ok(await reader.call(call));
  drift = true;
  assert.equal((await reader.call(call)).code, 'SCHEMA_CHANGED');
  denied(await reader.result(page.resultRef));
  peer.verify([...methods, 'server/discover', 'tools/list']);
});

test('changing the MCP approval invalidates active leases, cached results and pending approvals', async t => {
  const f = await setup(t);
  const peer = await serve(t);
  ok(await f.change('plugin'));
  const { reader } = f.open('plugin');
  const result = ok(await reader.call(call));
  f.state.confirm = () => {
    f.pin({ ...f.row, mcp: { ...f.row.mcp, toolDigest: 'c'.repeat(64) } });
    return 1;
  };
  denied(await f.change('skill'));
  denied(await reader.result(result.resultRef));
  denied(f.open('plugin'));
  denied(await reader.call(call));
  peer.verify();
});

test('the local MCP switch stops existing reads, including cached and recipient reads', async t => {
  const f = await setup(t);
  const peer = await serve(t);
  ok(await f.change('page'));
  ok(await f.change('plugin'));
  const chat = f.chat().reader;
  const plugin = f.open('plugin').reader;
  const first = ok(await chat.call(call));
  delete process.env.SODUWORK_CONNECTOR_LOCAL_MCP;
  denied(await chat.result(first.resultRef));
  denied(await plugin.call(call));
  denied(await f.page());
  denied(f.open('plugin'));
  peer.verify();
});

test('MCP refuses out-of-scope resources as a whole even when the chat grant is wider', async t => {
  const f = await setup(t);
  const peer = await serve(t, { respond({ request, reply }) {
    if (request.method === 'tools/call') reply.result.structuredContent.observations[0].id = 91;
  } });
  ok(await f.change('skill'));
  ok(await f.change('page'));
  ok(await f.chat().reader.call(call));
  denied(await f.open('skill').reader.call(call));
  denied(await f.page());
  peer.verify([...methods, ...methods, ...methods]);
});

for (const pause of methods) {
  test('revocation during MCP ' + pause + ' rejects the old document request without replay', { timeout: 10000 }, async t => {
    const f = await setup(t);
    const ready = Promise.withResolvers(), release = Promise.withResolvers();
    const peer = await serve(t, { respond({ request }) {
      if (request.method === pause) {
        ready.resolve();
        return release.promise;
      }
    } });
    ok(await f.change('page'));
    const pending = f.page();
    try {
      await ready.promise;
      ok(await f.change('page', false));
      ok(await f.change('page'));
    } finally { release.resolve(); }
    denied(await pending);
    const before = methods.slice(0, methods.indexOf(pause) + 1);
    peer.verify(before);
    assert.deepEqual(ok(await f.page()), { rows: [{ data: visible }] });
    peer.verify([...before, ...methods]);
  });
}
