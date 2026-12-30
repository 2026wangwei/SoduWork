'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { enable, desktop } = require('./fixtures/connector-binding-host.cjs');
const { preflight } = require('../main/connector-platform/declaration.cjs');

function session(uid) {
  const iat = Math.floor(Date.now() / 1000);
  const claims = { typ: 'device', cid: 'fixture-device', uid, iat, exp: iat + 3600 };
  return Buffer.from(JSON.stringify(claims)).toString('base64url') + '.' + '0'.repeat(64);
}

function fixture(t) {
  enable(t);
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-import-')));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const identity = { hub: 'https://hub.example.invalid', clientId: 'fixture-device', secret: randomUUID(),
    session: session('alice') };
  const file = path.resolve(__dirname, '../../docs/superpowers/plans/connector-platform/ppm.connector.json');
  const { report, spec } = preflight(fs.readFileSync(file));
  const pin = { definition: report.definition, revision: 'b'.repeat(64) };
  const entry = { id: spec.id, version: spec.version, ...pin };
  const state = { app: { getPath: () => root }, identity, login: new AbortController(), keys: new Map(), seen: [],
    items: [{ ...entry, privateField: 'never-forward' }], published: { ok: true, declaration: spec },
    async request(actor, url, options) {
      assert.equal(actor, state.identity);
      assert.equal(options.noAuthReplay, true);
      assert.equal(options.redirect, 'error');
      const action = url.split('/').at(-1);
      state.seen.push(action);
      assert.equal(url, actor.hub + '/api/v1/connector-reads/' + action);
      if (action === 'resolve') {
        assert.equal(options.headers['X-Device-Key'], undefined);
        const choice = state.policies.get(JSON.parse(options.body).definition);
        assert.ok(choice);
        return Response.json({ ok: true, items: [choice] });
      }
      assert.equal(options.headers['X-Device-Key'], actor.secret);
      if (action === 'catalog') {
        assert.deepEqual(JSON.parse(options.body), {});
        await state.holdCatalog?.(options.signal);
        return Response.json({ ok: true, items: state.items });
      }
      assert.equal(action, 'declaration');
      assert.deepEqual(JSON.parse(options.body), pin);
      return Response.json(state.published);
    } };
  // Transport errors are sanitized by the host, so keep fixture assertion failures visible.
  const request = state.request, faults = [];
  state.request = async (...args) => {
    try { return await request(...args); }
    catch (error) { faults.push(error); throw error; }
  };
  t.after(() => assert.deepEqual(faults, []));
  return { ...desktop(t, state), state, entry, pin };
}

test('a Hub import refetches the native publication and only installs a disabled definition', async t => {
  const { invoke, state, entry, pin } = fixture(t);
  assert.deepEqual((await invoke('list')).items, []);
  assert.deepEqual(state.seen, []);
  assert.deepEqual(await invoke('hubCatalog'), { ok: true, items: [entry] });
  const review = await invoke('hubReview', pin);
  assert.equal(review.ok, true, review.code);
  assert.equal(review.summary.definition, pin.definition);
  assert.doesNotMatch(JSON.stringify(review), /never-forward|declaration|capabilities|organizationSecret/);
  const saved = await invoke('install', { ticket: review.ticket });
  assert.equal(saved.ok, true, saved.code);
  assert.equal(saved.summary.enabled, false);
  assert.equal(saved.summary.binding, undefined);
  assert.deepEqual(state.seen, ['catalog', 'declaration', 'declaration']);
});

