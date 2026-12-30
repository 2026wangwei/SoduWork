'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { enable, desktop } = require('./fixtures/connector-binding-host.cjs');
const { connectionScope } = require('../main/platform-connections/runtime.cjs');

const target = { slot: 'ppm', tool: 'product_list' };
const call = { ...target, args: {} };

function identity(uid) {
  const iat = Math.floor(Date.now() / 1000);
  const claims = { typ: 'device', cid: 'fixture-device', uid, iat, exp: iat + 3600 };
  return { hub: 'https://hub.example.invalid', clientId: claims.cid, secret: randomUUID(),
    session: Buffer.from(JSON.stringify(claims)).toString('base64url') + '.' + '0'.repeat(64) };
}

async function setup(t, local = false, file) {
  enable(t);
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'binding-')));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const choice = { ...target, fields: ['name', 'status'], instanceId: 'hidden-instance', revision: 'private-revision',
    policyRevision: 'private-policy', reviewRevision: 'private-review', label: 'Matrix', environment: 'test',
    connectionName: 'PPM (2)', expiresAt: Date.now() + 600000 };
  const value = { resultRef: randomUUID(), rows: [{ ref: randomUUID(), data: { name: 'Atlas', status: 'ACTIVE' } }] };
  const ticket = randomUUID();
  const seen = [], dialogs = [];
  const state = { app: { getPath: () => root }, identity: identity('alice'), login: new AbortController(),
    file: local ? 'erp.connector.json' : file, confirm: options => { dialogs.push(options); return 1; },
    async request(actor, url, options) {
      const method = url.split('/').at(-1);
      const body = JSON.parse(options.body);
      seen.push(method);
      assert.equal(url, state.identity.hub + '/api/v1/connector-reads/' + method);
      assert.equal(options.noAuthReplay, true);
      assert.equal(options.redirect, 'error');
      assert.equal(options.credentials, 'omit');
      assert.equal(options.headers['X-Device-Key'], method === 'open' ? actor.secret : undefined);
      assert.ok(!options.body.includes(actor.secret));
      if (state.override) {
        const response = await state.override(method, body, options.signal);
        if (response) return response;
      }
      if (method === 'resolve') {
        assert.deepEqual(Object.keys(body).sort(), ['definition', 'installationId']);
        return Response.json({ ok: true, items: [{ ...choice, connectionName: undefined }, choice] });
      }
      if (method === 'open') {
        assert.equal(body.reviewRevision, choice.reviewRevision);
        return Response.json({ ok: true, ticket, expiresAt: Date.now() + 60000 });
      }
      assert.equal(body.ticket, ticket);
      if (method === 'result') assert.equal(body.resultRef, value.resultRef);
      if (method === 'close') return Response.json({ ok: true });
      return Response.json({ ok: true, value });
    } };
  const shell = desktop(t, state);
  const { installationId, definition } = await shell.install();
  const owner = connectionScope(state.identity);
  const input = { installationId };
  const review = () => shell.invoke('bindingReview', input);
  async function consent(extra = {}) {
    const row = await review();
    assert.ok(row.ok, row.code);
    assert.equal(row.choices.length, 1);
    return { ticket: row.ticket, id: row.choices[0].id, ...extra };
  }
  const confirm = data => shell.invoke('bindingConfirm', data);
  const grant = async extra => {
    const saved = await confirm(await consent(extra));
    assert.ok(saved.ok, saved.code);
  };
  const open = () => shell.service().open({ owner, caller: 'chat', text: local ? '查订单' : '查 PPM 产品',
    sessionId: 'session', turnId: randomUUID(), signal: state.login.signal, current: () => true });
  return { ...shell, input, root, owner, definition, state, choice, seen, dialogs, value, ticket, review, consent,
    confirm, grant, open, list: async () => (await shell.invoke('list')).items?.[0] };
}

