'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { create } = require('../main/connector-platform/read-service.cjs');
const { limits } = require('../main/connector-platform/read-session.cjs');
const { preflight } = require('../main/connector-platform/declaration.cjs');
const { channel, proxy, attachReader } = require('../main/agent-runtime/process-reader.cjs');
const pi = require('../main/pi-session/connector-reader.cjs');

const first = { slot: 'store', tool: 'list_items', args: { category: 'office', limit: 2 } };
const next = 'private/A=B+98765';
const page = (id, name) => ({ items: [{ id, name, hidden: 'private-field' }] });
const initial = { raw: page('item-572', 'Desk'), next };
const follow = { raw: page('item-987', 'Chair') };
const line = { type: 'string', required: true };
const output = { fields: { id: line, name: line }, expose: ['name'] };

function setup(t, execute, { managed = false } = {}) {
  const { report, spec } = preflight(Buffer.from(JSON.stringify({
    apiVersion: 'soduwork.connector/v1alpha1', kind: 'Connector', id: 'fixture.paging', version: '1.0.0',
    driver: 'mcp.http/1', authNeeds: managed ? ['organizationHeader'] : ['userOAuth'],
    capabilities: { 'store.read': [first.tool, 'item_detail'] },
    tools: [
      { name: first.tool, access: 'read', purpose: 'Find catalog items.',
        inputs: { category: line, limit: { type: 'integer', required: false } },
        output: { ...output, items: 'items', key: 'id', links: [{ tool: 'item_detail', parameter: 'item' }] } },
      { name: 'item_detail', access: 'read', purpose: 'Look up an item.',
        inputs: { item: { ...line, fromRef: true } },
        output: { ...output, checks: [{ scope: 'root', field: 'id', op: 'equals', input: 'item' }] } },
    ],
  })));
  assert.equal(report.valid, true, JSON.stringify(report));
  const installation = new AbortController(), policy = new AbortController(), login = new AbortController();
  const audit = [], calls = [], checks = [];
  const directory = { acquire: () => ({ spec, signal: installation.signal }) };
  const service = create({ directory, audit: row => audit.push(row), authority: managed ? 'managed' : 'local' });
  t.after(() => service.close());
  const pins = { owner: 'a'.repeat(32), slot: first.slot, caller: 'chat', definition: report.definition,
    driver: spec.driver, installationId: 'install', instanceId: 'instance', revision: 'rev', policyRevision: 'policy' };
  const fields = { list_items: ['name'], item_detail: ['name'] };
  const decision = { ...pins, approved: true, expiresAt: Date.now() + 600000, reviewRevision: 'review', fields };
  const binding = { ...pins, signal: policy.signal, current: () => true, pagedTool: first.tool,
    review: { ...decision, reviewer: 'fixture', readOnly: true }, consent: { ...decision, grantRevision: 'grant' },
    verify({ phase }) { checks.push(phase); return true; },
    execute(request, valid) {
      calls.push(request);
      if (execute) return execute(request, valid, calls.length);
      return request.cursor ? follow : initial;
    },
  };
  const open = (turnId = 'first') => service.open({ owner: pins.owner, caller: 'chat', sessionId: 'session',
    turnId, text: '查 #store 商品', current: () => true, signal: login.signal });
  return { binding, service, open, calls, checks, audit };
}

