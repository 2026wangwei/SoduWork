'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validateSummary, openBrowserReader } = require('../main/connector-platform/browser-reader.cjs');

const ppm = { slot: 'webppm', tool: 'view_summary' };
const erp = { slot: 'weberp', tool: 'view_summary' };
const week = { from: '2026-12-14', until: '2026-12-21' };
const defects = () => ({ coverage: 'selection', partial: false, observedRows: 3, counts: { '待处理': 2, '待验证': 1 } });
const orders = () => ({
  coverage: 'selection', partial: true, observedRows: 83, counts: { '待审批': 1, '已批准': 82 },
  period: { ...week, observedRows: 1, counts: { '待审批': 1 } },
});
const denied = { ok: false, code: 'SCOPE_DENIED', action: 'stop' };

function setup(t, changes = {}) {
  const state = { now: 1000, valid: true };
  const controller = new AbortController();
  const audit = [];
  const options = {
    site: 'ppm', result: defects(), owner: 'a'.repeat(32), sessionId: 'local-session', turnId: 'private-turn',
    current: () => state.valid, signal: controller.signal, now: () => state.now, expires: 500000,
    audit: event => audit.push(event), ...changes,
  };
  const grant = openBrowserReader(options);
  if (grant.cleanup) t.after(grant.cleanup);
  return { ...grant, state, controller, options, audit };
}

test('only bounded site-specific counters and the exact half-open week survive validation', () => {
  const source = orders();
  const copy = validateSummary('erp', source);
  assert.deepEqual(copy, source);
  source.counts['待审批'] = 88;
  source.period.counts['待审批'] = 88;
  source.period.from = 'changed';
  assert.deepEqual(copy, orders());
  for (const n of [0, 100]) {
    const result = { ...defects(), observedRows: n, counts: { '已关闭': n } };
    assert.deepEqual(validateSummary('ppm', result), result);
  }

  const p = orders().period;
  const mismatch = { name: 'Error', message: 'RESULT_MISMATCH' };
  for (const site of ['__proto__', 'constructor', 'ppm', ['erp'], null])
    assert.throws(() => validateSummary(site, orders()), mismatch);
  for (const bad of [null, [], 'arbitrary text', {}, { ...orders(), coverage: 'complete' },
    { ...orders(), partial: 'false' }, { ...orders(), subject: 'A' }, { ...orders(), period: undefined },
    { ...orders(), observedRows: 84 }, { ...orders(), counts: { '待处理': 83 } },
    { ...orders(), counts: { '待审批': 83, custom: 0 } },
    ...[0.5, -0, -1, 101, '1', NaN, Infinity].map(n => ({
      coverage: 'selection', partial: false, observedRows: n, counts: { '已批准': n },
    })),
    ...[{ from: '2026-12-13' }, { until: '2026-12-20' }, { until: ['2026-12-21'] }, { other: true },
      { counts: { '待审批': 2 }, observedRows: 2 }, { counts: { '已驳回': 1 } },
      { observedRows: 0 }, { counts: { '待审批': 1, '已批准': -0 } }]
      .map(change => ({ ...orders(), period: { ...p, ...change } })),
  ]) assert.throws(() => validateSummary('erp', bad), mismatch);
});

test('plain own JSON values only, without evaluating accessors or proxy traps', () => {
  let touched = false;
  function hook() { touched = true; throw Error('private value'); }
  for (const bad of [
    Object.setPrototypeOf(defects(), { custom: true }),
    Object.setPrototypeOf(defects(), null),
    Object.defineProperty(defects(), 'toJSON', { value: hook }),
    Object.defineProperty(defects(), 'coverage', { get: hook, enumerable: true }),
    { ...defects(), [Symbol('extra')]: 'hidden' },
    { ...defects(), counts: Object.create({ '待处理': 3 }) },
    { ...defects(), counts: JSON.parse('{"__proto__":1,"待处理":2}') },
    { ...defects(), counts: Object.defineProperty({}, '待处理', { get: hook, enumerable: true }) },
    { ...defects(), period: new Proxy({}, { getPrototypeOf: hook }) },
    new Proxy(defects(), { ownKeys: hook, get: hook }),
  ]) assert.throws(() => validateSummary('ppm', bad), { message: 'RESULT_MISMATCH' });
  assert.equal(touched, false);
});