test('missing policy and user login are distinct, with only a valid unambiguous provider hint', async t => {
  const f = await setup(t);
  f.state.override = () => new Response('', { status: 404 });
  assert.deepEqual(await f.review(), { ok: false, code: 'AUTH_POLICY_REQUIRED' });
  for (const keys of [['managed:a'], ['managed:' + 'a'.repeat(64)], ['managed:other', 'managed:a'], ['bad']]) {
    f.state.override = () => Response.json({ ok: false, code: 'AUTH_REQUIRED', message: 'private',
      providers: keys.map(provider => ({ provider })) });
    assert.deepEqual(await f.review(), { ok: false, code: 'AUTH_REQUIRED',
      ...(keys.length === 1 && keys[0].startsWith('managed:') ? { provider: keys[0] } : {}) });
  }
  assert.equal(f.open(), null);
  assert.equal(f.dialogs.length, 0);
});

test('consent is single-use, page-bound, and excludes secrets and renderer-provided policy', async t => {
  const f = await setup(t);
  for (const extra of [{ fields: ['unresolvedBugCount'] }, { personalKey: 'localOnly' }, { approved: true }]) {
    const args = await f.consent(extra);
    assert.equal((await f.confirm(args)).code, 'INVALID_ARGUMENT');
    assert.equal((await f.confirm(args)).code, 'STALE_REVIEW');
  }
  const first = await f.consent();
  f.sender.emit('did-navigate');
  assert.equal((await f.confirm(first)).code, 'STALE_REVIEW');
  assert.equal(f.dialogs.length, 0);
  f.state.confirm = () => 0;
  assert.equal((await f.confirm(await f.consent())).code, 'CANCELLED');
  assert.equal(f.open(), null);
});

for (const change of ['revoke', 'cancel', 'replace', 'navigation', 'policy', 'account', 'session']) {
  test('an outstanding native confirmation cannot survive ' + change, async t => {
    const f = await setup(t);
    const args = await f.consent();
    const previous = f.state.identity;
    f.state.confirm = async () => {
      if (change === 'revoke') await f.invoke('bindingRevoke', f.input);
      if (change === 'cancel') await f.invoke('bindingCancel', args);
      if (change === 'replace') await f.invoke('bindingCancel', await f.consent());
      if (change === 'navigation') f.sender.emit('did-navigate');
      if (change === 'policy') f.choice.reviewRevision = 'replaced';
      if (change === 'account') f.state.identity = identity('bob');
      if (change === 'session') f.state.login = new AbortController();
      return 1;
    };
    assert.equal((await f.confirm(args)).code, 'STALE_REVIEW');
    f.state.identity = previous;
    assert.equal((await f.list()).binding, undefined);
  });
}

test('a second concurrent call consumes no lease and does not destroy the first page or the next turn', async t => {
  const f = await setup(t);
  await f.grant();
  const { reader, cleanup } = f.open();
  const replies = await Promise.all([reader.call(call), reader.call(call)]);
  assert.equal(replies.filter(r => r.code === 'LIMIT_EXCEEDED').length, 1);
  const first = replies.find(r => r.ok);
  assert.ok(first);
  assert.deepEqual(await reader.result(first.value.resultRef), first);
  assert.deepEqual(f.seen, ['resolve', 'resolve', 'open', 'call', 'result']);
  const transcript = JSON.stringify([first, await f.list(), f.dialogs]);
  for (const key of [f.ticket, f.value.resultRef, f.value.rows[0].ref, f.choice.instanceId, f.choice.revision,
    f.choice.reviewRevision, f.choice.policyRevision, f.state.identity.secret]) assert.ok(!transcript.includes(key));
  cleanup();
  assert.equal(f.seen.at(-1), 'close');
  assert.ok((await f.open().reader.describe(target)).ok);
});

