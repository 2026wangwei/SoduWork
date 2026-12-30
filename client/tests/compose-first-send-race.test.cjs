'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { makeGlobals, stubGlobals, El } = require('./fixture/chat-draft-harness.cjs');
const ROOT = path.join(__dirname, '..');
const tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
async function until(check) { for (let i = 0; i < 40 && !check(); i++) await tick(); assert.ok(check()); }

function fixture(t, { modelReady = Promise.resolve(true), openReady, send, firstSendApi } = {}) {
  const calls = [], releases = [], opens = [];
  let owner = 'account-a', compose, picked = [], modelRequests = 0, receive;
  let runtime = 'pi', location = 'local', executionRevision = 0;
  const api = {
    ...firstSendApi,
    open: async options => { opens.push(options); if (openReady) await openReady;
      return { ok: true, ref: 'ref-first', sessionId: 'first-chat', snapshot: { messages: [] } }; },
    snapshot: async () => ({ ok: true, snapshot: { messages: [] } }),
    send: async (...args) => { calls.push(args); return send ? send(...args) : { ok: true }; },
    onEvent(fn) { receive = fn; return () => {}; }, release: async ref => { releases.push(ref); return { ok: true }; },
    history: async () => ({ ok: true, chats: [] }),
  };
  const f = makeGlobals(); stubGlobals(f.g, { piSession: api });
  if (firstSendApi) f.g.crypto = { randomUUID: require('node:crypto').randomUUID };
  f.g.SessionMemoryEntry.options = () => ({});
  f.g.SoduWorkAPI.taskStorageKey = () => owner;
  f.g.window = f.g;
  function publish() {
    for (const key of Object.keys(f.g)) {
      if (['require', 'setTimeout', 'clearTimeout'].includes(key)) continue;
      Object.defineProperty(globalThis, key, { value: f.g[key], configurable: true, writable: true });
    }
  }
  function load(name) {
    new Function('window', fs.readFileSync(path.join(ROOT, 'components/panels', name + '.js'), 'utf8'))(f.g);
    publish();
  }
  publish();
  // Use the production composer, NativeChat, draft store and session controller.
  // Only DOM rendering and the native runtime boundary use the existing fixture.
  for (const name of ['chat-draft-recovery', 'chat-composer-bindings', 'chat-session-controller',
    'panels-chat', 'compose-surface', 'panels-compose-work-actions', 'panels-plugin-builder-entry']) load(name);
  const panel = f.document.getElementById('composePanel'), input = new El('textarea', 'cpInput');
  panel.appendChild(input);
  const create = f.g.ComposeSurface.create;
  f.g.ComposeSurface.create = context => {
    compose = context;
    return { ...create(context), _panel: () => panel, _paintSetup() {}, refreshComposeRecommendations() {} };
  };
  f.g.ComposeRuntime = { value: () => runtime, ready: async () => true, accessSupported: () => false,
    restoreSelection: async (id, current) => { if (!current()) return false; runtime = id; return true; } };
  f.g.ComposeExecution = { value: () => location, revision: () => executionRevision,
    reset() { location = 'local'; executionRevision++; }, bind() {}, paint() {} };
  f.g.ComposeModelPicker = { ready: () => { modelRequests++; return modelReady; },
    value: () => ({ modelName: 'fixture-model' }), refresh() {} };
  publish(); load('panels-compose');
  compose._pluginMention = { selected: () => picked.slice(), draft: () => picked.slice(), action: () => null,
    clear: () => { picked = []; }, restore: rows => { picked = rows.slice(); },
    resolve: async (_chat, _project, text) => ({ text, items: picked.slice() }) };
  input.addEventListener('input', () => compose._rememberComposeDraft());
  f.g.openComposePanel({ newSession: true });
  t.after(() => f.g.NativeChat.reset());
  return { ...f, input, panel, calls, releases, opens, compose, receive: event => receive(event),
    readyCalls: () => modelRequests,
    owner: value => { owner = value; },
    runtime: value => { runtime = value; },
    location: value => { if (value !== location) executionRevision++; location = value; },
    type(text, plugins = []) { picked = plugins.slice(); input.value = text; input.dispatchEvent(new Event('input')); },
    plugins: () => picked.slice(),
    draft: key => f.g.NativeChat.getDraft(key || 'new'),
    submit: () => compose.makeDraft(),
    newSession: () => f.g.openComposePanel({ newSession: true }),
  };
}
const oldPlugin = { pluginId: 'local:app-developer', name: '即用开发' };
const newPlugin = { pluginId: 'local:new-plugin', name: 'New draft plugin' };

for (const changed of [false, true]) test('private first send waits for its built-in with a ' +
    (changed ? 'different selection' : 'matching catalog row'), async t => {
  const requests = [];
  const f = fixture(t, { firstSendApi: {
    async startFirstSend(req) { requests.push(req); return { ok: true, row: { title: 'Setup' } }; },
    async waitFirstSend() { return { ok: true, row: { status: 'accepted', sessionId: 'setup' } }; },
    async attachFirstSend() { return { ok: true, ref: 'setup-ref', sessionId: 'setup', snapshot: { messages: [] } }; },
  } });
  f.g.CreationCredentials = require('../core/creation-credentials');
  f.g.SoduWorkConnectorTags = require('../core/connector-tags');
  for (const file of ['core/creator-registry', 'components/panels/conversation-creation',
    'components/panels/mcp-studio-creator', 'core/connector-setup', 'components/panels/connector-config', 'core/connector-database-input'])
    new Function('window', fs.readFileSync(path.join(ROOT, file + '.js'), 'utf8'))(f.g);
  const picker = f.compose._pluginMention;
  const row = { pluginId: 'local:mcp-studio', builtIn: true };
  picker.setCreator = item => {
    if (item) queueMicrotask(() => picker.restore([changed ? newPlugin : row]));
  };
  picker.resolveCreator = async id => id === row.pluginId ? row : null;
  f.type('配置 MySQL，密码=synthetic-only');
  await f.submit();
  if (changed) {
    assert.deepEqual(requests, []);
    assert.deepEqual(f.plugins(), [newPlugin]);
    return;
  }
  assert.equal(requests.length, 1);
  assert.equal(requests[0].text, '连接「MySQL」');
  assert.deepEqual(requests[0].turn.plugins.map(item => item.pluginId), [row.pluginId]);
  assert.doesNotMatch(JSON.stringify(requests), /synthetic-only/);
});

