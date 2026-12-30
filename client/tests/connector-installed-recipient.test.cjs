'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { identity } = require('./helpers/platform-session-fixture.cjs');
const { installPlugin, installSkill, sidecar } = require('./fixtures/connector-recipient.cjs');
const installed = require('../main/connector-platform/installed-recipient.cjs');
const plugins = require('../main/personal-plugins');
const skills = require('../main/conversation/personal-skills.cjs');

const access = { version: 1, slot: 'orders', definition: 'a'.repeat(64), tool: 'list_orders' };
const denies = fn => assert.throws(fn, { code: 'SCOPE_DENIED', message: 'SCOPE_DENIED' });
function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'recipient-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = { getPath: () => root };
  const actor = identity();
  const store = skills.create({ app, identity: actor });
  const resolve = row => installed.resolve(app, actor, row);
  const inspect = ({ kind, id }) => installed.inspect(app, actor, { kind, id });
  return { app, actor, root, store, resolve, inspect };
}

test('the installed selection pins one declared read and only the isolated runtime receives instructions', t => {
  const { app, actor, store, resolve, inspect } = fixture(t);
  const plugin = installPlugin(app, access);
  const skill = installSkill(app, actor, access);
  const [personal] = plugins.resolve(app, [plugin.id]).items;
  const [local] = store.runtime([skill.id]);
  assert.deepEqual(plugin, { kind: 'plugin', id: personal.pluginId, checksum: personal.checksum });
  assert.deepEqual(skill, { kind: 'skill', id: local.name, checksum: local.checksum });
  assert.equal(local.sourceKey, 'device-personal');
  assert.ok(!Object.hasOwn(local, 'installationId'));
  assert.ok(!Object.hasOwn(plugins.get(app, plugin.id), 'installationId'));
  assert.match(plugins.getInstalled(app, plugin.id).installationId, /^[0-9a-f-]{36}$/);
  for (const selection of [plugin, skill]) {
    const { instructions, current, ...review } = resolve(selection);
    assert.equal(current(), true);
    assert.match(instructions, /Use the declared read-only connector/);
    assert.ok(!instructions.includes(sidecar));
    assert.deepEqual(inspect(selection), review);
    assert.match(review.principal.digest, /^[0-9a-f]{64}$/);
    assert.deepEqual(review, { slot: access.slot, definition: access.definition, tool: access.tool,
      principal: { kind: selection.kind, id: selection.id, digest: review.principal.digest },
      label: selection === plugin ? 'Read items' : skill.id, checksum: selection.checksum });
    denies(() => resolve({ ...selection, checksum: 'b'.repeat(64) }));
    denies(() => resolve({ ...selection, checksum: undefined }));
    denies(() => resolve({ ...selection, kind: 'page' }));
    denies(() => resolve({ ...selection, id: '../' + selection.id }));
  }
  assert.equal(installed.resolve(app, undefined, plugin).instructions, plugins.get(app, plugin.id).localDraft.instructions);
  assert.equal(resolve(skill).instructions, fs.readFileSync(path.join(local.path, 'SKILL.md'), 'utf8'));
  denies(() => installed.resolve(app, undefined, skill));
  denies(() => installed.resolve(app, identity('two'), skill));
  assert.deepEqual(installed.inspect(app, identity('renewed'), skill), inspect(skill));
});

test('an ordinary installed package stays ordinary even when text or caller data mentions a slot', t => {
  const { app, actor, resolve, inspect } = fixture(t);
  const text = sidecar + ' ' + JSON.stringify(access);
  const plugin = installPlugin(app, null, { instructions: text, runtime: ['files'] });
  const skill = installSkill(app, actor, null, { 'references/note.txt': text, 'assets/large.txt': 'x'.repeat(128 * 1024) });
  const snapshot = require('../main/conversation/metadata-snapshot.cjs');
  const reads = t.mock.method(snapshot, 'read');
  for (const selection of [plugin, skill]) {
    assert.equal(inspect(selection), null);
    assert.equal(resolve({ ...selection, ...access }), null);
  }
  assert.ok(!reads.mock.calls.some(({ arguments: [, file] }) => path.basename(file) === 'large.txt'));
});

test('replacing a selected package with an ordinary one cannot downgrade a pending turn', t => {
  const { app, actor, resolve } = fixture(t);
  const plugin = installPlugin(app, access);
  const skill = installSkill(app, actor, access);
  const freshPlugin = installPlugin(app, null, { version: '2.0.0' });
  const freshSkill = installSkill(app, actor, null, {}, skill.checksum);
  denies(() => resolve(plugin));
  denies(() => resolve(skill));
  assert.equal(resolve(freshPlugin), null);
  assert.equal(resolve(freshSkill), null);
});