test('Pi wrapper and in-process worker channel page by alias and follow a second-page row by its real key', async t => {
  const f = setup(t, request => {
    if (request.tool === first.tool) return request.cursor ? follow : initial;
    return { id: request.args.item, name: 'Blue chair' };
  });
  f.service.bind(f.binding);
  const state = { execution: { turnQueue: { activeQueueId: 'first' } }, accessPolicy: { mode: 'standard', revision: 2 } };
  const handles = new Map([['session', { state: { data: { state } }, handle: { inFlight: () => true } }]]);
  const wire = channel(handles, () => true);
  t.after(() => wire.close());
  const signal = new AbortController().signal;
  const token = wire.encode(attachReader(f.open(), 'session')).data;
  const worker = proxy({ call: (_, args) => wire.invoke(...structuredClone(args), signal) }, token);
  const ctx = { opts: { resolveAgentReader() {} }, accessPolicy: state.accessPolicy, inFlight: true, handle: {},
    activePluginIds: [], turnQueue: { active: () => state.execution.turnQueue },
    resources: { resourceLoader: { getExtensions: () => ({ extensions: [] }) } },
    liveAccess: { changing: () => false }, accessChanges: { pending: () => false } };
  const defs = pi.definitions(ctx, ctx.accessPolicy, ctx.resources);
  const tools = defs.map(def => ({ ...def }));
  ctx.piSession = {
    agent: { state: { tools } }, getToolDefinition: name => defs.find(def => def.name === name),
    getActiveToolNames: () => tools.map(tool => tool.name), setActiveToolsByName() {},
  };
  t.after(pi.prepare(ctx, worker.reader, true, () => false));
  const call = tools.find(tool => tool.name === 'soduwork_connector_call');
  assert.equal(call.parameters.properties.cursor.type, 'string');
  async function invoke(id, args) {
    const toolCall = { id, name: call.name, arguments: args };
    assert.equal(pi.admit(ctx.piSession, { toolCall, args, context: { tools } }), true);
    const reply = await call.execute(id, args, signal);
    assert.equal(reply.details.ok, true, reply.details.code);
    assert.doesNotMatch(JSON.stringify(reply), /private|item-572|item-987/);
    return JSON.parse(reply.content[0].text).value;
  }
  const one = await invoke('one', first);
  assert.match(one.next, /^cursor_/);
  assert.deepEqual((await worker.reader.result(one.resultRef)).value, one);
  const two = await invoke('two', { ...first, args: { limit: 2, category: 'office' }, cursor: one.next });
  assert.equal(Object.hasOwn(two, 'next'), false);
  assert.deepEqual(two.rows[0].data, { name: 'Chair' });
  const detail = await invoke('detail', { slot: first.slot, tool: 'item_detail', args: {}, ref: two.rows[0].ref });
  assert.deepEqual(detail.rows, [{ data: { name: 'Blue chair' } }]);
  assert.equal(f.calls.length, 3);
  assert.equal(Object.hasOwn(f.calls[0], 'cursor'), false);
  assert.equal(f.calls[1].cursor, next);
  assert.deepEqual(f.calls[1].args, first.args);
  assert.equal(Object.hasOwn(f.calls[2], 'cursor'), false);
  assert.deepEqual(f.calls[2].args, { item: 'item-987' });
  assert.deepEqual(f.checks, ['dispatch', 'publish', 'result', 'dispatch', 'publish', 'dispatch', 'publish']);
  assert.doesNotMatch(JSON.stringify(f.audit), /private|item-|cursor_|office|Chair/);
});

test('only a local approved root list can opt in and other drivers keep their original contract', async t => {
  const f = setup(t, () => initial.raw);
  for (const pagedTool of ['missing', 'item_detail', null, false])
    assert.throws(() => f.service.bind({ ...f.binding, pagedTool }), /UNSUPPORTED/);
  const hub = setup(t, undefined, { managed: true });
  assert.throws(() => hub.service.bind(hub.binding), /UNSUPPORTED/);
  f.service.bind({ ...f.binding, pagedTool: undefined });
  const { reader } = f.open();
  assert.equal((await reader.call(first)).ok, true);
  assert.equal((await reader.call({ ...first, cursor: 'cursor_fake' })).code, 'REF_CONFLICT');
  assert.equal(f.calls.length, 1);
});

test('explicit-slot registration never matches by untagged terms', t => {
  const f = setup(t);
  f.service.bind({ ...f.binding, explicitSlot: true });
  assert.equal(f.service.matches(f.binding.owner, '查 store list_items'), false);
  assert.equal(f.service.matches(f.binding.owner, '查 #store list_items'), true);
  f.service.bind({ ...f.binding, instanceId: 'second', slot: 'retail',
    review: { ...f.binding.review, instanceId: 'second', slot: 'retail' },
    consent: { ...f.binding.consent, instanceId: 'second', slot: 'retail' } });
  assert.ok(f.service.open({ owner: f.binding.owner, text: '查 #retail store list_items', caller: 'chat',
    sessionId: 's', turnId: 't', signal: new AbortController().signal, current: () => true }).reader);
  assert.deepEqual(f.calls, []);
});

test('cursors require the exact query, scope and turn and can only be claimed once even in parallel', async t => {
  const f = setup(t);
  f.service.bind(f.binding);
  const { reader } = f.open();
  const { value } = await reader.call(first);
  const request = { ...first, cursor: value.next };
  for (const change of [{ args: { category: 'garden', limit: 2 } }, { args: { category: 'office' } },
    { args: { ...first.args, limit: 3 } }, { slot: 'other' }, { tool: 'item_detail' }, { ref: value.rows[0].ref },
    ...[null, undefined, next, value.resultRef, value.rows[0].ref, 'cursor_fake'].map(cursor => ({ cursor }))]) {
    assert.equal((await reader.call({ ...request, ...change })).ok, false);
  }
  assert.equal((await reader.result(value.next)).code, 'REF_CONFLICT');
  assert.equal((await f.open('second').reader.call(request)).code, 'REF_EXPIRED');
  assert.equal(f.calls.length, 1);
  const concurrent = await Promise.all([reader.call(request), reader.call(request)]);
  assert.equal(concurrent[0].ok, true);
  assert.equal(concurrent[1].code, 'REF_EXPIRED');
  assert.equal((await reader.call(request)).code, 'REF_EXPIRED');
  assert.equal(f.calls.length, 2);
});