test('ordinary starter keeps the survey request and HTML attachment without sending login details', async t => {
  const requests = [];
  const f = fixture(t, { firstSendApi: {
    async startFirstSend(req) { requests.push(req); return { ok: true, row: { title: 'Survey' } }; },
    async waitFirstSend() { return { ok: true, row: { status: 'accepted', sessionId: 'survey' } }; },
    async attachFirstSend() { return { ok: true, ref: 'survey-ref', sessionId: 'survey', snapshot: { messages: [] } }; },
  } });
  f.g.CreationCredentials = require('../core/creation-credentials');
  f.g.ConnectorSecretFile = require('../core/connector-secret-file');
  for (const file of ['core/creator-registry', 'components/panels/conversation-creation',
    'components/panels/package-creators', 'components/panels/mcp-studio-creator'])
    new Function('window', fs.readFileSync(path.join(ROOT, file + '.js'), 'utf8'))(f.g);
  const file = { name: 'survey.html' }, reference = { ...file, path: '/fixture/survey.html' };
  f.compose._attachments = { files: () => [file], has: () => true, clear() {}, analysis: async () => [],
    refs: async () => [reference], names: () => [file.name], libraryItems: () => [], submissionText: text => text };
  const text = '把它做成问卷小程序，管理员账号：demo，密码：synthetic-only，支持匿名填写。';
  f.type(text);
  await f.submit();
  assert.equal(requests.length, 1);
  const safe = f.g.CreationCredentials.publicText(text);
  assert.match(safe, /问卷小程序/);
  assert.equal(requests[0].text, safe);
  assert.equal(requests[0].turn.inputPreparation.userText, safe);
  assert.doesNotMatch(JSON.stringify(requests), /demo|synthetic-only/);
  assert.deepEqual(requests[0].attachments, [reference]);
  assert.equal(f.input.value, '');
});

function templateStarter(t) {
  const f = fixture(t), starts = [];
  f.g.CreationCredentials = require('../core/creation-credentials');
  f.g.SoduWorkConnectorTags = require('../core/connector-tags');
  for (const file of ['core/creator-registry', 'components/panels/conversation-creation',
    'components/panels/mcp-studio-creator'])
    new Function('window', fs.readFileSync(path.join(ROOT, file + '.js'), 'utf8'))(f.g);
  f.g.SoduWorkCreationDialogue = {
    reset() {}, active: () => false,
    startLocal(ctx, state, text, input, current, localOnly) {
      starts.push([state.templateKey, text, input === f.input, current(), localOnly]);
      // An unsupported template must still never fall back to the model.
      return undefined;
    },
  };
  f.g.WorkspaceHost = { open: (_route, payload) => ({ ...payload }) };
  function route(templateKey, options = {}, trusted = true) {
    const click = Object.assign(new f.g.Event('click'), { isTrusted: trusted,
      currentTarget: { dataset: { template: templateKey, templateLabel: 'MySQL' } } });
    return f.g.SoduWorkCreation.open('connector', { templateKey, brief: '连接「MySQL」', ...options }, click);
  }
  return { ...f, starts, route };
}

test('a directory click starts only a local template setup once, with no fallback to a model', async t => {
  const f = templateStarter(t);
  // The built-in creator appears in selected(), but was not a manual draft selection.
  f.compose._pluginMention.selected = () => [{ pluginId: 'local:mcp-studio' }];
  const payload = f.route('connector-mysql');
  await f.g.openComposePanel(payload);
  assert.deepEqual(f.starts, [['connector-mysql', '连接「MySQL」', true, true, true]]);
  f.type('');
  await f.g.openComposePanel(payload);
  assert.equal(f.starts.length, 1);
  assert.equal(f.calls.length + f.opens.length + f.readyCalls(), 0);
});

for (const change of ['adapter', 'cloud', 'round-trip']) test(
  'a pending local template lookup expires after an execution change: ' + change, async t => {
    const f = templateStarter(t), lookup = deferred(), started = deferred();
    let admitted;
    f.g.SoduWorkCreationDialogue.startLocal = async (_ctx, _state, _text, _input, current) => {
      assert.equal(current(), true);
      started.resolve();
      await lookup.promise;
      admitted = current();
      return admitted;
    };
    const opening = f.g.openComposePanel(f.route('connector-mysql'));
    await started.promise;
    if (change === 'adapter') f.runtime('freehand');
    else {
      f.location('cloud');
      if (change === 'round-trip') f.location('local');
    }
    lookup.resolve();
    await opening;
    assert.equal(admitted, false);
    assert.equal(f.calls.length + f.opens.length + f.readyCalls(), 0);
  });

test('leaving local template setup restores the ordinary draft and ignores stale releases', async t => {
  const f = templateStarter(t), creator = f.g.SoduWorkCreation;
  f.type('unsent personal draft', [newPlugin]);
  await f.g.openComposePanel(f.route('connector-mysql'));
  const state = creator.current(f.compose);
  f.type('');
  f.g.SoduWorkCreationDialogue.active = () => true;
  f.input.dataset.localSetup = 'true';
  f.type('private reply');
  creator.releaseLocal(f.compose, state);
  assert.equal(creator.current(f.compose), state);
  assert.equal(f.draft(state.key), '');
  assert.equal(f.draft(), 'unsent personal draft');
  // The dialogue disposes its private input before releasing the creator.
  f.type('');
  delete f.input.dataset.localSetup;
  f.g.SoduWorkCreationDialogue.active = () => false;
  creator.releaseLocal(f.compose, state);
  assert.equal(f.input.value, 'unsent personal draft');
  assert.deepEqual(f.plugins(), [newPlugin]);
  f.newSession();
  assert.equal(f.input.value, 'unsent personal draft');
  assert.deepEqual(f.plugins(), [newPlugin]);
  await f.g.openComposePanel(f.route('connector-redis'));
  f.type('newer template draft');
  creator.releaseLocal(f.compose, state);
  assert.equal(f.input.value, 'newer template draft');
  assert.equal(f.draft(), 'unsent personal draft');
  assert.equal(f.calls.length + f.opens.length, 0);
});

test('restored, expired, unrelated or synthetic template requests only prefill the composer', async t => {
  const f = templateStarter(t);
  for (const route of [f.route('a', {}, false), f.g.SoduWorkCreation.open('connector', {
    templateKey: 'b', brief: '连接「MySQL」',
  }, { isTrusted: true, type: 'click', currentTarget: { dataset: { template: 'b', templateLabel: 'MySQL' } } }),
    JSON.parse(JSON.stringify(f.route('c'))), f.route('d', { assetId: 'another' }),
    f.route('e', { operation: 'improve' }), f.route('f', { brief: 'other text' }),
    f.route('g', { provider: 'other' }), f.route('h', { contextPrompts: ['background'] }),
    { ...f.route('i'), prefill: 'changed text' }, { ...f.route('j'), projectId: 'project' }]) {
    await f.g.openComposePanel(route);
    assert.equal(f.input.value, route.prefill);
    assert.equal(f.starts.length, 0, route.creation.templateKey);
  }
  const scoped = f.route('k');
  f.owner('account-b');
  await f.g.openComposePanel(scoped);
  const expired = f.route('l');
  t.mock.method(Date, 'now', () => Number.MAX_SAFE_INTEGER);
  await f.g.openComposePanel(expired);
  assert.equal(f.starts.length + f.calls.length + f.opens.length, 0);
});

test('a directory click leaves the template draft and other context unsent', async t => {
  const f = templateStarter(t);
  await f.g.openComposePanel(f.route('connector-mysql', {}, false));
  f.type('keep my draft');
  await f.g.openComposePanel(f.route('connector-mysql'));
  assert.equal(f.input.value, 'keep my draft');
  f.compose._attachments = { has: () => true, files: () => [{ name: 'draft.txt' }], clear() {} };
  await f.g.openComposePanel(f.route('connector-postgres'));
  f.compose._attachments = null;
  f.compose._pluginMention.draft = () => [newPlugin];
  await f.g.openComposePanel(f.route('connector-mariadb'));
  f.compose._pluginMention.draft = () => [];
  const unhandled = f.route('connector-redis');
  delete f.g.SoduWorkCreationDialogue.startLocal;
  await f.g.openComposePanel(unhandled);
  assert.equal(f.starts.length + f.calls.length + f.opens.length, 0);
});

