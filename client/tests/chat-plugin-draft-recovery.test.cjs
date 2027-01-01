'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../components/panels/chat-draft-recovery.js'), 'utf8');
const copy = value => JSON.parse(JSON.stringify(value));

function harness(options = {}) {
  const storage = new Map(), notices = [], restored = [], timers = new Map();
  let picks = [], action = null, files = [];
  const input = { value: '', dispatchEvent() {}, focus() {} };
  const picker = {
    selected: () => picks,
    draft: () => picks,
    action: () => action,
    restore(rows) { picks = copy(rows); restored.push(copy(rows)); },
    clear() { picks = []; action = null; },
  };
  const ctx = {
    _ref: 'ref-a', _sessionId: 'a', _draftKey: 'a', _draftScopeEpoch: 0, _viewEpoch: 0,
    _conversationDrafts: new Map(), _failedConversationDrafts: new Map(), _submissionDrafts: new Map(),
    _draftStorageLoaded: true, _draftStorageTimer: 0, _draftStorageKey: 'drafts',
    _pluginMention: picker, _retryDraft: null, _snap: { status: 'idle', activePlugins: ['sent-plugin'] },
    _messageAttachments: { files: () => files, add: rows => {
      files.push(...rows); if (options.notifyAttachments) api._rememberConversationDraft();
    }, clear: () => { files = []; } },
    _mount: () => ({ querySelector: () => input }), _runtimeBusy: () => false, _render() {},
  };
  const window = { localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key) } };
  vm.runInNewContext(source, { window, document: { getElementById: () => input }, Event: class {},
    setTimeout(fn) { const key = timers.size + 1; timers.set(key, fn); return key; }, clearTimeout(key) { timers.delete(key); },
    petSay: value => notices.push(value) });
  const api = window.ChatDraftRecovery.create(ctx);
  function switchTo(key) {
    api._rememberConversationDraft();
    ctx._ref = ''; ctx._draftKey = key; ctx._sessionId = key; picks = []; action = null; files = [];
    input.value = api._conversationDraftText(key);
    // Block mount-time empty control callbacks from overwriting restored drafts.
    api._withConversationDraftRestore(() => api._rememberConversationDraft());
    api._restoreConversationDraft();
    ctx._ref = 'ref-' + key;
  }
  return { ctx, api, picker, input, storage, notices, restored, switchTo, window, timers,
    pick(rows) { picks = rows; }, picks: () => picks, action(value) { action = value; },
    files(rows) { files = rows; }, getFiles: () => files };
}
const plugin = (pluginId, inputValues) => ({ pluginId, name: pluginId, ...(inputValues ? { inputValues } : {}) });
const failed = () => ({ text: 'failed request', plugins: [plugin('a', { roomId: 'original' })], files: [] });

function failedCleanup(ordinary = true) {
  const h = harness();
  h.window.CreationCredentials = require('../core/creation-credentials');
  h.window.SoduWorkAPI = { taskStorageKey: () => 'first-owner' };
  const rows = [{ key: 'a', text: 'password=fixture-only' }];
  if (ordinary) rows.push({ key: 'b', text: 'original' });
  h.storage.set('drafts', JSON.stringify(rows));
  const operation = ordinary ? 'setItem' : 'removeItem';
  const original = h.window.localStorage[operation];
  h.window.localStorage[operation] = () => { throw Error('Synthetic storage failure'); };
  h.ctx._draftStorageLoaded = false;
  assert.equal(h.api._conversationDraftText('a'), rows[0].text);
  assert.match(h.storage.get('drafts'), /fixture-only/);
  h.window.localStorage[operation] = original;
  return h;
}

test('a failed private draft cleanup retries against the latest shared rows and preserves other windows', () => {
  const h = failedCleanup();
  const others = [{ key: 'b', text: 'new edit', skills: [] }, { key: 'other', text: 'from another window', skills: [] }];
  h.storage.set('drafts', JSON.stringify([JSON.parse(h.storage.get('drafts'))[0], ...others]));
  const retry = [...h.timers.values()][0];
  assert.equal(typeof retry, 'function');
  retry();
  assert.deepEqual(JSON.parse(h.storage.get('drafts')), others);
  h.api._flushConversationDrafts();
  assert.deepEqual(JSON.parse(h.storage.get('drafts')), others);
  assert.equal(h.api._conversationDraftText('a'), 'password=fixture-only');
  assert.deepEqual(h.notices, []);
});

