'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { create } = require('../main/connector-platform/read-service.cjs');
const { preflight } = require('../main/connector-platform/declaration.cjs');
const { limits } = require('../main/connector-platform/read-session.cjs');
const examples = path.resolve(__dirname, '../../docs/superpowers/plans/connector-platform');
const flow = require(path.join(examples, 'agent-read.examples.json'));
const text = flow.steps[0].input;
const product = flow.steps[2].input;
const issues = flow.steps[5].input;
const fixture = name => preflight(fs.readFileSync(path.join(examples, name + '.connector.json')));
const operations = [...flow.steps, flow.extension.step].filter(item => item.op === 'call');

function setup(t, name = 'ppm', overrides = {}) {
  const { spec, report } = fixture(name);
  const installation = new AbortController(), policy = new AbortController(), identity = new AbortController();
  const audit = [], requests = [], checks = [];
  const state = { now: 1000, available: true, authorized: true, signedIn: true };
  const directory = { acquire: () => ({ spec, signal: installation.signal }) };
  const service = create({ authority: 'managed', directory, now: () => state.now, audit: e => audit.push(e),
    enabled: () => state.available, ...overrides });
  t.after(() => service.close());
  const pins = { owner: 'a'.repeat(32), slot: 'matrix', definition: report.definition, driver: spec.driver,
    installationId: 'installed', instanceId: 'approved-1', revision: 'v1', policyRevision: 'p1', caller: 'chat' };
  const fields = Object.fromEntries(spec.tools.map(tool => [tool.name, tool.output.expose]));
  const approved = { ...pins, fields, reviewRevision: 'r1', approved: true, expiresAt: 1000000 };
  const binding = { ...pins, signal: policy.signal, current: () => state.authorized,
    review: { ...approved, readOnly: true, reviewer: 'fixture' },
    consent: { ...approved, fields: structuredClone(fields), grantRevision: 'g1' },
    async verify({ phase }) { checks.push(phase); return state.authorized; },
    async execute(request) {
      requests.push(request);
      return structuredClone(operations.find(op => op.input.tool === request.tool).fixtureResponse);
    },
  };
  const start = { owner: pins.owner, caller: 'chat', sessionId: 'first', turnId: 'turn-1', text,
    current: () => state.signedIn, signal: identity.signal };
  return { binding, service, state, requests, checks, identity, policy, installation, audit,
    open: overrides => service.open({ ...start, ...overrides }) };
}

test('the PPM contract runs on the production reader with a simulated managed authority', async t => {
  const f = setup(t, 'ppm.extended');
  f.service.bind(f.binding);
  const { reader } = f.open();
  const pages = new Map(), refs = new Map();
  for (const step of [...flow.steps, flow.extension.step]) {
    if (step.op === 'search') {
      const result = await reader.search(step.input);
      assert.equal(result.ok, true);
      for (const name of step.expectTools) assert.ok(result.value.some(row => row.tool === name));
      assert.deepEqual(f.requests, []);
      assert.deepEqual(f.checks, []);
      continue;
    }
    if (step.op === 'result') {
      const page = pages.get(step.input);
      const count = f.requests.length;
      assert.deepEqual(await reader.result(page.resultRef), { ok: true, value: page });
      assert.equal(f.requests.length, count);
      continue;
    }
    if (step.op === 'describe') {
      const { value } = await reader.describe(step.input);
      assert.equal(value.refInput || null, step.expectRefInput);
      if (value.refInput) assert.ok(!Object.hasOwn(value.inputSchema.properties, value.refInput));
      continue;
    }
    const request = structuredClone(step.input);
    if (request.ref) request.ref = refs.get(request.ref);
    const result = await reader.call(request);
    assert.equal(result.ok, true, result.code);
    const { tool, args } = f.requests.at(-1);
    assert.deepEqual({ name: tool, arguments: args }, step.expectUpstream);
    const page = result.value;
    assert.deepEqual(page.rows.map(row => row.data), step.expectValue.rows.map(row => row.data));
    assert.match(page.resultRef, /^page_/);
    pages.set(step.expectValue.resultRef, page);
    for (const [i, row] of step.expectValue.rows.entries()) {
      if (!row.ref) continue;
      const ref = page.rows[i].ref;
      assert.match(ref, /^row_/);
      refs.set(row.ref, ref);
    }
  }
  assert.equal(f.requests.length, 4);
  assert.equal(new Set(f.requests.map(row => row.operationId)).size, 4);
  assert.deepEqual(f.checks, ['dispatch', 'publish', 'result', 'dispatch', 'publish',
    'dispatch', 'publish', 'dispatch', 'publish']);
  assert.doesNotMatch(JSON.stringify(f.audit), /Atlas|River|productId|OPEN|row_|page_|approved-1|installed/);
  assert.equal(f.audit.reduce((count, entry) => count + entry.sent, 0), 4);
});