test('the history send uses the ordinary starter and foreign prefills cannot submit', async t => {
  const f = fixture(t);
  const payload = { newSession: true, tab: 'chat', historyAdapterId: 'codex', contextPrompts: ['Prior dialogue'],
    historyDraftText: 'continue from history' };
  f.g.WorkspaceHost = { open: (_route, draft) => f.g.openComposePanel(draft) };
  assert.equal(f.g.openComposePanel({ ...payload, historySubmission: {} }), true);
  assert.equal(f.calls.length, 0);
  assert.equal(f.input.value, payload.historyDraftText);
  assert.equal(f.g.submitHistoryContinuation(payload, () => false), false);
  await f.g.submitHistoryContinuation(payload, () => true);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0][1], payload.historyDraftText);
  assert.equal(f.opens.length, 1);
  assert.equal(f.opens[0].cwd, '');
  assert.equal(f.opens[0].adapterId, 'codex');
  assert.deepEqual(f.opens[0].contextPrompts, payload.contextPrompts);
});

test('an unavailable archived harness keeps the follow-up unsent', async t => {
  const f = fixture(t);
  f.g.WorkspaceHost = { open: (_route, draft) => f.g.openComposePanel(draft) };
  f.g.ComposeRuntime.restoreSelection = async () => false;
  const draft = { newSession: true, tab: 'chat', historyAdapterId: 'codex', contextPrompts: ['Prior dialogue'],
    historyDraftText: 'Current request' };
  assert.equal(await f.g.submitHistoryContinuation(draft, () => true), false);
  assert.equal(f.input.value, 'Current request');
  assert.equal(f.calls.length, 0);
});

test('remote workflow retries send only explicit public instructions and leave unrelated drafts alone', async t => {
  const f = fixture(t), retries = [];
  f.g.CreationCredentials = require('../core/creation-credentials');
  f.g.SoduWorkAPI.retryTaskPluginGate = async (...args) => { retries.push(args); return { ok: true }; };
  const input = new El('textarea', 'nchatInput');
  const context = {
    _snap: { cloudHandoff: { workflow: true, workflowRecovery: {
      runId: 'run', nodeKey: 'implement', ref: 'remote-ref', canRetry: true,
    } } },
    _ref: 'device-handle', _viewEpoch: 1, _draftScopeEpoch: 1, _sendState: 'idle',
    _draftOwnerScope: () => 'owner', _mount: () => ({ querySelector: () => input }),
  };
  const sender = f.g.ChatSessionController.create(context);
  const text = 'Please review password=synthetic-only';
  input.value = text;
  assert.equal(await sender._retryRemoteWorkflow({ withoutText: true }), true);
  assert.equal(retries[0][3].instruction, '');
  assert.equal(input.value, text);
  context._snap.cloudHandoff.workflowRecovery.canRetry = true;
  assert.equal(await sender._send(), true);
  assert.equal(retries[1][3].instruction, f.g.CreationCredentials.publicText(text));
  assert.doesNotMatch(JSON.stringify(retries), /synthetic-only/);
});

test('a failed remote workflow routes composer text to the pinned attempt and keeps newer input', async t => {
  const f = fixture(t);
  const pending = deferred(), retries = [];
  f.g.SoduWorkAPI.retryTaskPluginGate = (...args) => { retries.push(args); return pending.promise; };
  const input = new El('textarea', 'nchatInput');
  let renderCount = 0;
  const context = {
    _snap: { cloudHandoff: { workflow: true, workflowRecovery: {
      runId: 'run', nodeKey: 'implement', ref: 'remote-ref', canRetry: true,
    } } },
    _ref: 'device-handle', _viewEpoch: 1, _draftScopeEpoch: 1, _sendState: 'idle',
    _draftOwnerScope: () => 'owner',
    _mount: () => ({ querySelector: () => input }),
    _render() { renderCount++; },
    _beginSendState() { this._sendState = 'sending'; return 1; },
    _finishSendState() { this._sendState = 'idle'; },
  };
  const sender = f.g.ChatSessionController.create(context);
  assert.equal(await sender._sendCore('ordinary text'), false);
  assert.equal(await sender._send(), false);
  input.value = 're-check the remote branch';
  const attempt = sender._send();
  assert.equal(await sender._send(), false);
  assert.deepEqual(retries, [['run','implement',undefined,{sourceRef:'remote-ref',instruction:input.value}]]);
  input.value = 'draft written while retry is starting';
  pending.resolve({ ok: true });
  assert.equal(await attempt, true);
  assert.equal(context._snap.cloudHandoff.workflowRecovery.canRetry, false);
  assert.equal(input.value, 'draft written while retry is starting');
  assert.equal(renderCount, 1);
  assert.equal(await sender._send(), false);
  assert.equal(retries.length, 1);
  assert.equal(f.calls.length, 0);
});

test('a paused local workflow uses normal send and preserves edits made while it resumes', async t => {
  const pending = deferred();
  const f = fixture(t, { send: () => pending.promise });
  const input = new El('textarea', 'nchatInput');
  input.value = '继续';
  const reopened = [];
  f.g.PluginDebugCard = { canContinue: ref => ref === 'paused-ref', open: options => reopened.push(options) };
  const context = {
    _ref: 'paused-ref', _snap: { status: 'running' }, _viewEpoch: 1, _draftScopeEpoch: 1,
    _submissionSeq: 0, _sendState: 'idle', _draftOwnerScope: () => 'owner',
    _mount: () => ({ querySelector: () => input }), _api: () => f.g.soduWorkAPI.piSession,
    _composerControls: { modelCatalogState: () => ({ blocked: true }) },
    _beginSendState() { this._sendState = 'sending'; return 1; },
    _finishSendState() { this._sendState = 'idle'; },
  };
  const sender = f.g.ChatSessionController.create(context);
  const attempt = sender._sendCore();
  assert.equal(await sender._sendCore(), false);
  assert.equal(f.calls.length, 1);
  const [ref, text, attachments, options] = f.calls[0];
  assert.equal(ref, 'paused-ref');
  assert.equal(text, '继续');
  assert.deepEqual(attachments, []);
  assert.equal(options.workflowContinuation, true);
  assert.match(options.submissionId, /^ui-/);
  input.value = 'a new draft';
  pending.resolve({ ok: true, workflowContinuation: { runId: 'workflow' }, snapshot: { status: 'queued' } });
  assert.equal(await attempt, true);
  assert.equal(input.value, 'a new draft');
  assert.equal(context._snap.status, 'queued');
  assert.deepEqual(reopened, [{ ref: 'paused-ref', mode: 'conversation' }]);
});

