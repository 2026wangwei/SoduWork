'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { connectionScope } = require('../main/platform-connections/runtime.cjs');
const { browserVault, bindingVault, changed, locked } = require('../main/personal-connectors/vault.cjs');
const { create } = require('../main/connector-platform/browser-pins.cjs');

function identity(uid) {
  const iat = Math.floor(Date.now() / 1000);
  const claims = { typ: 'device', cid: 'fixture-device', uid, iat, exp: iat + 3600 };
  return { hub: 'https://hub.example.invalid', clientId: claims.cid,
    session: Buffer.from(JSON.stringify(claims)).toString('base64url') + '.' + '0'.repeat(64) };
}

function setup(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'browser-pins-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = { identity: identity('fixture-owner'), available: true, backend: 'fixture' };
  const owner = connectionScope(state.identity);
  const file = (scope = owner, dir = 'browser-pins') =>
    path.join(root, 'platform-connections', dir, scope + '.bin');
  // Replace the platform keystore only. The vault still writes and checks
  // the actual authenticated ciphertext, using an opaque fixture key handle.
  const keys = new Map();
  const safeStorage = {
    isEncryptionAvailable: () => state.available,
    getSelectedStorageBackend: () => state.backend,
    encryptString(key) {
      const handle = randomUUID();
      keys.set(handle, key);
      return Buffer.from(handle);
    },
    decryptString: handle => keys.get(handle.toString()),
  };
  const options = { app: { getPath: () => root }, safeStorage, identityOf: () => state.identity };
  return { pins: create(options), state, owner, file, options };
}

const guard = () => {};
const stale = { message: changed };
const unavailable = { message: locked };

test('only site and synthetic subject persist under the dedicated authenticated directory', t => {
  const { pins, owner, file, options } = setup(t);
  const first = pins.read(owner, 'ppm');
  assert.deepEqual(first, { subject: null, generation: '' });
  const pin = pins.save(owner, 'ppm', 'A', first, guard);
  assert.equal(pin.subject, 'A');
  assert.ok(pin.generation);
  const stored = fs.readFileSync(file(), 'utf8');
  assert.deepEqual(Object.keys(JSON.parse(stored)).sort(), ['data', 'iv', 'key', 'tag', 'version']);
  assert.ok(!stored.includes(pin.generation));
  assert.doesNotMatch(stored, /"subject"|"site"|"ppm"|browser-pins-v1|fixture-owner/);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file()).mode & 0o077, 0);
  assert.deepEqual(browserVault(options).read(owner), {
    format: 'browser-pins-v1', generation: pin.generation, entries: [{ site: 'ppm', subject: 'A' }], operations: [],
  });
  assert.deepEqual(create(options).read(owner, 'ppm'), pin);
  assert.equal(pins.read(owner, 'erp').subject, null);
  pins.save(owner, 'erp', 'B', pins.read(owner, 'erp'), guard);
  assert.equal(pins.read(owner, 'ppm').subject, 'A');
  assert.equal(pins.read(owner, 'erp').subject, 'B');
  assert.throws(() => pins.save(owner, 'ppm', 'B', pins.read(owner, 'ppm'), guard), stale);
});

test('no keychain or basic_text refuses persistence and never treats unreadable pins as absent', t => {
  const { pins, owner, file, state, options } = setup(t);
  const prior = pins.read(owner, 'ppm');
  state.backend = 'basic_text';
  assert.throws(() => pins.save(owner, 'ppm', 'A', prior, guard), unavailable);
  assert.equal(fs.existsSync(file()), false);
  state.backend = 'fixture';
  const pin = pins.save(owner, 'ppm', 'A', prior, guard);
  const before = fs.readFileSync(file());
  for (const change of [{ backend: 'basic_text' }, { backend: 'fixture', available: false }]) {
    Object.assign(state, change);
    assert.throws(() => pins.read(owner, 'ppm'), unavailable);
    assert.throws(() => pins.save(owner, 'ppm', null, pin, guard), unavailable);
    assert.deepEqual(fs.readFileSync(file()), before);
  }
  state.available = true;
  options.safeStorage.decryptString = () => { throw Error('private-keystore-detail'); };
  assert.throws(() => pins.read(owner, 'ppm'), unavailable);
});