test('one read-only tool is discoverable with a closed input and no business identifiers', async t => {
  const { reader, options, audit } = setup(t);
  assert.deepEqual(Object.keys(reader), ['search', 'describe', 'call', 'result']);
  options.result.counts['待处理'] = 'private value';
  const found = await reader.search('PPM 缺陷汇总');
  assert.equal(found.value.length, 1);
  assert.equal(found.value[0].slot, ppm.slot);
  assert.equal(found.value[0].tool, ppm.tool);
  assert.match(found.value[0].purpose, /仅本次所选.*非全量.*Selection only/);
  const { value: desc } = await reader.describe(ppm);
  assert.equal(desc.effect, 'read');
  assert.deepEqual(desc.links, []);
  assert.deepEqual(desc.inputSchema, { type: 'object', properties: {}, required: [], additionalProperties: false });
  const data = { coverage: 'selection', partial: false, observedRows: 3,
    openCount: 2, inProgressCount: 0, pendingVerifyCount: 1, closedCount: 0, rejectedCount: 0 };
  assert.deepEqual(Object.keys(desc.outputSchema.properties), Object.keys(data));
  assert.deepEqual(desc.outputSchema.required, Object.keys(data));
  const { value: page } = await reader.call({ ...ppm, args: {} });
  assert.deepEqual(Object.keys(page), ['rows', 'resultRef']);
  assert.deepEqual(page.rows, [{ data }]);
  page.rows[0].data.openCount = 90;
  assert.deepEqual((await reader.result(page.resultRef)).value.rows, [{ data }]);
  assert.equal(audit.length, 4);
  for (const event of audit) assert.deepEqual(Object.keys(event).sort(),
    ['code', 'elapsedMs', 'method', 'operationId', 'sent', 'tool']);
  assert.doesNotMatch(JSON.stringify(audit), /PPM|缺陷|private|local-session|page_|observedRows|openCount|a{32}/);
  assert.doesNotMatch(JSON.stringify([found, desc, page]), /private|local-session|a{32}/);
});

test('date consent exposes only in-week counters, including a zero result, and never the surrounding totals', async t => {
  for (const inWeek of [0, 1]) {
    const result = orders();
    if (!inWeek) result.period = { ...week, observedRows: 0, counts: {} };
    const { reader } = setup(t, { site: 'erp', result });
    assert.equal((await reader.search('采购订单')).value[0].slot, erp.slot);
    const desc = (await reader.describe(erp)).value;
    assert.match(desc.purpose, /申请日期/);
    const data = { coverage: 'selection', partial: true, observedRows: inWeek,
      pendingCount: inWeek, approvedCount: 0, rejectedCount: 0, ...week };
    assert.deepEqual(Object.keys(desc.outputSchema.properties), Object.keys(data));
    const page = (await reader.call({ ...erp, args: {} })).value;
    assert.deepEqual(page.rows, [{ data }]);
    assert.deepEqual((await reader.result(page.resultRef)).value.rows, [{ data }]);
  }
});

test('no caller override, continuation, arguments, different site, paging or cross-turn cache access', async t => {
  for (const changes of [{ owner: '' }, { sessionId: ' ' }, { turnId: 'x'.repeat(161) },
    { caller: 'plugin' }, { signal: AbortSignal.abort() }, { current: () => Promise.resolve(true) },
    { current: () => { throw Error('private'); } }, { continuation: {} }, { expires: 1000 }])
    assert.equal(setup(t, changes).code, 'SCOPE_DENIED');
  assert.equal(setup(t, { result: { ...defects(), title: 'private' } }).code, 'RESULT_MISMATCH');
  const { reader } = setup(t);
  assert.deepEqual(await reader.describe(erp), denied);
  assert.deepEqual(await reader.call({ ...erp, args: {} }), denied);
  for (const args of [{ id: 'BUG-101' }, { from: week.from }, { status: '待处理' }, [], null])
    assert.equal((await reader.call({ ...ppm, args })).code, 'INVALID_ARGUMENT');
  assert.equal((await reader.call({ ...ppm, args: {}, cursor: 'cursor_x' })).code, 'REF_CONFLICT');
  assert.equal((await reader.call({ ...ppm, args: {}, ref: 'row_x' })).code, 'REF_EXPIRED');
  const { resultRef } = (await reader.call({ ...ppm, args: {} })).value;
  const other = setup(t, { turnId: 'new-turn' });
  assert.equal((await other.reader.result(resultRef)).code, 'REF_EXPIRED');
});

test('cancellation and live checks also protect pending delivery, cached pages and the two-minute hard limit', async t => {
  for (const revoke of [f => f.controller.abort(), f => f.cleanup(), f => { f.state.valid = false; },
    f => { f.state.now = 121000; }, f => { f.state.now = f.options.expires; }]) {
    const f = setup(t);
    const { reader } = f;
    const page = (await reader.call({ ...ppm, args: {} })).value;
    const pending = reader.call({ ...ppm, args: {} });
    const cached = reader.result(page.resultRef);
    revoke(f);
    assert.deepEqual(await pending, denied);
    assert.deepEqual(await cached, denied);
    f.state.valid = true;
    f.state.now = 1000;
    assert.deepEqual(await reader.search('PPM'), denied);
    assert.deepEqual(await reader.describe(ppm), denied);
    assert.deepEqual(await reader.result(page.resultRef), denied);
  }
});
