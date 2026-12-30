'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { publish, loadNotes, verifyNotesBinding, probeNotes } = require('./promote-client.cjs');
const keyId = Object.keys(require('../../client/update-trust.json').keys)[0];
const ctx = { origin: 'https://example.test', target: 'stage', previous: '1.0.0', version: '1.0.1' };
const item = { name: 'SoduWork-1.0.1-Setup.exe', platform: 'win32', arch: 'x64', size: 2000000, sha256: 'a'.repeat(64) };
const candidate = { ...item, id: 'new', artifactName: item.name, artifactSize: item.size,
  version: ctx.version, keyId, channel: 'stable', enabled: false };
const baseline = { id: 'old', platform: 'darwin', arch: 'arm64', artifactName: 'old.dmg', enabled: true,
  version: ctx.previous, artifactSize: 2000000, sha256: 'b'.repeat(64), channel: 'stable' };
const locales = Object.fromEntries(['zh-CN', 'en-US', 'ja-JP', 'ko-KR'].map(locale =>
  [locale, { summary: 'Summary ' + locale, sections: [{ title: 'Changes ' + locale, items: [] }] }]));
const record = { version: ctx.version, repository: 'org/repo', channel: 'stable', locales, runId: '123', sourceCommit: 'b'.repeat(40) };

test('promotion requires the target notes bound to the Draft, rebuild or patch receipts', async t => {
  const fs = require('node:fs/promises');
  const path = require('node:path');
  const dir = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'promotion-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'release-notes.json');
  const target = { ...ctx, repository: record.repository };
  for (const bad of [{ status: 'unavailable' }, { locales: {} }, { version: ctx.previous },
    { channel: 'beta' }, { repository: 'another/repo' }]) {
    await fs.writeFile(file, JSON.stringify({ ...record, ...bad }));
    await assert.rejects(loadNotes(file, target));
  }
  await fs.writeFile(file, JSON.stringify(record));
  const notes = await loadNotes(file, target);
  const production = { ...target, target: 'aws' };
  await assert.rejects(loadNotes(file, production), /verified stage/);
  await assert.rejects(loadNotes(file, production, '0'.repeat(64)), /verified stage/);
  assert.deepEqual(await loadNotes(file, production, notes.sha256), notes);
  const proof = { version: ctx.version, sourceCommit: record.sourceCommit, runId: record.runId, sha256: notes.sha256 };
  const published = { publishedReleaseNotes: proof };
  const receipt = { version: ctx.version, acceptance: published };
  for (const source of [receipt,
    { ...receipt, draftRunId: record.runId, commit: record.sourceCommit, acceptance: { releaseNotesSha256: notes.sha256 } },
    { ...receipt, patchBaseVersion: ctx.previous, acceptance: { patchReleaseNotes: proof } }]) {
    verifyNotesBinding(source, notes);
    assert.throws(() => verifyNotesBinding(source, { ...notes, sha256: 'c'.repeat(64) }), /native acceptance/);
    assert.throws(() => verifyNotesBinding(source, { ...notes, record: { ...record, runId: '999' } }), /native acceptance/);
  }
  assert.throws(() => verifyNotesBinding({ ...receipt, patchBaseVersion: ctx.previous }, notes), /native acceptance/);
});

test('an empty, fallback or changed device translation prevents a successful receipt', async t => {
  let releases;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ currentVersion: ctx.version, releases }));
  const row = { ...locales['zh-CN'], version: ctx.version, locale: 'zh-CN', channel: 'stable', revision: 1, fallback: false };
  for (releases of [[], [{ ...row, fallback: true }], [{ ...row, locale: 'und' }], [{ ...row, sections: [] }]]) {
    await assert.rejects(probeNotes(ctx, item, 'session', { record }), /release notes/);
  }
});

