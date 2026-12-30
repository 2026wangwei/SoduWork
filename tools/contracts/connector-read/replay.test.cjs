'use strict';

// A scripted acceptance oracle with synthetic transport, identities and references.
// Never use it as an executor. No request or model may provide the host context.
const { test } = require('node:test');
const { check } = require('./check.cjs');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const dir = path.resolve(__dirname, '../../../docs/superpowers/plans/connector-platform');
const flow = require(path.join(dir, 'agent-read.examples.json'));
function declaration(name) {
  const raw = readFileSync(path.join(dir, name + '.connector.json'));
  const report = check(raw);
  assert.equal(report.valid, true);
  assert.equal(report.enabled, false);
  return JSON.parse(raw);
}
const base = declaration('ppm');
const extended = declaration('ppm.extended');
const first = declaration('ppm.product-only');
assert.equal(flow.manifest, 'ppm.connector.json');
assert.equal(flow.extension.manifest, 'ppm.extended.connector.json');
const [products, bugs, detail] = flow.steps.filter((s) => s.op === 'call');
const todo = flow.extension.step;
const fail = (code, action = 'stop') => ({ ok: false, code, action });
const denied = fail('SCOPE_DENIED');
const mismatch = fail('RESULT_MISMATCH');
const own = (obj, key) => Object.hasOwn(obj, key);
const letter = (n) => String.fromCharCode(65 + n);