test('invalid or ambiguous dependencies fail without echoing package data', t => {
  const json = JSON.stringify(access);
  for (const bad of [
    { ...access, version: 2 }, { ...access, slot: '*' }, { ...access, tool: 'constructor' },
    { ...access, definition: 'latest' }, { ...access, endpoint: 'private' }, [access],
    json.replace('{', '{"slo\\u0074":"other",'), json.replace('"version":1', '"version":1.0'),
    ' '.repeat(1024) + json,
  ]) {
    const { app, actor, resolve } = fixture(t);
    for (const selection of [installPlugin(app, bad), installSkill(app, actor, bad)]) denies(() => resolve(selection));
  }
});

test('the selected package cannot combine a slot with executables, secondary resources or other tools', t => {
  for (const patch of [
    { runtime: ['files'] }, { mcpServers: ['calendar'] }, { skills: ['documents'] },
    { sourceKind: 'adapter' }, { entrypoints: { automation: true } }, { distribution: 'standalone' },
  ]) {
    const { app, inspect } = fixture(t);
    const item = installPlugin(app, access, patch);
    denies(() => inspect(item));
  }
  const instructions = '---\nname: approved-items\ndescription: Over limit\n---\n\n' + 'x'.repeat(32768);
  for (const extra of [{ 'scripts/read.js': 'void 0' }, { 'references/note.txt': 'text' }, { 'SKILL.md': instructions }]) {
    const { app, actor, inspect } = fixture(t);
    const item = installSkill(app, actor, access, extra);
    denies(() => inspect(item));
  }
});

test('a switched version, identical reinstall or enable transition never recovers a plugin approval', async t => {
  const { app, resolve, inspect } = fixture(t);
  const first = installPlugin(app, access);
  const original = resolve(first);
  const second = installPlugin(app, access, { version: '2.0.0' });
  assert.equal(second.id, first.id);
  denies(() => resolve(first));
  plugins.setVersion(app, first.id, '1.0.0');
  assert.equal(original.current(), false);
  const rollback = resolve(first);
  assert.deepEqual(installPlugin(app, access), first);
  assert.equal(rollback.current(), false);
  const handlers = new Map();
  plugins.install({ app, ipcMain: { handle: (name, fn) => handlers.set(name, fn) } });
  const enable = handlers.get('personal-plugin-enable');
  const reinstalled = resolve(first);
  await enable(null, first.id, false);
  denies(() => inspect(first));
  await enable(null, first.id, true);
  assert.equal(reinstalled.current(), false);
  assert.notEqual(resolve(first).principal.digest, reinstalled.principal.digest);
});

test('personal connector grants exclude enterprise sources retained only in installation history', t => {
  const { app, root, resolve, inspect } = fixture(t);
  const row = installPlugin(app, access);
  const file = path.join(root, 'personal-plugins.json');
  const catalog = JSON.parse(fs.readFileSync(file));
  const plugin = catalog.plugins.find(item => item.id === row.id);
  const previous = structuredClone(plugin.versions[0]);
  previous.version = previous.body.version = '0.9.0';
  plugin.versions.push(previous);
  fs.writeFileSync(file, JSON.stringify(catalog));
  const pinned = resolve(row);
  assert.deepEqual(pinned.principal, inspect(row).principal);
  previous.body.sourcePluginId = 'enterprise-source';
  fs.writeFileSync(file, JSON.stringify(catalog));
  assert.equal(pinned.current(), false);
  denies(() => inspect(row));
  denies(() => resolve(row));
  const older = structuredClone(previous);
  older.version = older.body.version = '0.8.0';
  older.body.sourcePluginId = 'other-source';
  plugin.versions.push(older);
  fs.writeFileSync(file, JSON.stringify(catalog));
  denies(() => inspect(row));
  denies(() => resolve(row));
});

test('plugin validation rebuilds the current version instead of trusting unchanged index checksums', t => {
  const { app, root, resolve, inspect } = fixture(t);
  const row = installPlugin(app, access);
  const file = path.join(root, 'personal-plugins.json');
  const original = fs.readFileSync(file);
  for (const mutate of [
    (p, v) => { v.body.instructions += ' Changed'; },
    (p, v) => { v.body.resources[0].content = 'e30='; },
    (p, v) => { v.body.resources = []; },
    (p, v) => { v.manifest.resources = []; },
    (p, v) => { v.capabilities.network = true; },
    (p, v) => { p.versions.push(v); },
    p => { delete p.installationId; },
    p => { p.sourcePluginId = 'managed'; },
    p => { p.description = 'Changed'; },
    (p, v, data) => { data.plugins.push(p); },
  ]) {
    const old = resolve(row);
    const catalog = JSON.parse(original);
    const [plugin] = catalog.plugins;
    mutate(plugin, plugin.versions[0], catalog);
    fs.writeFileSync(file, JSON.stringify(catalog));
    denies(() => inspect(row));
    assert.equal(old.current(), false);
    fs.writeFileSync(file, original);
    assert.equal(old.current(), false);
  }
});