test('a revoked explicit slot cannot fall through to an older resolver', async t => {
  const f = await setup(t);
  await f.grant();
  assert.ok(f.open().reader);
  await f.invoke('bindingRevoke', f.input);
  assert.equal(f.service().matches(f.owner, '查 #ppm 产品'), true);
  assert.equal(f.service().open({ owner: f.owner, caller: 'chat', text: '查 #ppm 产品',
    sessionId: 'session', turnId: 'turn', signal: f.state.login.signal, current: () => true }).code, 'SCOPE_DENIED');
  assert.equal(f.service().matches(f.owner, '查 #unrelated 产品'), false);
  assert.equal(f.open(), null);
});

test('disabled and reloaded readers retain named routing without reusing a grant or opening the old bridge', async t => {
  const f = await setup(t);
  await f.grant();
  const old = f.open().reader;
  const original = f.service();
  const directory = f.context.get('soduWorkConnectorDefinitions');
  const handle = { adapterId: 'pi', nativeSessionId: 'native', sessionId: 'chat' };
  const native = { ref: 'view', sessionId: 'native', inFlight: () => true,
    snapshot: () => ({ execution: { turnQueue: { activeQueueId: 'current' } },
      accessPolicy: { revision: 1, mode: 'standard' } }) };
  const readers = f.reader({ identity: f.state.identity, identityOf: f.identityOf,
    signalOf: f.signalOf, allowed: () => true, getHandle: () => handle });
  const pi = readers({ adapterId: 'pi', supportsReader: true, getNative: () => native });
  let legacy = 0;
  const prepare = text => require('../main/pi-session/connector-turn.cjs').prepare({
    ...pi, resolveConnectors: async () => { legacy++; return null; },
  }, () => false, [], { text, turn: { interactiveConnectors: true } });
  const question = '#ppm 请汇总产品清单';
  const filtered = '查 #ppm 账号：小王 的项目';
  assert.equal(require('../main/connector-platform/read-index.cjs').intent(filtered), undefined);
  assert.ok((await prepare(filtered)).blocked);
  assert.equal(legacy, 0);
  const before = f.seen.slice();
  f.plugins.setEnabled('connector-reads', false);
  await f.plugins.idle();
  assert.ok(!f.service());
  assert.equal((await f.list()).binding.active, false);
  assert.equal((await f.review()).code, 'DISABLED');
  assert.equal((await old.search('产品')).code, 'SCOPE_DENIED');
  assert.ok((await prepare(question)).blocked);
  assert.ok((await prepare(filtered)).blocked);
  assert.ok(!(await prepare('你好')).blocked);
  assert.equal(legacy, 0);
  await prepare('查询最近的邮件');
  assert.equal(legacy, 1);
  handle.adapterId = 'dsh';
  const runner = readers({ adapterId: 'dsh', getNative: () => native });
  assert.equal(runner.matchConnectorReader(question), true);
  assert.equal(runner.matchConnectorReader(filtered), true);
  assert.equal(runner.matchConnectorReader('查 #other 产品'), false);
  handle.adapterId = 'pi';
  assert.ok((await f.invoke('bindingRevoke', f.input)).ok);
  assert.ok((await prepare(question)).blocked);
  f.plugins.setEnabled('connector-reads', true);
  await f.plugins.idle();
  assert.ok(f.service() && f.service() !== original);
  assert.equal(f.context.get('soduWorkConnectorDefinitions'), directory);
  assert.ok((await prepare(question)).blocked);
  assert.equal(legacy, 1);
  assert.deepEqual(f.seen, before);
  await f.grant();
  const fresh = await prepare(question);
  assert.ok(fresh.reader);
  fresh.cleanup();
  assert.equal((await old.search('产品')).code, 'SCOPE_DENIED');
  f.plugins.setEnabled('connector-reads', false);
  assert.ok((await f.invoke('remove', f.input)).ok);
  assert.deepEqual((await f.invoke('list')).items, []);
});

