'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const archive = require('../main/conversation/device-artifact-archive.cjs');
const { stamp } = require('../main/conversation/runtime-artifacts.cjs');
const { recover } = require('../main/conversation/codex-history-images.cjs');

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPgMvoAAAF2AS0I82MqAAAAAElFTkSuQmCC', 'base64');
const digest = crypto.createHash('sha256').update(png).digest('hex');
const callId = 'native-drawing';
const fingerprint = crypto.createHash('sha256').update(callId).update('\0').update(png).digest('hex').slice(0, 16);
const messages = [{ role: 'user', submissionId: 'first' }, { role: 'assistant' }, { role: 'user', submissionId: 'next' }];

async function receiptFixture(t, relative, draft = '') {
  const profile = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'codex-history-image-')));
  t.after(() => fs.rm(profile, { recursive: true, force: true }));
  const generation = crypto.randomUUID();
  const root = archive.location(profile, 'chat', { version: 1, generation });
  const file = path.join(root, relative);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, png);
  const versionStamp = stamp(await fs.stat(file, { bigint: true }));
  const source = { adapterId: 'codex', sessionId: 'chat', userMessageIndex: 0, turnId: 'first', deliveryWorkspaceKey: draft };
  const metadata = { kind: 'image', relative, size: png.length, primary: false };
  const record = { relative, source, metadata, generation, sha256: digest, stamp: versionStamp, turnId: 'first' };
  const history = { archive: { versions: [record], files: [{ relative, sourceStamp: versionStamp, sha256: digest }] },
    items: [{ metadata, source, stamp: versionStamp }] };
  const result = 'Generated image: ' + (draft ? '.soduwork-drafts/' + draft + '/' : '') + relative;
  const tool = { name: 'Image generation', after: 1, callId, state: 'done', result };
  const read = (tools, saved = history) => recover(profile, 'chat', { messages, tools }, saved, () => {});
  return { read, record, history, tool, file };
}

test('old image receipts bind the exact archived bytes and native call to the owning turn', async t => {
  const f = await receiptFixture(t, 'generated-image-' + fingerprint + '-1.png');
  const recovered = await f.read([f.tool]);
  assert.equal(recovered.archive.versions[0].metadata.generatedImage, true);
  assert.equal(recovered.items[0].metadata.primary, true);
  assert.equal(f.record.metadata.primary, false);
  assert.equal(await f.read([f.tool], recovered), recovered);
  for (const changed of [{ callId: 'another-call' }, { after: 2 }, { after: -1 }, { state: 'cancelled' },
    { name: 'read' }, { sourceAgent: { agentId: 'pi' } }, { isError: true }, { generatedImageSha256: 'invalid' }]) {
    assert.equal(await f.read([{ ...f.tool, ...changed }]), f.history);
  }
  assert.equal(await f.read([f.tool, f.tool]), f.history);
  await fs.writeFile(f.file, Buffer.from('replaced'));
  assert.equal(await f.read([f.tool]), f.history);
});

test('bridge digests recover scoped native paths without promoting evidence, aliases or other sessions', async t => {
  const f = await receiptFixture(t, 'generated_images/native/painting.png', crypto.randomUUID());
  const tool = { ...f.tool, generatedImageSha256: digest };
  assert.equal((await f.read([tool])).items[0].metadata.generatedImage, true);
  assert.equal(await f.read([f.tool]), f.history);
  assert.equal(await f.read([{ ...tool, result: 'Generated image: ' + f.record.relative }]), f.history);
  for (const changed of [{ resource: true }, { turnId: 'next' }, { source: { ...f.record.source, sessionId: 'other' } },
    { source: { ...f.record.source, adapterId: 'opencode' } }, { metadata: { ...f.record.metadata, role: 'supporting' } },
    { metadata: { ...f.record.metadata, processEvidence: true } }, { sha256: '0'.repeat(64) }]) {
    const saved = { ...f.history, archive: { ...f.history.archive, versions: [{ ...f.record, ...changed }] } };
    assert.equal(await f.read([tool], saved), saved);
  }
  const alias = 'second.png';
  const aliasVersion = { ...f.record, relative: alias, metadata: { ...f.record.metadata, relative: alias } };
  const saved = { ...f.history, archive: { ...f.history.archive, versions: [f.record, aliasVersion] } };
  assert.equal((await f.read([tool], saved)).archive.versions[1], aliasVersion);
});
