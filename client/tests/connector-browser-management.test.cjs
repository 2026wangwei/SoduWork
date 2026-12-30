'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { enable, desktop } = require('./fixtures/connector-binding-host.cjs');
const { identity } = require('./helpers/platform-session-fixture.cjs');
const { create } = require('../main/connector-platform/browser-pins.cjs');
const { connectionScope } = require('../main/platform-connections/runtime.cjs');

const trial = { skip: process.platform === 'win32' };

async function setup(t, { packaged = false } = {}) {
  enable(t);
  for (const [name, value] of Object.entries({
    SODUWORK_BROWSER_READS: '1',
    SODUWORK_BROWSER_MODEL_POLICY: JSON.stringify([{ site: 'ppm', model: 'private-model', provider: 'private-provider' }]),
  })) {
    const before = process.env[name];
    t.after(() => { if (before === undefined) delete process.env[name]; else process.env[name] = before; });
    process.env[name] = value;
  }
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'connector-web-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = { getPath: () => root, isPackaged: packaged };
  const state = { app, login: new AbortController(), identity: identity() };
  const shell = desktop(t, state);
  await shell.plugins.idle();
  const safeStorage = {
    isEncryptionAvailable: () => !state.locked,
    encryptString(value) { const id = randomUUID(); state.keys.set(id, value); return Buffer.from(id); },
    decryptString: key => state.keys.get(key.toString()),
  };
  const vault = create({ app, safeStorage, identityOf: shell.identityOf });
  const owner = connectionScope(state.identity);
  const read = site => vault.read(owner, site);
  const pin = (site, subject) => vault.save(owner, site, subject, read(site), () => {});
  const status = () => shell.invoke('browserStatus');
  async function ticket() {
    const result = await status();
    assert.equal(result.ok, true, result.code);
    return result.items[0].ticket;
  }
  return { ...shell, state, owner, read, pin, status, ticket,
    forget: ticket => shell.invoke('browserForget', { ticket }) };
}

test('a packaged application cannot inspect or modify pilot pins', async t => {
  const f = await setup(t, { packaged: true });
  f.pin('ppm', 'B');
  assert.equal((await f.status()).code, 'DISABLED');
  assert.equal((await f.forget('bogus')).code, 'DISABLED');
  assert.equal(f.read('ppm').subject, 'B');
});

test('pilot management discloses only synthetic pin and policy availability and accepts no credentials', trial, async t => {
  const f = await setup(t);
  assert.deepEqual(await f.status(), { ok: true, items: [
    { site: 'ppm', configured: true, subject: null },
    { site: 'erp', configured: false, subject: null },
  ] });
  for (const input of [{ url: 'fixture.invalid' }, { model: 'private-model' }, { subject: 'A' }, []])
    assert.equal((await f.invoke('browserStatus', input)).code, 'INVALID_ARGUMENT');
  const pin = f.pin('ppm', 'A');
  const { items } = await f.status();
  assert.deepEqual(Object.keys(items[0]).sort(), ['configured', 'site', 'subject', 'ticket']);
  assert.ok(!JSON.stringify(items).includes(pin.generation));
  assert.equal(items[0].subject, 'A');
  assert.equal((await f.invoke('browserForget', { ticket: items[0].ticket, site: 'erp' })).code, 'INVALID_ARGUMENT');
  process.env.SODUWORK_BROWSER_MODEL_POLICY = '{';
  assert.equal((await f.status()).items[0].configured, false);
  f.state.locked = true;
  assert.equal((await f.status()).code, 'STORAGE_UNAVAILABLE');
  f.state.locked = false;
  assert.equal(f.read('ppm').subject, 'A');
});

test('native cancellation consumes the receipt, confirmation forgets only the chosen account and revokes old readers', trial, async t => {
  const f = await setup(t);
  const prior = f.pin('ppm', 'A');
  f.pin('erp', 'B');
  const pending = f.read('ppm');
  let prompts = 0;
  f.state.confirm = opts => {
    assert.match(opts.message, /PPM.*账号 A/);
    assert.equal(opts.defaultId, 0);
    return prompts++;
  };
  const first = await f.ticket();
  assert.equal((await f.forget(first)).code, 'CANCELLED');
  assert.equal((await f.forget(first)).code, 'STALE_REVIEW');
  assert.deepEqual(f.read('ppm'), pending);
  const second = await f.ticket();
  assert.deepEqual(await f.forget(second), { ok: true });
  assert.equal((await f.forget(second)).code, 'STALE_REVIEW');
  assert.equal(prompts, 2);
  assert.equal(f.read('ppm').subject, null);
  assert.equal(f.read('erp').subject, 'B');
  assert.notEqual(f.read('ppm').generation, prior.generation);
  assert.notEqual(f.read('ppm').generation, pending.generation);
});

test('rotation, navigation, account switch, stale dialog and plugin suspension invalidate a forget action', trial, async t => {
  const f = await setup(t);
  f.pin('ppm', 'A');
  const rotated = await f.ticket();
  await f.status();
  assert.equal((await f.forget(rotated)).code, 'STALE_REVIEW');
  const navigated = await f.ticket();
  f.sender.emit('did-navigate');
  assert.equal((await f.forget(navigated)).code, 'STALE_REVIEW');
  const old = await f.ticket();
  f.state.identity = identity('two');
  assert.equal((await f.forget(old)).code, 'STALE_REVIEW');
  assert.equal((await f.status()).items[0].subject, null);
  f.state.identity = identity();
  f.state.confirm = () => {
    f.pin('ppm', null);
    f.pin('ppm', 'B');
    return 1;
  };
  assert.equal((await f.forget(await f.ticket())).code, 'STALE_REVIEW');
  assert.equal(f.read('ppm').subject, 'B');
  f.state.confirm = () => { f.plugins.setEnabled('connector-browser-reads', false); return 1; };
  assert.equal((await f.forget(await f.ticket())).code, 'STALE_REVIEW');
  assert.equal((await f.status()).code, 'DISABLED');
  assert.equal(f.read('ppm').subject, 'B');
});

test('changing read gates or login lifetime while confirming leaves the encrypted pin untouched', trial, async t => {
  const f = await setup(t);
  f.pin('ppm', 'A');
  f.state.confirm = () => { process.env.SODUWORK_CHAT_CONNECTOR_READS = '0'; return 1; };
  assert.equal((await f.forget(await f.ticket())).code, 'STALE_REVIEW');
  assert.equal((await f.status()).code, 'DISABLED');
  process.env.SODUWORK_CHAT_CONNECTOR_READS = '1';
  f.state.confirm = () => { f.state.login.abort(); return 1; };
  assert.equal((await f.forget(await f.ticket())).code, 'STALE_REVIEW');
  assert.equal(f.read('ppm').subject, 'A');
});