test('installation, a self-declared read and a mismatched grant convey no authority', t => {
  const f = setup(t);
  const { binding: b } = f;
  assert.equal(f.open(), null);
  for (const change of [{ review: undefined }, { consent: undefined }, { verify: undefined },
    { review: { ...b.review, readOnly: false } }, { review: { ...b.review, expiresAt: f.state.now } },
    { review: { ...b.review, fields: {} } }, { consent: { ...b.consent, fields: {} } },
    { current: async () => true }, { consent: { ...b.consent, reviewRevision: 'stale' } },
    ...['owner', 'installationId', 'definition', 'instanceId', 'driver', 'slot', 'policyRevision', 'revision', 'caller']
      .map(key => ({ [key]: 'swapped' }))]) {
    assert.throws(() => f.service.bind({ ...b, ...change }));
    assert.equal(f.open(), null);
  }
  assert.throws(() => setup(t, 'ppm', { authority: 'local' }).service.bind(b), /UNSUPPORTED/);
  assert.equal(f.requests.length, 0);
});

test('search enforces one principal and the intersection of fields and reachable links', async t => {
  const f = setup(t, 'ppm.extended');
  const b = f.binding;
  b.consent.fields.bug_list = [];
  b.consent.fields.product_list = ['name', 'id', 'owners'];
  f.service.bind(b);
  assert.equal(f.open({ owner: 'b'.repeat(32) }), null);
  assert.equal(f.open({ caller: 'plugin' }).code, 'SCOPE_DENIED');
  for (const text of ['你好', '不要查询产品', 'unrelated', 'my_matrix_api']) assert.equal(f.open({ text }), null);
  const { reader } = f.open();
  const result = await reader.search('matrix');
  assert.deepEqual(result.value.map(item => item.tool), ['product_list', 'todo_list']);
  const desc = await reader.describe({ slot: 'matrix', tool: 'product_list' });
  assert.deepEqual(desc.value.links.map(item => item.tool), ['todo_list']);
  assert.deepEqual(Object.keys(desc.value.outputSchema.properties), ['name']);
  assert.equal((await reader.describe({ slot: 'matrix', tool: 'bug_detail' })).code, 'SCOPE_DENIED');
  const page = await reader.call(product);
  assert.deepEqual(page.value.rows[0].data, { name: 'Atlas' });
  assert.equal((await reader.call({ ...issues, ref: page.value.rows[0].ref })).code, 'SCOPE_DENIED');
  assert.equal(f.requests.length, 1);
});