const artifact = { file: 'release-evidence/release-notes.json', sha256: 'f'.repeat(64) };
function hub(rows) {
  const activated = [];
  const connect = async () => ({ url: ctx.origin, token: 'test-publisher', request: async (route, method) => {
    if (!method) return { releases: rows };
    assert.equal(method, 'PATCH');
    const row = rows.find(r => route.endsWith('/' + r.id));
    activated.push(row.id);
    return { release: { ...row, enabled: true } };
  } });
  return { connect, activated };
}
test('an idempotent retry uses the accepted row and retains the real stage baseline', async () => {
  const { connect, activated } = hub([baseline, { ...candidate, enabled: true }]);
  const checks = [];
  const execute = async (command, args, options) => {
    assert.equal(command, 'python');
    assert.ok(args[0].endsWith('publish_release_notes.py'));
    assert.deepEqual(args.slice(1, 7), ['--file', artifact.file, '--hub', ctx.origin, '--sha256', artifact.sha256]);
    assert.equal(options.env.RELEASE_NOTES_HUB_TOKEN, 'test-publisher');
    assert.ok(!args.includes('test-publisher'));
    checks.push([args.includes('--check-only'), activated.length]);
  };
  assert.deepEqual(await publish(ctx, [item], artifact, connect, execute), {
    id: baseline.id, sha256: baseline.sha256, size: baseline.artifactSize, version: baseline.version });
  assert.deepEqual(activated, ['new']);
  assert.deepEqual(checks, [[true, 0], [false, 1]]);
});
test('a notes conflict prevents activation and a failed publication cannot report success', async () => {
  for (const preflight of [true, false]) {
    const { connect, activated } = hub([baseline, candidate]);
    await assert.rejects(publish(ctx, [item], artifact, connect, async (_, args) => {
      if (args.includes('--check-only') === preflight) throw Error('Notes conflict');
    }), /Notes conflict/);
    assert.deepEqual(activated, preflight ? [] : ['new']);
  }
});
test('a digest conflict, unknown signing key or absent upgrade baseline prevents activation', async () => {
  for (const rows of [[baseline, { ...candidate, sha256: 'c'.repeat(64) }],
    [baseline, { ...candidate, keyId: 'unknown' }], [candidate]]) {
    const { connect, activated } = hub(rows);
    await assert.rejects(publish(ctx, [item], artifact, connect, async () => {}));
    assert.deepEqual(activated, []);
  }
});

test('a Windows probe checks the actual installer name, signed bytes and separate same-version device', async t => {
  const crypto = require('node:crypto');
  const { canonicalBytes } = require('../../client/main/client-update-contract.js');
  const { probe } = require('./promote-client.cjs');
  const keys = crypto.generateKeyPairSync('ed25519');
  const trusted = { keys: { fixture: Buffer.from(keys.publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64') } };
  const bytes = Buffer.alloc(item.size);
  const file = { ...item, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
  const id = crypto.randomUUID();
  const manifest = { schema: 1, version: ctx.version, channel: 'stable', platform: file.platform, arch: file.arch,
    keyId: 'fixture', releaseId: id, artifact: { name: file.name, size: file.size, sha256: file.sha256,
      url: '/api/v1/client-updates/artifacts/' + id } };
  manifest.signature = crypto.sign(null, canonicalBytes(manifest), keys.privateKey).toString('base64');
  const checked = [];
  const languages = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const route = new URL(url);
    if (route.pathname === '/api/v1/client-release-notes') {
      assert.equal(options.headers.Authorization, 'Device current-device');
      const locale = route.searchParams.get('locale');
      assert.deepEqual(Object.fromEntries(route.searchParams), { current: ctx.version, version: ctx.version,
        platform: 'win32', arch: 'x64', channel: 'stable', locale });
      languages.push(locale);
      return Response.json({ currentVersion: ctx.version, releases: [
        { ...locales[locale], version: ctx.version, channel: 'stable', locale, revision: 1, fallback: false }
      ] });
    }
    if (route.pathname.endsWith('/info')) return Response.json({ available: true, version: ctx.version,
      filename: 'SoduWork-Setup.exe', artifactFilename: file.name, size: file.size, sha256: file.sha256 });
    if (route.pathname.endsWith('/check')) {
      const current = route.searchParams.get('current');
      checked.push([current, options.headers.Authorization]);
      return Response.json(current === ctx.version ? { hasUpdate: false } : { hasUpdate: true, manifest });
    }
    assert.ok([manifest.artifact.url, '/api/v1/download/client'].includes(route.pathname));
    return new Response(bytes);
  });
  assert.equal((await probe(ctx, file, { old: 'older-device', current: 'current-device' }, { record }, trusted)).id, id);
  assert.deepEqual(languages, Object.keys(locales));
  assert.deepEqual(checked, [[ctx.previous, 'Device older-device'], [ctx.version, 'Device current-device']]);
});

test('only an activated probe can renew a device session', async t => {
  const { deviceSession } = require('./promote-client.cjs');
  const input = { device: 'fixture-probe', key: 'x'.repeat(32) };
  let activated = false;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, ctx.origin + '/api/v1/clients/enroll');
    assert.equal(options.headers['X-Device-Key'], input.key);
    assert.deepEqual(JSON.parse(options.body), { device: input.device });
    return Response.json({ activationRequired: !activated, session: activated ? 'test-session' : null });
  });
  await assert.rejects(deviceSession(ctx.origin, input), /already be activated/);
  activated = true;
  assert.equal(await deviceSession(ctx.origin, input), 'test-session');
});