function fixture(spec) {
  const tools = new Map(spec.tools.map((t) => [t.name, t]));
  const refs = new Map();
  const pages = new Map();
  const sent = [];
  const ctx = {
    user: 1,
    device: 1,
    session: 1,
    caller: 'chat',
    generation: 1,
    policy: 1,
    grant: 1,
    channel: true,
    active: true,
    schema: 1,
    reviewed: true,
    online: true,
    signedIn: true,
    unique: true,
    allowed: new Set(tools.keys()),
  };
  const scope = () =>
    JSON.stringify([
      ctx.user,
      ctx.device,
      ctx.session,
      ctx.caller,
      ctx.generation,
      ctx.policy,
      ctx.grant,
      spec.version,
    ]);
  const eligible = (t) =>
    ctx.caller === 'chat' &&
    ctx.active &&
    ctx.channel &&
    ctx.reviewed &&
    ctx.online &&
    ctx.signedIn &&
    ctx.unique &&
    ctx.schema === 1 &&
    ctx.allowed.has(t.name);
  function visible(name) {
    const approved = spec.tools.filter(eligible);
    const found = new Set(
      approved.filter((t) => !Object.values(t.inputs).some((f) => f.fromRef)).map((t) => t.name),
    );
    for (const source of found) {
      for (const link of tools.get(source).output.links || []) {
        if (approved.some((t) => t.name === link.tool)) found.add(link.tool);
      }
    }
    return found.has(name);
  }
  const search = (q) =>
    spec.tools
      .filter((t) => visible(t.name) && (t.terms || []).some((word) => q.includes(word)))
      .map((t) => t.name);
  const links = (name) =>
    visible(name) ? (tools.get(name).output.links || []).filter((l) => visible(l.tool)) : [];
  function describe(name) {
    if (!visible(name)) return denied;
    const entries = Object.entries(tools.get(name).inputs);
    const refInput = entries.find(([, f]) => f.fromRef)?.[0] ?? null;
    const properties = {};
    for (const [key, field] of entries) {
      if (!field.selection) continue;
      const oneOf = field.selection.values.map((v) => ({ const: v.value, title: v.label }));
      properties[key] = {
        type: 'array',
        minItems: 1,
        maxItems: oneOf.length,
        uniqueItems: true,
        items: { oneOf },
      };
    }
    return {
      refInput,
      links: links(name),
      inputSchema: { type: 'object', properties, additionalProperties: false },
    };
  }
  function result(id) {
    const page = pages.get(id);
    if (!page) return fail('REF_EXPIRED', 'requery');
    if (page.scope !== scope() || !visible(page.tool)) return denied;
    return structuredClone(page.value);
  }
  function call(input, response, afterSend = () => {}) {
    if (!ctx.channel) return fail('UNSUPPORTED');
    if (!ctx.signedIn) return fail('AUTH_REQUIRED', 'interact');
    if (!ctx.unique) return fail('AMBIGUOUS_TARGET', 'interact');
    if (ctx.schema !== 1) return fail('SCHEMA_CHANGED', 'rediscover');
    const invalid = fail('INVALID_ARGUMENT');
    if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid;
    if (input.slot !== flow.slot || !visible(input.tool)) return denied;
    const start = scope();
    const { name, inputs, output: out } = tools.get(input.tool);
    if (
      Object.keys(input).some((k) => !['slot', 'tool', 'args', 'ref'].includes(k)) ||
      !input.args ||
      typeof input.args !== 'object' ||
      Array.isArray(input.args) ||
      (own(input, 'ref') && (typeof input.ref !== 'string' || !input.ref))
    )
      return invalid;
    const args = structuredClone(input.args);
    const refKey = Object.keys(inputs).find((k) => inputs[k].fromRef);
    if (refKey && !input.ref) return fail('REF_REQUIRED');
    if (input.ref) {
      const obj = refs.get(input.ref);
      if (!obj || obj.scope !== start || !links(obj.tool).some((l) => l.tool === name && l.parameter === refKey))
        return denied;
      if (own(args, refKey)) return fail('REF_CONFLICT');
      args[refKey] = obj.id;
    }
    if (Object.keys(args).some((k) => !own(inputs, k))) return invalid;
    for (const [k, field] of Object.entries(inputs)) {
      if (field.required && !own(args, k)) return invalid;
      if (!field.selection || !own(args, k)) continue;
      const values = args[k];
      const options = field.selection.values.map((v) => v.value);
      if (
        !Array.isArray(values) ||
        !values.length ||
        values.length !== new Set(values).size ||
        values.some((v) => !options.includes(v))
      )
        return invalid;
      args[k] = values.join(',');
    }
    const supplied = structuredClone(input.args);
    sent.push({ name, arguments: args });
    afterSend();
    if (!visible(name) || start !== scope()) return denied;
    const items = out.items ? response?.[out.items] : [response];
    if (!Array.isArray(items) || !response) return mismatch;
    for (const c of out.checks || []) {
      if (c.op === 'equals' && (!own(response, c.field) || response[c.field] !== args[c.input])) return mismatch;
      if (
        c.op === 'inSelection' &&
        own(supplied, c.input) &&
        items.some((row) => !supplied[c.input].includes(row?.[c.field]))
      )
        return mismatch;
    }
    const seen = new Set();
    for (const item of items) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return mismatch;
      for (const [k, f] of Object.entries(out.fields)) {
        if (!own(item, k)) {
          if (f.required) return mismatch;
          continue;
        }
        if (f.type === 'integer' ? !Number.isSafeInteger(item[k]) : typeof item[k] !== f.type) return mismatch;
      }
      if (out.key && seen.has(item[out.key])) return mismatch;
      if (out.key) seen.add(item[out.key]);
    }
    // Allocate only after every row has passed. Short fixture IDs are local to one replay.
    const rows = items.map((item) => {
      const data = Object.fromEntries(out.expose.filter((k) => own(item, k)).map((k) => [k, item[k]]));
      if (!out.key) return { data };
      const ref = 'row_' + letter(refs.size);
      refs.set(ref, { scope: start, tool: name, id: item[out.key] });
      return { data, ref };
    });
    const resultRef = 'page_' + letter(pages.size);
    const value = { resultRef, rows };
    pages.set(resultRef, { scope: start, tool: name, value });
    return structuredClone(value);
  }
  return { ctx, refs, pages, sent, search, links, describe, result, call };
}
function read(host, step) {
  const value = host.call(step.input, step.fixtureResponse);
  assert.deepEqual(value, step.expectValue);
  assert.deepEqual(host.sent.at(-1), step.expectUpstream);
  return value;
}
function run(spec) {
  const host = fixture(spec);
  for (const step of flow.steps) {
    if (step.op === 'search') {
      assert.deepEqual(host.search(step.input), step.expectTools);
      assert.deepEqual(host.search('早上好'), []);
    } else if (step.op === 'describe') {
      const desc = host.describe(step.input.tool);
      assert.equal(desc.refInput, step.expectRefInput);
      if (desc.refInput) assert.ok(!own(desc.inputSchema.properties, desc.refInput));
    } else if (step.op === 'result') {
      assert.equal(step.input, step.expectSamePage);
      assert.deepEqual(host.result(step.input), products.expectValue);
    } else {
      assert.equal(step.op, 'call');
      read(host, step);
    }
  }
  assert.equal(host.sent.length, flow.expectedBusinessCalls);
  assert.equal(flow.expectedHumanInteractions, 0); // Target only. No UI in this replay.
  return host;
}
test('one, three and four reads without speculative follow-up', () => {
  const single = fixture(first);
  read(single, products);
  assert.deepEqual(single.links('product_list'), []);
  const original = run(base);
  assert.deepEqual(original.call(todo.input), denied);
  const labels = original.describe('bug_list').inputSchema.properties.status.items.oneOf;
  assert.deepEqual(
    labels.filter((v) => flow.steps[0].input.includes(v.title)).map((v) => v.const),
    bugs.input.args.status,
  );
  assert.deepEqual(original.describe('todo_list'), denied);
  assert.equal(original.sent.length, 3);
  const expanded = run(extended);
  assert.deepEqual(
    expanded.links('product_list').map((l) => l.tool),
    ['bug_list', 'todo_list'],
  );
  read(expanded, todo);
  assert.equal(expanded.sent.length, flow.extension.expectedBusinessCalls);
});
for (const [remove, keep] of [
  [bugs, todo],
  [todo, bugs],
]) {
  test('revoke only ' + remove.input.tool, () => {
    const host = fixture(extended);
    read(host, products);
    host.ctx.allowed.delete(remove.input.tool);
    assert.deepEqual(
      host.describe('product_list').links.map((l) => l.tool),
      [keep.input.tool],
    );
    assert.deepEqual(host.describe(remove.input.tool), denied);
    if (remove === bugs) assert.deepEqual(host.describe(detail.input.tool), denied);
    assert.ok(!host.search('产品缺陷待办').includes(remove.input.tool));
    assert.deepEqual(host.call(remove.input), denied);
    const kept = host.call(keep.input, keep.fixtureResponse);
    assert.deepEqual(
      kept.rows.map((r) => r.data),
      keep.expectValue.rows.map((r) => r.data),
    );
    assert.deepEqual(host.sent, [products.expectUpstream, keep.expectUpstream]);
    assert.equal(host.pages.size, 2);
  });
}
const states = {
  valid: {},
  other_user: { user: 2 },
  other_session: { session: 2 },
  other_caller: { caller: 2 },
  recreated: { generation: 2 },
  revoked: { allowed: new Set() },
  offline: { online: false },
  unreviewed: { reviewed: false },
  schema_changed: { schema: 2 },
  not_signed_in: { signedIn: false },
  ambiguous: { unique: false },
  expired: {},
};
for (const [i, refusal] of flow.denials.entries()) {
  test('block before dispatch ' + i + ' ' + refusal.state, () => {
    const h = run(base);
    assert.ok(own(states, refusal.state));
    Object.assign(h.ctx, states[refusal.state]);
    assert.equal(refusal.expectedAdditionalDispatches, 0);
    if (refusal.state === 'expired') {
      h.pages.clear();
      h.refs.clear();
    }
    const before = h.sent.length;
    const value = refusal.op === 'result' ? h.result(refusal.input) : h.call(refusal.input);
    assert.deepEqual(value, refusal.expect);
    assert.equal(h.sent.length - before, refusal.expectedAdditionalDispatches);
  });
}
const bad = [
  [bugs, (r) => (r.productId = 999)],
  [bugs, (r) => delete r.productId],
  [bugs, (r) => (r.bugs[0].status = 'CLOSED')],
  [bugs, (r) => (r.bugs[0].id = '903')],
  [bugs, (r) => r.bugs.push({ ...r.bugs[0] })],
  [detail, (r) => (r.id = 999)],
  [detail, (r) => delete r.id],
  [detail, (r) => (r.title = { text: 'unexpected' })],
  [todo, (r) => (r.productId = 999)],
];
for (const [i, [step, mutate]] of bad.entries()) {
  test('discard entire invalid page ' + i + ' ' + step.input.tool, () => {
    const host = fixture(extended);
    read(host, products);
    if (step === detail) read(host, bugs);
    const response = structuredClone(step.fixtureResponse);
    mutate(response);
    const before = [host.pages.size, host.refs.size, host.sent.length];
    assert.deepEqual(host.call(step.input, response), mismatch);
    assert.deepEqual([host.pages.size, host.refs.size, host.sent.length - 1], before);
    if (step === bugs) {
      assert.deepEqual(host.call(detail.input), denied);
      assert.equal(host.sent.length, 2);
    }
  });
}
test('late revocation discards results after exactly one dispatch', () => {
  const late = fixture(base);
  assert.deepEqual(
    late.call(products.input, products.fixtureResponse, () => late.ctx.allowed.clear()),
    denied,
  );
  assert.equal(late.pages.size + late.refs.size, 0);
  assert.equal(late.sent.length, 1);
});