test('a pre-allocation draft opens an ordinary composer without allocating and consumes its original intent only on send', async t => {
  const calls = [];
  const row = { intentId: 'first-original', attemptId: 'first-attempt', status: 'failed', text: 'original text',
    canRestoreText: true, draftOptions: { adapterId: 'pi', modelName: 'glm-model', cwd: 'X:/project',
      projectId: 'P', sidebarProjectId: 'S', mode: 'full', accessMode: 'standard' } };
  const f = fixture(t, { firstSendApi: {
    async startFirstSend(request) { calls.push(request); return { ok: true, row: { title: request.text } }; },
    async waitFirstSend() { return { ok: true, row: { status: 'accepted', sessionId: 'native-fixed' } }; },
    async attachFirstSend() { return { ok: true, ref: 'ref-fixed', sessionId: 'native-fixed', snapshot: { messages: [] } }; },
  } });
  f.g.ChatWorkbenchAnnotations.submit = submit => submit({ notes: [] });
  f.type('unrelated new chat draft', [newPlugin]);
  f.g.NativeChat.rememberDraft(row.intentId, 'next turn from earlier');
  assert.equal(f.g.openComposePanel({ firstSendDraft: row }), true);
  assert.equal(f.opens.length, 0); assert.equal(calls.length, 0);
  const input = f.document.getElementById('nchatInput');
  assert.equal(input.value, 'original text');
  input.value = ''; input.dispatchEvent(new Event('input'));
  input.value = 'revised after clearing'; input.dispatchEvent(new Event('input'));
  assert.equal(await f.g.NativeChat.send(), true);
  assert.equal(calls.length, 1); assert.equal(calls[0].intentId, row.intentId);
  assert.equal(calls[0].retryAttempt.expected, row.attemptId); assert.equal(calls[0].text, 'revised after clearing');
  for (const [key, value] of Object.entries(row.draftOptions)) assert.equal(calls[0].open[key], value);
  assert.equal(f.draft('native-fixed'), 'next turn from earlier');
  assert.equal(f.draft('new'), 'unrelated new chat draft');
});

test('a refusal before allocation after navigating away keeps the complete plugin draft and the next-turn input separate', async t => {
  const finished = deferred(); let row;
  const f = fixture(t, { firstSendApi: {
    async startFirstSend(request) {
      row = { status: 'failed', intentId: request.intentId, attemptId: request.intentId, canRestoreText: false,
        text: request.text, draftOptions: { adapterId: 'pi', modelName: 'fixture-model' } };
      return { ok: true, row: { title: request.text } };
    },
    async waitFirstSend() { await finished.promise; return { ok: true, row }; },
  } });
  f.type('requires plugin options', [{ ...oldPlugin, inputValues: { name: 'sample' } }]);
  const pending = f.submit(); await until(() => Boolean(row));
  const next = f.document.getElementById('nchatInput'); next.value = 'next turn'; next.dispatchEvent(new Event('input'));
  f.newSession(); f.type('other chat'); finished.resolve(); await pending;
  assert.equal(f.g.NativeChat.firstSendEditState(row, false), 'starter');
  assert.equal(f.g.openComposePanel({ firstSendDraft: row }), true);
  assert.equal(f.document.getElementById('nchatInput').value, 'requires plugin options');
  assert.equal(f.draft(row.intentId), 'next turn'); assert.equal(f.draft('new'), 'other chat');
  assert.equal(f.opens.length, 0); assert.equal(f.calls.length, 0);
});

test('new-session navigation during model preparation cannot send old text or clear the newer draft and plugin', async t => {
  const ready = deferred(), f = fixture(t, { modelReady: ready.promise });
  f.type('original submitted text', [oldPlugin]);
  const pending = f.submit(); await until(() => f.readyCalls());
  f.newSession(); f.type('new unsent text', [newPlugin]);
  ready.resolve(true); await pending;
  assert.equal(f.calls.length, 0);
  assert.equal(f.panel.dataset.stage, 'compose');
  assert.equal(f.input.value, 'new unsent text');
  assert.equal(f.draft(), 'new unsent text');
  assert.deepEqual(f.plugins(), [newPlugin]);
});

test('account changes during model preparation reject the old request even before the scope event arrives', async t => {
  const ready = deferred(), f = fixture(t, { modelReady: ready.promise });
  f.type('account A request'); const pending = f.submit(); await until(() => f.readyCalls());
  f.owner('account-b'); ready.resolve(true); await pending;
  assert.equal(f.calls.length, 0);
  assert.equal(f.input.value, 'account A request');
  assert.equal(f.panel.dataset.stage, 'compose');
});

for (const selection of ['runtime', 'execution']) test(selection + ' changes during model preparation cannot dispatch the earlier draft', async t => {
  const ready = deferred(), f = fixture(t, { modelReady: ready.promise });
  f.type('request under original selection', [oldPlugin]);
  const pending = f.submit(); await until(() => f.readyCalls());
  if (selection === 'runtime') f.runtime('codex');
  else { f.location('cloud'); f.location('local'); }
  ready.resolve(true); await pending;
  assert.equal(f.opens.length, 0, 'changed selection must be rejected before opening a runtime');
  assert.equal(f.calls.length, 0);
  assert.equal(f.panel.dataset.stage, 'compose');
  assert.equal(f.input.value, 'request under original selection');
  assert.equal(f.draft(), 'request under original selection');
  assert.deepEqual(f.plugins(), [oldPlugin]);
});

test('ordinary attachment preparation cannot start a stale first send after new-session navigation', async t => {
  const analysis = deferred(), f = fixture(t); let analysing = false;
  f.compose._attachments = { files: () => [], has: () => true, clear() {},
    analysis: () => { analysing = true; return analysis.promise; }, refs: async () => [],
    names: () => [], libraryItems: () => [], submissionText: text => text };
  f.type('old attachment request'); const pending = f.submit(); await until(() => analysing);
  f.newSession(); f.type('new attachment draft'); analysis.resolve([]); await pending;
  assert.equal(f.calls.length, 0);
  assert.equal(f.input.value, 'new attachment draft');
  assert.equal(f.draft(), 'new attachment draft');
});

for (const change of ['none', 'edit', 'navigate']) test('unreadable starter attachments cannot dispatch or overwrite another draft: ' + change, async t => {
  const reading = deferred(), notices = [];
  let checking = false, requests = 0;
  const f = fixture(t, { firstSendApi: { startFirstSend: async () => { requests++; } } });
  f.g.petSay = message => notices.push(message);
  const file = { name: 'moved.txt' };
  f.compose._attachments = { files: () => [file], has: () => true, clear() {}, add() {}, names: () => [file.name],
    analysis: async () => [], libraryItems: () => [],
    async refs(_api, { unreadable }) { checking = true; await reading.promise; unreadable.push(file.name); return []; } };
  f.type('read the file');
  const pending = f.submit(); await until(() => checking);
  if (change === 'navigate') f.newSession();
  if (change !== 'none') f.type('my new text');
  reading.resolve(); await pending;
  assert.equal(requests, 0); assert.equal(f.opens.length, 0); assert.equal(f.calls.length, 0);
  assert.equal(f.panel.dataset.stage, 'compose');
  assert.equal(f.input.value, change === 'none' ? 'read the file' : 'my new text');
  assert.equal(f.compose._attachments.files()[0], file);
  if (change === 'none') assert.match(notices.join(' '), /moved.txt/);
  else assert.deepEqual(notices, []);
});