test('revocation during refresh stops a continuation before dispatch and retires its page', async t => {
  const ready = Promise.withResolvers(), resume = Promise.withResolvers(), done = Promise.withResolvers();
  let sent = 0;
  const f = setup(t, async (request, valid) => {
    if (!request.cursor) return initial;
    ready.resolve();
    await resume.promise;
    try { valid(); sent++; return follow; } finally { done.resolve(); }
  });
  const revoke = f.service.bind(f.binding);
  const { reader } = f.open();
  const { value } = await reader.call(first);
  const pending = reader.call({ ...first, cursor: value.next });
  await ready.promise;
  revoke();
  resume.resolve();
  await done.promise;
  assert.equal(sent, 0);
  assert.equal((await pending).code, 'SCOPE_DENIED');
  assert.equal((await reader.result(value.resultRef)).code, 'SCOPE_DENIED');
});

test('malformed and oversized envelopes cannot publish paging metadata or partial rows', async t => {
  let touched = false;
  for (const invalid of [null, { next }, { ...initial, extra: true }, { ...initial, get next() { touched = true; } },
    ...[null, 22, [], '', 'a b', 'a\nb', '1'.repeat(4097)].map(value => ({ ...initial, next: value }))]) {
    const f = setup(t, () => invalid);
    f.service.bind(f.binding);
    const reply = await f.open().reader.call(first);
    assert.deepEqual(reply, { ok: false, code: 'RESULT_MISMATCH', action: 'stop' });
  }
  assert.equal(touched, false);
  const raw = { items: [], ignored: '' };
  raw.ignored = 'x'.repeat(limits.responseBytes - JSON.stringify(raw).length);
  const f = setup(t, () => ({ raw, next }));
  f.service.bind(f.binding);
  assert.equal((await f.open().reader.call(first)).code, 'LIMIT_EXCEEDED');
});

test('spent tokens reflected on a later page, a related tool or a cache hit are withheld', async t => {
  const second = 'later-private-token';
  const f = setup(t, (request, valid, count) => {
    if (count === 1) return { raw: page('item-1', second), next };
    if (count === 2) return { ...follow, next: second };
    if (count === 3) return { raw: page('item-3', 'echo ' + next) };
    return { id: request.args.item, name: encodeURIComponent(next) };
  });
  f.service.bind(f.binding);
  const { reader } = f.open();
  const one = (await reader.call(first)).value;
  const two = (await reader.call({ ...first, cursor: one.next })).value;
  for (const pending of [reader.result(one.resultRef), reader.call({ ...first, cursor: two.next }),
    reader.call({ slot: first.slot, tool: 'item_detail', args: {}, ref: two.rows[0].ref })]) {
    assert.deepEqual(await pending, { ok: false, code: 'RESULT_MISMATCH', action: 'stop' });
  }
});

test('paging draws from the same turn call budget', async t => {
  const f = setup(t, (_, __, n) => ({ ...initial, next: 'private-' + n }));
  f.service.bind(f.binding);
  const { reader } = f.open();
  let request = first;
  for (let n = 0; n < limits.calls; n++) {
    const result = await reader.call(request);
    assert.equal(result.ok, true);
    request = { ...first, cursor: result.value.next };
  }
  assert.equal((await reader.call(request)).code, 'LIMIT_EXCEEDED');
  assert.equal(f.calls.length, limits.calls);
});

test('driver failure or repeated token consumes the alias without exposing or retrying the request', async t => {
  for (const repeated of [true, false]) {
    const f = setup(t, request => {
      if (request.cursor && !repeated) throw Error('private upstream error ' + request.cursor);
      return initial;
    });
    f.service.bind(f.binding);
    const { reader } = f.open();
    const request = { ...first, cursor: (await reader.call(first)).value.next };
    const code = repeated ? 'RESULT_MISMATCH' : 'OUTCOME_UNKNOWN';
    assert.deepEqual(await reader.call(request), { ok: false, code, action: 'stop' });
    assert.equal((await reader.call(request)).code, 'REF_EXPIRED');
    assert.doesNotMatch(JSON.stringify(f.audit), /private/);
    assert.equal(f.calls.length, 2);
  }
});