test('host identity, review and the active turn are mandatory', () => {
  for (const state of [
    { reviewed: false },
    { caller: 'plugin' },
    { caller: 'skill' },
    { caller: 'app' },
    { caller: 'child' },
    { channel: false },
    { active: false },
  ]) {
    const h = fixture(base);
    Object.assign(h.ctx, state);
    assert.deepEqual(h.search('产品'), []);
    assert.deepEqual(h.describe(products.input.tool), denied);
    assert.deepEqual(h.call(products.input), state.channel === false ? fail('UNSUPPORTED') : denied);
    assert.equal(h.sent.length, 0);
  }
});

test('call cannot supply host fields, unsupported cursors or malformed business arguments', () => {
  const h = fixture(base);
  for (const input of [null, false, 'call', []]) assert.deepEqual(h.call(input), fail('INVALID_ARGUMENT'));
  for (const patch of [
    { caller: 'chat' },
    { user: 1 },
    { reviewed: true },
    { cursor: 'page_A' },
    { ref: '' },
    { args: null },
    { args: [] },
    { args: { headers: {} } },
    { args: { target: 'elsewhere' } },
  ]) {
    assert.deepEqual(h.call({ ...products.input, ...patch }), fail('INVALID_ARGUMENT'));
  }
  assert.equal(h.sent.length, 0);
});