test('the desktop refuses stale, malformed or replaced releases without falling back to file import', async t => {
  const { invoke, state, pin, entry } = fixture(t);
  assert.equal((await invoke('hubReview', { ...pin, url: 'https://fixture.invalid' })).ok, false);
  assert.equal((await invoke('hubCatalog', { user: 'other' })).ok, false);
  assert.deepEqual(state.seen, []);
  state.items.push(entry);
  assert.equal((await invoke('hubCatalog')).ok, false);
  const before = state.published;
  for (const replacement of [{ ok: false, code: 'STALE_BINDING' },
    { ok: true, declaration: { ...before.declaration, version: '9.9.9' } }]) {
    state.published = before;
    const review = await invoke('hubReview', pin);
    assert.equal(review.ok, true);
    state.published = replacement;
    assert.equal((await invoke('install', { ticket: review.ticket })).code, 'STALE_REVIEW');
    state.published = before;
    assert.equal((await invoke('install', { ticket: review.ticket })).ok, false);
    assert.deepEqual((await invoke('list')).items, []);
  }
  process.env.SODUWORK_CONNECTOR_IMPORT = '0';
  assert.equal((await invoke('hubCatalog')).ok, false);
  assert.equal((await invoke('hubReview', pin)).code, 'IMPORT_DISABLED');
});

async function boundFixture(t) {
  const { invoke, state, install, pin } = fixture(t);
  const original = await install();
  const policy = () => ({ slot: 'ppm', tool: 'product_list', fields: ['name', 'status'],
    instanceId: randomUUID(), revision: randomUUID(), reviewRevision: randomUUID(), policyRevision: randomUUID(),
    environment: 'fixture', label: 'Matrix', connectionName: 'PPM', expiresAt: Date.now() + 600000 });
  state.policies = new Map([
    [original.definition, policy()],
    [pin.definition, { ...policy(), related: { bug_list: ['code', 'status'], bug_detail: ['code', 'priority'] } }],
  ]);
  const confirm = review => {
    assert.equal(review.ok, true, review.code);
    return invoke('bindingConfirm', { ticket: review.ticket, id: review.choices[0].id });
  };
  const grant = await confirm(await invoke('bindingReview', { installationId: original.installationId }));
  assert.equal(grant.ok, true, grant.code);
  const before = await invoke('list');
  assert.equal(before.items[0].binding.active, true);
  const writes = state.keys.size;
  state.seen.length = 0;
  return { invoke, state, pin, original, before, writes, confirm };
}

test('a Hub catalog response arriving after a login change cannot populate the new account', async t => {
  const { invoke, state, before, writes } = await boundFixture(t);
  const alice = state.identity;
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  state.holdCatalog = signal => {
    entered.resolve(signal);
    return release.promise;
  };
  const pending = invoke('hubCatalog');
  const signal = await entered.promise;
  state.login.abort();
  state.login = new AbortController();
  state.identity = { ...alice, session: session('bob') };
  assert.equal(signal.aborted, true);
  release.resolve();
  const late = await pending;
  assert.equal(late.ok, false);
  assert.equal(late.items, undefined);
  assert.deepEqual((await invoke('list')).items, []);
  state.login.abort();
  state.login = new AbortController();
  state.identity = alice;
  assert.deepEqual(await invoke('list'), before);
  assert.equal(state.keys.size, writes);
});

test('withdrawal during native Hub upgrade consent preserves the previous installation and grant', async t => {
  const previous = process.env.SODUWORK_CONNECTOR_UPGRADES;
  process.env.SODUWORK_CONNECTOR_UPGRADES = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.SODUWORK_CONNECTOR_UPGRADES;
    else process.env.SODUWORK_CONNECTOR_UPGRADES = previous;
  });
  const { invoke, state, pin, original, before, writes, confirm } = await boundFixture(t);
  const review = await invoke('hubReview', pin);
  assert.equal(review.upgrade.requiresBinding, true);
  assert.equal(review.upgrade.previousDefinition, original.definition);
  const next = await invoke('upgrade', { ticket: review.ticket });
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  state.confirm = () => {
    entered.resolve();
    return release.promise;
  };
  const pending = confirm(next);
  await entered.promise;
  // The managed policy still resolves. The last publication check must reject the switch.
  state.published = { ok: false, code: 'STALE_BINDING' };
  release.resolve(1);
  assert.equal((await pending).code, 'STALE_REVIEW');
  assert.deepEqual(state.seen, ['declaration', 'declaration', 'resolve', 'resolve', 'declaration']);
  assert.equal((await confirm(next)).ok, false);
  assert.deepEqual(await invoke('list'), before);
  assert.equal(state.keys.size, writes);
});
