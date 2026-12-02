'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const picker = require('../main/plugin-package-picker'), personal = require('../main/personal-plugins');
const media = require('../main/personal-plugin-shared-media.cjs'), contract = require('../core/plugin-shared-media.cjs');
const name = 'shared-media/课件/第一段.mp4';
function fixture(t, size) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'personal-shared-media-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const app = profile => ({ getPath: () => path.join(dir, profile) });
  const source = path.join(dir, name), file = path.join(dir, 'soduwork-plugin-draft.json');
  fs.mkdirSync(path.dirname(source), { recursive: true });
  // Keep the fixture sparse while exercising actual streamed bytes.
  fs.closeSync(fs.openSync(source, 'w')); fs.truncateSync(source, size);
  const hash = crypto.createHash('sha256'), chunk = Buffer.alloc(1024 * 1024);
  for (let offset = 0; offset < size; offset += chunk.length) hash.update(chunk.subarray(0, Math.min(size - offset, chunk.length)));
  const row = { sha256: hash.digest('hex'), size };
  const body = { template:'app', key:'media-lesson', name:'Media lesson', version:'1.0.0',
    description:'A lesson with offline video', instructions:'Open the lesson.', sharedMedia:{[name]:row},
    ui:{contributions:[{id:'open',slot:'workspace.navigation',title:'Lesson',source:{type:'package',entry:'ui/index.html'}}]},
    resources:[{path:'ui/index.html',kind:'ui',encoding:'utf8',content:'<video src="/'+name+'"></video>'}] };
  fs.writeFileSync(file, JSON.stringify(body));
  const choose = (selected, profile) => picker.choose({ showOpenDialog: async () => ({ filePaths: [selected] }) }, profile);
  return { app, dir, file, source, row, body, choose };
}
test.after(() => require('../main/app-resource-cache.cjs').close());

test('authored app streams offline after a portable archive install on another device', async t => {
  const size = Number(process.env.SODUWORK_TEST_MEDIA_MIB || 12) * 1024 * 1024;
  const { app, dir, file, source, row, choose } = fixture(t, size);
  const origin = 'https://lesson.soduwork-app.invalid', first = app('first'), second = app('second');
  const draft = (await choose(file, first)).body;
  assert.deepEqual(draft.sharedMedia[name], row);
  const installed = personal.create(first, draft).plugin;
  fs.unlinkSync(source);
  const target = path.join(dir, 'lesson.soduwork-plugin');
  const result = await personal.exportToFile(first, { showSaveDialog: async () => ({ filePath: target }) }, installed.pluginId);
  assert.equal(result.ok, true);
  assert.ok(fs.statSync(target).size >= size);
  const session = { cwd:dir, sessionId:'media-output', inFlight:() => false,
    outputSnapshot:() => ({ files:[{ path:target }], since:0 }) };
  const candidate = require('../main/pi-session/plugin-draft-candidates').describe(dir, { path:target });
  const gate = require('../main/pi-session/plugin-generation-gate.cjs');
  const [receipt] = await gate.inspect({ handle:session, files:[candidate] });
  assert.equal(receipt.state, 'ready', JSON.stringify(receipt));
  const runtime = require('../main/conversation/artifact-runtime');
  const indexed = await runtime.snapshotAsync(session);
  const offered = indexed.items.find(item => item.path === target && item.pluginDraft);
  assert.ok(offered?.artifactId);
  const chatDraft = await require('../main/pi-session/plugin-draft').readSessionAsync(
    session, offered.artifactId, second, undefined, offered.pluginRevision);

  assert.equal(chatDraft.ok, true, chatDraft.reason);
  assert.deepEqual(chatDraft.body.sharedMedia[name], row);
  const selected = await choose(target, second);
  assert.equal(selected.kind, 'draft');
  assert.ok(JSON.stringify(selected).length < 16000, 'IPC carries the small index');
  const imported = personal.create(second, selected.body).plugin;
  assert.ok(fs.statSync(path.join(second.getPath(), 'personal-plugins.json')).size < 65536);
  const current = personal.get(second, imported.pluginId).localDraft;
  assert.deepEqual(current.sharedMedia[name], row);
  const request = new Request(origin + '/' + name, { headers: { Range: 'bytes=-16' } });
  const page = await media.response(second, { key: current.key, sharedMedia:current.sharedMedia, origin }, request, name, () => {});
  assert.equal(page.status, 206);
  assert.equal(page.headers.get('content-range'), 'bytes ' + (size-16) + '-' + (size-1) + '/' + size);
  assert.deepEqual(Buffer.from(await page.arrayBuffer()), Buffer.alloc(16));
  const archive = path.join(dir, 'signed.soduwork-plugin');
  let checksum;
  await personal.writeArchive(second, archive, current, digest => { checksum = digest; return { contentChecksum:digest }; });
  assert.match(checksum, /^[a-f0-9]{64}$/);
  assert.equal((await choose(archive, first)).kind, 'draft');
  assert.throws(() => personal.create(second, { ...current, key:'different-app' }));
  const ipc = new Map();
  personal.install({ app: second, ipcMain: { handle: (channel, handler) => ipc.set(channel, handler) } });
  await ipc.get('personal-plugin-delete')({}, imported.pluginId);
  assert.deepEqual(fs.readdirSync(path.join(second.getPath(), 'personal-plugin-media')), []);
});

