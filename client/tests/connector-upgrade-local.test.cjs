'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { setup, call, personalKey } = require('./fixtures/connector-scope.cjs');
const { desktop } = require('./fixtures/connector-binding-host.cjs');
const { serve } = require('./fixtures/connector-https.cjs');
const { preflight } = require('../main/connector-platform/declaration.cjs');
const { bindingVault } = require('../main/personal-connectors/vault.cjs');

const flag = 'SODUWORK_CONNECTOR_UPGRADES';
const success = reply => { assert.ok(reply.ok, reply.code); return reply; };

async function local(t) {
  const old = process.env[flag];
  process.env[flag] = '1';
  t.after(() => { if (old === undefined) delete process.env[flag]; else process.env[flag] = old; });
  const f = await setup(t);
  const spec = JSON.parse(fs.readFileSync(f.state.file, 'utf8'));
  const next = { ...spec, version: '2.0.0' };
  const write = value => fs.writeFileSync(f.state.file, JSON.stringify(value));
  const choose = async (value = next) => { write(value); return f.invoke('choose'); };
  const upgrade = ({ ticket }) => f.invoke('upgrade', { ticket });
  const review = async () => success(await upgrade(success(await choose())));
  const key = randomUUID();
  const confirm = ({ ticket, choices }, credential = key) =>
    f.invoke('bindingConfirm', { ticket, id: choices[0].id, ...(credential ? { personalKey: credential } : {}) });
  const list = async (shell = f) => {
    const { items } = success(await shell.invoke('list'));
    assert.equal(items.length, 1);
    return items[0];
  };

  // Pin a single policy file covering both declarations before granting access.
  const { definition } = preflight(Buffer.from(JSON.stringify(next))).report;
  const policy = JSON.stringify({ version: 2, bindings: [f.row, { ...f.row, definition }] });
  fs.writeFileSync(f.policy, policy);
  process.env.SODUWORK_CONNECTOR_LOCAL_POLICY_SHA256 = createHash('sha256').update(policy).digest('hex');
  assert.equal((await f.summary()).active, false);
  const binding = success(await f.invoke('bindingReview', { installationId: f.installationId }));
  success(await confirm(binding, personalKey));
  const { app, keys, identity } = f.state;
  const vault = bindingVault({ app, identityOf: () => identity,
    safeStorage: { isEncryptionAvailable: () => true, decryptString: key => keys.get(key.toString()) } });
  const grants = () => vault.read(f.owner);
  return { ...f, list, write, choose, upgrade, review, confirm, grants, next, key, definition };
}

test('personal connector requires key re-entry and new approvals for every non-chat reader', async t => {
  const f = await local(t);
  const { calls } = await serve(t);
  for (const kind of ['plugin', 'skill', 'page']) success(await f.change(kind));
  const old = f.chat().reader;
  const plugin = f.open('plugin').reader, skill = f.open('skill').reader;
  const first = success(await old.call(call));
  const before = await f.list();
  const page = before.binding.recipients.find(row => row.kind === 'page');
  assert.equal(page.approved, true);
  assert.equal((await f.confirm(await f.review(), null)).code, 'INVALID_ARGUMENT');
  assert.deepEqual(await f.list(), before);
  const review = await f.review();
  const trail = [review];
  f.state.confirm = options => { trail.push(options); return 1; };
  const changed = success(await f.confirm(review));
  const current = await f.list();
  assert.equal(current.definition, f.definition);
  assert.notEqual(current.installationId, f.installationId);
  assert.equal(current.installationId, changed.summary.installationId);
  assert.equal(current.binding.active, true);
  assert.equal(current.binding.recipients.length, 3);
  assert.ok(current.binding.recipients.every(row => !row.approved));
  assert.equal((await f.invoke('bindingRecipient', { installationId: current.installationId,
    pin: page.pin, allow: true })).ok, false);
  for (const reader of [old, plugin, skill]) assert.equal((await reader.call(call)).ok, false);
  assert.equal((await old.result(first.value.resultRef)).ok, false);
  assert.equal((await f.page()).ok, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers.authorization, 'Bearer ' + personalKey);
  process.env[flag] = '0';
  success(await f.chat().reader.call(call));
  assert.equal(calls[1].headers.authorization, 'Bearer ' + f.key);
  const state = f.grants();
  assert.equal(state.handoff, undefined);
  assert.deepEqual(state.entries.map(row => row.personalKey), [f.key]);
  const external = JSON.stringify([...trail, changed, current]);
  for (const key of [personalKey, f.key]) assert.equal(external.includes(key), false);
});

