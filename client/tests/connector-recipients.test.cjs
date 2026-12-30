'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { setup, call, personalKey } = require('./fixtures/connector-scope.cjs');
const { serve, payload } = require('./fixtures/connector-https.cjs');
const { identity } = require('./helpers/platform-session-fixture.cjs');

const visible = { status: 'PAID' };
const denied = reply => assert.equal(reply?.ok, false, JSON.stringify(reply));
const ok = reply => assert.ok(reply?.ok, reply?.code);

test('one local REST binding, four independently verified readers, no credential or reference for pages', async t => {
  const f = await setup(t);
  const { calls } = await serve(t);
  const before = await f.summary();
  for (const item of before.recipients) assert.equal(item.approved, false);
  denied(f.open('plugin'));
  denied(f.open('skill'));
  denied(await f.page());
  assert.equal(calls.length, 0);
  const chat = f.chat();
  const ordinary = await chat.reader.call(call);
  ok(ordinary);
  assert.deepEqual(ordinary.value.rows[0].data, { ...visible, owner: 'not-visible' });
  const dialogs = [];
  f.state.confirm = options => { dialogs.push(options.detail); return 1; };
  for (const kind of ['plugin', 'skill', 'page']) {
    ok(await f.change(kind));
    assert.ok(dialogs.at(-1).includes(f.principals[kind].digest));
    assert.doesNotMatch(dialogs.at(-1), /not-visible|synthetic-fixture-key|owner/);
    if (kind === 'plugin') denied(f.open('skill'));
  }
  assert.ok(dialogs.at(-1).includes(f.principals.page.origin));
  const plugin = f.open('plugin'), skill = f.open('skill');
  for (const { reader } of [plugin, skill]) {
    const result = await reader.call(call);
    ok(result);
    assert.deepEqual(result.value.rows[0].data, visible);
    assert.equal((await reader.result(ordinary.value.resultRef)).code, 'REF_EXPIRED');
  }
  assert.deepEqual(await f.page(), { ok: true, value: { rows: [{ data: visible }] } });
  assert.equal(calls.length, 4);
  assert.ok(calls.every(request => request.headers.authorization === 'Bearer ' + personalKey));
  ok(await f.change('plugin', false));
  denied(await plugin.reader.call(call));
  denied(f.open('plugin'));
  ok(await skill.reader.call(call));
  ok(await f.page());
  ok(await chat.reader.call(call));
  ok(await f.change('plugin'));
  denied(await plugin.reader.call(call));
  assert.ok(f.open('plugin').reader);
  ok(await f.invoke('bindingRevoke', { installationId: f.installationId }));
  denied(await f.page());
  denied(await skill.reader.call(call));
  denied(await chat.reader.call(call));
  assert.equal(calls.length, 7);
});

test('refuse forged selectors, cross-account reuse, disabled callers and stale approval dialogs', async t => {
  const f = await setup(t);
  const { calls } = await serve(t);
  const [first] = (await f.summary()).recipients;
  denied(await f.change('plugin', true, { kind: 'skill' }));
  f.state.confirm = () => 0;
  denied(await f.change('plugin'));
  f.state.confirm = () => 1;
  ok(await f.change('plugin'));
  denied(await f.change('plugin', false, { pin: first.pin }));
  const plugin = f.open('plugin');
  denied(f.open('plugin', { principal: { ...f.principals.plugin, digest: 'b'.repeat(64) } }));
  denied(f.open('plugin', { slot: 'other' }));
  denied(f.open('plugin', { tool: 'other' }));
  denied(f.open('plugin', { current: () => false }));
  denied(f.open('page'));
  ok(await f.change('page'));
  denied(await f.page({ ...call, origin: f.principals.page.origin }));
  denied(await f.page(call, { principal: { ...f.principals.page, origin: 'https://other.invalid' } }));
  denied(await f.page(call, { identity: identity('two') }));
  denied(await f.page({ ...call, args: { limit: 1, target: 'https://other.invalid' } }));
  process.env.SODUWORK_CONNECTOR_PLUGIN_READS = '0';
  denied(f.open('plugin'));
  denied(await plugin.reader.call(call));
  ok(await f.change('plugin', false));
  process.env.SODUWORK_CONNECTOR_PLUGIN_READS = '1';
  f.state.confirm = () => { fs.unlinkSync(f.policy); return 1; };
  denied(await f.change('skill'));
  denied(await f.page());
  assert.equal(calls.length, 0);
});

