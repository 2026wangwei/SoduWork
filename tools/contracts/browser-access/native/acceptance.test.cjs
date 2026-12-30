'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createGrant } = require('./grant.cjs');

const id = 'abcdefghijklmnop'.repeat(2);
const caller = 'chrome-extension://' + id + '/';
const origins = { ppm: 'http://127.0.0.1:40101', erp: 'http://127.0.0.1:40102' };
const env = { SW_P0_EXTENSION_ID: id, SW_P0_ORIGINS: JSON.stringify(origins) };
const open = () => createGrant(caller, { ...env, SW_BROWSER_ACCEPTANCE: '1' });
const selection = { product: 'atlas', filter: 'all', page: 1 };
const begin = { op: 'begin', site: 'ppm', origin: origins.ppm, subject: 'A', selection,
  fields: ['status', 'date'], documentId: 'efe928ec-b1a8-4586-9072-e850fab2760a',
  stamp: 'd479cc99-c8c0-458b-9cb0-e3cceb48c6c1/0' };
const rows = [
  { id: 'BUG-301', status: '待处理', date: '2026-12-14' },
  { id: 'BUG-302', status: '处理中', date: '2026-12-18' },
  { id: 'BUG-303', status: '待验证', date: '2026-12-20' }
];
const next = [
  { id: 'BUG-304', status: '已关闭', date: '2026-12-13' },
  { id: 'BUG-305', status: '待处理', date: '2026-12-21' }
];
const view = { ok: true, subject: 'A', stamp: begin.stamp, selection, partial: true, rows };
const denied = { ok: false, code: 'SCOPE_DENIED' };
const stale = { ok: false, code: 'STALE_BINDING' };

function prepare(grant, request, snapshot) {
  const { challenge } = grant.receive(request);
  assert.ok(challenge);
  return grant.receive({ op: 'prepare', challenge, view: snapshot });
}

function complete(request, snapshot) {
  const grant = open();
  const { receipt } = prepare(grant, request, snapshot);
  assert.ok(receipt);
  const reply = grant.receive({ op: 'commit', receipt });
  assert.equal(grant.closed, true);
  assert.deepEqual(grant.receive({ op: 'deliver', ticket: reply.ticket }), stale);
  return reply;
}

test('offline mode is explicit, PPM-only and incompatible with desktop delivery', () => {
  for (const value of [true, 1, null, '', 'true', '2', '1 '])
    assert.equal(createGrant(caller, { ...env, SW_BROWSER_ACCEPTANCE: value }), null);
  const pilot = { SW_BROWSER_PILOT: '1', SW_BROWSER_PILOT_SITE: 'ppm' };
  assert.equal(createGrant(caller, { ...env, ...pilot, SW_BROWSER_ACCEPTANCE: '1' }), null);
  assert.deepEqual(open().receive({ ...begin, site: 'erp', origin: origins.erp }), denied);
  const { selection: ignored, ...plain } = begin;
  assert.deepEqual(open().receive(plain), denied);
  // Both paths require the same row proof, but the offline grant cannot deliver.
  const desktop = { ...env, ...pilot };
  assert.deepEqual(createGrant(caller, desktop).receive(plain), denied);
  assert.deepEqual(prepare(createGrant(caller, desktop), begin, { ...view, rows: next }), denied);
  assert.ok(prepare(createGrant(caller, desktop), begin, view).receipt);
  for (const config of [env, { ...env, SW_BROWSER_ACCEPTANCE: '0' }]) {
    assert.deepEqual(createGrant(caller, config).receive(begin), denied);
    assert.deepEqual(prepare(createGrant(caller, config), plain, view), { ok: false, code: 'SCHEMA_CHANGED' });
  }
});

test('bind only an entitled product, known filter and existing page', () => {
  for (const invalid of [null, [], { page: 1, product: 'atlas' }, { ...selection, extra: '' },
    { ...selection, page: '1' }, { ...selection, page: 3 }, { ...selection, product: 'unknown' },
    { ...selection, filter: 'unresolved' }, { ...selection, filter: 'active', page: 2 }])
    assert.deepEqual(open().receive({ ...begin, selection: invalid }), denied);
  assert.deepEqual(open().receive({ ...begin, subject: 'B', selection: { ...selection, product: 'nova' } }), denied);
});

test('prepare requires the original immutable selection even when the new scope is allowed', () => {
  const { selection: ignored, ...missing } = view;
  assert.deepEqual(prepare(open(), begin, missing), { ok: false, code: 'SCHEMA_CHANGED' });
  for (const changed of [{ product: 'nova' }, { filter: 'active' }, { page: 2 }, { extra: true }]) {
    const grant = open();
    const mutable = { ...selection };
    const { challenge } = grant.receive({ ...begin, selection: mutable });
    Object.assign(mutable, changed);
    assert.deepEqual(grant.receive({ op: 'prepare', challenge, view: { ...view, selection: mutable } }), stale);
    assert.deepEqual(grant.receive(begin), stale);
  }
});