test('a saved opt-out survives restart before the first read and respects account ownership', async t => {
  const f = await setup(t);
  await f.grant();
  f.state.pluginStateFile = path.join(f.root, 'desktop-plugins.json');
  const first = desktop(t, f.state);
  first.plugins.setEnabled('connector-reads', false);
  await first.plugins.dispose();
  await first.context.stop();
  const second = desktop(t, f.state);
  await second.plugins.idle();
  assert.ok(!second.service());
  const registry = second.context.get('soduWorkConnectorBindings');
  const question = '#ppm 请汇总产品清单';
  assert.equal(registry.reserved(f.owner, question), true);
  assert.equal(registry.reserved(f.owner, '查 ＃ＰＰＭ 账号：小王 的项目'), true);
  f.state.identity = identity('bob');
  assert.equal(registry.reserved(connectionScope(f.state.identity), question), false);
  assert.throws(() => registry.reserved(f.owner, question), { code: 'SCOPE_DENIED' });
  assert.deepEqual((await second.invoke('list')).items, []);
  assert.deepEqual(f.seen, ['resolve', 'resolve']);
});

test('plugin reload invalidates consent already under review without dropping the directory', async t => {
  const f = await setup(t);
  const data = await f.consent();
  f.plugins.reload('connector-reads');
  await f.plugins.idle();
  assert.equal((await f.confirm(data)).code, 'STALE_REVIEW');
  assert.equal((await f.list()).binding, undefined);
  assert.deepEqual(f.dialogs, []);
});

test('turn cancellation and an unknown tool do not retire a saved binding', async t => {
  const f = await setup(t);
  await f.grant();
  const { reader, cleanup } = f.open();
  assert.equal((await reader.describe({ ...target, tool: 'unknown' })).code, 'SCOPE_DENIED');
  const action = reader.search('产品');
  cleanup();
  assert.equal((await action).code, 'SCOPE_DENIED');
  assert.ok((await f.open().reader.search('产品')).ok);
});

test('changed policy or expired subject stops the turn and blocks automatic fallback', async t => {
  const f = await setup(t);
  await f.grant();
  f.choice.policyRevision = 'changed';
  assert.equal((await f.open().reader.describe(target)).code, 'STALE_BINDING');
  assert.equal((await f.list()).binding.active, false);
  assert.equal(f.open().code, 'SCOPE_DENIED');
  assert.ok(!f.seen.includes('open'));
});

for (const change of ['revoke', 'remove', 'logout', 'lock', 'result', 'disable', 'reload']) {
  test('an in-flight result is discarded on ' + change, async t => {
    const f = await setup(t);
    await f.grant();
    const { reader } = f.open();
    const first = await reader.call(call);
    assert.ok(first.ok);
    f.state.override = async method => {
      if (method !== 'result') return;
      if (change === 'revoke') await f.invoke('bindingRevoke', f.input);
      if (change === 'remove') await f.invoke('remove', f.input);
      if (change === 'logout') f.state.login.abort();
      if (change === 'lock') f.state.locked = true;
      if (change === 'result') f.value.rows[0].data.status = 'CHANGED';
      if (change === 'disable') f.plugins.setEnabled('connector-reads', false);
      if (change === 'reload') f.plugins.reload('connector-reads');
    };
    const reply = await reader.result(first.value.resultRef);
    assert.equal(reply.code, change === 'result' ? 'RESULT_MISMATCH' : 'SCOPE_DENIED');
    assert.equal(reply.value, undefined);
    if (change === 'revoke' || change === 'remove') assert.equal(f.open(), null);
  });
}

for (const name of ['session', 'secret', 'ticket', 'resultRef', 'rowRef']) {
  test('never publish a reflected ' + name, async t => {
    const f = await setup(t);
    await f.grant();
    const proofs = { ...f.state.identity, ticket: f.ticket, resultRef: f.value.resultRef, rowRef: f.value.rows[0].ref };
    f.value.rows[0].data.name = 'prefix ' + proofs[name];
    assert.equal((await f.open().reader.call(call)).code, 'RESULT_MISMATCH');
    assert.equal(f.seen.at(-1), 'close');
  });
}