test('review is invalidated by source drift, another picker, disabled upgrades, navigation or revocation', async t => {
  const f = await local(t);
  const before = await f.list();
  const original = f.grants();
  for (const change of [
    () => f.write({ ...f.next, version: '2.0.1' }),
    () => f.choose(),
    () => { process.env[flag] = '0'; },
    () => f.sender.emit('did-navigate'),
  ]) {
    const review = await f.review();
    f.state.confirm = async () => { await change(); return 1; };
    assert.equal((await f.confirm(review)).code, 'STALE_REVIEW');
    process.env[flag] = '1';
    assert.deepEqual(await f.list(), before);
    assert.deepEqual(f.grants(), original);
  }
  const review = await f.review();
  f.state.confirm = async () => {
    success(await f.invoke('bindingRevoke', { installationId: f.installationId }));
    return 1;
  };
  assert.equal((await f.confirm(review)).code, 'STALE_REVIEW');
  assert.equal((await f.list()).installationId, f.installationId);
  assert.deepEqual(f.grants().entries, []);
});

test('disabled upgrades retain duplicate rejection and unbound replacements stay disabled', async t => {
  const f = await local(t);
  success(await f.invoke('bindingRevoke', { installationId: f.installationId }));
  const before = await f.list();
  process.env[flag] = '0';
  assert.equal((await f.choose()).code, 'DUPLICATE_ID');
  process.env[flag] = '1';
  const first = success(await f.choose());
  assert.equal(first.upgrade.requiresBinding, false);
  process.env[flag] = '0';
  assert.equal((await f.upgrade(first)).code, 'UPGRADE_DISABLED');
  process.env[flag] = '1';
  f.state.confirm = () => 0;
  assert.equal((await f.upgrade(success(await f.choose()))).code, 'CANCELLED');
  assert.deepEqual(await f.list(), before);
  f.state.confirm = options => { assert.match(options.detail, /切换不会授权任何读取/); return 1; };
  const changed = success(await f.upgrade(success(await f.choose())));
  assert.equal(changed.summary.enabled, false);
  assert.notEqual(changed.summary.installationId, f.installationId);
  assert.equal((await f.list()).binding, undefined);
  assert.equal((await f.choose()).code, 'DUPLICATE_ID');
  const bump = success(await f.choose({ ...f.next, version: '2.0.1' }));
  assert.equal(bump.upgrade.rollback, false);
  assert.deepEqual(bump.upgrade.changes, ['VERSION_CHANGED']);
  success(await f.upgrade(bump));
  assert.deepEqual(f.grants().entries, []);
});

for (const fault of ['stage', 'definition', 'definition+cleanup', 'cleanup']) {
  test('restart selects only the installed grant after storage failure at ' + fault, async t => {
    const f = await local(t);
    const { calls } = await serve(t);
    const previous = await f.list();
    const review = await f.review();
    const rename = fs.renameSync;
    let writes = 0;
    const injected = [];
    const mock = t.mock.method(fs, 'renameSync', (src, dest) => {
      const area = path.basename(path.dirname(dest));
      if (area === 'definitions' || area === 'reader-bindings') {
        let step = 'definition';
        if (area === 'reader-bindings') step = ++writes === 1 ? 'stage' : 'cleanup';
        if (fault.split('+').includes(step)) { injected.push(step); throw Error('fixture storage unavailable'); }
      }
      return rename(src, dest);
    });
    const result = await f.confirm(review);
    mock.mock.restore();
    assert.deepEqual(injected, fault.split('+'));
    const committed = fault === 'cleanup';
    if (committed) success(result);
    else assert.equal(result.code, 'STORAGE_UNAVAILABLE');
    const raw = f.grants();
    assert.equal(Boolean(raw.handoff), fault.includes('cleanup'));
    assert.equal(raw.entries.length, raw.handoff ? 2 : 1);
    await f.context.stop();
    process.env[flag] = '0';
    const restarted = desktop(t, f.state);
    const active = await f.list(restarted);
    assert.equal(active.installationId, committed ? result.summary.installationId : previous.installationId);
    assert.equal(active.definition, committed ? f.definition : previous.definition);
    assert.equal(active.binding.active, true);
    const turn = restarted.service().open({ owner: f.owner, caller: 'chat', text: '查订单',
      sessionId: 'chat', turnId: randomUUID(), current: () => true, signal: f.state.login.signal });
    success(await turn.reader.call(call));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].headers.authorization, 'Bearer ' + (committed ? f.key : personalKey));
    success(await restarted.invoke('bindingRevoke', { installationId: active.installationId }));
    assert.equal(f.grants().handoff, undefined);
    assert.deepEqual(f.grants().entries, []);
  });
}