test('multiple accounts require a distinct slot and cannot share references', async t => {
  const f = setup(t);
  const b = f.binding;
  const revoke = f.service.bind(b);
  const other = { slot: 'office', instanceId: 'second' };
  f.service.bind({ ...b, ...other, review: { ...b.review, ...other }, consent: { ...b.consent, ...other } });
  assert.equal(f.open().code, 'AMBIGUOUS_TARGET');
  assert.equal(f.open({ text: 'I work at the office' }), null);
  const first = f.open({ text: '查 matrix 产品' }).reader;
  const second = f.open({ text: '查 office 产品' }).reader;
  const page = (await first.call(product)).value;
  const conflict = await second.call({ ...issues, slot: other.slot, ref: page.rows[1].ref });
  assert.equal(conflict.code, 'REF_EXPIRED');
  assert.equal((await second.result(page.resultRef)).code, 'REF_EXPIRED');
  revoke();
  for (const text of ['查 #matrix 产品清单', '查 matrix 产品', '查 #missing 产品清单', '查 #matrix #office 产品']) {
    assert.equal(f.open({ text }).code, 'AMBIGUOUS_TARGET');
  }
  assert.equal(f.open({ text: '产品经理常见面试问题' }), null);
  assert.equal(f.requests.length, 1);
});

function another(f, slot = 'office', instanceId = 'second') {
  const b = f.binding, pins = { slot, instanceId };
  return f.service.bind({ ...b, ...pins, review: { ...b.review, ...pins }, consent: { ...b.consent, ...pins } });
}

test('only multiple distinguishable live matches can enter account selection', t => {
  const f = setup(t);
  const choose = t.mock.fn();
  f.service.bind(f.binding);
  f.open({ choose }).cleanup();
  another(f);
  f.open({ text: '查 #office 产品', choose }).cleanup();
  const ambiguous = reason => ({ code: 'AMBIGUOUS_TARGET', reason });
  assert.deepEqual(f.open(), ambiguous('MULTIPLE_MATCHES'));
  assert.deepEqual(f.open({ text: '查 #missing 产品', choose }), ambiguous('MISSING_TARGET'));
  another(f, 'office', 'duplicate');
  assert.deepEqual(f.open({ choose }), ambiguous('DUPLICATE_SLOT'));
  assert.equal(choose.mock.callCount(), 0);
});

test('a pending choice cannot grant a stale or newly substituted account', async t => {
  for (const change of ['expiry', 'logout', 'replace', 'new', 'revoke', 'close', 'forged']) {
    const f = setup(t);
    f.service.bind(f.binding);
    const revoke = another(f);
    const answer = Promise.withResolvers();
    let pending;
    const grant = f.open({ choose(slots, signal) {
      assert.deepEqual(slots, ['matrix', 'office']);
      pending = signal;
      return answer.promise;
    } });
    assert.equal(pending.aborted, false);
    if (change === 'expiry') f.state.now = f.binding.review.expiresAt;
    if (change === 'logout') f.identity.abort();
    if (change === 'replace') another(f);
    if (change === 'new') another(f, 'other', 'third');
    if (change === 'revoke') revoke();
    if (change === 'close') f.service.close();
    if (['logout', 'replace', 'revoke', 'close'].includes(change)) assert.equal(pending.aborted, true);
    answer.resolve(change === 'forged' ? 'other' : 'office');
    assert.deepEqual(await grant, { code: 'SCOPE_DENIED' }, change);
    assert.equal(f.requests.length, 0);
  }
});

test('malformed requests, forged identities, cursors and wrong reference kinds never dispatch', async t => {
  const f = setup(t);
  f.service.bind(f.binding);
  const { reader } = f.open();
  const page = (await reader.call(product)).value;
  const ref = page.rows[0].ref;
  page.rows[0].data.name = 'changed';
  assert.equal((await reader.result(page.resultRef)).value.rows[0].data.name, 'Atlas');
  for (const request of [null, { ...product, ref }, { ...product, cursor: page.resultRef },
    { ...product, owner: f.binding.owner }, { ...product, slot: 'forged' }, { ...product, tool: 'delete' },
    { ...product, args: { headers: {} } }, { ...issues, ref: page.resultRef },
    { ...issues, ref, args: { productId: 9 } }, { ...issues, ref, args: { status: ['ANY'] } },
    { ...issues, ref, tool: 'bug_detail' }, { ...issues, ref: 'row_unknown' },
    { ...product, get tool() { throw Error('Getter called'); } }]) {
    assert.equal((await reader.call(request)).ok, false);
  }
  assert.equal((await reader.result(ref)).code, 'REF_CONFLICT');
  assert.equal(f.requests.length, 1);
});