test('partial and contradictory Hub replies never reach the Agent', async t => {
  const f = await setup(t);
  await f.grant();
  for (const status of [202, 206, 200]) {
    f.state.override = method => method === 'call' && Response.json({ ok: true, value: f.value,
      ...(status === 200 ? { code: 'SCOPE_DENIED' } : {}) }, { status });
    const reply = await f.open().reader.call(call);
    assert.equal(reply.code, status === 200 ? 'RESULT_MISMATCH' : 'OUTCOME_UNKNOWN');
    assert.equal(f.seen.at(-1), 'close');
  }
});

test('a malformed projected row or an uncertain dispatch is never retried or cached', async t => {
  const f = await setup(t);
  await f.grant();
  f.value.rows[0].data.extra = 'hidden';
  assert.equal((await f.open().reader.call(call)).code, 'RESULT_MISMATCH');
  f.state.override = method => { if (method === 'call') throw Error('untrusted detail'); };
  assert.deepEqual(await f.open().reader.call(call), { ok: false, code: 'OUTCOME_UNKNOWN', action: 'stop' });
  assert.equal(f.seen.filter(m => m === 'call').length, 2);
  assert.equal(f.seen.filter(m => m === 'close').length, 2);
});

function localPolicy(t, f) {
  const file = path.join(f.root, 'policy.json');
  for (const name of ['SODUWORK_CONNECTOR_LOCAL_POLICY', 'SODUWORK_CONNECTOR_LOCAL_POLICY_SHA256']) {
    const old = process.env[name];
    delete process.env[name];
    t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
  }
  return () => {
    const bytes = JSON.stringify({ version: 1, bindings: [{ definition: f.definition, slot: 'orders',
      target: 'https://erp.example.invalid', tool: 'list_orders', fields: ['status'], resources: [91],
      reviewer: 'fixture', expiresAt: Date.now() + 600000 }] });
    fs.writeFileSync(file, bytes);
    process.env.SODUWORK_CONNECTOR_LOCAL_POLICY = file;
    process.env.SODUWORK_CONNECTOR_LOCAL_POLICY_SHA256 = createHash('sha256').update(bytes).digest('hex');
  };
}

test('a local key stays encrypted and scoped, policy withdrawal retires existing reads', async t => {
  const f = await setup(t, true);
  const publish = localPolicy(t, f);
  assert.equal((await f.review()).code, 'AUTH_POLICY_REQUIRED');
  publish();
  const personalKey = randomUUID();
  await f.grant({ personalKey });
  const saved = path.join(f.root, 'platform-connections', 'reader-bindings', f.owner + '.bin');
  assert.ok(!fs.readFileSync(saved, 'utf8').includes(personalKey));
  assert.ok(!JSON.stringify([f.dialogs, await f.list()]).includes(personalKey));
  const first = f.open();
  assert.ok((await first.reader.search('订单')).ok);
  f.state.login.abort();
  f.state.login = new AbortController();
  assert.equal((await first.reader.search('订单')).ok, false);
  const next = f.open();
  assert.ok(next.reader);
  fs.unlinkSync(process.env.SODUWORK_CONNECTOR_LOCAL_POLICY);
  assert.equal((await next.reader.search('订单')).ok, false);
  assert.equal(f.open().code, 'SCOPE_DENIED');
  assert.equal((await f.list()).binding.active, false);
  assert.deepEqual(f.seen, []);
});

test('policy change during review and a locked key store both fail closed without affecting ordinary greetings', async t => {
  const f = await setup(t, true);
  const publish = localPolicy(t, f);
  publish();
  const extra = { personalKey: randomUUID() };
  f.state.confirm = () => { fs.unlinkSync(process.env.SODUWORK_CONNECTOR_LOCAL_POLICY); return 1; };
  assert.equal((await f.confirm(await f.consent(extra))).code, 'AUTH_POLICY_REQUIRED');
  f.state.confirm = () => 1;
  publish();
  await f.grant(extra);
  f.state.locked = true;
  assert.equal(f.service().matches(f.owner, '你好'), false);
  assert.equal((await f.invoke('list')).code, 'STORAGE_UNAVAILABLE');
  f.state.locked = false;
  assert.ok(f.open().reader);
});