test('a modified, missing, or unsafe declared asset cannot be installed', async t => {
  const { app, file, source, row, choose } = fixture(t, 16);
  const profile = app('profile');
  fs.writeFileSync(source, Buffer.alloc(16, 255));
  await assert.rejects(choose(file, profile), /摘要/);
  fs.unlinkSync(source); await assert.rejects(choose(file, profile), /ENOENT/);
  for (const bad of ['shared-media/../file.mp4', 'shared-media/a.exe', 'references/a.jpg', 'shared-media/a.constructor'])
    assert.throws(() => contract.normalize({ [bad]:row }));
});

test('review submission uploads the signed archive from the selected local version and retains its audience', async t => {
  const { app, file, choose } = fixture(t, 1024);
  const profile = app('publisher');
  const item = personal.create(profile, (await choose(file, profile)).body).plugin;
  const handlers = new Map();
  const account = { hub: 'https://hub.example.org', clientId: 'author-device', session: 'fixture-session' };
  let uploads = 0;
  personal.install({ app: profile, identityOf: () => account,
    ipcMain: { handle: (id, handler) => handlers.set(id, handler) },
    safeStorage: require('./helpers/device-safe-storage-fixture.cjs').createSafeStorage(),
    fetchImpl: async (url, { body, headers }) => {
      uploads++;
      assert.equal(url, account.hub + '/api/v1/plugins/personal-publish/archive');
      assert.equal(headers.Authorization, 'Device ' + account.session);
      const metadata = JSON.parse(body.get('metadata'));
      assert.equal(metadata.visibility, 'users');
      assert.deepEqual(metadata.userIds, ['viewer']);
      assert.ok(metadata.publisher.keyId);
      const packed = Buffer.from(await body.get('file').arrayBuffer());
      assert.ok(packed.includes(Buffer.from('soduwork/signature.json')));
      assert.ok(packed.includes(Buffer.from(name)));
      return Response.json({ ok: true, visibility: 'users', audienceCount: 1 });
    },
  });
  const submit = options => handlers.get('personal-plugin-publish-archive')(null, item.pluginId, options);
  await assert.rejects(submit({ checksum: 'stale' }), /版本已变化/);
  const result = await submit({ checksum: item.checksum, visibility: 'users', userIds: ['viewer'] });
  assert.deepEqual(result, { ok: true, visibility: 'users', audienceCount: 1 });
  assert.equal(uploads, 1);
});