test('tampering, directory substitution and copying a pin to another account are rejected', t => {
  const { pins, owner, file, state, options } = setup(t);
  const prior = pins.save(owner, 'erp', 'B', pins.read(owner, 'erp'), guard);
  const original = fs.readFileSync(file());
  const envelope = JSON.parse(original);
  envelope.data = (envelope.data[0] === 'A' ? 'B' : 'A') + envelope.data.slice(1);
  fs.writeFileSync(file(), JSON.stringify(envelope));
  assert.throws(() => pins.read(owner, 'erp'), unavailable);
  assert.throws(() => pins.save(owner, 'erp', null, prior, guard), unavailable);
  fs.writeFileSync(file(), original);
  fs.mkdirSync(path.dirname(file(owner, 'reader-bindings')));
  fs.copyFileSync(file(), file(owner, 'reader-bindings'));
  assert.throws(() => bindingVault(options).read(owner), unavailable);

  state.identity = identity('second-owner');
  const other = connectionScope(state.identity);
  assert.throws(() => pins.read(owner, 'erp'), stale);
  assert.throws(() => pins.save(owner, 'erp', null, prior, guard), stale);
  assert.throws(() => pins.save(other, 'erp', null, prior, guard), stale);
  assert.equal(pins.read(other, 'erp').subject, null);
  fs.writeFileSync(file(other), original);
  assert.throws(() => pins.read(other, 'erp'), unavailable);
});

test('stale dialogs cannot win concurrent writes, undo revocation or cross site boundaries', t => {
  const { pins, owner, options } = setup(t);
  const other = create(options);
  const prior = pins.read(owner, 'ppm');
  const staleInitial = other.read(owner, 'ppm');
  assert.throws(() => pins.save(owner, 'erp', 'B', prior, guard), stale);
  const active = pins.save(owner, 'ppm', 'A', prior, guard);
  assert.throws(() => other.save(owner, 'ppm', 'B', staleInitial, guard), stale);
  const earlier = other.read(owner, 'ppm');
  const forgotten = pins.save(owner, 'ppm', null, active, guard);
  assert.equal(forgotten.subject, null);
  assert.ok(forgotten.generation && forgotten.generation !== active.generation);
  assert.throws(() => other.save(owner, 'ppm', 'A', earlier, guard), stale);
  assert.throws(() => pins.save(owner, 'ppm', 'A', prior, guard), stale);
  assert.deepEqual(other.read(owner, 'ppm'), forgotten);
  assert.equal(pins.save(owner, 'ppm', 'B', forgotten, guard).subject, 'B');
});

test('synchronous guard failures, account switches and nested revocations block the pending write', t => {
  const { pins, owner, state, file } = setup(t);
  const prior = pins.read(owner, 'ppm');
  const identityBefore = state.identity;
  for (const validate of [undefined, () => false, async () => true, () => Promise.resolve(true),
    () => { throw Error('private-guard-detail'); }, () => { state.identity = identity('different'); }]) {
    assert.throws(() => pins.save(owner, 'ppm', 'A', prior, validate), stale);
    assert.equal(fs.existsSync(file()), false);
    state.identity = identityBefore;
  }
  const active = pins.save(owner, 'ppm', 'A', prior, guard);
  assert.throws(() => pins.save(owner, 'ppm', 'A', active, () => {
    pins.save(owner, 'ppm', null, active, guard);
  }), stale);
  assert.equal(pins.read(owner, 'ppm').subject, null);
});

test('foreign sites, free text and even authenticated records with extra data fail closed', t => {
  const { pins, owner, options, file } = setup(t);
  const prior = pins.read(owner, 'ppm');
  for (const site of ['unknown', '__proto__', ['ppm']]) assert.throws(() => pins.read(owner, site), stale);
  for (const subject of ['C', 'private-text', ['A'], { subject: 'A' }, undefined])
    assert.throws(() => pins.save(owner, 'ppm', subject, prior, guard), stale);
  assert.equal(fs.existsSync(file()), false);

  const vault = browserVault(options);
  const entry = { site: 'ppm', subject: 'A' };
  for (const extra of [{ entries: [entry, entry] }, { entries: [{ ...entry, token: 'synthetic' }] },
    { operations: ['unexpected'] }, { grants: { allowed: true } }, { format: 'unknown' }]) {
    vault.saveNow(owner, { format: 'browser-pins-v1', generation: vault.read(owner).generation,
      entries: [entry], operations: [], ...extra });
    assert.throws(() => pins.read(owner, 'ppm'), unavailable);
    assert.throws(() => pins.save(owner, 'ppm', 'B', prior, guard), unavailable);
  }
});