test('a normal accepted first send consumes only its original draft and plugin selection', async t => {
  const f = fixture(t); f.type('normal request', [oldPlugin]); await f.submit();
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0][1], 'normal request');
  assert.equal(f.calls[0][3].plugins[0].pluginId, oldPlugin.pluginId);
  assert.equal(f.input.value, ''); assert.equal(f.draft(), ''); assert.deepEqual(f.plugins(), []);
});

test('an explicit plugin-only first send waits for missing fields once without editing the composer', async t => {
  const f = fixture(t), pending = deferred(), resolutions = [];
  const picker = f.compose._pluginMention;
  picker.pluginOnlyText = () => 'Use the selected plugin.';
  picker.resolve = async (_chat, _project, text, context) => {
    resolutions.push({ text, context });
    return pending.promise;
  };
  f.type('', [newPlugin]);
  assert.equal(resolutions.length, 0);
  const first = f.submit();
  await until(() => resolutions.length);
  await f.submit();
  assert.equal(resolutions.length, 1);
  assert.equal(resolutions[0].context.inputText, '');
  assert.equal(f.input.value, '');
  assert.equal(f.calls.length, 0);
  pending.resolve({ items: [{ ...newPlugin, inputValues: { goal: 'private answer' } }] });
  await first;
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0][1], 'Use the selected plugin.');
  assert.equal(f.calls[0][3].plugins[0].inputValues.goal, 'private answer');
  assert.equal(f.calls[0][3].inputPreparation.userText, '');
});

test('empty sends without eligible plugins or outside ordinary local chat do not enter plugin resolution', async t => {
  const f = fixture(t);
  f.type('', [newPlugin]);
  let resolutions = 0;
  f.compose._pluginMention.resolve = () => { resolutions++; return null; };
  await f.submit();
  f.compose._pluginMention.pluginOnlyText = () => 'Use the selected plugin.';
  for (const mode of ['goal', 'task', 'schedule', 'chat']) {
    f.compose._intent = { current: () => ({ mode }), reset() {} };
    if (mode === 'chat') f.location('cloud');
    await f.submit();
  }
  assert.equal(resolutions, 0);
  assert.equal(f.calls.length, 0);
  assert.equal(f.opens.length, 0);
  assert.deepEqual(f.plugins(), [newPlugin]);
});

test('a skill label is visible on the first turn but cannot answer a plugin question', async t => {
  const f = fixture(t);
  f.type('', [newPlugin]);
  f.compose._skillPicker = { selected: () => ['summarize'], consume() {} };
  f.g.ComposeSkills = { submission: (text, skills) => ({ text: text || '#summarize', skills }) };
  let plan;
  f.compose._pluginMention.resolve = async (_chat, _project, text, context) => {
    plan = { text, inputText: context.inputText };
    return null;
  };
  await f.submit();
  assert.deepEqual(plan, { text: '#summarize', inputText: '' });
  assert.equal(f.calls.length, 0);
  assert.equal(f.input.value, '');
  assert.deepEqual(f.plugins(), [newPlugin]);
});

for (const text of ['', 'original request']) test('a first send cannot ask about a replacement plugin: ' + (text || 'empty'), async t => {
  const ready = deferred(), f = fixture(t, { modelReady: ready.promise });
  const plans = [];
  f.compose._pluginMention.pluginOnlyText = () => 'Use the selected plugin.';
  f.compose._pluginMention.resolve = async () => { plans.push(f.plugins()); return null; };
  f.type(text, [oldPlugin]);
  const pending = f.submit();
  await until(() => f.readyCalls());
  f.type(text, [newPlugin]);
  ready.resolve(true);
  await pending;
  assert.deepEqual(plans, []);
  assert.equal(f.calls.length, 0);
  assert.deepEqual(f.plugins(), [newPlugin]);
});

test('a first send waits for the plugin selected by a pending trial', async t => {
  const f = fixture(t), ready = deferred();
  f.compose._pluginMention.select = async id => {
    await ready.promise;
    const item = { pluginId: id };
    f.compose._pluginMention.restore([item]);
    return item;
  };
  f.g.openComposePanel({ newSession: true, pluginId: newPlugin.pluginId, pluginTrial: true });
  f.type('trial request');
  const pending = f.submit();
  await until(() => f.readyCalls());
  ready.resolve();
  await pending;
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0][3].plugins[0].pluginId, newPlugin.pluginId);
});

test('binding annotations cannot re-fold the submitted starter body into the next draft', async t => {
  const saved = deferred(), text = '长文本'.repeat(520);
  let admitted, tray;
  const f = fixture(t, { firstSendApi: {
    async startFirstSend(req) { admitted = req; await saved.promise; return { ok: true, row: { title: 'first' } }; },
    async waitFirstSend() { return { ok: true, row: { status: 'accepted', sessionId: 'native' } }; },
    async attachFirstSend() { return { ok: true, ref: 'native-ref', sessionId: 'native', snapshot: { messages: [] } }; },
  } });
  new Function('window', fs.readFileSync(path.join(ROOT, 'components/panels/conversation-attachments.js'), 'utf8'))(f.g);
  const controller = f.g.ConversationAttachments;
  const previous = globalThis.ConversationAttachments;
  t.after(() => { globalThis.ConversationAttachments = previous; });
  f.g.ConversationAttachments = globalThis.ConversationAttachments = {
    ...controller, create: options => (tray = controller.create(options)),
  };
  // Annotation sync dispatches input as the newly mounted chat binds its controls.
  f.g.ChatWorkbenchAnnotations.bind = el => el.querySelector('#nchatInput').dispatchEvent(new Event('input'));
  f.type(text);
  const pending = f.submit();
  await until(() => admitted);
  assert.equal(admitted.text, text);
  assert.equal(tray.files().length, 0);
  assert.ok(tray.foldInput(text), 'a new draft can intentionally repeat the same text');
  saved.resolve(); await pending;
  assert.equal(tray.files().length, 1);
  assert.equal(f.draft('native'), text);
});

test('click and Enter during starter checks share one submission', async t => {
  const ready = deferred(), f = fixture(t, { modelReady: ready.promise });
  const button = f.panel.appendChild(new El('button', 'cpGo'));
  f.type('Generate one report');
  const first = f.submit();
  assert.equal(button.getAttribute('aria-busy'), 'true');
  await f.submit();
  await until(() => f.readyCalls());
  assert.equal(f.opens.length, 0);
  ready.resolve(true);
  await first;
  assert.equal(f.opens.length, 1);
  assert.equal(f.calls.length, 1);
  assert.equal(button.getAttribute('aria-busy'), 'false');
});