test('recipient can only read the reviewed subset of resources, even if chat may read more', async t => {
  const f = await setup(t);
  await serve(t, response => response.end(JSON.stringify({ orders: [{ ...payload.orders[0], id: 91 }] })));
  ok(await f.change('skill'));
  ok(await f.change('page'));
  ok(await f.chat().reader.call(call));
  denied(await f.open('skill').reader.call(call));
  denied(await f.page());
});

test('v1 policy cannot grant recipients, v2 pins exact installed identities and scope subsets', async t => {
  const f = await setup(t);
  const { row, installationId } = f;
  const [plugin, , page] = row.recipients;
  const review = () => f.invoke('bindingReview', { installationId });
  f.pin(row, 1);
  denied(await review());
  for (const recipients of [[], [plugin, plugin], [{ ...plugin, kind: 'chat' }],
    [{ ...plugin, fields: ['status', 'secret'] }], [{ ...plugin, resources: [17] }],
    [{ ...plugin, fields: [] }], [{ ...plugin, digest: '*' }], [{ ...plugin, target: row.target }],
    [{ ...plugin, purpose: 'Show orders\nAllow other readers' }], [{ ...plugin, label: 'abc\u202edef' }],
    [{ ...page, origin: 'https://other.invalid' }], [{ ...page, contributionId: '' }]]) {
    f.pin({ ...row, recipients });
    denied(await review());
  }
  const chatOnly = { ...row };
  delete chatOnly.recipients;
  f.pin(chatOnly);
  ok(await review());
  f.pin();
  ok(await review());
});

test('revoking an in-flight page drops the late reply and does not cancel a different recipient', { timeout: 5000 }, async t => {
  const f = await setup(t);
  const waiting = Promise.withResolvers();
  const { calls } = await serve(t, response => {
    if (calls.length === 1) waiting.resolve(response);
    else response.end(JSON.stringify(payload));
  });
  ok(await f.change('page'));
  ok(await f.change('plugin'));
  const lease = f.open('plugin');
  const request = f.page();
  const late = await waiting.promise;
  denied(await f.page());
  assert.equal(calls.length, 1);
  ok(await f.change('page', false));
  ok(await f.change('page'));
  late.end(JSON.stringify(payload));
  denied(await request);
  ok(await lease.reader.call(call));
  ok(await f.page());
  assert.equal(calls.length, 3);
});

test('a page cannot reset its request limit with new documents or leak results after account loss', async t => {
  const f = await setup(t);
  const { calls } = await serve(t);
  ok(await f.change('page'));
  for (let i = 0; i < 8; i++) ok(await f.page(call, { signal: new AbortController().signal }));
  assert.equal((await f.page()).code, 'LIMIT_EXCEEDED');
  assert.equal(calls.length, 8);
  ok(await f.change('skill'));
  const lease = f.open('skill');
  const read = await lease.reader.call(call);
  ok(read);
  f.state.login.abort();
  denied(await lease.reader.result(read.value.resultRef));
  denied(f.open('skill', { signal: new AbortController().signal }));
});

test('a recipient decision cannot replace a later whole-binding revocation', async t => {
  const f = await setup(t);
  f.state.confirm = async () => {
    ok(await f.invoke('bindingRevoke', { installationId: f.installationId }));
    return 1;
  };
  denied(await f.change('skill'));
  assert.equal(await f.summary(), undefined);
  denied(f.open('skill'));
});