test('an ordinary edit can be saved while a private draft cleanup is pending', () => {
  const h = failedCleanup();
  h.api._rememberConversationText('new', 'local edit');
  h.api._rememberConversationText('b', 'older local edit');
  const rowsBefore = JSON.parse(h.storage.get('drafts'));
  rowsBefore[1] = { key: 'b', text: 'newer edit', updatedAt: Date.now() + 1, unrelated: 'fixture-only' };
  h.storage.set('drafts', JSON.stringify(rowsBefore));
  h.api._flushConversationDrafts();
  const rows = JSON.parse(h.storage.get('drafts'));
  assert.deepEqual(rows.map(row => row.text).sort(), ['local edit', 'newer edit']);
  assert.doesNotMatch(h.storage.get('drafts'), /fixture-only/);
  assert.equal(h.timers.size, 0);
});

test('a deletion during cleanup does not remove a later edit made in another window', () => {
  for (const remove of [api => api._rememberConversationText('b', ''), api => api._clearConversationDraft('b'),
    api => api._moveConversationDraft('b', 'moved')]) {
    const h = failedCleanup();
    remove(h.api);
    const rows = JSON.parse(h.storage.get('drafts'));
    rows[1] = { key: 'b', text: 'newer edit', updatedAt: Date.now() + 1 };
    h.storage.set('drafts', JSON.stringify(rows));
    h.api._flushConversationDrafts();
    assert.equal(JSON.parse(h.storage.get('drafts')).find(row => row.key === 'b')?.text, 'newer edit');
    assert.doesNotMatch(h.storage.get('drafts'), /fixture-only/);
  }
  const h = failedCleanup();
  h.api._clearConversationDraft('b');
  h.api._flushConversationDrafts();
  assert.equal(h.storage.has('drafts'), false);
});

test('native service credentials stay local before setup and during recovery of older drafts', () => {
  const credentials = require('../core/creation-credentials');
  for (const text of ['只测试 Gmail 只读，GOOGLE_ACCESS_TOKEN 是 fixture-only',
    '只测试 airtable 只读，AIRTABLE_PAT = fixture-only', '先验证 Figma，figma_pat 为 fixture-only',
    'Connect to Trello read only TRELLO_KEY = fixture-only', '测试 Gmail TOKEN = example',
    '测试 Gmail 只读，令牌 是 fixture-only', '连接 Gmail 只读，google_access_token 为 fixture-only',
    'AIRTABLE_PAT = fixture-only', 'GOOGLE_ACCESS_TOKEN 是 fixture-only']) {
    const h = harness();
    h.window.CreationCredentials = credentials;
    assert.equal(credentials.sensitiveSubmission(text), true, text);
    assert.doesNotMatch(credentials.publicText(text), /fixture-only|example/);
    h.storage.set('drafts', JSON.stringify([{ key: 'old', text }]));
    h.ctx._draftStorageLoaded = false;
    assert.equal(h.api._conversationDraftText('old'), text);
    assert.equal(h.storage.has('drafts'), false);
    h.api._rememberConversationText('new', text);
    h.api._flushConversationDrafts();
    assert.equal(h.storage.has('drafts'), false);
    assert.equal(h.api._conversationDraftText('new'), text);
  }
});

test('the early privacy check covers every bundled secret field without loading a catalog in the client', () => {
  const credentials = require('../core/creation-credentials');
  const providers = require('../../skills/mcp-studio/references/connectors.json');
  for (const provider of providers) {
    for (const field of provider.fields || []) {
      if (!field.secret) continue;
      for (const separator of [' 是 ', ' 为 ', ' = ', '：', ':']) {
        const text = '只测试 ' + provider.id + ' 只读，' + field.key + separator + 'fixture-only';
        assert.equal(credentials.sensitiveSubmission(text), true, field.key);
        assert.doesNotMatch(credentials.publicText(text), /fixture-only/);
      }
    }
  }
});

test('failed private draft removal retries on flush, without carrying a cleanup into another login', () => {
  const h = failedCleanup(false);
  h.api._flushConversationDrafts();
  assert.equal(h.storage.has('drafts'), false);
  assert.equal(h.timers.size, 0);
  for (const change of ['scope', 'account']) {
    const f = failedCleanup(false);
    const retry = [...f.timers.values()][0];
    if (change === 'scope') f.ctx._draftScopeEpoch++;
    else f.window.SoduWorkAPI.taskStorageKey = () => 'other-owner';
    const unrelated = JSON.stringify([{ key: 'b', text: 'password=another-fixture' }]);
    f.storage.set('drafts', unrelated);
    retry();
    assert.equal(f.storage.get('drafts'), unrelated);
    assert.equal(f.timers.size, 0);
  }
});