for (const action of ['logout', 'uninstall', 'revoke', 'dispose', 'turn', 'switch', 'expire', 'offline']) {
  test(action + ' invalidates pages and drops in-flight replies', async t => {
    const f = setup(t);
    const started = Promise.withResolvers(), late = Promise.withResolvers();
    const execute = f.binding.execute;
    f.binding.execute = async request => {
      if (request.tool === 'product_list') return execute(request);
      started.resolve(request);
      return late.promise;
    };
    const revoke = f.service.bind(f.binding);
    const { reader, cleanup } = f.open();
    const page = (await reader.call(product)).value;
    const pending = reader.call({ ...issues, ref: page.rows[1].ref });
    const request = await started.promise;
    const stop = {
      logout: () => f.identity.abort(), uninstall: () => f.installation.abort(), revoke,
      dispose: () => f.service.close(), turn: cleanup, switch: () => { f.state.signedIn = false; },
      expire: () => { f.state.now += limits.turnMs; }, offline: () => { f.state.authorized = false; },
    };
    stop[action]();
    if (['logout', 'uninstall', 'revoke', 'dispose', 'turn'].includes(action)) {
      assert.equal(request.signal.aborted, true);
      assert.equal((await pending).code, 'SCOPE_DENIED');
    }
    late.resolve(operations[1].fixtureResponse);
    assert.deepEqual(await pending, { ok: false, code: 'SCOPE_DENIED', action: 'stop' });
    assert.equal((await reader.result(page.resultRef)).code, 'SCOPE_DENIED');
    assert.equal((await reader.call(product)).code, 'SCOPE_DENIED');
  });
}

test('rechecking a cached managed page fails closed on loss of authority', async t => {
  const f = setup(t);
  f.binding.verify = ({ phase }) => phase !== 'result';
  f.service.bind(f.binding);
  const { reader } = f.open();
  const page = (await reader.call(product)).value;
  assert.equal((await reader.result(page.resultRef)).code, 'SCOPE_DENIED');
  assert.equal((await reader.search('产品')).code, 'SCOPE_DENIED');
  assert.equal(f.requests.length, 1);
});

test('late rejection, partial projection and unknown errors never publish a preview or retry', async t => {
  for (const state of ['rejected', 'bad-row', 'raw-error']) {
    const f = setup(t);
    f.binding.verify = ({ phase }) => state !== 'rejected' || phase !== 'publish';
    f.binding.execute = () => {
      if (state === 'raw-error') throw Error('Private upstream diagnostic');
      const raw = structuredClone(operations[0].fixtureResponse);
      if (state === 'bad-row') raw.products[1].id = raw.products[0].id;
      return raw;
    };
    f.service.bind(f.binding);
    const result = await f.open().reader.call(product);
    assert.equal(result.ok, false);
    assert.deepEqual(Object.keys(result).sort(), ['action', 'code', 'ok']);
    assert.equal(f.audit.filter(event => event.sent).length, 1);
  }
});

test('concurrent operations reserve the call budget exactly once before dispatch', async t => {
  const f = setup(t);
  f.service.bind(f.binding);
  const { reader } = f.open();
  const replies = await Promise.all(Array.from({ length: 12 }, () => reader.call(product)));
  assert.equal(f.requests.length, limits.calls);
  assert.equal(replies.filter(reply => reply.ok).length, limits.calls);
  assert.ok(replies.filter(reply => !reply.ok).every(reply => reply.code === 'LIMIT_EXCEEDED'));
  const next = f.open({ turnId: 'turn-2' });
  assert.equal((await next.reader.result(replies[0].value.resultRef)).code, 'REF_EXPIRED');
});