test('a skill grant covers SKILL.md, sidecar, summary and the current installation', t => {
  const { app, actor, store, resolve, inspect } = fixture(t);
  const skill = installSkill(app, actor, access);
  const dir = store.runtime([skill.id])[0].path;
  for (const file of ['SKILL.md', sidecar]) {
    const old = resolve(skill);
    const target = path.join(dir, file);
    const original = fs.readFileSync(target);
    fs.writeFileSync(target, original.toString().replace(file === sidecar ? 'orders' : 'Use', file === sidecar ? 'others' : 'Run'));
    denies(() => inspect(skill));
    assert.equal(old.current(), false);
    fs.writeFileSync(target, original);
    assert.equal(old.current(), false);
  }
  const index = path.join(dir, '..', '..', 'index.json');
  const summary = JSON.parse(fs.readFileSync(index));
  const before = resolve(skill);
  summary.items[0].description += ' changed';
  fs.writeFileSync(index, JSON.stringify(summary));
  assert.equal(before.current(), false);
  const changed = resolve(skill);
  store.setEnabled([]);
  denies(() => inspect(skill));
  store.setEnabled([skill.id]);
  assert.equal(changed.current(), false);
  const enabled = resolve(skill);
  assert.deepEqual(installSkill(app, actor, access, {}, skill.checksum), skill);
  assert.equal(enabled.current(), false);
  const reinstalled = resolve(skill);
  assert.notEqual(reinstalled.principal.digest, before.principal.digest);
  store.remove(skill.id, skill.checksum);
  assert.equal(reinstalled.current(), false);
  denies(() => inspect(skill));
});

test('linked catalog and skill files cannot supply a recipient', { skip: process.platform === 'win32' }, t => {
  const { app, actor, store, resolve, root } = fixture(t);
  const plugin = installPlugin(app, access);
  const skill = installSkill(app, actor, access);
  const catalog = path.join(root, 'personal-plugins.json');
  const source = path.join(store.runtime([skill.id])[0].path, sidecar);
  fs.linkSync(catalog, path.join(root, 'alias.json'));
  fs.renameSync(source, path.join(root, 'original.json'));
  fs.symlinkSync(path.join(root, 'original.json'), source);
  denies(() => resolve(plugin));
  denies(() => resolve(skill));
});

test('repeated active checks reuse a stable catalog and notice replacement or added files', t => {
  const { app, actor, root, store, resolve } = fixture(t);
  const plugin = installPlugin(app, access);
  const skill = installSkill(app, actor, access);
  const dir = store.runtime([skill.id])[0].path;
  const later = Date.now() + 60000;
  t.mock.method(Date, 'now', () => later);
  const one = resolve(plugin);
  const two = resolve(skill);
  const catalog = path.join(root, 'personal-plugins.json');
  const replacement = path.join(root, 'replacement.json');
  fs.copyFileSync(catalog, replacement);
  const rebuild = t.mock.method(plugins, 'build');
  const read = t.mock.method(require('../main/conversation/metadata-snapshot.cjs'), 'read');
  const opened = t.mock.method(fs, 'openSync');
  for (let pass = 0; pass < 20; pass++) {
    assert.equal(one.current(), true);
    assert.equal(two.current(), true);
  }
  assert.equal(rebuild.mock.callCount(), 0);
  assert.equal(read.mock.callCount(), 0);
  if (process.platform !== 'win32' && fs.lstatSync(catalog, { bigint: true }).ino)
    assert.equal(opened.mock.calls.filter(call => call.arguments[0] === catalog).length, 0);
  fs.renameSync(replacement, catalog);
  fs.writeFileSync(path.join(dir, 'another.md'), 'extra');
  assert.equal(one.current(), false);
  assert.equal(two.current(), false);
});

test('a same-tick catalog overwrite is detected even after the stat becomes quiet', t => {
  const { app, root, resolve } = fixture(t);
  const plugin = installPlugin(app, access);
  const file = path.join(root, 'personal-plugins.json');
  const initial = fs.lstatSync(file, { bigint: true });
  let now = Number(initial.ctimeMs);
  t.mock.method(Date, 'now', () => now);
  const selected = resolve(plugin);
  for (const method of ['lstatSync', 'fstatSync']) {
    const original = fs[method];
    t.mock.method(fs, method, (...args) => {
      const stat = original(...args);
      return stat.dev === initial.dev && stat.ino === initial.ino ? initial : stat;
    });
  }
  assert.equal(selected.current(), true);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('Show approved', 'Hide approved'));
  now += 60000;
  assert.equal(selected.current(), false);
});