test('leaving a pending starter releases the new view without clearing its own send', async t => {
  const old = deferred(), next = deferred(), f = fixture(t);
  const button = f.panel.appendChild(new El('button', 'cpGo'));
  let checks = 0;
  f.g.ComposeModelPicker.ready = () => ++checks === 1 ? old.promise : next.promise;
  f.type('Abandoned starter');
  const first = f.submit();
  await until(() => checks === 1);
  f.newSession();
  assert.equal(button.getAttribute('aria-busy'), 'false');
  f.type('Send from this starter');
  const second = f.submit();
  await until(() => checks > 1);
  old.resolve(true);
  await first;
  assert.equal(button.getAttribute('aria-busy'), 'true');
  assert.equal(f.calls.length, 0);
  next.resolve(true);
  await second;
  assert.deepEqual(f.calls.map(call => call[1]), ['Send from this starter']);
  assert.equal(button.getAttribute('aria-busy'), 'false');
});

for (const accepted of [true, false]) test('navigation after actual send preserves the new draft when its late receipt is ' + accepted, async t => {
  const ack = deferred(), f = fixture(t, { send: () => ack.promise });
  f.type('already dispatched request', [oldPlugin]); const pending = f.submit();
  await until(() => f.calls.length === 1);
  f.newSession();
  assert.equal(f.input.value, ''); assert.deepEqual(f.plugins(), []);
  f.type('independent new draft', [newPlugin]);
  ack.resolve({ ok: accepted, reason: accepted ? '' : 'Synthetic refusal' }); await pending;
  assert.equal(f.calls.length, 1, 'no duplicate send');
  assert.deepEqual(f.releases, ['ref-first'], 'navigation releases the renderer handle only');
  assert.equal(f.panel.dataset.stage, 'compose');
  assert.equal(f.input.value, 'independent new draft'); assert.equal(f.draft(), 'independent new draft');
  assert.deepEqual(f.plugins(), [newPlugin]);
  if (!accepted) assert.equal(f.draft('first-chat'), 'already dispatched request');
});

test('a refused first send retains the unsent input in its original conversation', async t => {
  const f = fixture(t, { send: async () => ({ ok: false, reason: 'Synthetic refusal' }) });
  f.type('unsent original request'); await f.submit();
  assert.equal(f.calls.length, 1);
  assert.equal(f.document.getElementById('nchatInput').value, 'unsent original request');
  assert.equal(f.draft('first-chat'), 'unsent original request');
});

test('a refused first send restores explicit answers without freezing fields inferred from the message', async t => {
  const f = fixture(t, { send: async () => ({ ok: false, reason: 'Synthetic refusal' }) });
  const restored = [];
  f.g.ChatPluginMention = globalThis.ChatPluginMention = { create: () => ({
    selected: () => [], draft: () => [], clear() {}, destroy() {}, restore: rows => restored.push(...rows),
  }) };
  const plugin = { ...newPlugin, inputValues: { format: 'video' } };
  f.type('first story', [plugin]);
  f.compose._pluginMention.resolve = async (_chat, _project, text) => ({
    text, items: [{ ...plugin, inputValues: { format: 'video', storyText: text } }],
  });
  await f.submit();
  assert.equal(f.calls[0][3].plugins[0].inputValues.storyText, 'first story');
  assert.deepEqual(restored[0].inputValues, { format: 'video' });
});


test('capture failures without a snapshot notify only the active conversation and never resend the turn', async t => {
  const f = fixture(t);
  f.type('complete a report'); await f.submit();
  await until(() => f.calls.length === 1);
  const notices = [];
  f.g.petSay = text => notices.push(text);
  const reason = 'The archived original can still be exported.';
  f.receive({ kind: 'artifact-capture-error', ref: 'another-chat', reason });
  f.receive({ kind: 'artifact-capture-error', ref: 'ref-first', reason });
  assert.deepEqual(notices, [reason]);
  assert.equal(f.calls.length, 1);
});

test('a new app generation request can finish after switching to another new conversation without clearing its input', async t => {
  const admitted = [], gate = deferred();
  const f = fixture(t, { firstSendApi: {
    async startFirstSend(request) { admitted.push(request); return { ok: true, row: { title: request.text } }; },
    async waitFirstSend() { await gate.promise; return { ok: true, row: { status: 'accepted', sessionId: 'original' } }; },
    async attachFirstSend() { assert.fail('a departed view cannot attach the original session'); },
  } });
  f.g.PluginBuilderEntry.openApp('make app A');
  f.type('make app A', [oldPlugin]); const sending = f.submit(); await until(() => admitted.length === 1);
  f.newSession(); f.type('independent draft B', [newPlugin]); gate.resolve(); await sending;
  assert.equal(f.input.value, 'independent draft B'); assert.deepEqual(f.plugins(), [newPlugin]);
  assert.equal(admitted[0].text, 'make app A'); assert.equal(admitted[0].turn.plugins[0].pluginId, oldPlugin.pluginId);
  assert.equal(admitted[0].open.pluginEditId, '');
  assert.equal(admitted[0].open.modelName, 'fixture-model'); assert.equal(f.calls.length, 0);
});

test('attaching an empty first-send handle waits for the first rendered body before marking it read', async t => {
  const reads = [], frames = [];
  const f = fixture(t, { firstSendApi: {
    async startFirstSend() { return { ok: true, row: { title: 'Draft' } }; },
    async waitFirstSend() { return { ok: true, row: { status: 'accepted', sessionId: 'native' } }; },
    async attachFirstSend() { return { ok: true, ref: 'handle', sessionId: 'native', snapshot: { messages: [] } }; },
  } });
  f.g.WorkspaceShell = { markChatRead: id => reads.push(id) };
  f.type('Draft'); await f.submit();
  assert.deepEqual(reads, []);
  f.g.requestAnimationFrame = fn => frames.push(fn);
  f.receive({ ref: 'handle', kind: 'snapshot', snapshot: { messages: [{ role: 'assistant', text: 'Answer' }] } });
  frames.forEach(fn => fn());
  assert.deepEqual(reads, ['native']);
});

test('an ordinary first send attaches the exact admitted handle when its view remains active', async t => {
  let intentId, attached, admitted;
  const saved = deferred();
  const f = fixture(t, { firstSendApi: {
    async startFirstSend(req) { admitted = req; intentId = req.intentId; await saved.promise; return { ok: true, row: { title: req.text } }; },
    async waitFirstSend(id) { assert.equal(id, intentId); return { ok: true, row: { status: 'accepted', sessionId: 'native' } }; },
    async attachFirstSend(id) { attached = id; return { ok: true, ref: 'native-ref', sessionId: 'native',
      snapshot: { messages: [{ role: 'user', text: 'make skill', submissionId: id }] } }; },
  } });
  const file = { name: 'reference.txt' }, reference = { name: file.name, path: '/fixture/reference.txt' };
  f.compose._attachments = { files: () => [file], has: () => true, clear() {}, analysis: async () => [],
    refs: async () => [reference], names: () => [file.name], libraryItems: () => [], submissionText: text => text };
  f.compose._skillPicker = { selected: () => ['source-audit'], consume() {} };
  f.type('make skill', [oldPlugin]); const pending = f.submit(); await until(() => Boolean(intentId));
  assert.equal(f.draft(), 'make skill', 'keep the original draft until the main process has saved it');
  saved.resolve(); await pending;
  assert.match(intentId, /^first-/); assert.equal(attached, intentId);
  assert.equal(f.opens.length, 0); assert.equal(f.calls.length, 0); assert.equal(f.input.value, '');
  assert.equal(f.document.getElementById('nchatInput').value, '');
  assert.equal(f.draft('native'), '');
  assert.deepEqual(admitted.attachments, [reference]);
  assert.deepEqual(admitted.turn.skills, ['source-audit']);
  assert.equal(admitted.turn.plugins[0].pluginId, oldPlugin.pluginId);
});