test('replacing the same instance cannot revive a grant or a cached reference', async t => {
  const f = setup(t);
  f.service.bind(f.binding);
  const first = f.open();
  const { resultRef } = (await first.reader.call(product)).value;
  f.service.bind(f.binding);
  assert.equal((await first.reader.result(resultRef)).code, 'SCOPE_DENIED');
  assert.equal((await f.open().reader.result(resultRef)).code, 'REF_EXPIRED');
});

test('a cache hit counts toward the same delivery budget without a second upstream call', async t => {
  const f = setup(t);
  let count = 0;
  f.binding.execute = () => {
    count++;
    return { products: Array.from({ length: 100 }, (_, i) => ({
      id: i, name: 'P'.repeat(900), status: 'A'.repeat(440), unresolvedBugCount: 0,
    })) };
  };
  f.service.bind(f.binding);
  const { reader } = f.open();
  const page = await reader.call(product);
  assert.equal(page.ok, true);
  assert.equal((await reader.result(page.value.resultRef)).code, 'LIMIT_EXCEEDED');
  assert.equal(count, 1);
});

test('an unavailable service cannot revive the old reader after rollback', async t => {
  const f = setup(t);
  f.service.bind(f.binding);
  const { reader } = f.open();
  const page = await reader.call(product);
  f.state.available = false;
  assert.equal(f.service.matches(f.binding.owner, text), false);
  f.state.available = true;
  assert.equal(f.open(), null);
  assert.equal((await reader.result(page.value.resultRef)).code, 'SCOPE_DENIED');
});