test('device, policy and grant changes invalidate old pages and row references', () => {
  for (const field of ['device', 'policy', 'grant']) {
    const h = fixture(base);
    const page = read(h, products);
    h.ctx[field]++;
    assert.deepEqual(h.result(page.resultRef), denied);
    assert.deepEqual(h.call(bugs.input), denied);
    assert.equal(h.sent.length, 1);
  }
});

test('changing a filter after dispatch cannot loosen the response check', () => {
  const h = fixture(base);
  read(h, products);
  const request = structuredClone(bugs.input);
  const response = structuredClone(bugs.fixtureResponse);
  response.bugs[0].status = 'CLOSED';
  assert.deepEqual(
    h.call(request, response, () => request.args.status.push('CLOSED')),
    mismatch,
  );
  assert.equal(h.pages.size, 1);
  assert.equal(h.sent.length, 2);
  assert.deepEqual(h.sent[1], bugs.expectUpstream);
});

test('changing row order preserves the key in the original reference', () => {
  const h = fixture(base);
  read(h, products);
  const reversed = structuredClone(products.fixtureResponse);
  reversed.products.reverse();
  const second = h.call(products.input, reversed);
  assert.notEqual(second.rows[1].ref, bugs.input.ref);
  assert.deepEqual(h.call(bugs.input, bugs.fixtureResponse).rows[0].data, bugs.expectValue.rows[0].data);
  assert.deepEqual(h.sent[2], bugs.expectUpstream);
});

test('an empty page issues no row reference and does not dispatch a follow-up', () => {
  const h = fixture(base);
  const page = h.call(products.input, { products: [] });
  assert.deepEqual(page.rows, []);
  assert.equal(h.refs.size, 0);
  assert.deepEqual(h.result(page.resultRef), page);
  assert.deepEqual(h.call({ ...bugs.input, ref: page.resultRef }), denied);
  assert.equal(h.sent.length, 1);
});