for (const switchChat of [false, true]) test('a pending capability read allows typing but never early first admission, switch=' + switchChat, async t => {
  const reading = deferred(), refreshed = deferred(), requests = [];
  let probes = 0;
  const f = fixture(t, { firstSendApi: {
    capabilities: () => (++probes === 1 ? reading : refreshed).promise,
    async startFirstSend(req) { requests.push(req); return { ok: true, row: { title: req.text } }; },
    async waitFirstSend() { return { ok: true, row: { status: 'accepted', sessionId: 'native-a' } }; },
    async attachFirstSend() { return { ok: true, ref: 'ref-a', sessionId: 'native-a', snapshot: { messages: [] } }; },
  } });
  const previous = globalThis.ComposeCapabilities;
  globalThis.ComposeCapabilities = { render() {} };
  t.after(() => { globalThis.ComposeCapabilities = previous; });
  const probe = f.compose._loadCapabilities();
  f.type('first prompt'); const pending = f.submit();
  await until(() => f.panel.dataset.stage === 'chat');
  const next = f.document.getElementById('nchatInput');
  assert.ok(next);
  assert.equal(requests.length, 0);
  if (switchChat) { f.newSession(); f.type('different conversation'); }
  else { next.value = 'next prompt'; next.dispatchEvent(new Event('input')); }
  if (!switchChat) void f.compose._loadCapabilities(true);
  reading.resolve({ ok: true, items: [{ id: 'stale', selectable: true, deviceGranted: true, selected: true }] });
  await probe;
  if (!switchChat) {
    await until(() => probes === 2);
    await tick();
    assert.equal(requests.length, 0, 'the superseded capability request cannot release the send');
  }
  refreshed.resolve({ ok: true, items: [
    { id: 'allowed', selectable: true, deviceGranted: true, selected: true },
    { id: 'denied', selectable: true, deviceGranted: false, selected: true },
  ] });
  await pending;
  if (switchChat) {
    assert.equal(requests.length, 0);
    assert.equal(f.input.value, 'different conversation');
  } else {
    assert.equal(requests.length, 1);
    assert.equal(requests[0].text, 'first prompt');
    assert.deepEqual(requests[0].open.capabilities, ['allowed']);
    assert.equal(f.draft('native-a'), 'next prompt');
  }
});

for (const switchChat of [false, true]) test('next-turn edits before native admission follow the first chat, switch=' + switchChat, async t => {
  const saved = deferred(), finished = deferred();
  let intentId;
  const f = fixture(t, { firstSendApi: {
    async startFirstSend(req) { intentId = req.intentId; await saved.promise; return { ok: true, row: { title: req.text } }; },
    async waitFirstSend() { await finished.promise; return { ok: true, row: { status: 'accepted', sessionId: 'native-a' } }; },
    async attachFirstSend() { assert.equal(switchChat, false); return { ok: true, ref: 'ref-a', sessionId: 'native-a', snapshot: { messages: [] } }; },
  } });
  f.type('same words'); const pending = f.submit(); await until(() => Boolean(intentId));
  const next = f.document.getElementById('nchatInput');
  assert.equal(next.value, '');
  next.value = 'same words'; next.dispatchEvent(new Event('input'));
  if (switchChat) {
    f.newSession(); assert.equal(f.input.value, '');
    f.type('draft B', [newPlugin]);
  }
  saved.resolve(); finished.resolve(); await pending;
  assert.equal(f.draft('native-a'), 'same words', 'an intentional second draft may be identical');
  assert.equal(f.draft(intentId), '');
  assert.equal(f.draft(), switchChat ? 'draft B' : '');
  if (switchChat) assert.deepEqual(f.plugins(), [newPlugin]);
  else assert.equal(next.value, 'same words');
});

for (const phase of ['capabilities', 'save', 'admit', 'attach', 'receipt']) {
  test('an explicit second prompt waits for the same starter through ' + phase, async t => {
    const gate = deferred(), entered = deferred();
    let attempt, reads = 0;
    const hold = step => { if (phase === step) { entered.resolve(); return gate.promise; } };
    const f = fixture(t, { firstSendApi: {
      async capabilities() { await hold('capabilities'); return { ok: true, items: [] }; },
      async startFirstSend(req) {
        assert.equal(attempt, undefined); attempt = req.intentId;
        await hold('save'); return { ok: true, row: { title: req.text } };
      },
      async waitFirstSend(id) {
        assert.equal(id, attempt); await hold(++reads === 1 ? 'admit' : 'receipt');
        return { ok: true, row: { status: 'accepted', sessionId: 'chat-A', attemptId: attempt } };
      },
      async attachFirstSend(id) {
        assert.equal(id, attempt); await hold('attach');
        return { ok: true, ref: 'handle-A', sessionId: 'chat-A', snapshot: { messages: [] } };
      },
    } });
    // Exercise the real annotation tray refresh that runs when a ref attaches.
    El.prototype.before = function (tray) { this.parent.appendChild(tray); };
    t.after(() => { delete El.prototype.before; });
    new Function('window', fs.readFileSync(path.join(ROOT, 'components/panels/chat-workbench-annotations.js'), 'utf8'))(f.g);
    globalThis.ChatWorkbenchAnnotations = f.g.ChatWorkbenchAnnotations;
    if (phase === 'capabilities') {
      const previous = globalThis.ComposeCapabilities;
      globalThis.ComposeCapabilities = { render() {} };
      t.after(() => { globalThis.ComposeCapabilities = previous; });
      void f.compose._loadCapabilities();
    }
    const query = f.document.querySelector;
    f.document.querySelector = sel => query(sel === '#cpChat .nbox' ? '.nbox' : sel);
    f.g.ChatTools = globalThis.ChatTools = require('../components/panels/panels-chat-tools.js');
    f.type('first'); const pending = f.submit();
    await entered.promise;
    await until(() => f.panel.dataset.stage === 'chat');
    const next = f.document.getElementById('nchatInput'), button = f.document.getElementById('nchatSend');
    next.value = 'second'; next.dispatchEvent(new Event('input'));
    assert.equal(button.disabled, false);
    assert.equal(button.title, '排队发送');
    const enter = () => next.dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault() {} });
    if (phase === 'save') button.dispatchEvent(new Event('click')); else enter();
    assert.equal(button.disabled, true);
    assert.match(button.title, /等待首条/);
    enter();
    assert.equal(f.calls.length, 0);
    assert.equal(next.value, 'second');
    gate.resolve(); await pending; await until(() => f.calls.length > 0);
    assert.deepEqual(f.calls.map(([ref, text]) => [ref, text]), [['handle-A', 'second']]);
    assert.equal(next.value, '');
    assert.equal(f.opens.length, 0);
  });
}

