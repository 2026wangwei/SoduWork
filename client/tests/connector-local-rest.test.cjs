'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { preflight } = require('../main/connector-platform/declaration.cjs');
const local = require('../main/connector-platform/local-read.cjs');
const reads = require('../main/connector-platform/read-service.cjs');
const bytes = fs.readFileSync(path.resolve(__dirname, '../../docs/superpowers/plans/connector-platform/erp.connector.json'));
const credential = 'synthetic-fixture-key';
const { payload, serve } = require('./fixtures/connector-https.cjs');
const expected = { orders: [{ id: 71, status: 'PAID' }] };

function fixture(t, declaration = bytes) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'connector-local-'));
  const file = path.join(root, 'local.json');
  const policy = 'SODUWORK_CONNECTOR_LOCAL_POLICY';
  const digest = policy + '_SHA256';
  const original = new Map([policy, digest].map(name => [name, process.env[name]]));
  t.after(() => {
    for (const [name, value] of original) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  const { spec, report } = preflight(declaration);
  const { definition } = report;
  const row = { definition, slot: 'orders', target: 'https://archive.invalid', tool: 'list_orders',
    fields: ['status'], resources: [71], reviewer: 'operator', expiresAt: Date.now() + 300000 };
  function pin(source) {
    const text = typeof source === 'string' ? source : JSON.stringify(source);
    fs.writeFileSync(file, text, { mode: 0o600 });
    process.env[policy] = file;
    process.env[digest] = crypto.createHash('sha256').update(text).digest('hex');
  }
  pin({ version: 1, bindings: [row] });
  const source = { spec, definition };
  const approved = local.review(source);
  const controller = new AbortController();
  const request = { ...approved, caller: 'chat', signal: controller.signal, args: { limit: 1 } };
  const bind = (get = () => credential) => local.create({ ...source, policyRevision: approved.policyRevision, credential: get });
  return { file, row, pin, source, approved, bind, request, controller, revoke: () => fs.unlinkSync(file) };
}

function refused(code) {
  return err => err.message === code && err.code === code;
}

test('independent pinned policy fixes the exact declaration, origin, resources and visible fields', t => {
  const f = fixture(t);
  assert.equal(f.approved.slot, 'orders');
  assert.deepEqual(f.approved.fields, { list_orders: ['status'] });
  assert.equal(f.approved.resources, undefined);
  for (const change of [
    { definition: 'f'.repeat(64) }, { tool: 'other' }, { fields: ['id'] }, { fields: ['owner'] },
    { fields: [] }, { resources: [] }, { resources: ['71'] }, { resources: [71, 71] }, { reviewer: '' },
    { slot: 'bad slot' }, { expiresAt: Date.now() - 1 }, { allowWrites: true },
  ]) {
    f.pin({ version: 1, bindings: [{ ...f.row, ...change }] });
    assert.throws(() => local.review(f.source), refused('AUTH_POLICY_REQUIRED'));
  }
  for (const target of ['http://archive.invalid', 'https://127.0.0.1', 'https://[::1]', 'https://archive.invalid/',
    'https://u@archive.invalid', 'https://archive.invalid:8443', 'https://archive.invalid/?key',
    'https://archive.invalid/../api', 'https://metadata.google.internal']) {
    f.pin({ version: 1, bindings: [{ ...f.row, target }] });
    assert.throws(() => local.review(f.source), refused('AUTH_POLICY_REQUIRED'));
  }
  f.pin({ version: 1, bindings: [f.row, f.row] });
  assert.throws(() => local.review(f.source), refused('AUTH_POLICY_REQUIRED'));
  f.pin('{"version":1,"version":1,"bindings":[' + JSON.stringify(f.row) + ']}');
  assert.throws(() => local.review(f.source), refused('AUTH_POLICY_REQUIRED'));
  f.pin({ version: 1, bindings: [f.row] });
  fs.appendFileSync(f.file, ' ');
  assert.throws(() => local.review(f.source), refused('AUTH_POLICY_REQUIRED'));
  f.pin({ version: 1, bindings: [f.row] });
  f.source.spec.tools[0].http.path = '/other';
  assert.throws(() => f.bind(), refused('AUTH_POLICY_REQUIRED'));
  f.revoke();
  assert.throws(() => local.review(f.source), refused('AUTH_POLICY_REQUIRED'));
});

test('policy or credential drift cannot inherit the previous authority', t => {
  const f = fixture(t);
  const binding = f.bind();
  assert.equal(binding.current(), true);
  f.pin({ version: 1, bindings: [{ ...f.row, target: 'https://other.invalid' }] });
  assert.equal(binding.current(), false);
  assert.throws(() => f.bind(), refused('STALE_BINDING'));
  for (const key of ['', 42, 'invalid', 'Bearer ' + credential, credential + '\r\nX-Override: test', '字'.repeat(20)])
    assert.equal(local.validCredential(key), false);
});

async function chat(t, f) {
  const { calls, lookups } = await serve(t);
  let accesses = 0;
  const driver = f.bind(() => { accesses++; return credential; });
  const signal = f.controller.signal;
  const directory = { acquire: () => ({ spec: f.source.spec, signal }) };
  const service = reads.create({ directory });
  t.after(() => service.close());
  const owner = 'b'.repeat(32);
  const approval = { ...f.approved, owner, caller: 'chat', installationId: 'own-install', instanceId: 'own-instance',
    revision: 'instance-1', approved: true };
  service.bind({ ...approval, ...driver, signal, review: { ...approval, readOnly: true },
    consent: { ...approval, grantRevision: 'grant-1' } });
  const { reader } = service.open({ owner, caller: 'chat', sessionId: 'chat-1', turnId: 'turn-1',
    current: () => true, signal, text: '查询最近一笔订单的状态' });
  const target = { slot: 'orders', tool: 'list_orders' };
  assert.equal((await reader.search('订单')).value[0].tool, target.tool);
  assert.equal((await reader.describe(target)).ok, true);
  assert.equal(accesses, 0);
  assert.deepEqual(lookups, []);
  const page = await reader.call({ ...target, args: { limit: 1 } });
  assert.equal(page.ok, true, page.code);
  assert.deepEqual(page.value.rows[0].data, { status: 'PAID' });
  assert.match(page.value.rows[0].ref, /^row_/);
  assert.doesNotMatch(JSON.stringify(page), /not-visible|synthetic-fixture|archive\.invalid|"id"/);
  assert.deepEqual(await reader.result(page.value.resultRef), page);
  assert.deepEqual(lookups, ['archive.invalid']);
  assert.equal(accesses, 1);
  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.equal(call.method, 'GET');
  assert.equal(call.path, '/orders?limit=1');
  assert.equal(call.sni, 'archive.invalid');
  assert.equal(call.headers.host, 'archive.invalid');
  assert.equal(call.headers.authorization, 'Bearer ' + credential);
  assert.equal(call.headers.cookie, undefined);
  f.revoke();
  assert.equal((await reader.result(page.value.resultRef)).code, 'SCOPE_DENIED');
  assert.equal(calls.length, 1);
}

test('a normal chat resolves the reviewed ERP, dispatches once over TLS and revokes cached rows', async t => {
  await chat(t, fixture(t));
});

test('required private columns remain available for host validation but never reach the agent', async t => {
  const spec = JSON.parse(bytes);
  spec.tools[0].output.fields.owner = { type: 'string', required: true };
  spec.tools[0].output.expose.push('owner');
  await chat(t, fixture(t, Buffer.from(JSON.stringify(spec))));
});

test('pin checks, cancellation and invalid arguments stop before any network operation', async t => {
  const f = fixture(t);
  const driver = f.bind();
  const transport = t.mock.method(https, 'request', () => assert.fail('No network'));
  for (const change of [{ caller: 'task' }, { signal: AbortSignal.abort() }, { slot: 'other' }, { definition: 'other' },
    { tool: 'other' }, { reviewRevision: 'other' }, { policyRevision: 'other' }])
    await assert.rejects(driver.execute({ ...f.request, ...change }), refused('SCOPE_DENIED'));
  for (const args of [{ limit: 11 }, { limit: -1 }, { limit: '1' }, { limit: 1, url: f.row.target }])
    await assert.rejects(driver.execute({ ...f.request, args }), refused('INVALID_ARGUMENT'));
  f.revoke();
  await assert.rejects(driver.execute(f.request), refused('SCOPE_DENIED'));
  assert.equal(transport.mock.callCount(), 0);
});

for (const scenario of ['mixed DNS', 'wrong certificate host', 'revoked during lookup']) {
  test(scenario + ' cannot release a credential', async t => {
    const f = fixture(t);
    if (scenario === 'wrong certificate host') {
      f.pin({ version: 1, bindings: [{ ...f.row, target: 'https://other.invalid' }] });
      f.approved = local.review(f.source);
    }
    const options = {};
    if (scenario === 'mixed DNS') options.extra = [{ address: '127.0.0.1', family: 4 }];
    if (scenario === 'revoked during lookup') options.beforeLookup = f.revoke;
    const { calls, lookups } = await serve(t, null, options);
    let accesses = 0;
    const driver = local.create({ ...f.source, policyRevision: f.approved.policyRevision,
      credential() { accesses++; return credential; } });
    await assert.rejects(driver.execute({ ...f.request, ...f.approved }), refused('SCOPE_DENIED'));
    assert.equal(lookups.length, 1);
    assert.equal(calls.length, 0);
    assert.equal(accesses, 0);
  });
}

test('response faults, tampering and resource violations never return previews or retry', async t => {
  const f = fixture(t);
  let respond;
  const { calls } = await serve(t, res => respond(res));
  const driver = f.bind();
  const cases = [
    ['SCOPE_DENIED', res => res.writeHead(302, { Location: 'https://redirect.invalid/' }).end()],
    ['AUTH_REQUIRED', res => res.writeHead(401).end()],
    ['SCOPE_DENIED', res => res.writeHead(403).end()],
    ['OUTCOME_UNKNOWN', res => res.writeHead(202).end()],
    ['OUTCOME_UNKNOWN', res => res.destroy()],
    ['SCHEMA_CHANGED', res => res.writeHead(200, { 'Content-Type': 'text/plain' }).end('{}')],
    ['SCHEMA_CHANGED', res => res.writeHead(200, { 'Content-Type': 'application/json;charset="UTF-8' }).end('{}')],
    ['SCHEMA_CHANGED', res => res.writeHead(200, { 'Content-Encoding': 'gzip' }).end('{}')],
    ['SCHEMA_CHANGED', res => res.end('{"orders":[],"\\u006frders":[]}')],
    ['LIMIT_EXCEEDED', res => res.writeHead(200, { 'Content-Length': '1048577' }).end()],
    ['LIMIT_EXCEEDED', res => res.end('['.repeat(33) + ']'.repeat(33))],
    ['LIMIT_EXCEEDED', { orders: [...payload.orders, ...payload.orders] }],
    ['SCHEMA_CHANGED', { orders: [{ id: '71', status: 'PAID' }] }],
    ['SCOPE_DENIED', { orders: [{ id: 72, status: 'PAID' }] }],
    ['RESULT_MISMATCH', { orders: [{ id: 71, status: credential }] }],
    ['RESULT_MISMATCH', { orders: [{ id: 71, status: Buffer.from(credential).toString('base64') }] }],
    ['RESULT_MISMATCH', { orders: [{ id: 71, status: 'PAID', hidden: credential }] }],
  ];
  for (const [i, [code, answer]] of cases.entries()) {
    respond = typeof answer === 'function' ? answer : res => res.end(JSON.stringify(answer));
    await assert.rejects(driver.execute(f.request), refused(code), 'case ' + i);
    assert.equal(calls.length, i + 1);
  }
});

test('a mutable source cannot redirect a previously approved request', async t => {
  const f = fixture(t);
  const { calls } = await serve(t);
  const driver = f.bind();
  f.source.spec.tools[0].http.path = '/other';
  const result = await driver.execute(f.request);
  assert.deepEqual(result, expected);
  assert.equal(calls[0].path, '/orders?limit=1');
});

test('a stale credential callback cannot send a request or expose its private error', async t => {
  const f = fixture(t);
  const { calls } = await serve(t);
  const driver = f.bind(() => { throw Object.assign(Error(credential), { code: 'STALE_BINDING' }); });
  await assert.rejects(driver.execute(f.request), refused('STALE_BINDING'));
  const revoked = f.bind(() => { f.revoke(); return credential; });
  await assert.rejects(revoked.execute(f.request), refused('SCOPE_DENIED'));
  assert.equal(calls.length, 0);
});

test('a deadline after dispatch reports uncertain delivery without retrying', async t => {
  const f = fixture(t);
  const deadline = new AbortController();
  const { calls } = await serve(t, () => deadline.abort());
  t.mock.method(AbortSignal, 'timeout', ms => {
    assert.equal(ms, 15000);
    return deadline.signal;
  });
  await assert.rejects(f.bind().execute(f.request), refused('OUTCOME_UNKNOWN'));
  assert.equal(calls.length, 1);
});

test('a late or cancelled reply cannot survive revocation', async t => {
  const f = fixture(t);
  const { calls } = await serve(t, res => {
    if (calls.length === 1) f.controller.abort();
    else f.revoke();
    res.end(JSON.stringify(payload));
  });
  const driver = f.bind();
  await assert.rejects(driver.execute(f.request), refused('SCOPE_DENIED'));
  await assert.rejects(driver.execute({ ...f.request, signal: new AbortController().signal }), refused('SCOPE_DENIED'));
  assert.equal(calls.length, 2);
});