function nativeReader(t, interact) {
  const { options } = require('../main/connector-platform/read-host.cjs');
  const { connectionScope } = require('../main/platform-connections/runtime.cjs');
  const identity = { clientId: 'device', hub: 'https://example.invalid',
    session: Buffer.from(JSON.stringify({ uid: 'fixture', cid: 'device', typ: 'device',
      iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url') + '.' + 'a'.repeat(64) };
  const f = setup(t);
  const owner = connectionScope(identity);
  for (const row of [f.binding, f.binding.consent, f.binding.review]) row.owner = owner;
  f.service.bind(f.binding);
  const logical = { adapterId: 'pi', sessionId: 'public', nativeSessionId: 'initial', attachedWindow: {} };
  const queue = { activeQueueId: 'active', activeSubmissionId: 'submission' };
  const native = { sessionId: 'initial', ref: 'first', inFlight: () => true,
    snapshot: () => ({ execution: { turnQueue: queue }, accessPolicy: { revision: 1, mode: 'standard' } }) };
  const factory = options({ interact, identity, identityOf: () => identity, signalOf: () => f.identity.signal,
    getHandle: () => logical, service: () => f.service, allowed: () => true });
  const { resolveAgentReader } = factory({ adapterId: 'pi', supportsReader: true, getNative: () => native });
  const request = { text, submissionId: 'submission' };
  return { f, factory, native, logical, queue, resolveAgentReader, request };
}

test('a second acquisition cannot reset the Pi budget or reuse a prior native segment', async t => {
  const { f, logical, queue, resolveAgentReader, request } = nativeReader(t);
  const { reader } = resolveAgentReader(request);
  assert.equal((await reader.search('产品')).ok, true);
  assert.equal(resolveAgentReader(request).code, 'SCOPE_DENIED');
  queue.activeQueueId = 'next';
  assert.equal((await reader.call(product)).code, 'SCOPE_DENIED');
  const replacement = resolveAgentReader(request);
  logical.nativeSessionId = 'reopened';
  assert.equal((await replacement.reader.call(product)).code, 'SCOPE_DENIED');
  assert.deepEqual(f.requests, []);
});

test('discovery-only adapters must await the host before using the legacy resolver', async t => {
  const { prepare } = require('../main/pi-session/connector-turn.cjs');
  const legacy = t.mock.fn();
  for (const value of [true, undefined, false]) {
    const result = await prepare({ matchConnectorReader: async () => value, resolveConnectors: legacy },
      undefined, [], { text: '查询最近的邮件', turn: { interactiveConnectors: true, submissionId: 'one' } });
    assert.equal(result.blocked?.code, value === false ? undefined : 'UNSUPPORTED');
    assert.equal(legacy.mock.callCount(), value === false ? 1 : 0);
  }
});

test('cancelling, switching or superseding the desktop choice never falls back or issues a second grant', async t => {
  const { prepare } = require('../main/pi-session/connector-turn.cjs');
  for (const mode of ['cancel', 'window', 'turn', 'revision', 'stopped', 'noninteractive', 'unsupported']) {
    const answer = Promise.withResolvers();
    let question, signal;
    const { f, logical, native, factory, queue, resolveAgentReader, request } = nativeReader(t, (view, turn, waiting) => {
      question = view;
      signal = waiting;
      assert.deepEqual(turn, request);
      return answer.promise;
    });
    another(f);
    const legacy = t.mock.fn();
    const unavailable = factory({ adapterId: 'pi', getNative: () => native });
    assert.equal(unavailable.resolveAgentReader, undefined);
    if (mode === 'noninteractive') logical.attachedWindow = null;
    const resolver = mode === 'unsupported' ? unavailable : { resolveAgentReader };
    const prepared = prepare({ ...resolver, resolveConnectors: legacy }, undefined, [], {
      text, turn: { interactiveConnectors: true, submissionId: request.submissionId },
    });
    if (['noninteractive', 'unsupported'].includes(mode)) assert.equal(question, undefined);
    else {
      assert.equal(resolveAgentReader(request).code, 'SCOPE_DENIED');
      if (mode === 'window') logical.attachedWindow = {};
      if (mode === 'turn') queue.activeQueueId = 'next';
      if (mode === 'revision') {
        const snapshot = native.snapshot();
        snapshot.accessPolicy.revision++;
        native.snapshot = () => snapshot;
      }
      if (mode === 'stopped') {
        const session = { handle: native, state: { data: { state: native.snapshot() } } };
        require('../main/agent-runtime/process-reader.cjs').channel(new Map([[native.ref, session]]), () => true)
          .invalidate(native.ref);
        assert.equal(signal.aborted, true);
      }
      answer.resolve(mode === 'cancel' ? { action: 'cancel' } : { action: 'select', key: question.options[0].key });
    }
    const { blocked } = await prepared;
    assert.equal(blocked.notSent, true);
    if (mode === 'cancel') assert.equal(blocked.cancelled, true);
    else if (mode === 'noninteractive') assert.equal(blocked.detail, 'MULTIPLE_MATCHES');
    else assert.equal(blocked.code, mode === 'unsupported' ? 'UNSUPPORTED' : 'SCOPE_DENIED');
    assert.equal(legacy.mock.callCount(), 0);
    assert.equal(f.requests.length, 0);
  }
});

test('the existing chat rollback switch takes precedence over the experimental opt-in', t => {
  const host = require('../main/connector-platform/read-host.cjs');
  const keys = ['SODUWORK_CHAT_CONNECTOR_READS', 'SODUWORK_CONNECTOR_READS'];
  const previous = keys.map(key => process.env[key]);
  t.after(() => keys.forEach((key, i) => {
    if (previous[i] === undefined) delete process.env[key];
    else process.env[key] = previous[i];
  }));
  for (const [chat, experimental] of [['0', '1'], ['1', '0']]) {
    process.env[keys[0]] = chat;
    process.env[keys[1]] = experimental;
    assert.equal(host.desktop(null), undefined);
  }
});