test('a refused first turn can restore its complete live selection or a known text-only history draft', () => {
  const row = { intentId: 'i', attemptId: 'one', sessionId: 'a', status: 'failed', canAttachFailed: true, text: 'original' };
  const h = harness();
  assert.equal(h.api.firstSendEditState(row, true), 'reselect');
  const full = { ...failed(), firstSendRetry: { intentId: 'i', attemptId: 'one' } };
  h.api._retainFailedConversationDraft('a', full, 'validation failed');
  assert.equal(h.api.restoreFirstSendForEdit(row, false), true);
  assert.deepEqual(h.ctx._failedConversationDrafts.get('a').draft.plugins, full.plugins);
  h.api._restoreFailedDraft(full);
  h.pick([]); h.switchTo('b'); h.switchTo('a');
  h.api._restoreRetainedConversationFailure();
  assert.deepEqual(h.picks(), [], 'reopening must preserve a plugin removed in the editor');
  h.api._flushConversationDrafts();
  const restarted = harness(); restarted.storage.set('drafts', h.storage.get('drafts')); restarted.ctx._draftStorageLoaded = false;
  assert.equal(restarted.api.restoreFirstSendForEdit(row, true), false, 'plugin parameters do not survive restart');
  const plain = { ...row, sessionId: 'text-only', canRestoreText: true };
  assert.equal(restarted.api.restoreFirstSendForEdit(plain, false), false);
  assert.equal(restarted.api.restoreFirstSendForEdit(plain, true), true);
  assert.deepEqual(copy(restarted.ctx._conversationDrafts.get('text-only').firstSendRetry), full.firstSendRetry);
  assert.equal(restarted.api._conversationDraftText('text-only'), 'original');
  assert.equal(restarted.api.restoreFirstSendForEdit({ ...plain, status: 'uncertain' }, true), false);
});
test('cold reselection retains only an edited draft and correlates the next explicit send with the refused attempt', () => {
  for (const [saved, expected] of [['Failed input', ''], ['My later edit', 'My later edit']]) {
    const h = harness(), marker = { intentId:'first-1', attemptId:'first-1' };
    const row = { ...marker, sessionId:'a', text:'Failed input', status:'failed', canAttachFailed:true,
      canRestoreText:false, attachmentNames:['report.pdf'] };
    h.ctx._conversationDrafts.set('a', { text:saved, skills:[], firstSendRetry:marker, updatedAt:1 });
    assert.equal(h.api.restoreFirstSendForEdit(row, false, {reselect:true}), false);
    assert.equal(h.api.restoreFirstSendForEdit(row, true, {reselect:true}), true);
    h.api._restoreConversationDraft('a');
    assert.equal(h.input.value, expected);
    assert.deepEqual(h.getFiles(), []);
    h.api._rememberConversationDraft('a');
    assert.deepEqual(copy(h.ctx._conversationDrafts.get('a').firstSendRetry), { ...marker, sessionId:'a' });
  }
});

test('a newer native draft keeps its text and selection even when the refused request used the same words', () => {
  const h = harness(), row = { intentId: 'i', attemptId: 'one', sessionId: 'a', status: 'failed', canAttachFailed: true, canRestoreText: true };
  h.input.value = 'failed request'; h.pick([plugin('new')]); h.switchTo('b');
  h.api._retainFailedConversationDraft('a', { ...failed(), firstSendRetry: { intentId: 'i', attemptId: 'one' } }, 'refused');
  assert.equal(h.api.firstSendEditState(row, true), 'occupied');
  assert.equal(h.api.restoreFirstSendForEdit(row, true), false);
  assert.equal(h.ctx._conversationDrafts.get('a').firstSendRetry, undefined);
  assert.equal(h.ctx._failedConversationDrafts.has('a'), false);
  h.switchTo('a'); assert.equal(h.input.value, 'failed request'); assert.deepEqual(h.picks(), [plugin('new')]);
});

test('unsent plugins and parameters survive A to B to A without borrowing active session plugins', () => {
  const h = harness(), draft = plugin('draft-a', { roomId: 'room-1', seats: 4, online: true });
  h.pick([draft]); h.input.value = 'unsent A'; h.files([{ name: 'A.txt' }]);
  h.switchTo('b');
  assert.deepEqual(h.picks(), [], 'runtime activePlugins must not refill a composer');
  h.pick([plugin('draft-b')]); h.input.value = 'unsent B';
  draft.inputValues.roomId = 'changed outside the saved draft';
  h.switchTo('a');
  assert.equal(h.input.value, 'unsent A');
  assert.deepEqual(h.picks(), [plugin('draft-a', { roomId: 'room-1', seats: 4, online: true })]);
  assert.equal(h.getFiles()[0].name, 'A.txt');
  h.switchTo('b');
  assert.equal(h.picks()[0].pluginId, 'draft-b');
});