test('enterprise edit copies verify the authorized version and keep source media isolated', async t => {
  const { app, dir, body } = fixture(t, 16), owner = app('enterprise'), source = 'source-app';
  const identity = { hub:'https://fixture.invalid', clientId:'device', session:'fixture' };
  const remote = { ...body, sourcePluginId:source };
  const draft = { pluginId:source, versionId:'v1', draft:remote };
  let behavior, session;
  const deps = { app:owner, identityOf:() => session, fetchImpl:async (url, options) => {
    const endpoint = new URL(url);
    assert.equal(options.redirect, 'error');
    assert.ok(options.headers.Authorization);
    if (endpoint.pathname.endsWith('/draft')) return Response.json(draft);
    assert.equal(decodeURIComponent(endpoint.pathname), '/api/v1/plugins/source-app/versions/v1/edit-media/课件/第一段.mp4');
    if (options.method === 'HEAD') return new Response(null, { status:behavior === 'denied' ? 403 : 200 });
    if (behavior === 'switched') session = { ...identity, session:'other' };
    return new Response(Buffer.alloc(16, behavior === 'changed' ? 1 : 0));
  } };
  const hydrate = () => require('../main/enterprise-edit-media.cjs').hydrate(deps, source, 'v1');
  for (behavior of ['denied','switched','changed']) {
    session = identity;
    await assert.rejects(hydrate(), /权限|账号|摘要/);
    assert.throws(() => media.files(owner, remote));
  }
  behavior = 'allowed'; session = identity;
  await assert.rejects(require('../main/enterprise-edit-media.cjs').hydrate(deps, source, 'v2'), /版本/);
  assert.deepEqual((await hydrate()).draft, remote);
  assert.throws(() => media.files(owner, body), 'a personal draft cannot claim the inherited media');
  const settings = require('../main/app-settings-store.cjs');
  settings.configure({app:owner,ownerOf:() => 'editor-user'});
  t.after(() => settings.configure(undefined));
  const workspace = path.join(dir,'editor');
  const sourceCopy = await require('../main/jiyong-edit-source.cjs').prepare({ ...deps, pluginId:source, cwd:workspace });
  assert.deepEqual(fs.readFileSync(path.join(path.dirname(sourceCopy.draft),name)), Buffer.alloc(16));
  const edited = JSON.parse(fs.readFileSync(sourceCopy.draft));
  assert.equal(edited.version,'1.0.1');
  const collected = require('../main/plugin-resources').collect(edited, sourceCopy.draft, workspace);
  const inheritedDraft = require('../main/jiyong-edit-source.cjs').reconcile({
    app:owner, cwd:workspace, file:sourceCopy.draft, body:collected,
  });
  assert.equal(inheritedDraft.sourcePluginId,source);
  const item = personal.create(owner, remote).plugin;
  const inherited = personal.exportDraft(owner,item.pluginId);
  assert.equal(inherited.sourcePluginId, source);
  assert.deepEqual(inherited.sharedMedia, body.sharedMedia);
});

test('archived draft installation stages only media with matching conversation receipts', async t => {
  const { app, dir, file, source, body } = fixture(t, 16);
  const versions = require('../main/conversation/runtime-artifacts.cjs');
  const history = require('../main/conversation/device-history-plugins.cjs');
  const relative = path.basename(file);
  const stamp = path => versions.stamp(fs.statSync(path, { bigint:true }));
  const receipts = new Map([[relative, stamp(file)], [name,stamp(source)]]);
  const [card] = await history.inspect(dir, [{ relative, stamp:receipts.get(relative) }], receipts);
  assert.equal(card.pluginValidation.state, 'ready', JSON.stringify(card));
  assert.ok(card.dependencies.includes(name));
  const profile = app('history');
  const result = await history.load(dir, relative, receipts, undefined, profile.getPath());
  assert.deepEqual(result.body.sharedMedia, body.sharedMedia);
  assert.equal(result.revision, card.pluginRevision);
  personal.create(profile, result.body);
  fs.writeFileSync(source,Buffer.alloc(16,1));
  await assert.rejects(history.load(dir, relative, receipts, undefined, profile.getPath()));
});