const bugs = (ref, status = ['OPEN', 'PROCESSING']) =>
  ({ slot: 'ppm', tool: 'bug_list', ref, args: { status } });
const detail = ref => ({ slot: 'ppm', tool: 'bug_detail', ref, args: {} });

async function graph(t, grant = true) {
  const f = await setup(t, false, 'ppm.connector.json');
  f.choice.related = { bug_list: ['code', 'status'], bug_detail: ['code', 'priority'] };
  if (grant) await f.grant();
  const logical = { adapterId: 'pi', sessionId: 'public', nativeSessionId: 'native' };
  const queue = {}, accessPolicy = { revision: 1, mode: 'standard' };
  const native = { sessionId: 'native', ref: 'fixture-chat', inFlight: () => true,
    snapshot: () => ({ execution: { turnQueue: queue }, accessPolicy }) };
  const { resolveAgentReader } = f.reader({ app: f.state.app, identity: f.state.identity, identityOf: f.identityOf,
    signalOf: f.signalOf, getHandle: () => logical, allowed: () => true })({
    adapterId: 'pi', supportsReader: true, getNative: () => native });
  const calls = [], products = [], results = new Map();
  const flags = {};
  let count = 0, proof;
  function open(text = '查询 #ppm 产品', previous = queue.activeQueueId) {
    queue.previousCompletedId = previous;
    queue.activeQueueId = randomUUID();
    return resolveAgentReader({ text, submissionId: '' });
  }
  f.state.override = async (method, body) => {
    if (method === 'resolve') return;
    if (method === 'open') {
      assert.deepEqual(body.related, f.choice.related);
      count++;
      proof = randomUUID();
      return Response.json({ ok: true, ticket: proof, expiresAt: Date.now() + 60000 });
    }
    assert.equal(body.ticket, proof);
    if (method === 'close') return Response.json({ ok: true });
    if (method === 'result') return Response.json({ ok: true, value: results.get(body.resultRef) });
    calls.push(body);
    const row = (tag, data) => ({ ref: randomUUID(), anchor: tag.repeat(64), data });
    let rows;
    if (body.tool === 'product_list') {
      assert.equal(body.ref, undefined);
      assert.equal(body.args, undefined);
      const first = row('a', { name: 'Atlas', status: 'ACTIVE' });
      const second = row('b', { name: 'River', status: 'ACTIVE' });
      products.push(second.ref);
      if (count === 1) rows = [first, second];
      else rows = flags.missing ? [first] : [second, first];
    } else if (body.tool === 'bug_list') {
      assert.equal(body.ref, products.at(-1));
      assert.deepEqual(body.args, { status: ['OPEN', 'PROCESSING'] });
      rows = [row('c', { code: 'B-17', status: flags.wrong ? 'CLOSED' : 'OPEN' })];
    } else {
      assert.equal(body.tool, 'bug_detail');
      assert.deepEqual(body.args, {});
      rows = [{ data: { code: 'B-17', priority: 'high' } }];
    }
    if (flags.reply) await flags.reply(rows, body);
    const value = { rows, resultRef: randomUUID() };
    results.set(value.resultRef, value);
    return Response.json({ ok: true, value });
  };
  return { ...f, open, flags, logical, native, queue, accessPolicy, calls, products };
}

test('managed consent rejects partial, unknown and changed related field grants', async t => {
  const f = await graph(t, false);
  const good = structuredClone(f.choice.related);
  for (const malformed of [undefined, {}, { bug_list: ['code'] }, { ...good, other: ['name'] },
    { ...good, bug_list: [] }, { ...good, bug_detail: ['id'] }, { ...good, bug_detail: ['code', 'code'] }]) {
    f.choice.related = malformed;
    assert.equal((await f.review()).code, 'SCOPE_DENIED');
  }
  f.choice.related = good;
  const args = await f.consent();
  f.state.confirm = () => { f.choice.related.bug_list = ['code']; return 1; };
  assert.equal((await f.confirm(args)).code, 'STALE_REVIEW');
  assert.equal((await f.list()).binding, undefined);
  assert.equal(f.calls.length, 0);
});

