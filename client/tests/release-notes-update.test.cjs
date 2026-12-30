'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { bind, present, waitForPrompt } = require('../main/release-notes-update.cjs');
const native = require('../main/native-locale.cjs');
const identity = { hub: 'https://hub.test', clientId: 'test-device' };
const tick = () => new Promise(resolve => setImmediate(resolve));
test('localized updater presentation never changes signed bytes and switches with UI language', async () => {
  const manifest = { version: '2.0.0', notes: 'Signed original', signature: 'signature' };
  const before = JSON.stringify(manifest); let calls = 0, notifications = 0;
  const runtime = { status: { manifest }, releaseNotesOf: async (_version, locale) => {
    calls++; return { summary: locale, sections: [] };
  } };
  bind(runtime, manifest, identity, () => notifications++);
  native.setLocale('en-US');
  const first = { releaseNotes: manifest.notes };
  present(runtime, first);
  assert.equal(first.releaseNotes, 'Signed original');
  await tick();
  const second = {}; present(runtime, second);
  assert.equal(second.releaseNotes, 'en-US'); assert.equal(calls, 1);
  native.setLocale('zh-CN'); present(runtime, {}); await tick();
  const third = {}; present(runtime, third);
  assert.equal(third.releaseNotes, 'zh-CN'); assert.equal(notifications, 2);
  assert.equal(JSON.stringify(manifest), before);
});
test('late presentation requests cannot overwrite a newer update or a cleared status', async () => {
  let resolve, notifications = 0;
  const runtime = { status: { manifest: { version: '1.0.0' } }, releaseNotesOf: () => new Promise(r => { resolve = r; }) };
  bind(runtime, runtime.status.manifest, identity, () => notifications++);
  present(runtime, {}); await tick();
  runtime.status = {};
  resolve({ summary: 'Old version', sections: [] }); await tick();
  assert.equal(notifications, 0);
});

test('expired previews pick up later publication and revert to signed text on withdrawal', async t => {
  const manifest = { version: '2.0.0', notes: 'Signed', channel: 'stable' };
  let notes = null, calls = 0, now = 1000;
  t.mock.method(Date, 'now', () => now);
  const runtime = { status: { manifest }, releaseNotesOf: async () => { calls++; return notes; } };
  bind(runtime, manifest, identity, () => {});
  function render() {
    const state = { releaseNotes: manifest.notes };
    present(runtime, state);
    return state.releaseNotes;
  }
  assert.equal(render(), 'Signed'); await tick();
  notes = { summary: 'Published', sections: [] };
  assert.equal(render(), 'Signed'); assert.equal(calls, 1);
  now += 31000;
  render(); await tick();
  assert.equal(render(), 'Published');
  notes = null;
  now += 31000;
  render(); await tick();
  assert.equal(render(), 'Signed'); assert.equal(calls, 3);
});

test('a revoked login or late locale request cannot restore a previous Hub preview', async t => {
  const auth = require('../main/device-auth-request');
  const controller = new AbortController();
  auth.setRequestAdmission(() => ({ signal: controller.signal }));
  t.after(() => auth.setRequestAdmission(null));
  const manifest = { version: '2.0.0', notes: 'Signed', channel: 'stable' };
  const pending = Promise.withResolvers();
  const runtime = { status: { manifest }, releaseNotesOf: async (_, locale) =>
    locale === 'en-US' ? pending.promise : { summary: '当前版本', sections: [] } };
  let notifications = 0;
  bind(runtime, manifest, identity, () => notifications++);
  native.setLocale('en-US'); present(runtime, {}); await tick();
  native.setLocale('zh-CN'); present(runtime, {}); await tick();
  pending.resolve({ summary: 'Previous locale', sections: [] }); await tick();
  const current = {}; present(runtime, current);
  assert.equal(current.releaseNotes, '当前版本'); assert.equal(notifications, 1);
  controller.abort();
  const after = { releaseNotes: 'Signed' }; present(runtime, after);
  assert.equal(after.releaseNotes, 'Signed'); assert.equal(notifications, 2);
});

test('native presentation stops waiting after one second even when the notes request hangs', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const manifest = { version: '2.0.0', channel: 'stable' };
  const runtime = { status: { manifest }, releaseNotesOf: () => new Promise(() => {}) };
  bind(runtime, manifest, identity, () => {});
  present(runtime, {});
  let ready = false;
  const waiting = waitForPrompt(runtime).then(() => { ready = true; });
  t.mock.timers.tick(999);
  await tick();
  assert.equal(ready, false);
  t.mock.timers.tick(1);
  await waiting;
  assert.equal(ready, true);
});
