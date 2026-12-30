'use strict';

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { endianness, tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { createGrant, LIFETIME_MS } = require('./grant.cjs');
const { connectChannel } = require('../extension/secure-channel.mjs');

const entry = join(__dirname, 'host.cjs');
const id = 'abcdefghijklmnop'.repeat(2);
const caller = 'chrome-extension://' + id + '/';
const origins = { ppm: 'http://127.0.0.1:40101', erp: 'http://127.0.0.1:40102' };
const env = { SW_P0_EXTENSION_ID: id, SW_P0_ORIGINS: JSON.stringify(origins) };
const begin = { op: 'begin', site: 'ppm', origin: origins.ppm, subject: 'A', fields: ['status'],
  documentId: 'efe928ec-b1a8-4586-9072-e850fab2760a', stamp: 'd479cc99-c8c0-458b-9cb0-e3cceb48c6c1/0' };
const dated = { ...begin, fields: ['status', 'date'] };
const row = { id: 'BUG-101', status: '待处理' };
const view = { ok: true, subject: 'A', stamp: begin.stamp, partial: false, rows: [row] };
const denied = { ok: false, code: 'SCOPE_DENIED' };
const stale = { ok: false, code: 'STALE_BINDING' };
const expired = { ok: false, code: 'REF_EXPIRED' };
const cancel = { op: 'cancel' };
const result = { coverage: 'selection', observedRows: 1, partial: false, counts: { '待处理': 1 } };
const open = now => createGrant(caller, env, now);
const prepare = (grant, snapshot = view, request = begin) =>
  grant.receive({ op: 'prepare', challenge: grant.receive(request).challenge, view: snapshot });

test('only the pinned caller and two distinct canonical fixture origins start a grant', () => {
  for (const source of [undefined, caller.slice(0, -1), caller + 'probe', caller.toUpperCase(), origins.ppm])
    assert.equal(createGrant(source, env), null);
  for (const invalid of [undefined, '', 'x'.repeat(32), 'a'.repeat(31)])
    assert.equal(createGrant(caller, { ...env, SW_P0_EXTENSION_ID: invalid }), null);
  for (const ppm of [origins.erp, origins.ppm + '/', 'https://example.invalid', 'http://localhost:40101',
    'http://127.0.0.1:80', 'http://127.0.0.1:65536', 'http://127.0.0.1:04010', [origins.ppm]])
    assert.equal(createGrant(caller, { ...env, SW_P0_ORIGINS: JSON.stringify({ ...origins, ppm }) }), null);
  for (const raw of [undefined, '{', 'null', '{}', JSON.stringify({ ...origins, extra: origins.ppm })])
    assert.equal(createGrant(caller, { ...env, SW_P0_ORIGINS: raw }), null);
});

test('unknown operations, identities, fields and cross-site bindings end the port', () => {
  for (const patch of [{ op: 'prepare' }, { op: 'commit' }, { op: 'evaluate' }, { site: 'erp' },
    { site: '__proto__' }, { site: ['ppm'] }, { origin: origins.ppm + '?q' }, { subject: 'C' },
    { documentId: '' }, { stamp: 'unbound' }, { fields: ['date'] }, { fields: ['status', 'status'] },
    { fields: ['status', 'title'] }, { extra: 'private-fixture' }]) {
    const grant = open();
    assert.deepEqual(grant.receive({ ...begin, ...patch }), denied);
    assert.deepEqual(grant.receive(begin), stale);
  }
});

test('half-open business dates, selection coverage and counts survive input mutation without raw data', () => {
  const rows = ['2026-12-13', '2026-12-14', '2026-12-20', '2026-12-21'].map((date, i) =>
    ({ id: 'BUG-' + (100 + i), date, status: i < 3 ? '处理中' : '待验证' }));
  const grant = open();
  const ready = prepare(grant, { ...view, partial: true, rows }, dated);
  assert.deepEqual(Object.keys(ready), ['ok', 'receipt']);
  rows[1].status = '待处理';
  const commit = { op: 'commit', receipt: ready.receipt };
  assert.deepEqual(grant.receive(commit), { ok: true, result: {
    coverage: 'selection', observedRows: 4, partial: true, counts: { '处理中': 3, '待验证': 1 },
    period: { from: '2026-12-14', until: '2026-12-21', observedRows: 2, counts: { '处理中': 2 } }
  } });
  assert.deepEqual(grant.receive(commit), stale);
});

test('ERP and empty selections omit the period when date was not shared', () => {
  const request = { ...begin, site: 'erp', origin: origins.erp, subject: 'B',
    documentId: begin.documentId.replaceAll('-', '').toUpperCase() };
  for (const rows of [[], [{ id: 'PO-201', status: '待审批' }]]) {
    const grant = open();
    const { receipt } = prepare(grant, { ...view, subject: 'B', rows }, request);
    assert.deepEqual(grant.receive({ op: 'commit', receipt }), { ok: true, result: {
      coverage: 'selection', observedRows: rows.length, partial: false, counts: rows.length ? { '待审批': 1 } : {}
    } });
  }
});

test('recheck subject, revision, closed schemas, stable IDs, enumerations, calendar days and row cap', () => {
  for (const change of [{ subject: 'B' }, { stamp: begin.stamp + '1' }])
    assert.deepEqual(prepare(open(), { ...view, ...change }), stale);
  for (const change of [{ ok: false }, { partial: 0 }, { rows: null }, { html: 'private-fixture' },
    ...[{ ...row, status: '待审批' }, { ...row, status: '__proto__' }, { ...row, id: 'PO-201' },
      { ...row, id: ['BUG-101'] }, { ...row, id: 'BUG-01' }].map(item => ({ rows: [item] }))])
    assert.deepEqual(prepare(open(), { ...view, ...change }), { ok: false, code: 'SCHEMA_CHANGED' });
  for (const field of [{ title: 'private-fixture' }, { date: '2026-12-14' }])
    assert.deepEqual(prepare(open(), { ...view, rows: [{ ...row, ...field }] }), denied);
  assert.deepEqual(prepare(open(), view, dated), denied);
  for (const date of ['2026-02-29', '2026-12-20Z', '2026-00-02', ['2026-12-14']])
    assert.deepEqual(prepare(open(), { ...view, rows: [{ ...row, date }] }, dated),
      { ok: false, code: 'SCHEMA_CHANGED' });
  assert.deepEqual(prepare(open(), { ...view, rows: [row, row] }), { ok: false, code: 'AMBIGUOUS_TARGET' });
  const rows = Array.from({ length: 100 }, (_, i) => ({ ...row, id: 'BUG-' + (i + 1) }));
  assert.ok(prepare(open(), { ...view, rows }).ok);
  assert.deepEqual(prepare(open(), { ...view, rows: [...rows, row] }), { ok: false, code: 'LIMIT_EXCEEDED' });
});

test('challenges, receipts and phases cannot be reused or moved across ports', () => {
  const a = open(), b = open();
  const { challenge } = a.receive(begin);
  b.receive(begin);
  const request = { op: 'prepare', challenge, view };
  assert.deepEqual(b.receive(request), denied);
  const { receipt } = a.receive(request);
  assert.deepEqual(a.receive(request), denied);
  assert.deepEqual(a.receive({ op: 'commit', receipt }), stale);
  const c = open();
  const valid = prepare(c);
  assert.deepEqual(c.receive({ op: 'commit', receipt }), denied);
  assert.deepEqual(c.receive({ op: 'commit', receipt: valid.receipt }), stale);
});

test('cancel at each phase and absolute deadline block late delivery', () => {
  for (const phase of ['begin', 'prepare', 'commit']) {
    const grant = open();
    if (phase === 'prepare') grant.receive(begin);
    const receipt = phase === 'commit' ? prepare(grant).receipt : undefined;
    assert.deepEqual(grant.receive(cancel), { ok: true });
    assert.deepEqual(grant.receive({ op: 'commit', receipt }), stale);
  }
  let time = 0;
  const grant = open(() => time);
  time = LIFETIME_MS - 1;
  const { receipt } = prepare(grant);
  time++;
  assert.deepEqual(grant.receive({ op: 'commit', receipt }), expired);
  assert.deepEqual(grant.receive(begin), stale);
});

const selection = { product: 'nova', filter: 'all', page: 1 };
const pilotBegin = { ...begin, selection };
const pilotView = { ...view, selection, rows: [{ id: 'BUG-401', status: '已驳回' }, { id: 'BUG-402', status: '已关闭' }] };
const pilotResult = { ...result, observedRows: 2, counts: { '已关闭': 1, '已驳回': 1 } };

test('pilot tickets are single-use and bound to the approved aggregate, expiry and port', () => {
  const config = { ...env, SW_BROWSER_PILOT: '1', SW_BROWSER_PILOT_SITE: 'ppm' };
  for (const key of [undefined, 'other', '__proto__'])
    assert.equal(createGrant(caller, { ...config, SW_BROWSER_PILOT_SITE: key }), null);
  assert.deepEqual(createGrant(caller, config).receive({ ...begin, site: 'erp', origin: origins.erp }), denied);
  assert.deepEqual(createGrant(caller, config).receive(begin), denied);
  assert.deepEqual(prepare(createGrant(caller, config), { ...pilotView, rows: [row, pilotView.rows[1]] }, pilotBegin), denied);
  let time = 0;
  function review() {
    const grant = createGrant(caller, config, () => time);
    const commit = grant.receive({ op: 'commit', receipt: prepare(grant, pilotView, pilotBegin).receipt });
    assert.deepEqual(Object.keys(commit).sort(), ['ok', 'result', 'ticket']);
    assert.deepEqual(commit.result, pilotResult);
    commit.result.observedRows++;
    return { grant, request: { op: 'deliver', ticket: commit.ticket } };
  }
  const { grant, request } = review();
  assert.deepEqual(review().grant.receive(request), denied);
  assert.deepEqual(grant.receive(request), { delivery: { site: 'ppm', subject: 'A', result: pilotResult } });
  assert.deepEqual(grant.receive(request), stale);
  const stopped = review();
  stopped.grant.receive(cancel);
  assert.deepEqual(stopped.grant.receive(stopped.request), stale);
  const late = review();
  time += LIFETIME_MS;
  assert.deepEqual(late.grant.receive(late.request), expired);
});

const prefix = n => Buffer.from(new Uint32Array([n]).buffer);
const lengthOf = bytes => endianness() === 'LE' ? bytes.readUInt32LE() : bytes.readUInt32BE();
const packet = body => Buffer.concat([prefix(body.length), body]);
const frame = request => packet(Buffer.from(JSON.stringify(request)));
function run(input, origin = caller) {
  const result = spawnSync(process.execPath, [entry, origin], { env, input, timeout: 5000 });
  assert.ifError(result.error);
  assert.equal(result.stderr.length, 0);
  assert.equal(result.status, origin === caller ? 0 : 1);
  return result.stdout;
}

test('reject foreign callers, truncation, invalid framing, UTF-8, plaintext and unknown versions silently', () => {
  assert.equal(run(frame(begin), origins.ppm).length, 0);
  assert.equal(run(frame(begin).subarray(0, 6)).length, 0);
  for (const size of [0, 16385, 0xffffffff]) assert.equal(run(prefix(size)).length, 0);
  for (const bytes of [Buffer.from('{"secret":"private-fixture"'), Buffer.from([34, 255, 34])])
    assert.equal(run(packet(bytes)).length, 0);
  for (const plaintext of [begin, cancel, { v: 2, key: '' }, { v: 1, key: 'not-a-key' }])
    assert.equal(run(frame(plaintext)).length, 0);
});

async function native(t, { file = entry, pilot = false, hostPilot = pilot, accept = true } = {}) {
  const child = spawn(process.execPath, [file, caller], {
    env: { ...env, SW_BROWSER_PILOT: hostPilot ? '1' : '0', SW_BROWSER_PILOT_SITE: 'ppm', TEST_ACCEPT: String(accept) },
    stdio: ['pipe', 'pipe', 'pipe', 'ipc']
  });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  const deliveries = [];
  child.on('message', value => deliveries.push(value));
  let errors = 0;
  child.stderr.on('data', data => { errors += data.length; });
  const closed = once(child, 'close');
  const chunks = child.stdout[Symbol.asyncIterator]();
  async function reply() {
    let data = Buffer.alloc(0);
    while (data.length < 4 || data.length < 4 + lengthOf(data)) {
      const { done, value } = await chunks.next();
      assert.equal(done, false);
      data = Buffer.concat([data, value]);
    }
    assert.equal(lengthOf(data), data.length - 4);
    return JSON.parse(data.toString('utf8', 4));
  }
  const channel = await connectChannel('extension', pilot, async key => {
    const first = frame(key);
    child.stdin.write(first.subarray(0, 2));
    child.stdin.write(first.subarray(2));
    return reply();
  });
  const send = (...packets) => child.stdin.write(Buffer.concat(packets.map(frame)));
  async function receive() {
    const packet = await reply();
    assert.deepEqual(Object.keys(packet).sort(), ['data', 'seq', 'v']);
    return channel.open(packet);
  }
  async function exchange(request, repeat = false) {
    const sealed = await channel.seal(request);
    if (repeat) send(sealed, sealed);
    else send(sealed);
    return receive();
  }
  async function commit(repeat = false) {
    const { challenge } = await exchange(pilot ? pilotBegin : begin);
    assert.match(challenge, /^[\w-]{43}$/);
    const { receipt } = await exchange({ op: 'prepare', challenge, view: pilot ? pilotView : view });
    assert.match(receipt, /^[\w-]{43}$/);
    return exchange({ op: 'commit', receipt }, repeat);
  }
  async function ended() {
    assert.ok((await chunks.next()).done);
    assert.deepEqual(await closed, [0, null]);
    assert.equal(errors, 0);
  }
  return { send, receive, exchange, commit, ended, deliveries, seal: channel.seal, disconnect: () => child.stdin.end() };
}

test('one native process streams a full exchange and flushes only one delivery', { timeout: 5000 }, async t => {
  const port = await native(t);
  assert.deepEqual(await port.commit(true), { ok: true, result });
  await port.ended();
  assert.deepEqual(port.deliveries, []);
});

test('closed channel on plaintext downgrade, corruption, extraneous keys, future or replayed sequence', { timeout: 5000 }, async t => {
  for (const mutate of [
    () => begin, packet => ({ ...packet, v: 2 }), packet => ({ ...packet, seq: 2 }),
    packet => ({ ...packet, site: begin.site }),
    packet => ({ ...packet, data: (packet.data[0] === 'A' ? 'B' : 'A') + packet.data.slice(1) })
  ]) {
    const port = await native(t);
    port.send(mutate(await port.seal(begin)));
    await port.ended();
  }
  const port = await native(t);
  const request = await port.seal(begin);
  port.send(request, request);
  assert.ok((await port.receive()).challenge);
  await port.ended();
  const other = await native(t);
  other.send(request);
  await other.ended();
});

test('demo and pilot keys cannot interoperate', { timeout: 5000 }, async t => {
  for (const pilot of [true, false]) {
    const port = await native(t, { pilot, hostPilot: !pilot });
    port.send(await port.seal(begin));
    await port.ended();
  }
});

// Copy only the host under test and its static dependencies. This substitute
// receiver reports invocations via the test child's IPC, never a desktop.
function pilotFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'soduwork-transport-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of ['extension', 'native']) mkdirSync(join(dir, name));
  for (const name of ['native/host.cjs', 'native/grant.cjs', 'extension/secure-channel.mjs', 'extension/selection.cjs', 'extension/adapters.json'])
    cpSync(join(__dirname, '..', name), join(dir, name));
  writeFileSync(join(dir, 'native', 'delivery.cjs'), `
    exports.deliver = async value => {
      process.send(value);
      return process.env.TEST_ACCEPT === 'true';
    };
  `);
  return join(dir, 'native', 'host.cjs');
}

test('pilot IPC needs a final release and relays only the identity and approved counts once', { timeout: 5000 }, async t => {
  const file = pilotFixture(t);
  for (const mode of ['disconnect', 'cancel', 'bad-ticket', 'refuse', 'approve']) {
    const port = await native(t, { file, pilot: true, accept: mode === 'approve' });
    const preview = await port.commit();
    assert.deepEqual(preview.result, pilotResult);
    assert.deepEqual(port.deliveries, []);
    const deliver = { op: 'deliver', ticket: preview.ticket };
    if (mode === 'disconnect') port.disconnect();
    else if (mode === 'cancel') assert.deepEqual(await port.exchange(cancel), { ok: true });
    else if (mode === 'bad-ticket') assert.deepEqual(await port.exchange({ ...deliver, ticket: 'foreign' }), denied);
    else assert.deepEqual(await port.exchange(deliver, true), mode === 'approve'
      ? { ok: true } : { ok: false, code: 'UNAVAILABLE' });
    await port.ended();
    assert.deepEqual(port.deliveries, ['refuse', 'approve'].includes(mode) ? [{ site: 'ppm', subject: 'A', result: pilotResult }] : []);
  }
});