test('a new turn revalidates by object across reordering, using a new ticket and preserving filters', async t => {
  const f = await graph(t);
  const first = f.open();
  const page = await first.reader.call(call);
  const ref = page.value.rows[1].ref;
  const issues = await first.reader.call(bugs(ref));
  const bug = issues.value.rows[0].ref;
  first.cleanup();
  const second = f.open('查看第 1 条');
  assert.equal((await second.reader.result(issues.value.resultRef)).code, 'REF_EXPIRED');
  const reply = await second.reader.call(detail(bug));
  assert.deepEqual(reply.value.rows, [{ data: { code: 'B-17', priority: 'high' } }]);
  assert.deepEqual(f.calls.map(r => r.tool), ['product_list', 'bug_list', 'product_list', 'bug_list', 'bug_detail']);
  assert.notEqual(f.calls[1].ref, f.calls[3].ref);
  assert.notEqual(f.calls[1].ticket, f.calls[3].ticket);
  assert.ok(!JSON.stringify(f.calls).includes(bug));
  assert.equal((await second.reader.result(reply.value.resultRef)).ok, true);
  assert.equal(f.calls.length, 5);
  second.cleanup();
});

test('no identifier, forged relationship or duplicate selection can reach a linked endpoint', async t => {
  const f = await graph(t);
  const turn = f.open();
  const { reader } = turn;
  const page = (await reader.call(call)).value;
  const ref = page.rows[1].ref;
  for (const [request, code] of [
    [detail(ref), 'REF_CONFLICT'], [bugs(f.products[0]), 'REF_CONFLICT'],
    [bugs('row_' + randomUUID()), 'REF_EXPIRED'], [bugs(ref, []), 'INVALID_ARGUMENT'],
    [bugs(ref, ['OPEN', 'OPEN']), 'INVALID_ARGUMENT'], [bugs(ref, ['other']), 'INVALID_ARGUMENT'],
    [{ ...bugs(ref), args: { productId: 71 } }, 'REF_CONFLICT'],
    [{ ...call, tool: 'bug_list', args: { productId: 71 } }, 'REF_REQUIRED'],
  ]) assert.equal((await reader.call(request)).code, code);
  assert.equal(f.calls.length, 1);
  const first = await reader.call(bugs(ref));
  const repeated = await reader.call(bugs(ref, ['PROCESSING', 'OPEN']));
  assert.equal(repeated.code, 'LIMIT_EXCEEDED');
  assert.deepEqual(await reader.result(first.value.resultRef), first);
  assert.equal(f.calls.length, 2);
});

for (const condition of ['missing', 'revoked', 'replaced', 'policy', 'different chat', 'changed native id',
  'intervening turn', 'cancelled', 'intervening greeting', 'wrong source', 'invalid filters']) {
  test('a prior row cannot authorize a child after ' + condition, async t => {
    const f = await graph(t);
    const first = f.open();
    const page = await first.reader.call(call);
    const ref = page.value.rows[1].ref;
    first.cleanup();
    if (condition === 'missing') f.flags.missing = true;
    if (condition === 'revoked') await f.invoke('bindingRevoke', f.input);
    if (condition === 'replaced') await f.grant();
    if (condition === 'policy') f.accessPolicy.revision++;
    if (condition === 'different chat') f.logical.sessionId = 'another';
    if (condition === 'changed native id') f.logical.nativeSessionId = f.native.sessionId = 'new';
    if (condition === 'intervening turn') f.queue.activeQueueId = 'unrelated';
    if (condition === 'cancelled') f.queue.activeQueueId = '';
    if (condition === 'intervening greeting') assert.equal(f.open('你好'), null);
    const blocked = ['intervening turn', 'cancelled', 'revoked', 'replaced'].includes(condition);
    const next = f.open(blocked ? '查第二条' : '查询 #ppm 缺陷');
    if (blocked) assert.equal(next.code, 'SCOPE_DENIED');
    else {
      const filters = condition === 'invalid filters' ? ['ALL'] : undefined;
      const request = condition === 'wrong source' ? detail(ref) : bugs(ref, filters);
      const reply = await next.reader.call(request);
      const expected = { 'wrong source': 'REF_CONFLICT', 'invalid filters': 'INVALID_ARGUMENT' }[condition] || 'REF_EXPIRED';
      assert.equal(reply.code, expected);
      assert.equal(reply.value, undefined);
    }
    assert.equal(f.calls.length, condition === 'missing' ? 2 : 1);
  });
}