for (const change of ['edit', 'retype', 'navigate', 'owner', 'refused', 'uncertain', 'failed', 'attach failed',
  'permission denied', 'first turn error during permission check', 'stop during permission check']) {
  test('a delayed second prompt is not replayed after ' + change, async t => {
    const saved = deferred(), access = deferred();
    let attempt, reads = 0, cancels = 0;
    const stopping = change.startsWith('stop');
    const snapshot = stopping ? { status: 'streaming', messages: [] } : { messages: [] };
    const f = fixture(t, { firstSendApi: {
      async cancel() { cancels++; return { ok: false }; },
      async startFirstSend(req) { attempt = req.intentId; await saved.promise; return { ok: true, row: { title: req.text } }; },
      async waitFirstSend() {
        const status = change === 'refused' || ++reads > 1 && change === 'failed' ? 'failed' :
          change === 'uncertain' ? 'uncertain' : 'accepted';
        return { ok: true, row: { status, sessionId: 'chat-A', attemptId: attempt, canAttachFailed: status === 'failed' } };
      },
      async attachFirstSend() {
        if (change === 'attach failed') return { ok: false, reason: 'refused' };
        return { ok: true, ref: 'handle-A', sessionId: 'chat-A', snapshot };
      },
    } });
    if (stopping) f.g.soduWorkAPI.piSession.snapshot = async () => ({ ok: true, snapshot });
    let checks = 0;
    if (change.includes('permission')) {
      f.g.ChatComposerControls = globalThis.ChatComposerControls = { create: () => ({
        render() {}, destroy() {},
        async waitForAccess() {
          if (++checks === 1) return true;
          if (change === 'permission denied') return false;
          if (stopping) return access.promise;
          f.receive({ ref: 'handle-A', kind: 'error', submissionId: attempt, reason: 'refused', snapshot: { messages: [] } });
          return true;
        },
      }) };
    }
    f.type('first'); const pending = f.submit(); await until(() => Boolean(attempt));
    const next = f.document.getElementById('nchatInput');
    next.value = 'second'; next.dispatchEvent(new Event('input'));
    assert.equal(await f.g.NativeChat.send(), true);
    if (change === 'edit' || change === 'retype') {
      next.value = change === 'edit' ? 'edited' : 'second'; next.dispatchEvent(new Event('input'));
    }
    if (change === 'navigate') { f.newSession(); f.type('draft B'); }
    if (change === 'owner') f.owner('account-b');
    saved.resolve(); await pending; await tick();
    if (change.includes('permission')) assert.equal(checks, 2);
    if (stopping) {
      f.document.getElementById('nchatSend').dispatchEvent(new Event('click'));
      await tick(); access.resolve(true); await tick();
      assert.equal(cancels, 1);
    }
    assert.equal(f.calls.length, 0);
    if (change === 'navigate') assert.equal(f.input.value, 'draft B');
    else assert.equal(next.value, change === 'edit' ? 'edited' : 'second');
  });
}

test('editing the starter during model preparation leaves the newer draft unsent', async t => {
  const ready = deferred(), f = fixture(t, { modelReady: ready.promise });
  f.type('submitted before the model check'); const pending = f.submit(); await until(() => f.readyCalls());
  f.type('newer draft'); ready.resolve(true); await pending;
  assert.equal(f.opens.length, 0); assert.equal(f.calls.length, 0);
  assert.equal(f.input.value, 'newer draft'); assert.equal(f.draft(), 'newer draft');
});

for (const field of ['intent', 'mode']) test('a goal selected by ' + field + ' uses its original open and send path', async t => {
  let ordinary = 0;
  const f = fixture(t, { firstSendApi: { startFirstSend() { ordinary++; return { ok: false }; } } });
  const started = await f.g.NativeChat.enter('ship a goal', '', { [field]: 'goal', goal: 'ship', acceptance: 'tested' });
  assert.equal(ordinary, 0); assert.equal(started, true);
  assert.equal(f.opens.length, 1); assert.equal(f.opens[0][field], 'goal');
  assert.equal(f.opens[0].acceptance, 'tested'); assert.equal(f.calls[0][1], 'ship a goal');
});

test('editing an installed app through its compose entry opens the original edit baseline before sending', async t => {
  let ordinary = 0;
  const f = fixture(t, { firstSendApi: { startFirstSend() { ordinary++; return { ok: false }; } } });
  const pluginId = 'local:forecast', localDraft = { id: pluginId };
  f.g.SoduWorkAPI.personalPlugin = async id => {
    assert.equal(id, pluginId);
    return { plugin: { name: 'Forecast', template: 'app', localDraft } };
  };
  f.g.SoduWorkPluginAccess = { async assertEditable(draft) { assert.equal(draft, localDraft); } };
  await f.g.PluginBuilderEntry.editApp(pluginId);
  f.type('edit forecast', [oldPlugin]); await f.submit();
  assert.equal(ordinary, 0); assert.equal(f.opens.length, 1);
  assert.equal(f.opens[0].pluginEditId, pluginId); assert.equal(f.calls[0][1], 'edit forecast');
  assert.equal(f.calls[0][3].plugins[0].pluginId, oldPlugin.pluginId);
});

test('sending while a new file conversation opens reuses that opening', async t => {
  const gate = deferred(); let ordinary = 0;
  const f = fixture(t, { openReady: gate.promise, firstSendApi: { startFirstSend() { ordinary++; return { ok: false }; } } });
  const opened = f.g.NativeChat.enter('', '', { inputTitle: 'notes.txt' });
  await until(() => f.opens.length === 1);
  const send = f.g.NativeChat.send('review the file');
  await tick(); gate.resolve();
  assert.equal(await opened, true); assert.equal(await send, true); assert.equal(ordinary, 0);
  assert.equal(f.opens.length, 1); assert.equal(f.calls[0][0], 'ref-first');
});

test('an existing library item is linked through the original session opening path', async t => {
  let ordinary = 0;
  const linked = [];
  const f = fixture(t, { firstSendApi: { startFirstSend() { ordinary++; return { ok: false }; } } });
  f.g.SoduWorkAPI.associateLibrarySource = async (id, source) => { linked.push([id, source.sessionId]); };
  const started = await f.g.NativeChat.enter('review this document', '', { libraryItemIds: ['document-1'] });
  assert.equal(ordinary, 0); assert.equal(started, true);
  assert.equal(f.opens.length, 1); assert.equal(f.calls[0][1], 'review this document');
  assert.deepEqual(linked, [['document-1', 'first-chat']]);
});

test('a partially staged first send shows the filename warning in its original conversation', async t => {
  const warnings = [], warning = 'missing.txt 无法读取';
  const f = fixture(t, { firstSendApi: {
    async startFirstSend(request) { return { ok: true, row: { title: request.text, attachmentNames: ['good.txt'] }, attachmentWarnings: [warning] }; },
    async waitFirstSend() { return { ok: true, row: { status: 'accepted', sessionId: 'native' } }; },
    async attachFirstSend() { return { ok: true, ref: 'native-ref', sessionId: 'native', snapshot: { messages: [] } }; },
  } });
  f.g.petSay = message => warnings.push(message);
  const started = await f.g.NativeChat.enter('read the attachments', '', { attachments: [{ name: 'missing.txt' }, { name: 'good.txt' }] });
  assert.equal(started, true); assert.deepEqual(warnings, [warning]);
});