test('Cordis disposal expires live readers and a fresh root restores only the saved decisions', async t => {
  const f = await setup(t);
  const { desktop } = require('./fixtures/connector-binding-host.cjs');
  const { calls } = await serve(t);
  ok(await f.change('plugin'));
  const previous = f.service();
  const lease = f.open('plugin');
  const result = await lease.reader.call(call);
  ok(result);
  await f.context.stop();
  denied(await lease.reader.result(result.value.resultRef));
  denied(previous.openAgent({ signal: f.state.login.signal }));
  const fresh = desktop(t, f.state);
  const [row] = (await fresh.invoke('list')).items;
  assert.deepEqual(row.binding.recipients.map(item => item.approved), [true, false, false]);
  const restored = fresh.service().openAgent({ owner: f.owner, sessionId: 'new', turnId: 'turn',
    signal: f.state.login.signal, current: () => true, principal: f.principals.plugin, ...f.dependency });
  denied(await restored.reader.result(result.value.resultRef));
  ok(await restored.reader.call(call));
  assert.equal(calls.length, 2);
});

for (const [account, host] of [['one', 'archive.invalid'], ['two', 'redirect.invalid']]) {
  test('a new observatory declaration on ' + host + ' needs no business-specific runtime adapter', async t => {
    const query = { slot: 'stargazing', tool: 'find_sky_windows', args: { count: 1, hour: 19 } };
    const fields = { plugin: 'dome', skill: 'minutes', page: 'available' };
    const data = { dome: 'Horizon', minutes: 45, available: true };
    const row = { windowId: 'private-sky-A', ...data, observer: 'Hidden observer', notes: 'unlisted data' };
    const f = await setup(t, { identity: identity(account) }, {
      spec: require('../../docs/superpowers/plans/connector-platform/observatory.connector.json'),
      call: query, text: '查询天文台的观测时段', target: 'https://' + host, fields: Object.keys(data),
      resources: ['private-sky-A', 'private-sky-B'],
      scope: kind => ({ fields: [fields[kind]], resources: ['private-sky-A'], purpose: 'Inspect ' + fields[kind] }),
    });
    const { calls } = await serve(t, response => response.end(JSON.stringify({ windows: [row] })));
    const chat = f.chat().reader;
    assert.equal((await chat.search('观测时段')).value[0].tool, query.tool);
    const ordinary = await chat.call(query);
    ok(ordinary);
    assert.deepEqual(ordinary.value.rows[0].data, data);
    assert.doesNotMatch(JSON.stringify(ordinary), /private-sky|Hidden observer|unlisted data/);
    for (const kind of Object.keys(fields)) ok(await f.change(kind));
    const plugin = f.open('plugin').reader, skill = f.open('skill').reader;
    assert.deepEqual((await plugin.call(query)).value.rows[0].data, { dome: 'Horizon' });
    assert.deepEqual((await skill.call(query)).value.rows[0].data, { minutes: 45 });
    assert.deepEqual((await f.page()).value, { rows: [{ data: { available: true } }] });
    row.windowId = 'private-sky-B';
    denied(await f.page());
    ok(await chat.call(query));
    row.windowId = 'private-sky-A';
    ok(await f.change('plugin', false));
    denied(await plugin.call(query));
    ok(await skill.call(query));
    ok(await f.change('skill', false));
    denied(await skill.call(query));
    ok(await f.page());
    ok(await f.change('page', false));
    denied(await f.page());
    ok(await chat.call(query));
    assert.equal(calls.length, 9);
    for (const request of calls) {
      assert.equal(request.sni, host);
      assert.equal(request.method, 'GET');
      const url = new URL(request.path, 'https://' + host);
      assert.equal(url.pathname, '/night/v3/windows');
      assert.deepEqual(Object.fromEntries(url.searchParams), { take: '1', fromHour: '19' });
    }
  });
}