for (const error of ['missing anchor', 'duplicate anchor', 'unexpected field', 'reflected anchor', 'wrong filter']) {
  test('refuse a projected page with ' + error + ' and stop the lease', async t => {
    const f = await graph(t);
    const { reader } = f.open();
    f.flags.reply = (rows, body) => {
      if (body.tool !== 'product_list') return;
      if (error === 'missing anchor') delete rows[1].anchor;
      if (error === 'duplicate anchor') rows[1].anchor = rows[0].anchor;
      if (error === 'unexpected field') rows[1].data.hidden = 'private';
      if (error === 'reflected anchor') rows[1].data.name = rows[0].anchor;
    };
    let result = await reader.call(call);
    if (error === 'wrong filter') {
      f.flags.wrong = true;
      const previous = result.value;
      result = await reader.call(bugs(previous.rows[1].ref));
      assert.equal((await reader.result(previous.resultRef)).ok, false);
    }
    assert.equal(result.code, 'RESULT_MISMATCH');
    assert.equal(result.value, undefined);
    assert.equal(f.seen.filter(action => action === 'close').length, 1);
  });
}

test('a change within the selected statuses stops a follow-up before the detail request', async t => {
  const f = await graph(t);
  const first = f.open();
  const page = (await first.reader.call(call)).value;
  const issue = (await first.reader.call(bugs(page.rows[1].ref))).value.rows[0].ref;
  first.cleanup();
  f.flags.reply = (rows, request) => {
    if (request.tool === 'bug_list') rows[0].data.status = 'PROCESSING';
  };
  const next = f.open('打开第一条');
  const reply = await next.reader.call(detail(issue));
  assert.deepEqual(reply, { ok: false, code: 'RESULT_MISMATCH', action: 'stop' });
  assert.deepEqual(f.calls.map(r => r.tool), ['product_list', 'bug_list', 'product_list', 'bug_list']);
});

test('an overlapping result lookup cannot close a linked call already in flight', async t => {
  const f = await graph(t);
  const { reader } = f.open();
  const page = (await reader.call(call)).value;
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  f.flags.reply = () => { started.resolve(); return resume.promise; };
  const next = reader.call(bugs(page.rows[1].ref));
  await started.promise;
  try { assert.equal((await reader.result(page.resultRef)).code, 'LIMIT_EXCEEDED'); }
  finally { resume.resolve(); }
  assert.ok((await next).ok);
  assert.equal((await reader.result(page.resultRef)).ok, true);
  assert.equal(f.calls.length, 2);
});

test('only a directly preceding successful native queue item may supply continuity', async () => {
  const { createTurnQueue } = require('../main/pi-session/turn-queue');
  for (const outcome of [{ ok: true }, { ok: false }, { ok: true, cancelled: true }, { ok: true, paused: true }]) {
    const queue = createTurnQueue();
    const first = queue.add({ text: 'one' });
    await queue.run(queue.take(), async () => outcome);
    queue.resume();
    queue.add({ text: 'two' });
    let previous;
    await queue.run(queue.take(), async () => {
      previous = queue.state().previousCompletedId;
      return { ok: true };
    });
    assert.equal(previous, outcome.ok && !outcome.cancelled && !outcome.paused ? first.id : undefined);
  }
});