test('row keys, statuses, discovery days and pagination must match independent account facts', () => {
  for (const changed of [{ partial: false }, { rows: rows.slice(0, 2) },
    { rows: [next[1], ...rows.slice(1)] }, { rows: [{ ...rows[0], status: '已关闭' }, ...rows.slice(1)] },
    { rows: [{ ...rows[0], date: '2026-12-15' }, ...rows.slice(1)] }])
    assert.deepEqual(prepare(open(), begin, { ...view, ...changed }), denied);
  assert.deepEqual(prepare(open(), begin, { ...view, rows: [{ ...rows[0], status: '开放' }, ...rows.slice(1)] }),
    { ok: false, code: 'SCHEMA_CHANGED' });
  assert.deepEqual(prepare(open(), { ...begin, subject: 'B' }, { ...view, subject: 'B', partial: false }), denied);
  assert.deepEqual(prepare(open(), { ...begin, fields: ['status'] }, view), denied);
});

test('reordered authorized rows yield only a local selection aggregate and half-open date counts', () => {
  const counts = { '待处理': 1, '处理中': 1, '待验证': 1 };
  const period = { from: '2026-12-14', until: '2026-12-21', observedRows: 3, counts };
  assert.deepEqual(complete(begin, { ...view, rows: [...rows].reverse(), selection: { page: 1, filter: 'all', product: 'atlas' } }),
    { ok: true, result: { coverage: 'selection', observedRows: 3, partial: true, counts, period } });
  const page = { ...selection, page: 2 };
  assert.deepEqual(complete({ ...begin, selection: page }, { ...view, selection: page, rows: next }),
    { ok: true, result: { coverage: 'selection', observedRows: 2, partial: true,
      counts: { '已关闭': 1, '待处理': 1 }, period: { ...period, observedRows: 0, counts: {} } } });
});

test('active and empty views, limited accounts and omitted dates keep distinct scopes', () => {
  for (const [subject, product, filter, records, counts] of [
    ['A', 'atlas', 'active', [rows[0], rows[1], next[1]], { '待处理': 2, '处理中': 1 }],
    ['B', 'atlas', 'all', [rows[1], rows[2], next[1]], { '处理中': 1, '待验证': 1, '待处理': 1 }],
    ['A', 'nova', 'active', [], {}],
    ['A', 'nova', 'all', [{ id: 'BUG-401', status: '已驳回' }, { id: 'BUG-402', status: '已关闭' }],
      { '已驳回': 1, '已关闭': 1 }]
  ]) {
    const scope = { product, filter, page: 1 };
    const request = { ...begin, fields: ['status'], subject, selection: scope };
    const snapshot = { ...view, subject, selection: scope, partial: false, rows: records.map(({ id, status }) => ({ id, status })) };
    assert.deepEqual(complete(request, snapshot), { ok: true, result: {
      coverage: 'selection', partial: false, observedRows: records.length, counts
    } });
  }
});

test('review pins can only narrow one offline site, including at the native boundary', () => {
  const review = { ...env, SW_BROWSER_REVIEW_SITE: 'ppm', SW_BROWSER_REVIEW_DATED: '0' };
  for (const malformed of [{ SW_BROWSER_REVIEW_SITE: '' }, { SW_BROWSER_REVIEW_DATED: undefined },
    { SW_BROWSER_REVIEW_DATED: 'true' }, { SW_BROWSER_ACCEPTANCE: '1' },
    { SW_BROWSER_PILOT: '1', SW_BROWSER_PILOT_SITE: 'ppm' }])
    assert.equal(createGrant(caller, { ...review, ...malformed }), null);
  assert.deepEqual(createGrant(caller, review).receive(begin), denied);
  const request = { ...begin, fields: ['status'] };
  assert.deepEqual(prepare(createGrant(caller, review), request, view), denied);
  assert.ok(prepare(createGrant(caller, review), request,
    { ...view, rows: rows.map(({ id, status }) => ({ id, status })) }).receipt);
  const erp = { ...review, SW_BROWSER_REVIEW_SITE: 'erp' };
  assert.deepEqual(createGrant(caller, erp).receive(request), denied);
  const grid = { ...request, site: 'erp', origin: origins.erp };
  delete grid.selection;
  const partial = { ...view, rows: [
    { id: 'PO-201', status: '待审批' }, { id: 'PO-202', status: '已批准' }, { id: 'PO-203', status: '待审批' }
  ] };
  delete partial.selection;
  assert.ok(prepare(createGrant(caller, erp), grid, partial).receipt);
  assert.deepEqual(prepare(createGrant(caller, erp), { ...grid, subject: 'B' }, { ...partial, subject: 'B' }), denied);
});