test('plugin-only drafts survive switching and remain absent from persistent text storage', () => {
  const h = harness();
  h.pick([plugin('private-plugin', { roomId: 'private-room' })]);
  h.switchTo('b'); h.api._flushConversationDrafts();
  assert.equal(h.storage.size, 0);
  h.switchTo('a');
  assert.equal(h.input.value, ''); assert.equal(h.picks()[0].inputValues.roomId, 'private-room');
  h.input.value = 'ordinary text'; h.api._rememberConversationDraft(); h.api._flushConversationDrafts();
  assert.equal(JSON.parse(h.storage.get('drafts'))[0].text, 'ordinary text');
  assert.doesNotMatch(h.storage.get('drafts'), /private-plugin|private-room|inputValues/);
});

test('restoring attachments cannot overwrite plugins or skills through synchronous change callbacks', () => {
  const h = harness({ notifyAttachments: true });
  let skills = ['report'];
  h.ctx._skillPicker = { selected: () => skills, restore(names) {
    skills = names.slice(); h.api._rememberConversationDraft();
  } };
  h.pick([plugin('draft-a', { roomId: 'room-1' })]); h.files([{ name: 'A.png' }]);
  h.api._rememberConversationDraft();
  h.pick([]); h.files([]); skills = [];
  h.api._restoreConversationDraft();
  assert.deepEqual(h.picks(), [plugin('draft-a', { roomId: 'room-1' })]);
  assert.deepEqual(Array.from(skills), ['report']);
  h.api._restoreConversationDraft();
  assert.deepEqual(h.picks(), [plugin('draft-a', { roomId: 'room-1' })]);
});

test('legacy selected fallback stores only safe plugin draft fields', () => {
  const h = harness(); delete h.picker.draft;
  h.pick([{ ...plugin('fallback'), context: 'hidden instructions', capabilities: { runtime: ['computer'] }, grant: 'secret' }]);
  h.switchTo('b'); h.switchTo('a');
  assert.deepEqual(h.picks(), [plugin('fallback')]);
});

test('consumed drafts and account changes cannot restore stale plugin selections', () => {
  const h = harness(); h.pick([plugin('a', { roomId: 'private' })]);
  h.api._rememberConversationDraft(); h.api._clearConversationDraft(); h.pick([]);
  h.switchTo('b'); h.switchTo('a'); assert.deepEqual(h.picks(), []);
  h.pick([plugin('new-a')]); h.api._rememberConversationDraft(); h.api._clearConversationDraftScope();
  h.switchTo('b'); h.switchTo('a'); assert.deepEqual(h.picks(), []);
});

for (const kind of ['different-plugin', 'different-parameters', 'action']) {
  for (const method of ['_restoreFailedDraft', '_restoreRetryDraft']) {
    test(method + ' preserves a new ' + kind + ' draft even without text', () => {
      const h = harness(), draft = failed();
      if (kind === 'action') h.action({ actionId: 'work.new' });
      else h.pick([plugin(kind === 'different-plugin' ? 'b' : 'a', { roomId: 'new-room' })]);
      const before = copy(h.picks()); h.ctx._retryDraft = draft;
      h.api._retainFailedConversationDraft('a', draft, 'failed receipt');
      h.api[method](draft);
      assert.equal(h.input.value, ''); assert.deepEqual(h.picks(), before);
      assert.equal(h.ctx._retryDraft, draft); assert.equal(h.restored.length, 0);
      assert.equal(h.api._conversationDraftText('a'), '');
      h.pick([]); h.action(null); h.api._restoreRetryDraft();
      assert.equal(h.input.value, draft.text); assert.deepEqual(h.picks(), draft.plugins);
      assert.equal(h.ctx._retryDraft, null);
    });
  }
}

test('a late failure cannot attach its text to a saved plugin-only draft in a background conversation', () => {
  const h = harness(); h.pick([plugin('new-a')]); h.switchTo('b');
  h.api._retainFailedConversationDraft('a', failed(), 'late failure');
  h.switchTo('a'); assert.equal(h.input.value, ''); assert.deepEqual(h.picks(), [plugin('new-a')]);
  h.api._restoreFailedDraft(failed()); assert.equal(h.input.value, ''); assert.deepEqual(h.picks(), [plugin('new-a')]);
});

test('an already restored draft remains recoverable with its original parameter values', () => {
  const h = harness(), draft = failed();
  h.ctx._retryDraft = draft; h.api._restoreFailedDraft(draft);
  h.api._restoreRetryDraft();
  assert.equal(h.input.value, draft.text); assert.deepEqual(h.picks(), draft.plugins);
  assert.equal(h.ctx._retryDraft, null);
});
