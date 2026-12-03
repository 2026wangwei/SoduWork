'use strict';

// Production identity, owner persistence, IPC send, and runtime adapters. Only
// Electron windows, Hub responses, Runner RPC, and the Pi inference engine are
// isolated fixtures; this does not claim paid-model or installed-CLI coverage.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { EventEmitter } = require('node:events');
const memory = require('../main/conversation/session-memory');
const catalog = require('../main/agent-runtime/runtime-catalog');
const { createPiSessionBridge } = require('../main/agent-runtime/pi-session-bridge');
const { createRunnerRuntimeAdapter, _uuidV5 } = require('../main/agent-runtime/runner-adapter');
const { scope } = require('../main/platform-connections/runtime.cjs');
const { createSafeStorage } = require('./helpers/device-safe-storage-fixture.cjs');

function loadIpc(bridge) {
  const file = require.resolve('../main/pi-session/ipc');
  const nativeRequire = createRequire(file);
  const module = { exports: {} };
  const requireFixture = name => {
    if (name === '../agent-runtime/pi-session-bridge') return bridge;
    if (name === 'electron') return { shell: {}, dialog: {} };
    return nativeRequire(name);
  };
  vm.runInThisContext('(function(require,module,exports,__filename,__dirname){\n' +
    fs.readFileSync(file, 'utf8') + '\n})', { filename: file })(
    requireFixture, module, module.exports, file, path.dirname(file));
  return module.exports;
}

function newAuth() {
  const file = require.resolve('../main/device-auth');
  delete require.cache[file];
  return require(file);
}

async function fixture(t, spec, legacySendIdentity = false, confirmFullAccess, historyFixture) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'soduwork-send-auth-'));
  const app = new EventEmitter();
  app.getPath = () => root;
  app.getVersion = () => '1.12.51-test';
  const handlers = new Map(), listeners = new Map(), frames = [];
  const ipcMain = { handle: (name, callback) => handlers.set(name, callback),
    on: (name, callback) => listeners.set(name, callback) };
  const mainFrame = {}, sender = { id: 1, mainFrame, isDestroyed: () => false,
    getURL: () => require('node:url').pathToFileURL(path.resolve(__dirname, '../desk.html')).href,
    send: (channel, data) => frames.push({ channel, data }) };
  const window = new EventEmitter();
  window.webContents = sender; window.isDestroyed = () => false;
  const event = { sender, senderFrame: mainFrame };
  const BrowserWindow = { getAllWindows: () => [window], fromWebContents: contents => contents === sender ? window : null };
  const safeStorage = createSafeStorage();
  let auth = newAuth(), uid = 'fixture-account-a', enrollmentCount = 0, loggedOut = false;
  let failure = '', now = Date.now();
  const originalNow = Date.now, originalFetch = global.fetch;
  let bridge, installed;
  t.after(async () => {
    try {
      app.emit('before-quit');
      await installed?.dispose();
      await bridge?.dispose();
      await new Promise(resolve => setImmediate(resolve));
    } finally {
      global.fetch = originalFetch;
      Date.now = originalNow;
      assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
      assert.ok(path.basename(root).startsWith('soduwork-send-auth-'));
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  Date.now = () => now;
  function authResponse(body, account = uid) {
    const issued = Math.floor(Date.now() / 1000);
    const claims = { typ: 'device', uid: account, cid: body.device, iat: issued, exp: issued + 1800 };
    const session = Buffer.from(JSON.stringify(claims)).toString('base64url') + '.' + '0'.repeat(64);
    return { ok: true, status: 200, text: async () => JSON.stringify({
      authState: 'active', activationRequired: false, session, expiresIn: 1800, user: { id: account },
    }) };
  }
  global.fetch = async (url, options = {}) => {
    if (String(url).endsWith('/api/v1/clients/enroll')) {
      enrollmentCount++;
      await new Promise(resolve => setImmediate(resolve));
      if (failure) return { ok: false, status: 503,
        text: async () => JSON.stringify({ detail: failure }) };
      if (loggedOut) return { ok: true, status: 200, text: async () => JSON.stringify({
        authState: 'pending', activationRequired: true,
      }) };
      return authResponse(JSON.parse(options.body));
    }
    if (String(url).endsWith('/api/v1/client-auth/logout')) {
      loggedOut = true;
      return { ok: true, status: 200, text: async () => '{"ok":true}' };
    }
    if (String(url).endsWith('/api/v1/client-auth/login')) {
      const body = JSON.parse(options.body);
      uid = body.account;
      loggedOut = false;
      return authResponse(body);
    }
    // A real optional usage reporter may flush fixture completion counters.
    if (String(url).endsWith('/api/v1/usage/events')) return {
      ok: true, status: 200, text: async () => '{"ok":true}',
    };
    throw Error('Unexpected network request in isolated authentication fixture');
  };
  const installAuth = () => auth.install({ app, ipcMain, safeStorage });
  installAuth();
  const enrollment = await auth.enroll(app, { hub: 'http://127.0.0.1:9' });
  assert.equal(enrollment.ok, true);
  const identityOf = (...args) => auth.authenticatedIdentity(...args);
  const model = { id: 'fixture-model', key: 'fixture-only', baseUrl: 'http://model.invalid' };
  const turns = [], piHistory = new Map(), runnerHistory = new Map(), runnerInventory = new Map(), nativeHandles = new Map(), controls = [];
  let openedNumber = 0;
  const piWorkspaces = new Map(), runnerDispatches = [];

  const engine = {
    probe: () => ({ ok: true }),
    async historyEntry(_app, id) {
      return piHistory.has(id) ? { ok: true, entry: { id, path: id, cwd: piWorkspaces.get(id), adapterId: 'pi' } }
        : { ok: false, notFound: true };
    },
    async open(options) {
      const sessionId = options.resumePath || 'fixture-pi-' + (++openedNumber);
      const messages = piHistory.get(sessionId) || [];
      piHistory.set(sessionId, messages);
      piWorkspaces.set(sessionId, options.cwd);
      const listeners = new Set();
      const handle = {
        adapterId: 'pi', displayName: 'Pi',
        ref: options.ref, sessionId, cwd: options.cwd, ui: {},
        on: callback => { listeners.add(callback); return () => listeners.delete(callback); },
        status: () => 'idle', inFlight: () => false,
        snapshot: () => ({ status: 'idle', messages: messages.slice(), tools: [] }),
        historyRow: () => ({ id: sessionId, adapterId: 'pi', cwd: options.cwd }),
        cancel() { controls.push('cancel'); },
        cancelQueued() { controls.push('cancelQueued'); return { ok: true }; },
        updateQueue() { controls.push('updateQueue'); return { ok: true }; },
        submit(text) {
          turns.push({ adapter: 'pi', text });
          messages.push({ role: 'user', text });
          listeners.forEach(fn => fn({ kind: 'turn-dequeued' }));
          messages.push({ role: 'assistant', text: 'Fixture reply: ' + text, done: true });
          listeners.forEach(fn => fn({ kind: 'turn-finished' }));
          return { accepted: true, completion: Promise.resolve({ ok: true }) };
        },
        async close() {
          const dispose = handle.ui.memorySubscription;
          delete handle.ui.memorySubscription;
          if (dispose) await dispose();
          listeners.clear();
        },
      };
      nativeHandles.set(handle.ref, { handle, emit: kind => listeners.forEach(fn => fn({ kind }, handle.snapshot())) });
      return { ok: true, session: handle };
    },
  };
  const runtime = { async rpc(op, input) {
    if (op === 'runtime.models') return { ok: true, data: { ok: true, catalogAvailable: true, models: [{ id: 'account-model' }] } };
    if (op === 'runtime.detect') return { ok: true, data: { installed: true, state: 'ready',
      accessControl: catalog.runtime(input.key)?.accessControl } };
    if (op === 'job.dispatch') {
      runnerDispatches.push(input);
      const ref = _uuidV5('9af442c8-cd1d-4b91-a668-22da2b2635bf', 'chat:' + input.task.id + ':' + input.cli);
      turns.push({ adapter: input.cli, text: input.ctx.conversationUserText });
      runnerHistory.set(ref, [{ seq: 1, kind: 'say', text: 'Fixture first reply' }]);
      runnerInventory.set(ref, { ref, cli: input.cli, taskId: input.task.id, workDir: root,
        state: 'done', started: Date.now() / 1000 });
      return { ok: true, data: { ref } };
    }
    if (op === 'job.comment') {
      turns.push({ adapter: spec.id, text: input.text });
      const rows = runnerHistory.get(input.ref) || [];
      rows.push({ seq: rows.length + 1, kind: 'say', text: 'Fixture reply: ' + input.text });
      runnerHistory.set(input.ref, rows);
      return { ok: true, data: { ok: true } };
    }
    if (op === 'job.session') {
      const items = runnerHistory.get(input.ref) || [];
      return { ok: true, data: { status: 'done', round: items.length, items } };
    }
    if (op === 'job.stop') return { ok: true, data: { ok: true } };
    if (op === 'runtime.sessions') return { ok: true, data: { runs: [...runnerInventory.values()] } };
    throw Error('Unexpected isolated RPC: ' + op);
  } };
  // A cold upgrade may start with only a Runner journal from a retired Agent.
  const fixtureCatalog = historyFixture?.catalog || catalog;
  const runnerRuntime = historyFixture ? historyFixture.runtime : runtime;
  bridge = createPiSessionBridge({ app, sessionModule: engine, catalog: fixtureCatalog,
    ...(historyFixture && { historyAdapters: ['claude', 'harness2'].map(adapterId =>
      require('../main/agent-runtime/runner-history.cjs').createRunnerHistoryProvider({ app, adapterId, runnerRuntime })) }),
    runnerAdapters: fixtureCatalog.runtimes().filter(row => row.transport === 'runner').map(row => createRunnerRuntimeAdapter({
      app, runtimeSpec: row, runnerRuntime,
      modelConfig: { fetchModel: async (_identity, name) => name === 'denied-model'
        ? { ok: false, reason: 'Synthetic model admission refusal' }
        : { ok: true, model: { ...model, id: name || model.id, name: name || model.id } } },
    })),
  });
  let archiveLookup;
  const ipcBridge = { ...bridge, archivedConversation: (...args) => archiveLookup
    ? archiveLookup(...args) : bridge.archivedConversation(...args) };
  installed = loadIpc(ipcBridge).install({ app, ipcMain, BrowserWindow, identityOf,
    confirmFullAccess,
    // The explicit legacy shape is a negative control: the original production
    // callback returned a device key without the already-cached session.
    sendIdentityOf: legacySendIdentity ? (...args) => auth.identity(...args) : identityOf,
  });
  const memories = memory.install({ app, ipcMain: { handle() {} }, identityOf });
  async function open(resume) {
    const result = await installed.open({ adapterId: spec.id, cwd: root, capabilities: [],
      ...(resume ? { chatId: resume } : {}) });
    assert.equal(result.ok, true, result.reason);
    const handle = bridge.get(result.ref);
    assert.ok(handle);
    return handle;
  }
  async function send(handle, text, event = null, options = {}) {
    // Call the installed production IPC handler; there is no alternate test send path.
    const result = await handlers.get('pi-session-send')(event, handle.ref, text, [], options);
    if (result.ok) {
      // IPC deliberately returns before inference completes. Wait for the real
      // adapter's terminal snapshot before opening/closing the next fixture turn.
      for (let i = 0; i < 200 && handle.inFlight?.(); i++) await new Promise(r => setTimeout(r, 10));
      assert.equal(Boolean(handle.inFlight?.()), false, 'adapter must reach its terminal state');
      assert.equal(handle.snapshot().status, 'idle', 'adapter completion must succeed, not merely stop');
    }
    return result;
  }
  return { root, app, open, send, installed, bridge, ipcBridge, engine, turns, runnerDispatches, memories, handlers,
    event, listeners, frames, controls, closeWindow: () => window.emit('closed'),
    emit: (handle, kind) => nativeHandles.get(handle.ref).emit(kind),
    openInstalled: options => handlers.get('pi-session-open')(event, { capabilities: [], ...options }),
    archiveLookup: lookup => { archiveLookup = lookup; },
    identity: () => auth.authenticatedIdentity(app), localIdentity: () => auth.identity(app),
    sessionReady: () => Boolean(auth.session(app)), enrollments: () => enrollmentCount,
    expire: () => { now += 3600 * 1000; },
    fail: reason => { failure = reason; },
    switchAccount: () => { uid = 'fixture-account-b'; auth.clearSession(app); },
    restartAuth: () => { auth = newAuth(); installAuth(); },
    selectHub: hub => auth.selectHub(app, hub),
    enrollHub: hub => auth.enroll(app, { hub }),
    sessionFor: hub => auth.session(app, hub),
    clear: () => auth.clearSession(app),
    logout: () => auth.logout(app),
    login: () => auth.login(app, { hub: auth.identity(app).hub,
      account: 'fixture-account-b', password: 'fixture-only' }),
  };
}


async function openCachedCopy(f) {
  await f.bridge.indexedHistoryRow('imported-snapshot');
  const store = require('../main/conversation/replica-store.cjs').createWorker(path.join(f.root, 'conversation-replicas', 'history.sqlite'));
  const body = Buffer.from(JSON.stringify([{ role: 'user', text: 'Cached private prompt' }, { role: 'assistant', text: 'Cached private answer' }]));
  const pointer = { sha256: require('node:crypto').createHash('sha256').update(body).digest('hex'), size: body.length };
  try {
    assert.equal((await store.importChunk('imported-snapshot', pointer, 0, body.toString('base64'))).ok, true);
    assert.equal((await store.sealImport('imported-snapshot', pointer, { title: 'Cached snapshot', adapterId: 'pi',
      creator: { account: 'fixture-account-a', hub: f.localIdentity().hub }, importedHistory: true })).ok, true);
  } finally { await store.close(); }
  const opened = await f.openInstalled({ chatId: 'imported-snapshot' });
  assert.equal(opened.ok, true, opened.reason);
  const handle = f.bridge.get(opened.ref);
  assert.equal(handle.localReplica, true);
  return handle;
}

test('installed first-send IPC dispatches one native Pi turn, attaches it, and rejects a foreign window', async t => {
  const f = await fixture(t, catalog.runtime('pi'));
  await f.identity();
  const request = { intentId: 'first-' + require('node:crypto').randomUUID(), text: 'new durable turn',
    open: { adapterId: 'pi', modelName: 'fixture-model', cwd: f.root, capabilities: [] },
    attachments: [], turn: {} };
  const invoke = (name, input, sender = f.event) => f.handlers.get('pi-first-send-' + name)(sender, input);
  assert.equal((await invoke('start', request, {})).ok, false);
  const saved = await invoke('start', request); assert.equal(saved.ok, true, saved.reason);
  const receipt = await invoke('wait', request.intentId);
  assert.equal(receipt.row.status, 'accepted', receipt.row.reason);
  const attached = await invoke('attach', request.intentId);
  assert.equal(attached.ok, true, attached.reason); assert.equal(attached.sessionId, receipt.row.sessionId);
  assert.equal((await invoke('start', request)).ok, true);
  assert.equal(f.turns.filter(turn => turn.text === request.text).length, 1);
  f.switchAccount(); await f.identity();
  assert.equal((await invoke('list')).rows?.some(row => row.intentId === request.intentId), false);
});

test('a local workflow refuses an invalid first prompt before admission and accepts an edited retry', async t => {
  const f = await fixture(t, catalog.runtime('pi'));
  await f.identity();
  const plugin = require('../main/personal-plugins').create(f.app, { template: 'workflow', key: 'first-workflow',
    name: 'First workflow', version: '1.0.0', description: 'Prepare a short report', instructions: 'Write a short report.' }).plugin;
  const intentId = 'first-' + require('node:crypto').randomUUID();
  const turn = { plugins: [{ pluginId: plugin.pluginId }] };
  const request = { intentId, text: 'a'.repeat(20001), open: { adapterId: 'pi', modelName: 'fixture-model',
    cwd: f.root, capabilities: [] }, attachments: [], turn };
  const call = (name, ...args) => f.handlers.get('pi-first-send-' + name)(f.event, ...args);
  assert.equal((await call('start', request)).ok, true);
  const refused = (await call('wait', intentId)).row;
  assert.equal(refused.status, 'failed');
  assert.equal(refused.canAttachFailed, true);
  assert.match(refused.reason, /20000/);
  assert.equal(f.turns.length, 0);
  const attached = await call('attach', intentId, refused.attemptId);
  assert.equal(attached.ok, true);
  const edited = await call('retry-in-place', intentId, refused.attemptId, attached.ref, 'Write a brief', [],
    { ...turn, submissionId: 'ui-' + require('node:crypto').randomUUID() });
  assert.equal(edited.ok, true, edited.reason);
  assert.ok(edited.workflowRun);
});

test('ordinary first-send IPC forwards the entire long composer message to the native runtime', async t => {
  const f = await fixture(t, catalog.runtime('pi'));
  await f.identity();
  const text = '文'.repeat(1_000_001) + '结束';
  const request = { intentId: 'first-' + require('node:crypto').randomUUID(), text,
    open: { adapterId: 'pi', modelName: 'fixture-model', cwd: f.root, capabilities: [] },
    attachments: [], turn: { inputPreparation: { userText: text } } };
  const saved = await f.handlers.get('pi-first-send-start')(f.event, request);
  assert.equal(saved.ok, true, saved.reason);
  const result = await f.handlers.get('pi-first-send-wait')(f.event, request.intentId);
  assert.equal(result.row.status, 'accepted', result.row.reason);
  assert.equal(f.turns.length, 1); assert.ok(f.turns[0].text === text);
});

test('ordinary first-send accepts the original foreground full-access receipt and never persists it for a later retry', async t => {
  let confirmations = 0;
  const f = await fixture(t, catalog.runtime('pi'), false, async () => { confirmations++; return true; });
  await f.identity();
  const events = new EventEmitter(); f.event.sender.on = events.on.bind(events);
  const draftId = 'sample-first-send';
  const consent = await f.handlers.get('pi-session-confirm-new-chat-access')(f.event, { draftId, adapterId: 'pi' });
  assert.equal(consent.ok, true, consent.reason);
  const base = { intentId: 'first-' + require('node:crypto').randomUUID(), text: 'full access first turn',
    open: { adapterId: 'pi', modelName: 'fixture-model', cwd: f.root, accessMode: 'full', accessDraftId: draftId,
      accessConsentId: consent.consentId }, attachments: [], turn: {} };
  const start = f.handlers.get('pi-first-send-start'), wait = f.handlers.get('pi-first-send-wait');
  assert.equal((await start(f.event, base)).ok, true);
  const result = await wait(f.event, base.intentId); assert.equal(result.row.status, 'accepted', result.row.reason);
  assert.equal(confirmations, 1); assert.equal(f.turns.length, 1);
  const second = { ...base, intentId: 'first-' + require('node:crypto').randomUUID() };
  await start(f.event, second);
  assert.equal((await wait(f.event, second.intentId)).row.status, 'failed', 'one-shot grant cannot start a second chat');
  assert.equal(f.turns.length, 1);
  const root = path.join(f.root, 'first-send-requests');
  for (const owner of fs.readdirSync(root)) for (const file of fs.readdirSync(path.join(root, owner))) {
    if (file.endsWith('.json')) assert.ok(!fs.readFileSync(path.join(root, owner, file), 'utf8').includes(consent.consentId));
  }
});

test('refreshing ordinary history and first-send associations cannot renew expired desktop credentials', async t => {
  const f = await fixture(t, catalog.runtime('pi'));
  await f.identity(); f.expire();
  const enrollments = f.enrollments();
  const lists = await Promise.all(['list', 'associations'].map(action => f.handlers.get('pi-first-send-' + action)(f.event)));
  const ack = await f.handlers.get('pi-first-send-ack-associations')(f.event, 'first-' + require('node:crypto').randomUUID(), '');
  assert.equal(ack.ok, false);
  assert.equal(f.enrollments(), enrollments, 'history reads must stay offline');
  assert.ok(lists.every(reply => reply.ok && reply.rows.length === 0));
});

test('production installed cached readonly snapshots load the original transcript without invoking a model', async t => {
  const f = await fixture(t, catalog.runtime('pi')), handle = await openCachedCopy(f);
  const snapshot = () => f.handlers.get('pi-session-snapshot')(f.event, handle.ref, { messageLimit: 200 });
  const result = await snapshot();
  assert.equal(result.ok, true);
  assert.deepEqual(result.snapshot.messages.map(row => row.text), ['Cached private prompt', 'Cached private answer']);
  assert.equal(result.snapshot.execution.readOnly, true);
  const calls = [], restore = [];
  for (const [name, key] of [['../main/pi-session/skill-turn', 'names'],
    ['../main/pi-session/plugin-context', 'inputSelections'], ['../main/pi-session/task-input', 'prepare'],
    ['../main/pi-session/attachments', 'stage']]) {
    const dependency = require(name), original = dependency[key];
    dependency[key] = (...args) => { calls.push(key); return original(...args); };
    restore.push(() => { dependency[key] = original; });
  }
  const originalSend = handle.send;
  handle.send = (...args) => { calls.push('send'); return originalSend(...args); };
  let denied;
  try {
    denied = await f.handlers.get('pi-session-send')(f.event, handle.ref, 'Cannot execute a cached copy', [],
      { skills: ['fixture-skill'], plugins: [{ pluginId: 'fixture-plugin', inputValues: { key: 'value' } }], taskId: 'fixture-task' });
  } finally { for (const undo of restore) undo(); handle.send = originalSend; }
  assert.equal(denied.ok, false); assert.equal(denied.accepted, false); assert.equal(denied.notSent, true);
  assert.match(denied.reason, /只读/);
  assert.deepEqual(calls, [], 'trusted passive views are rejected before skills, plugins, tasks, attachment staging or send');
  assert.deepEqual(f.turns, []);
  f.expire(); await f.identity();
  assert.equal((await snapshot()).ok, true, 'renewing the same account preserves passive snapshot access');
});

test('a second account can page its desktop preview without granting embedded windows or transfer access', async t => {
  const f = await fixture(t, catalog.runtime('pi')), id = 'desktop-preview-owner-a';
  const history = f.installed.deviceHistory, owner = await f.identity();
  const [row] = await history.register([{ id, adapterId: 'pi', count: 220, workOwner: scope(owner),
    creator: { account: 'fixture-account-a', hub: owner.hub } }]);
  const messages = Array.from({ length: 220 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: 'Line ' + i }));
  assert.equal((await history.store.saveDeviceHistory(id, { snapshot: { messages, tools: [] },
    coverage: { complete: true } }, { expectedRevision: row.replicaRevision })).ok, true);
  assert.equal((await f.login()).ok, true);
  const opened = await f.openInstalled({ chatId: id, historyIntent: 'view' });
  assert.equal(opened.ok, true, opened.reason);
  assert.equal(opened.snapshot.execution.canContinueOnDevice, true);
  assert.equal(opened.snapshot.messages.length, 100);
  const snapshot = event => f.handlers.get('pi-session-snapshot')(event, opened.ref, { messageLimit: 220 });
  const page = await snapshot(f.event);
  assert.equal(page.ok, true);
  assert.equal(page.snapshot.messages.length, 220);
  assert.equal(page.snapshot.messages[0].text, 'Line 0');
  await assert.rejects(Promise.resolve().then(() => snapshot({ ...f.event, senderFrame: {} })), /账号|归属/);
  await assert.rejects(history.exportPortable(id), /账号|归属/);
  assert.equal(f.frames.some(frame => frame.channel === 'pi-session-event' && frame.data.ref === opened.ref), false);
  assert.deepEqual(f.turns, []);
});

test('the desktop sidebar pages an oversized legacy Pi archive without resuming or replacing it', async t => {
  const f = await fixture(t, catalog.runtime('pi'));
  const history = f.installed.deviceHistory, owner = await f.identity(), id = 'oversized-upgrade';
  const file = path.join(f.root, 'pi-agent', 'sessions', 'fixture', id + '.jsonl');
  const line = value => JSON.stringify(value) + '\n';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(file, 'wx');
  try {
    fs.writeSync(fd, line({ type: 'session', id, cwd: f.root }));
    for (let i = 0; i < 125; i++) {
      fs.writeSync(fd, line({ type: 'message', id: 'm-' + i, message: {
        role: i % 2 ? 'assistant' : 'user', content: 'Saved line ' + i,
      } }));
    }
    // Large tool results can outgrow the complete snapshot even for a short conversation.
    const tool = Buffer.from(line({ type: 'message', message: {
      role: 'toolResult', toolName: 'read', toolCallId: 'synthetic-read',
      content: [{ type: 'text', text: 'x'.repeat(64 * 1024) }],
    } }));
    for (let bytes = 0; bytes < 128 * 1024 * 1024; bytes += tool.length) fs.writeSync(fd, tool);
  } finally { fs.closeSync(fd); }
  const digest = async () => {
    const hash = require('node:crypto').createHash('sha256');
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    return hash.digest('hex');
  };
  const original = await digest();
  t.mock.method(f.engine, 'historyEntry', require('../main/pi-session/session').historyEntry);
  const pages = require('../main/conversation/oversized-pi-pages.cjs'), createPages = pages.create;
  const pageGuards = [];
  const builds = t.mock.method(pages, 'create', async options => {
    const reader = await createPages(options);
    pageGuards.push(options.guard);
    if (reader.rebind) {
      const bind = reader.rebind;
      t.mock.method(reader, 'rebind', (guard, entry) => { pageGuards.push(guard); return bind(guard, entry); });
    }
    return reader;
  });
  await history.register([{ id, adapterId: 'pi', cwd: f.root, path: file, count: 125,
    workOwner: scope(owner), creator: { account: 'fixture-account-a', hub: owner.hub } }]);

  for (let attempt = 0; attempt < 2; attempt++) {
    const preview = await f.openInstalled({ chatId: id, historyIntent: 'view' });
    assert.equal(preview.ok, true, preview.reason);
    assert.equal(preview.snapshot.execution.readOnly, true);
    assert.equal(preview.snapshot.execution.canContinueOnDevice, false);
    assert.equal(preview.snapshot.historyRecovery.incomplete, true);
    assert.equal(preview.snapshot.historyRecovery.reasonCode, 'HISTORY_TOO_LARGE');
    assert.equal(preview.snapshot.history.totalMessages, 125);
    assert.equal(preview.snapshot.messages.at(-1).text, 'Saved line 124');
    const first = await f.handlers.get('pi-session-snapshot')(f.event, preview.ref, { messageEnd: 25, messageLimit: 25 });
    assert.equal(first.ok, true, first.reason);
    assert.equal(first.snapshot.messages.length, 25);
    assert.equal(first.snapshot.messages[0].text, 'Saved line 0');
    assert.equal(first.snapshot.messages.at(-1).text, 'Saved line 24');
    const send = await f.handlers.get('pi-session-send')(f.event, preview.ref, 'Should not run', [], {});
    assert.equal(send.accepted, false);
    await f.handlers.get('pi-session-release')(f.event, preview.ref);
    await f.bridge.get(preview.ref)?.close();
    assert.throws(pageGuards[attempt], /会话已关闭/);
  }
  const firstIndex = await builds.mock.calls[0].result;
  assert.equal(builds.mock.callCount(), firstIndex.reusableOnDisk && process.env.SODUWORK_DISABLE_HISTORY_TAIL_INDEX !== '1' ? 1 : 2);
  const resume = await f.openInstalled({ chatId: id, historyIntent: 'continue', adapterId: 'pi' });
  assert.equal(resume.ok, false, 'A preview cannot authorize resuming a partial history');
  assert.deepEqual(f.turns, []);
  assert.equal(await digest(), original);
  assert.ok(!(await history.store.deviceHistory(id))?.coverage?.complete);

  const fresh = await f.openInstalled({ cwd: f.root, adapterId: 'pi' });
  assert.equal(fresh.ok, true, fresh.reason);
  assert.notEqual(fresh.sessionId, id);
  const handle = f.bridge.get(fresh.ref);
  assert.equal(handle.cwd, f.root);
  assert.deepEqual(handle.snapshot().messages, []);
  assert.equal((await f.send(handle, 'Start a separate task', f.event)).accepted, true);
  assert.deepEqual(f.turns, [{ adapter: 'pi', text: 'Start a separate task' }]);
  assert.equal(await digest(), original);

  const switched = 'switched-upgrade', retired = path.join(path.dirname(file), switched + '.jsonl');
  fs.writeFileSync(retired, line({ type: 'session', id: switched, cwd: f.root }) +
    line({ type: 'message', message: { role: 'user', content: 'Verified earlier segment' } }));
  await require('../main/conversation/runtime-segments').save(f.app, {
    version: 1, id: switched, owner: scope(owner), cwd: f.root, originAdapter: 'pi', at: 1,
    segments: [{ adapterId: 'pi', sessionId: switched, path: retired }],
    active: { adapterId: 'pi', sessionId: id, path: file },
    prefix: { messages: [], tools: [] },
  });
  await history.register([{ id: switched, adapterId: 'pi', cwd: f.root, path: retired, count: 126,
    workOwner: scope(owner), creator: { account: 'fixture-account-a', hub: owner.hub } }]);
  const tooLarge = { code: 'HISTORY_TOO_LARGE' };
  const [mixed] = await Promise.all([
    f.openInstalled({ chatId: switched, historyIntent: 'view' }),
    assert.rejects(history.read(switched, { accountOnly: true }), tooLarge),
    assert.rejects(history.read(switched), tooLarge),
  ]);
  assert.equal(mixed.ok, true, mixed.reason);
  assert.equal(mixed.snapshot.historyRecovery.reasonCode, 'HISTORY_TOO_LARGE');
  assert.equal(mixed.snapshot.execution.canContinueOnDevice, false);
  assert.deepEqual(mixed.snapshot.messages.map(message => message.text), ['Verified earlier segment']);
  await f.handlers.get('pi-session-release')(f.event, mixed.ref);
  assert.ok(!(await history.store.deviceHistory(switched))?.coverage?.complete);

  // The catalog predates a late private task binding; the native file controls access.
  fs.appendFileSync(file, line({ type: 'custom', customType: 'soduwork.task.binding', data: { taskId: 'private-task' } }));
  assert.equal((await f.login()).ok, true);
  const other = await f.openInstalled({ chatId: id, historyIntent: 'view' });
  assert.equal(other.ok, false);
  assert.equal(other.snapshot, undefined);
});

test('an owner can start a fresh chat when opaque extension history exceeds the complete limit', async t => {
  const f = await fixture(t, catalog.runtime('pi'));
  const history = f.installed.deviceHistory, owner = await f.identity(), id = 'oversized-extension';
  const file = path.join(f.root, 'pi-agent', 'sessions', 'fixture', id + '.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(file, 'wx');
  try {
    fs.writeSync(fd, JSON.stringify({ type: 'session', id, cwd: f.root }) + '\n');
    fs.writeSync(fd, JSON.stringify({ type: 'message', message: { role: 'user', content: 'hidden conversation' } }) + '\n');
    fs.writeSync(fd, '{"type":"custom","customType":"third-party.private-state","data":"');
    const chunk = Buffer.alloc(1024 * 1024, 120);
    for (let i = 0; i < 128; i++) fs.writeSync(fd, chunk);
    fs.writeSync(fd, '"}\n');
  } finally { fs.closeSync(fd); }
  const lookup = require('../main/pi-session/session').historyEntry;
  t.mock.method(f.engine, 'historyEntry', lookup);
  // Reproduce equivalent long/short userData spellings even on CI hosts
  // whose temp directory has a single spelling. Links inside pi-agent are unsafe.
  const aliasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'soduwork-catalog-spelling-'));
  t.after(() => fs.rmSync(aliasDir, { recursive: true, force: true }));
  const alias = path.join(aliasDir, 'profile'), linkType = process.platform === 'win32' ? 'junction' : 'dir';
  fs.symlinkSync(fs.realpathSync(f.root), alias, linkType);
  const catalogPath = path.join(alias, path.relative(f.root, file));
  const linked = path.join(f.root, 'pi-agent', 'linked-folder');
  fs.symlinkSync(fs.realpathSync(path.dirname(file)), linked, linkType);
  const otherFile = path.join(path.dirname(file), 'unrelated.jsonl');
  fs.writeFileSync(otherFile, JSON.stringify({ type: 'session', id: 'unrelated' }));
  for (const wrongPath of [path.join(linked, path.basename(file)), otherFile])
    assert.equal((await lookup(f.app, id, { strict: true, knownOversizedPath: wrongPath })).oversizedCandidate, undefined);
  await history.register([{ id, adapterId: 'pi', cwd: f.root, path: catalogPath, count: 1,
    workOwner: scope(owner), creator: { account: 'fixture-account-a', hub: owner.hub } }]);
  const open = () => f.openInstalled({ chatId: id, historyIntent: 'view' });
  // Even a successful ownership-only pass cannot return a handle, workspace or text.
  assert.deepEqual(await open(), { ok: false, code: 'HISTORY_TOO_LARGE', reason: '历史超过本机完整保存上限，原档案保持不变' });
  await assert.rejects(history.read(id, { accountOnly: true }), { code: 'NATIVE_HISTORY_UNAVAILABLE' });
  fs.appendFileSync(file, JSON.stringify({ type: 'custom', customType: 'soduwork.task.binding', data: { taskId: 'private' } }) + '\n');
  const privateResult = await open();
  assert.equal(privateResult.ok, false);
  assert.notEqual(privateResult.code, 'HISTORY_TOO_LARGE');
  assert.equal(privateResult.snapshot, undefined);
  assert.deepEqual(f.turns, []);
});

test('a retired Pi registration grants an oversized text view and a blank independent draft', async t => {
  const f = await fixture(t, catalog.runtime('pi')), who = await f.identity();
  const history = f.installed.deviceHistory, id = 'retired-original-pi';
  const crypto = require('node:crypto'), digest = value => crypto.createHash('sha256').update(value).digest('hex');
  const retired = 'retired-fixture-device', legacy = require('../main/platform-connections/runtime.cjs').legacyScope(who.hub, retired, who);
  const backup = path.join(f.root, 'device-auth.json.bak');
  const registration = JSON.stringify({ v: 1, profiles: { [digest(who.hub).slice(0, 24)]: { hub: who.hub, clientId: retired } } });
  fs.writeFileSync(backup, registration);
  const binding = path.join(f.root, 'session-memory-bindings', digest(id) + '.json');
  fs.mkdirSync(path.dirname(binding), { recursive: true });
  fs.writeFileSync(binding, JSON.stringify({ owner: legacy, ids: [] }));
  const cwd = path.join(f.root, 'original-private-workspace');
  fs.mkdirSync(cwd);
  const file = path.join(f.root, 'pi-agent', 'sessions', 'fixture', id + '.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const line = value => JSON.stringify(value) + '\n';
  const entry = owner => ({ type: 'custom', customType: 'soduwork.work-entry', data: { version: 1, owner } });
  const fd = fs.openSync(file, 'wx');
  try {
    fs.writeSync(fd, line({ type: 'session', id, cwd }) + line(entry(legacy)) +
      line({ type: 'message', message: { role: 'user', content: 'original request',
        attachments: [{ name: 'previous-file.pdf', path: path.join(cwd, 'previous-file.pdf') }] } }));
    const block = Buffer.alloc(1024 * 1024, 'x');
    fs.writeSync(fd, '{"type":"message","message":{"role":"toolResult","content":[{"type":"text","text":"');
    for (let i = 0; i < 128; i++) fs.writeSync(fd, block);
    fs.writeSync(fd, '"}]}}\n' + line({ type: 'message', message: { role: 'assistant', content: 'visible answer' } }));
  } finally { fs.closeSync(fd); }
  t.mock.method(f.engine, 'historyEntry', require('../main/pi-session/session').historyEntry);
  await history.register([{ id, adapterId: 'pi', path: file, cwd, count: 2, workOwner: scope(who),
    creator: { account: 'fixture-account-a', hub: who.hub } }]);
  const open = () => f.openInstalled({ chatId: id, historyIntent: 'view' });
  const view = await open();
  assert.equal(view.ok, true, view.reason);
  assert.deepEqual(view.snapshot.messages.map(message => message.text), ['original request', 'visible answer']);
  assert.equal(view.snapshot.execution.canContinueOnDevice, false);

  const workdir = purpose => f.handlers.get('pi-session-open-session-workdir')(f.event, view.ref, purpose);
  const independent = await workdir('new-chat');
  assert.deepEqual(independent, { ok: true });
  assert.equal((await workdir()).ok, false);
  assert.equal((await f.handlers.get('pi-session-send')(f.event, view.ref, 'must not execute', [], {})).accepted, false);
  assert.equal((await f.openInstalled({ chatId: id, historyIntent: 'continue', adapterId: 'pi' })).ok, false);
  const draft = await f.openInstalled({ adapterId: 'pi' });
  assert.equal(draft.ok, true, draft.reason);
  assert.notEqual(f.bridge.get(draft.ref).cwd, cwd);
  assert.deepEqual(draft.snapshot.messages, []);
  assert.doesNotMatch(JSON.stringify(draft.snapshot), /previous-file\.pdf|original-private-workspace/);
  assert.deepEqual(f.turns, []);

  const snapshot = async () => f.handlers.get('pi-session-snapshot')(f.event, view.ref, { messageLimit: 2 });
  fs.writeFileSync(backup, registration.replace(retired, 'x'.repeat(retired.length)));
  await assert.rejects(snapshot, /账号|归属/, 'cached text must observe a same-size registration revocation');
  assert.equal((await workdir('new-chat')).ok, false);
  fs.writeFileSync(backup, registration);
  fs.appendFileSync(file, line(entry('b'.repeat(32))));
  const conflict = await open();
  assert.equal(conflict.ok, false, 'a retired binding cannot erase conflicting native owner evidence');
  assert.equal(conflict.snapshot, undefined);
});

async function signedOutArchive(f, id) {
  const history = f.installed.deviceHistory, owner = await f.identity();
  const [row] = await history.register([{id, adapterId:'pi', count:220, workOwner:scope(owner),
    creator:{account:'fixture-account-a', hub: owner.hub}}]);
  const messages = Array.from({length:220}, (_,i) => ({role:i%2 ? 'assistant' : 'user', text:'Device line ' + i}));
  assert.equal((await history.store.saveDeviceHistory(id, {snapshot:{messages,tools:[]}, coverage:{complete:true}},
    {expectedRevision:row.replicaRevision})).ok, true);
  await history.register([{id:id+'-protected', adapterId:'pi', count:1, taskRef:'private-task',
    workOwner:scope(owner), creator:row.creator}]);
  assert.equal((await f.logout()).ok, true);
  assert.equal(require('../main/conversation/history-access').actor(f.app).readScope, '');
}

test('a signed-out trusted desktop opens ordinary work cards and a paged read-only transcript, then releases it', async t => {
  const f = await fixture(t, catalog.runtime('pi')), id = 'guest-native';
  await signedOutArchive(f, id);
  const call = (method, ...args) => f.handlers.get(method)(f.event, ...args);
  const denied = async promise => {
    const result = await Promise.resolve().then(promise).catch(() => ({ok:false}));
    assert.equal(result?.ok, false);
  };
  const application = await call('pi-session-open-application', id);
  assert.equal(application.ok, true, application.reason); assert.equal(application.handled, false);
  const cards = await call('pi-session-work-cards', id);
  assert.equal(cards.ok, true, cards.reason);
  assert.deepEqual(cards.cards, []);
  await denied(() => call('pi-session-work-cards', id+'-protected'));
  await denied(() => f.openInstalled({chatId:id+'-protected', historyIntent:'view'}));
  const opened = await f.openInstalled({chatId:id, historyIntent:'view'});
  assert.equal(opened.ok, true, opened.reason); assert.equal(opened.snapshot.execution.canContinueOnDevice, false);
  assert.equal(opened.snapshot.messages.length, 100);
  const ref = opened.ref;
  const stranger = {...f.event, senderFrame:{}};
  await denied(() => f.handlers.get('pi-session-open')(stranger, {chatId:id, historyIntent:'view'}));
  await denied(() => f.handlers.get('pi-session-snapshot')(stranger, ref, {messageLimit:220}));
  await denied(() => call('pi-session-send', ref, 'guest attempt', [], {}));
  await denied(() => call('pi-session-grants', ref, 'pi', 1));
  await denied(() => f.openInstalled({chatId:id, historyIntent:'continue', adapterId:'pi'}));
  const page = await call('pi-session-snapshot', ref, {messageLimit:220});
  assert.equal(page.ok, true, page.reason); assert.equal(page.snapshot.messages.length, 220);
  assert.equal(page.snapshot.messages[0].text, 'Device line 0');
  assert.deepEqual(f.turns, []);
  await call('pi-session-release', ref); await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.bridge.get(ref), null);
});

test('signed-out pending desktop history pages are invalidated across account and Hub changes', async t => {
  for (const change of ['account','hub']) await t.test(change, async t => {
    const f = await fixture(t, catalog.runtime('pi')), id = 'guest-page-' + change;
    await signedOutArchive(f, id);
    const opened = await f.openInstalled({chatId:id, historyIntent:'view'});
    assert.equal(opened.ok, true, opened.reason);
    const handle = f.bridge.get(opened.ref), load = handle.loadHistory.bind(handle);
    let ready, resume;
    const started = new Promise(resolve => { ready=resolve; }), wait = new Promise(resolve => { resume=resolve; });
    handle.loadHistory = async value => { const result = await load(value); ready(); await wait; return result; };
    const result = Promise.resolve().then(() => f.handlers.get('pi-session-snapshot')(f.event, opened.ref, {messageLimit:220}));
    await Promise.race([started, result.then(() => { throw Error('Page returned before the identity change'); })]);
    if (change === 'account') assert.equal((await f.login()).ok, true);
    else assert.equal((await f.enrollHub('http://127.0.0.1:10')).ok, true);
    resume(); await assert.rejects(result, /账号|服务|切换|登录/);
    assert.equal((await f.handlers.get('pi-session-release')(f.event, opened.ref)).ok, true);
    assert.equal(f.bridge.get(opened.ref), null);
    assert.deepEqual(f.turns, []);
  });
});

test('a native archive page belongs to the attached desktop frame through delivery', async t => {
  const f = await fixture(t, catalog.runtime('pi'));
  const opened = await f.openInstalled({ adapterId: 'pi' });
  assert.equal(opened.ok, true, opened.reason);
  const handle = f.bridge.get(opened.ref);
  const page = event => f.handlers.get('pi-session-snapshot')(event, handle.ref, { messageEnd: 1 });
  const original = handle.readHistoryPage.bind(handle);
  let release, calls = 0;
  handle.readHistoryPage = async options => {
    calls++;
    if (calls === 2) await new Promise(resolve => { release = resolve; });
    return original(options);
  };
  assert.equal((await page({ ...f.event, senderFrame: {} })).ok, false);
  assert.equal(calls, 0);
  assert.equal((await page(f.event)).ok, true);
  const pending = page(f.event);
  f.closeWindow(); release();
  await assert.rejects(pending, /会话已变化/);
  assert.equal((await page(f.event)).ok, false);
  assert.equal(calls, 2);
});

test('an expired cached readonly view cannot publish a transcript before credentials are renewed', async t => {
  const f = await fixture(t, catalog.runtime('pi')), handle = await openCachedCopy(f);
  f.expire();
  await assert.rejects(Promise.resolve().then(() => f.handlers.get('pi-session-snapshot')(f.event, handle.ref)),
    /账号|服务|切换|失效|登录/);
  assert.deepEqual(f.turns, []);
});

test('a pending cached readonly snapshot accepts same-account renewal without granting send authority', async t => {
  const f = await fixture(t, catalog.runtime('pi')), handle = await openCachedCopy(f);
  const original = handle.loadHistory.bind(handle);
  let release, entered;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  handle.loadHistory = async options => { await original(options); entered(); await gate; };
  const pending = Promise.resolve().then(() => f.handlers.get('pi-session-snapshot')(f.event, handle.ref));
  await started;
  f.expire(); await f.identity(); release();
  const result = await pending;
  assert.equal(result.ok, true);
  assert.deepEqual(result.snapshot.messages.map(row => row.text), ['Cached private prompt', 'Cached private answer']);
  assert.equal(result.snapshot.execution.readOnly, true);
  const denied = await f.handlers.get('pi-session-send')(f.event, handle.ref, 'Cannot execute after renewal', [], {});
  assert.equal(denied.ok, false); assert.equal(denied.notSent, true);
  assert.deepEqual(f.turns, []);
});

test('closing the owning desktop window detaches a passive cached view without treating it as active execution', async t => {
  const f = await fixture(t, catalog.runtime('pi')), handle = await openCachedCopy(f);
  assert.doesNotThrow(() => f.closeWindow(), 'the installed window-close handler must detach a passive history view');
  assert.equal(handle.status(), 'idle');
  assert.equal(handle.inFlight(), false);
  assert.deepEqual(f.turns, []);
});

test('an in-flight cached snapshot cannot return content after account, Hub or logout scope changes', async t => {
  for (const change of ['account', 'hub', 'logout']) await t.test(change, async t => {
    const f = await fixture(t, catalog.runtime('pi')), handle = await openCachedCopy(f);
    const original = handle.loadHistory.bind(handle);
    let release, entered;
    const gate = new Promise(resolve => { release = resolve; });
    const started = new Promise(resolve => { entered = resolve; });
    handle.loadHistory = async options => { await original(options); entered(); await gate; };
    const pending = Promise.resolve().then(() => f.handlers.get('pi-session-snapshot')(f.event, handle.ref));
    const outcome = pending.then(value => ({ value }), error => ({ error }));
    await Promise.race([started, outcome.then(result => { if (result.error) throw result.error; throw Error('Expected a pending history read'); })]);
    if (change === 'account') assert.equal((await f.login()).ok, true);
    else if (change === 'hub') assert.equal((await f.enrollHub('http://127.0.0.1:10')).ok, true);
    else assert.equal((await f.logout()).ok, true);
    release();
    const result = await outcome;
    assert.ok(result.error, 'a captured readonly snapshot cannot cross an identity change');
    assert.match(result.error.message, /账号|服务|切换|登录/);
    assert.deepEqual(f.turns, []);
  });
});

test('production installed open keeps token refresh usable and blocks old-account events and ref controls', async t => {
  const f = await fixture(t, catalog.runtime('pi'));
  const opened = await f.openInstalled({ adapterId: 'pi' });
  assert.equal(opened.ok, true, opened.reason);
  const handle = f.bridge.get(opened.ref);
  assert.ok(handle, 'the production open registers its runtime handle');
  const snapshot = () => f.handlers.get('pi-session-snapshot')(f.event, handle.ref);
  assert.equal(snapshot().ok, true);

  f.expire();
  await f.identity();
  assert.equal(snapshot().ok, true, 'renewing the same account token preserves access to the handle');
  f.emit(handle, 'turn-finished');
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(f.frames.some(row => row.channel === 'pi-session-event' && row.data.ref === handle.ref),
    'the installed observer publishes while its account still owns the handle');

  f.frames.length = 0;
  f.emit(handle, 'block');
  assert.equal((await f.login()).ok, true);
  await new Promise(resolve => setTimeout(resolve, 30));
  f.emit(handle, 'turn-finished');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.frames.filter(row => row.channel === 'pi-session-event').length, 0,
    'both the scheduled pre-switch frame and the later old-account event are dropped');
  assert.equal(snapshot().ok, false, 'a remembered ref cannot read the previous account snapshot');
  assert.equal(f.installed.find(handle.sessionId), null, 'session-id lookups use the same owner scope');
  f.listeners.get('pi-session-cancel')(f.event, handle.ref);
  assert.equal((await f.handlers.get('pi-session-queue-cancel')(f.event, handle.ref, 'queued')).ok, false);
  assert.equal((await f.handlers.get('pi-session-queue-update')(f.event, handle.ref, 'queued', 'resume')).ok, false);
  assert.deepEqual(f.controls, [], 'stale-account controls never reach the native runtime');
});

test('production cloud handoff IPC rejects stale-account conversations before scanning or uploading', async t => {
  const f = await fixture(t, catalog.runtime('pi')), h = await f.open();
  const mainFrame = {}, sender = { mainFrame, isDestroyed: () => false,
    getURL: () => require('node:url').pathToFileURL(path.resolve(__dirname, '../desk.html')).href };
  const event = { sender, senderFrame: mainFrame };
  assert.equal((await f.handlers.get('conversation-cloud-preview')({ ...event, senderFrame: {} }, h.ref)).ok, false);
  f.switchAccount();
  const preview = await f.handlers.get('conversation-cloud-preview')(event, h.ref);
  assert.equal(preview.ok, false); assert.equal(preview.reason, '会话已关闭，请重新打开后再试');
  const confirm = await f.handlers.get('conversation-cloud-confirm')(event, h.ref, { previewId: 'stale', instruction: 'Continue' });
  assert.equal(confirm.ok, false); assert.equal(confirm.reason, '会话已关闭，请重新打开后再试');
  assert.equal(fs.existsSync(path.join(f.root, 'conversation-handoffs')), false);
  assert.equal(f.turns.length, 0);
});

test('installed IPC rejects the same account old-Hub ref and native history fallback, then restores access on return', async t => {
  const f = await fixture(t, catalog.runtime('pi')), originalHub = f.localIdentity().hub;
  const opened = await f.openInstalled({ adapterId: 'pi' });
  assert.equal(opened.ok, true, opened.reason);
  const handle = f.bridge.get(opened.ref);
  const original = await f.send(handle, 'Original Hub private conversation');
  assert.equal(original.ok, true, original.reason);
  await new Promise(resolve => setTimeout(resolve, 50));
  const before = f.turns.length;
  assert.equal((await f.enrollHub('http://127.0.0.1:10')).ok, true);
  const other = await f.identity(); assert.equal(other.hub, 'http://127.0.0.1:10');
  assert.equal(f.handlers.get('pi-session-snapshot')(f.event, handle.ref).ok, false);
  const denied = await f.openInstalled({ chatId: handle.sessionId, adapterId: 'pi' });
  assert.equal(denied.ok, false); assert.match(denied.reason, /账号或服务|原连接/);
  assert.equal(f.turns.length, before);
  await f.selectHub(originalHub); await f.identity();
  assert.equal(f.handlers.get('pi-session-snapshot')(f.event, handle.ref).ok, true);
});

test('installed IPC fences an active handle after its workspace is replaced and preserves the unsent turn', async t => {
  const f = await fixture(t, catalog.runtime('pi'));
  const project = path.join(f.root, 'active-project');
  fs.mkdirSync(project);
  const opened = await f.openInstalled({ adapterId: 'pi', cwd: project });
  assert.equal(opened.ok, true, opened.reason);
  const handle = f.bridge.get(opened.ref);
  fs.renameSync(project, project + '-renamed'); fs.mkdirSync(project);
  const result = await f.send(handle, 'must not be dispatched into a replacement');
  assert.equal(result.ok, false);
  assert.equal(result.code, 'WORKSPACE_RELOCATION_REQUIRED');
  assert.equal(result.notSent, true);
  assert.deepEqual(f.turns, []);
});

test('installed IPC confirms replacement of an owned workspace and rechecks the archived policy and account boundary', async t => {
  for (const scenario of ['full', 'readonly', 'missing-native', 'runner', 'sensitive-folder', 'protected', 'shared', 'reclassified']) await t.test(scenario, async t => {
    const f = await fixture(t, catalog.runtime('pi')), workspaces = require('../main/pi-session/resume-cwd');
    const history = f.installed.deviceHistory, owner = await f.identity(), id = 'old-chat';
    const old = path.join(f.root, 'old'), moved = path.join(f.root, 'moved'), selected = path.join(f.root, scenario === 'sensitive-folder' ? '.ssh' : 'chosen');
    for (const folder of [old, moved, selected]) fs.mkdirSync(folder);
    const original = workspaces.write(f.app, id, workspaces.capture(old), null);
    const policy = require('../main/access-control/policy').create(scenario === 'readonly' ? 'readonly' : 'full', old);
    const dir = path.join(f.root, 'pi-agent', 'sessions', 'fixture'), file = path.join(dir, id + '.jsonl');
    fs.mkdirSync(dir, {recursive:true});
    const messages = [{role:'user',text:'earlier'}, {role:'assistant',text:'finished'}];
    fs.writeFileSync(file, [{type:'session', id, cwd:old},
      {type:'custom',id:'p',customType:'soduwork.access.policy',data:policy},
      ...messages.map((row,i) => ({type:'message', id:'m'+i, message:{role:row.role,content:row.text}}))
    ].map(row => JSON.stringify(row)).join('\n') + '\n');
    const [row] = await history.register([{id, adapterId:'pi', path:file, cwd:old, count:2, workOwner:scope(owner),
      ...(scenario === 'protected' ? {taskRef:'private-task'} : {}),
      creator:{account:'fixture-account-a',hub:owner.hub}}]);
    assert.equal((await history.store.saveDeviceHistory(id, {snapshot:{messages,tools:[]}, coverage:{complete:true}},
      {expectedRevision:row.replicaRevision})).ok,true);
    const grant = require('../main/access-control/conversation-grants.cjs').create(f.app, owner, id, old);
    const key = 'a'.repeat(64); grant.remember(key, {action:'write', revision:1});
    fs.renameSync(old, path.join(moved,'previous')); fs.mkdirSync(old);
    const pick = t.mock.method(workspaces, 'pick', async () => selected);
    const confirm = t.mock.method(workspaces, 'confirmReplacement', async (win, from, to) => {
      assert.equal(win.webContents, f.event.sender); assert.equal(from, original.cwd); assert.equal(to, fs.realpathSync.native(selected));
      if (scenario === 'reclassified') await history.register([{...row, taskRef:'became-private'}]);
      return true;
    });
    if (scenario === 'shared') assert.equal((await f.login()).ok,true);
    if (scenario === 'missing-native') fs.unlinkSync(file);
    const result = await f.openInstalled({chatId:id, ...(scenario === 'missing-native' ? {} : {historyIntent:'continue'}),
      adapterId: scenario === 'runner' ? 'qwen' : 'pi', modelName:'fixture-model',
      accessMode: scenario === 'shared' ? 'standard' : 'full'});
    if (['protected','shared','reclassified','sensitive-folder'].includes(scenario)) {
      assert.equal(result.ok,false,JSON.stringify(result));
      assert.equal(confirm.mock.callCount(), scenario === 'reclassified' ? 1 : 0);
      assert.deepEqual(workspaces.read(f.app,id),original); assert.deepEqual(grant.load(),[key]);
      return;
    }
    assert.equal(result.ok,true,result.reason);
    assert.equal(result.sessionId,id); assert.equal(pick.mock.callCount(),1); assert.equal(confirm.mock.callCount(),1);
    const handle = f.bridge.get(result.ref), manifest = require('../main/conversation/runtime-segments').read(f.app,id);
    assert.equal(handle.cwd,fs.realpathSync.native(selected)); assert.notEqual(handle.nativeSessionId,id);
    assert.equal(manifest.accessPolicy.mode, scenario === 'full' ? 'standard' : 'readonly');
    assert.equal(manifest.accessPolicy.workspaceRoot,handle.cwd);
    assert.deepEqual(manifest.prefix.messages.map(row => row.text), ['earlier','finished']);
    assert.deepEqual(grant.load(),[]); assert.deepEqual(f.turns,[]);
    if (scenario === 'runner') {
      const sent = await f.send(handle,'continue here',f.event);
      assert.equal(sent.ok,true,sent.reason);
      assert.deepEqual(f.runnerDispatches.map(input => [input.cli,input.ctx.workDir,input.ctx.accessPolicy.mode]),
        [['qwen',fs.realpathSync.native(selected),'readonly']]);
    }
  });
});

test('production IPC switches Pi -> OpenCode -> Qwen -> Pi and authenticates model selection', async t => {
  const f = await fixture(t, catalog.runtime('pi')), h = await f.open(), id = h.sessionId;
  const mainFrame = {}, sender = { mainFrame, isDestroyed: () => false,
    getURL: () => require('node:url').pathToFileURL(path.resolve(__dirname, '../desk.html')).href };
  const event = { sender, senderFrame: mainFrame }, select = f.handlers.get('pi-session-select-agent');
  const models = f.handlers.get('pi-session-select-model');
  assert.equal((await f.handlers.get('pi-session-conversation-runtimes')(event, h.ref)).ok, true);
  await f.send(h, 'First turn');
  for (const agentId of ['opencode', 'qwen', 'pi']) {
    const result = await select(event, h.ref, agentId); assert.equal(result.ok, true, result.reason);
    assert.equal(h.sessionId, id); assert.equal(h.adapterId, agentId);
    if (agentId !== 'pi') { const modelResult = await models(event, h.ref, 'next-model'); assert.equal(modelResult.ok, true, modelResult.reason); }
    const sent = await f.send(h, 'Continue ' + agentId); assert.equal(sent.ok, true, sent.reason);
  }
  assert.equal(h.snapshot().messages.filter(row => row.role === 'user').length, 4);
  assert.equal((await select({ ...event, senderFrame: {} }, h.ref, 'qwen')).ok, false);
  f.switchAccount(); assert.equal((await select(event, h.ref, 'qwen')).ok, false);
  assert.equal((await models(event, h.ref, 'forbidden')).ok, false); assert.equal(h.adapterId, 'pi');
});

test('production Agent IPC prepares the selected target model atomically and retains the original archive on refusal', async t => {
  const f = await fixture(t, catalog.runtime('pi')), h = await f.open(), id = h.sessionId, ref = h.ref;
  await f.send(h, 'Preserve the original conversation');
  const select = f.handlers.get('pi-session-select-agent');
  const changed = await select(f.event, ref, 'opencode', { modelName: 'chosen-target-model', allowLocal: true });
  assert.equal(changed.ok, true, changed.reason);
  assert.equal(h.sessionId, id); assert.equal(h.ref, ref);
  assert.equal(h.adapterId, 'opencode');
  assert.equal(h.snapshot().modelSelection.name, 'chosen-target-model');
  const original = h.snapshot();
  const denied = await select(f.event, ref, 'qwen', { modelName: 'denied-model' });
  assert.equal(denied.ok, false);
  assert.equal(h.sessionId, id); assert.equal(h.ref, ref);
  assert.equal(h.adapterId, 'opencode');
  assert.deepEqual(h.snapshot().messages, original.messages);
  assert.equal(h.snapshot().modelSelection.name, 'chosen-target-model');
  assert.equal(f.bridge.list().length, 1);
});

test('unreadable account projection hints do not authorize missing-conversation fallback', async t => {
  const f = await fixture(t, catalog.runtime('pi'));
  const result = await f.openInstalled({ chatId: 'acct-unreadable', adapterId: 'account-sync', accountConversation: true });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'ACCOUNT_HISTORY_UNAVAILABLE', JSON.stringify(result));
  assert.notEqual(result.notFound, true);
  assert.equal(f.bridge.list().length, 0); assert.deepEqual(f.turns, []);
});

test('an authenticated unreadable archive projection is unavailable rather than absent', async t => {
  const f = await fixture(t, catalog.runtime('pi')), identity = await f.identity();
  const row = { id: 'acct-archived', adapterId: 'account-sync', accountConversation: true,
    accountProjection: true, owner: require('../main/platform-connections/runtime.cjs').connectionScope(identity),
    sourceSessionId: 'remote-source', sourceClientId: 'another-device' };
  f.archiveLookup(async (_app, id, options) => id === row.id && !options?.nativeOnly ? row : null);
  const result = await f.openInstalled({ chatId: row.id });
  assert.equal(result.ok, false); assert.equal(result.code, 'ACCOUNT_HISTORY_UNAVAILABLE', JSON.stringify(result));
  assert.notEqual(result.notFound, true);
  assert.equal(f.bridge.list().length, 0); assert.deepEqual(f.turns, []);
});

for (const deleted of [false, true]) test('a known account source ' + (deleted ? 'tombstone confirms absence' : 'read failure cannot become absence'), async t => {
  const service = require('../main/conversation/account-sync'), create = service.create;
  t.mock.method(service, 'create', options => ({ ...create(options),
    isAccountConversation: id => id === 'acct-known',
    row: async () => ({ id: 'acct-known', deleted, sourceClientId: 'another-device', sourceSessionId: 'remote-source' }),
    openProjection: async () => null,
  }));
  const f = await fixture(t, catalog.runtime('pi'));
  const result = await f.installed.open({ chatId: 'acct-known', capabilities: [] });
  assert.equal(result.ok, false);
  if (deleted) assert.equal(result.notFound, true, JSON.stringify(result));
  else { assert.equal(result.code, 'ACCOUNT_HISTORY_UNAVAILABLE', JSON.stringify(result)); assert.notEqual(result.notFound, true); }
  const foreground = await f.openInstalled({ chatId: 'acct-known' });
  assert.equal(foreground.ok, false);
  if (deleted) assert.equal(foreground.notFound, true, JSON.stringify(foreground));
  else assert.notEqual(foreground.notFound, true);
  assert.equal(f.bridge.list().length, 0); assert.deepEqual(f.turns, []);
});

test('foreground account read failures and identity changes never authorize missing-history fallback', async t => {
  const service = require('../main/conversation/account-sync'), create = service.create;
  let read = async () => { throw Object.assign(Error('Synthetic forbidden history'), { status: 403 }); };
  t.mock.method(service, 'create', options => ({ ...create(options),
    isAccountConversation: id => id === 'acct-known', row: (...args) => read(...args), openProjection: async () => null,
  }));
  const f = await fixture(t, catalog.runtime('pi'));
  const forbidden = await f.openInstalled({ chatId: 'acct-known' });
  assert.equal(forbidden.ok, false); assert.notEqual(forbidden.notFound, true);
  assert.match(forbidden.reason, /Synthetic forbidden history/);
  read = async () => { throw Error('Synthetic unavailable history'); };
  const unavailable = await f.openInstalled({ chatId: 'acct-known' });
  assert.equal(unavailable.ok, false); assert.notEqual(unavailable.notFound, true);
  read = async () => { f.switchAccount(); return { id: 'acct-known', deleted: true }; };
  const changed = await f.openInstalled({ chatId: 'acct-known' });
  assert.equal(changed.ok, false); assert.notEqual(changed.notFound, true);
  assert.match(changed.reason, /账号|服务/);
  assert.equal(f.bridge.list().length, 0); assert.deepEqual(f.turns, []);
});

test('native archive absence remains distinct from an archive read failure', async t => {
  const f = await fixture(t, catalog.runtime('pi'));
  assert.equal((await f.openInstalled({ chatId: 'missing-native-archive' })).notFound, true);
  f.archiveLookup(async () => { throw Error('Synthetic archive read failure'); });
  const denied = await f.openInstalled({ chatId: 'unreadable-native-archive' });
  assert.equal(denied.ok, false); assert.notEqual(denied.notFound, true);
  assert.match(denied.reason, /Synthetic archive read failure/);
  assert.equal(f.bridge.list().length, 0); assert.deepEqual(f.turns, []);
});

test('the first actual send after a tail recovery checks late admission and preserves later ordinary sends', async t => {
  const f = await fixture(t, catalog.runtime('pi'));
  const opened = await f.openInstalled({ adapterId: 'pi', cwd: f.root });
  assert.equal(opened.ok, true, opened.reason);
  const handle = f.bridge.get(opened.ref);
  let begin, release, changed = true, checks = 0;
  const checking = new Promise(resolve => { begin = resolve; });
  const blocked = new Promise(resolve => { release = resolve; });
  handle.verifyRecoverySend = async () => {
    checks++; begin(); await blocked;
    if (changed) throw Object.assign(Error('Reopen this history'), { code: 'HISTORY_PENDING_USER_TAIL_CHANGED' });
  };
  for (const result of [await f.installed.send(handle.ref, 'background relay', [], {}),
    await f.send(handle, 'task page', f.event, { taskId: 'other-task' }),
    await f.send(handle, 'embedded frame', { ...f.event, senderFrame: {} })])
    assert.equal(result.code, 'HISTORY_RECOVERY_DESKTOP_ONLY');
  assert.equal(checks, 0);
  const first = f.send(handle, 'edited draft', f.event); await checking;
  const duplicate = await f.send(handle, 'second window', f.event);
  assert.equal(duplicate.accepted, false); assert.equal(duplicate.notSent, true);
  release(); const denied = await first;
  assert.equal(denied.code, 'HISTORY_PENDING_USER_TAIL_CHANGED'); assert.equal(denied.notSent, true);
  assert.equal(f.turns.length, 0);
  changed = false;
  assert.equal((await f.send(handle, 'confirmed input', f.event)).accepted, true);
  assert.equal((await f.send(handle, 'ordinary later turn')).accepted, true);
  assert.equal(checks, 2); assert.equal(f.turns.length, 2);
});

test('later trusted sends still require the original background command proof', async t => {
  const f = await fixture(t, catalog.runtime('pi'));
  const opened = await f.openInstalled({ adapterId: 'pi', cwd: f.root });
  assert.equal(opened.ok, true, opened.reason);
  const handle = f.bridge.get(opened.ref);
  let available = true, checks = 0;
  const verify = async () => {
    checks++;
    if (!available) throw Object.assign(Error('Original Runner is busy'), { code: 'HISTORY_UNRESOLVED_TOOLS' });
  };
  handle.verifyRecoverySend = verify;
  handle.verifyRecoverySend.keepBackgroundProof = true;
  assert.equal((await f.send(handle, 'New message', f.event)).accepted, true);
  available = false;
  const blocked = await f.send(handle, 'Another new message', f.event);
  assert.equal(blocked.code, 'HISTORY_UNRESOLVED_TOOLS');
  assert.equal(blocked.notSent, true);
  assert.equal((await f.installed.send(handle.ref, 'background relay', [], {})).code, 'HISTORY_RECOVERY_DESKTOP_ONLY');
  assert.equal(checks, 2);
  assert.equal(f.turns.length, 1);
});

for (const [adapter, encoding] of [['pi', 'utf8'], ['qwen', 'utf16le']]) {
  test(adapter + ': reopen and switch after restoring a Windows-encoded workspace record', async t => {
    const f = await fixture(t, catalog.runtime(adapter)), first = await f.open(), id = first.sessionId;
    assert.equal((await f.send(first, 'First question')).accepted, true);
    await first.close();
    const name = require('node:crypto').createHash('sha256').update(id).digest('hex') + '.json';
    const file = path.join(f.root, 'conversation-workspaces', name), json = fs.readFileSync(file, 'utf8');
    if (adapter === 'pi') {
      const actor = await f.identity(), archive = path.join(f.root, 'pi-agent', 'sessions', 'fixture', id + '.jsonl');
      fs.mkdirSync(path.dirname(archive), { recursive: true });
      fs.writeFileSync(archive, [{ type: 'session', id, cwd: first.cwd },
        { type: 'message', id: 'one', message: { role: 'user', content: 'First question' } },
        { type: 'message', id: 'two', message: { role: 'assistant', content: 'Fixture reply: First question' } }]
        .map(item => JSON.stringify(item)).join('\n') + '\n');
      await f.installed.deviceHistory.register([{ id, adapterId: adapter, cwd: first.cwd, path: archive, count: 2,
        workOwner: scope(actor), creator: { account: 'fixture-account-a', hub: actor.hub } }]);
      t.mock.method(f.engine, 'historyEntry', async (_app, ref) => ref === id
        ? { ok: true, entry: { id, path: archive, cwd: first.cwd, adapterId: adapter } } : { ok: false, notFound: true });
      const evidence = await f.installed.deviceHistory.backfill(id);
      assert.equal(evidence.coverage?.complete, true, JSON.stringify(evidence.nativeReadError || evidence.coverage));
      const preview = await f.openInstalled({ chatId: id, historyIntent: 'view' });
      assert.equal(preview.ok, true, preview.reason);
      assert.ok(preview.snapshot.messages.some(message => message.text === 'Fixture reply: First question'));
      await f.handlers.get('pi-session-release')(f.event, preview.ref);
    }
    const reopen = () => adapter === 'pi'
      ? f.openInstalled({ adapterId: adapter, chatId: id, historyIntent: 'continue', modelName: 'fixture-model' })
      : f.installed.open({ adapterId: adapter, chatId: id, capabilities: [] });
    fs.writeFileSync(file, '{');
    const refused = await reopen();
    assert.equal(refused.code, 'WORKSPACE_RECORD_UNAVAILABLE', refused.reason);
    assert.match(refused.reason, /格式无效/);
    assert.equal(f.turns.length, 1);
    fs.writeFileSync(file, '\uFEFF' + json, encoding);
    const opened = await reopen();
    assert.equal(opened.ok, true, opened.reason);
    const resumed = f.bridge.get(opened.ref);
    assert.equal(resumed.sessionId, id);
    assert.equal((await f.send(resumed, 'Continue the earlier conversation')).accepted, true);
    const switched = await resumed.selectAgent(adapter === 'pi' ? 'qwen' : 'pi', { identity: await f.identity() });
    assert.equal(switched.ok, true, switched.reason);
    assert.equal((await f.send(resumed, 'Continue with the new agent')).accepted, true);
    assert.equal(f.turns.length, 3);
  });
}

for (const spec of catalog.runtimes()) {
  test(spec.id + ': cached authenticated IPC first-send, expired renewal, history resume and uid isolation', async t => {
    const f = await fixture(t, spec);
    const handle = await f.open();
    assert.equal(Object.hasOwn(f.localIdentity(), 'session'), false, 'keep the production device-only identity shape');
    assert.equal(f.sessionReady(), true);
    assert.deepEqual(f.memories.assertOwner(await f.identity(), handle.sessionId), []);
    const files = fs.readdirSync(path.join(f.root, 'session-memory-bindings'));
    assert.equal(files.length, 1, 'new conversation persists an owner even without selected memories');
    const binding = JSON.parse(fs.readFileSync(path.join(f.root, 'session-memory-bindings', files[0]), 'utf8'));
    assert.deepEqual(binding.ids, []);
    assert.equal(binding.owner, scope(await f.identity()));

    assert.equal((await f.send(handle, 'First message')).ok, true);
    assert.equal(f.turns.length, 1, 'the actual selected adapter received the turn');
    assert.equal(f.enrollments(), 1, 'valid cached identity adds no enrollment request');
    f.expire();
    assert.equal(f.sessionReady(), false);
    assert.equal((await f.send(handle, 'After expiry')).ok, true);
    assert.equal(f.enrollments(), 2, 'expired cache renews exactly once');
    assert.equal(f.turns.length, 2);

    const sessionId = handle.sessionId;
    await handle.close();
    assert.equal(f.bridge.get(handle.ref), null);
    const resumed = await f.open(sessionId);
    assert.equal(resumed.sessionId, sessionId);
    assert.equal((await f.send(resumed, 'Continue prior conversation')).ok, true);
    assert.equal(f.turns.length, 3);
    assert.equal(f.enrollments(), 2);

    const device = f.localIdentity().clientId;
    f.switchAccount();
    assert.equal(f.localIdentity().clientId, device, 'account changes on the same device');
    const rejected = await f.send(resumed, 'Must not enter account A conversation');
    assert.equal(rejected.ok, false);
    // The shared IPC lookup now hides other accounts' refs before callers can
    // inspect the runtime or enter their more specific ownership branches.
    assert.equal(rejected.reason, '这条对话已经不在了（可能已关闭）');
    const otherIdentity = await f.identity();
    assert.throws(() => f.memories.assertOwner(otherIdentity, resumed.sessionId), /另一个账号/);
    assert.equal(f.turns.length, 3, 'account mismatch never reaches a model or Runner');
    assert.equal(JSON.parse(fs.readFileSync(path.join(f.root, 'session-memory-bindings', files[0]), 'utf8')).owner,
      binding.owner, 'rejected send cannot relabel prior ownership');
  });
}

test('negative control reproduces original failure despite a valid cached session', async t => {
  const f = await fixture(t, catalog.runtime('codex-harness'), true);
  const handle = await f.open();
  assert.equal(f.sessionReady(), true);
  const result = await f.send(handle, 'Legacy callback shape');
  assert.equal(result.ok, false);
  assert.equal(result.reason, '请先登录 SoduWork');
  assert.equal(f.turns.length, 0);
});

test('a fresh auth module restores the stored device and deduplicates missing-session renewal', async t => {
  const f = await fixture(t, catalog.runtime('pi'));
  const original = f.localIdentity();
  f.restartAuth();
  assert.equal(f.sessionReady(), false);
  assert.equal(f.localIdentity().clientId, original.clientId);
  const results = await Promise.all(Array.from({ length: 7 }, () => f.identity()));
  assert.equal(f.enrollments(), 2);
  assert.equal(new Set(results.map(row => row.session)).size, 1);
  assert.ok(results.every(row => scope(row) === scope(results[0])));
});

test('renewal outage preserves the service error and never enters an adapter', async t => {
  const f = await fixture(t, catalog.runtime('codex-harness'));
  const handle = await f.open();
  f.expire();
  f.fail('Isolated Hub unavailable');
  const result = await f.send(handle, 'Must remain unsent');
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'Isolated Hub unavailable');
  assert.equal(f.turns.length, 0);
});

function holdNextResponse(suffix = '/clients/enroll') {
  const original = global.fetch;
  let reached, release, consumed = false;
  const entered = new Promise(resolve => { reached = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  global.fetch = async (...args) => {
    const response = await original(...args);
    if (!consumed && String(args[0]).endsWith(suffix)) {
      consumed = true;
      reached();
      await gate; // The server has issued this response, but the client has not received it.
    }
    return response;
  };
  return { entered, release };
}

test('switching Hub during renewal rejects the pending IPC send and cannot refill the old cache', async t => {
  const f = await fixture(t, catalog.runtime('codex-harness'));
  const handle = await f.open(), originalHub = f.localIdentity().hub;
  f.expire();
  const held = holdNextResponse(), sent = f.send(handle, 'Do not cross environments');
  try {
    await held.entered;
    assert.equal(f.selectHub('http://127.0.0.1:19').ok, true);
    assert.equal(f.localIdentity(), null);
  } finally { held.release(); }
  const rejected = await sent;
  assert.equal(rejected.ok, false);
  assert.match(rejected.reason, /账号或服务已变化/);
  assert.equal(f.sessionFor(originalHub), '');
  assert.equal(f.turns.length, 0);
});

test('switching away and back starts a new coalesced renewal; old finally cannot delete the newer request', async t => {
  const f = await fixture(t, catalog.runtime('pi')), originalHub = f.localIdentity().hub;
  f.expire();
  const old = holdNextResponse(), oldIdentity = f.identity().then(() => null, error => error);
  await old.entered;
  f.selectHub('http://127.0.0.1:19'); f.selectHub(originalHub);
  const next = holdNextResponse(), fresh = Array.from({ length: 7 }, () => f.identity());
  try {
    await next.entered;
    old.release();
    assert.match((await oldIdentity).message, /账号或服务已变化/);
    const late = f.identity();
    assert.equal(f.enrollments(), 3, 'old request plus exactly one new request after initial enrollment');
    next.release();
    const identities = await Promise.all([...fresh, late]);
    assert.equal(f.enrollments(), 3);
    assert.equal(new Set(identities.map(row => row.session)).size, 1);
    assert.equal(f.sessionReady(), true);
  } finally { old.release(); next.release(); }
});

test('successful logout invalidates an already-issued renewal before it can resume a send', async t => {
  const f = await fixture(t, catalog.runtime('codex-harness')), handle = await f.open();
  f.expire();
  const held = holdNextResponse(), sent = f.send(handle, 'Do not send after logout');
  try {
    await held.entered;
    assert.equal((await f.logout()).ok, true);
    assert.equal(f.sessionReady(), false);
  } finally { held.release(); }
  const rejected = await sent;
  assert.equal(rejected.ok, false);
  assert.match(rejected.reason, /账号或服务已变化/);
  assert.equal(f.sessionReady(), false, 'late enrollment cannot restore the logged-out session');
  assert.equal(f.turns.length, 0);
});

test('same-device login cannot be overwritten by the previous account renewal', async t => {
  const f = await fixture(t, catalog.runtime('codex-harness')), handle = await f.open();
  const previousOwner = scope(await f.identity());
  f.expire();
  const held = holdNextResponse(), sent = f.send(handle, 'Do not send from previous account');
  let ownerAfterLogin;
  try {
    await held.entered;
    assert.equal((await f.login()).ok, true);
    ownerAfterLogin = scope(await f.identity());
    assert.notEqual(ownerAfterLogin, previousOwner);
  } finally { held.release(); }
  assert.equal((await sent).ok, false);
  assert.equal(scope(await f.identity()), ownerAfterLogin, 'late old response cannot replace the new account');
  assert.equal((await f.send(handle, 'Wrong historical owner')).ok, false);
  assert.equal(f.turns.length, 0);
  assert.equal((await f.send(await f.open(), 'New account own conversation')).ok, true);
});

for (const action of ['login', 'logout']) test(action + ' in flight blocks cached sends until its account transition settles', async t => {
  const f = await fixture(t, catalog.runtime('pi')), handle = await f.open();
  const held = holdNextResponse('/client-auth/' + action), changed = f[action]();
  try {
    await held.entered;
    assert.equal(f.sessionReady(), false, 'an intermediate pre-login enrollment is not cached');
    const rejected = await f.send(handle, 'Must wait for account transition');
    assert.equal(rejected.ok, false);
    assert.equal(rejected.reason, '这条对话已经不在了（可能已关闭）');
    assert.equal(f.turns.length, 0);
  } finally { held.release(); }
  assert.equal((await changed).ok, true);
});

test('clearing a session also invalidates the cached-identity microtask without an enrollment request', async t => {
  const f = await fixture(t, catalog.runtime('pi'));
  const pending = f.identity();
  f.clear();
  await assert.rejects(pending, /账号或服务已变化/);
  assert.equal(f.enrollments(), 1);
  assert.equal(f.sessionReady(), false);
});

// Use the installed Pi SDK's real directory layout and lazy first-turn flush.
// Only inference is simulated. IPC and the durable recovery path
// create the manifest and independent transcript exercised on the next open.
async function unstartedPiContinuation(t, legacy = true) {
  const f = await fixture(t, catalog.runtime('pi')), owner = await f.identity();
  // The authentication fixture holds its wall clock. Pi UUID timestamps must
  // use the real clock alongside filesystem metadata in this storage test.
  Date.now = () => new Date().getTime();
  const { SessionManager, getDefaultSessionDir } = await import('../node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.js');
  const cwd = path.join(f.root, 'project'), agentDir = path.join(f.root, 'pi-agent');
  fs.mkdirSync(cwd);
  const sessions = getDefaultSessionDir(cwd, agentDir);
  const original = SessionManager.create(cwd, sessions);
  const saveMessage = (manager, role, text) => manager.appendMessage({ role, timestamp: Date.now(),
    content: role === 'user' ? text : [{ type: 'text', text }] });
  const artifact = path.join(cwd, 'delivery.txt');
  fs.writeFileSync(artifact, 'Delivered exactly once.\n');
  saveMessage(original, 'user', 'Save the delivery.');
  original.appendMessage({ role: 'assistant', timestamp: Date.now(), stopReason: 'toolUse',
    content: [{ type: 'toolCall', id: 'write-delivery', name: 'write', arguments: { path: 'delivery.txt', content: 'Delivered exactly once.\n' } }] });
  original.appendMessage({ role: 'toolResult', timestamp: Date.now(), toolCallId: 'write-delivery', toolName: 'write',
    content: [{ type: 'text', text: 'Saved delivery.txt' }], isError: false });
  saveMessage(original, 'assistant', 'The delivery is ready.');
  const id = original.getSessionId(), file = original.getSessionFile(), archiveBytes = fs.readFileSync(file);
  const originalOpen = f.engine.open, admissions = [];
  t.mock.method(f.engine, 'historyEntry', require('../main/pi-session/session').historyEntry);
  t.mock.method(f.engine, 'open', async options => {
    const manager = options.resumePath ? SessionManager.open(options.resumePath) : SessionManager.create(cwd, sessions);
    const opened = await originalOpen({ ...options, resumePath: manager.getSessionId() });
    const raw = opened.session, submit = raw.submit.bind(raw), historyRow = raw.historyRow.bind(raw);
    raw.resumeLocation = () => manager.getSessionFile();
    raw.historyRow = () => ({ ...historyRow(), count: manager.getEntries().filter(entry => entry.type === 'message').length });
    raw.submit = (text, ...rest) => {
      const manifestFile = path.join(f.root, 'conversation-runtime-segments',
        require('node:crypto').createHash('sha256').update(id).digest('hex') + '.json');
      const durable = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
      admissions.push({ sessionId: durable.active.sessionId, started: durable.active.started });
      saveMessage(manager, 'user', text);
      saveMessage(manager, 'assistant', 'Fixture reply: ' + text);
      return submit(text, ...rest);
    };
    return opened;
  });
  const history = f.installed.deviceHistory, segments = require('../main/conversation/runtime-segments');
  await history.register([{ id, adapterId: 'pi', cwd, path: file, count: 4, workOwner: scope(owner),
    creator: { account: 'fixture-account-a', hub: owner.hub } }]);
  const continueChat = () => f.openInstalled({ chatId: id, historyIntent: 'continue', adapterId: 'pi', modelName: 'fixture-model' });
  const openView = () => f.openInstalled({ chatId: id, historyIntent: 'view' });
  const close = async ref => {
    await f.handlers.get('pi-session-release')(f.event, ref);
    await f.bridge.get(ref)?.close();
    await segments.flush(f.app, id);
  };
  const allocation = await continueChat();
  assert.equal(allocation.ok, true, allocation.reason);
  assert.equal(allocation.sessionId, id);
  await close(allocation.ref);
  let record = segments.read(f.app, id);
  assert.equal(record.deviceHistoryComplete, true);
  assert.deepEqual(record.segments, []);
  assert.equal(record.active.started, false);
  assert.notEqual(record.active.sessionId, id);
  assert.equal(fs.existsSync(record.active.path), false);
  if (legacy && Object.hasOwn(record.active, 'piAdmissionVersion')) {
    const { piAdmissionVersion, ...active } = record.active;
    await segments.save(f.app, { ...record, active });
    record = segments.read(f.app, id);
  }
  assert.deepEqual(f.turns, []);
  return { f, id, file, archiveBytes, artifact, record, segments, admissions, continueChat, openView, close };
}

test('an unopened Pi recovery segment allows a new turn in the same chat without replaying its finished work', async t => {
  const { f, id, file, archiveBytes, artifact, openView, continueChat, close } = await unstartedPiContinuation(t);
  for (let attempt = 0; attempt < 2; attempt++) {
    const preview = await openView();
    assert.equal(preview.ok, true, preview.reason);
    assert.equal(preview.sessionId, id);
    const outputs = await f.handlers.get('pi-session-outputs')(f.event, preview.ref);
    assert.equal(outputs.ok, true, outputs.reason);
    assert.ok(outputs.artifacts.some(item => item.relative === 'delivery.txt'), 'The original verified output remains available.');
    assert.equal(preview.snapshot.execution.canContinueOnDevice, true, JSON.stringify(preview.snapshot.historyRecovery));
    assert.ok(preview.snapshot.messages.some(row => row.text === 'The delivery is ready.'));
    assert.equal(preview.snapshot.tools.filter(tool => tool.name === 'write' && tool.state === 'done').length, 1);
    await close(preview.ref);
  }
  assert.deepEqual(f.turns, []);
  const active = await continueChat();
  assert.equal(active.ok, true, active.reason);
  assert.equal(active.sessionId, id);
  const handle = f.bridge.get(active.ref), next = 'Continue with the next step.';
  const sent = await f.send(handle, next, f.event);
  assert.equal(sent.ok, true, sent.reason);
  await close(active.ref);
  const after = await openView();
  assert.equal(after.ok, true, after.reason);
  assert.equal(after.sessionId, id);
  assert.equal(after.snapshot.messages.filter(row => row.text === next).length, 1);
  assert.equal(after.snapshot.messages.filter(row => row.text === 'The delivery is ready.').length, 1);
  assert.deepEqual(f.turns, [{ adapter: 'pi', text: next }]);
  assert.deepEqual(fs.readFileSync(file), archiveBytes);
  assert.equal(fs.readFileSync(artifact, 'utf8'), 'Delivered exactly once.\n');
  await close(after.ref);
});

test('a fenced Pi allocation remains usable after unrelated workspace chat activity and commits admission before dispatch', async t => {
  const { f, id, record, admissions, openView, continueChat, close } = await unstartedPiContinuation(t, false);
  assert.equal(record.active.piAdmissionVersion, 1);
  const { SessionManager } = await import('../node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.js');
  const unrelated = SessionManager.create(record.cwd, path.dirname(record.active.path));
  unrelated.appendMessage({ role: 'user', content: 'A different chat.', timestamp: Date.now() });
  assert.equal(fs.existsSync(unrelated.getSessionFile()), true);
  const preview = await openView();
  assert.equal(preview.ok, true, preview.reason);
  assert.equal(preview.snapshot.execution.canContinueOnDevice, true, JSON.stringify(preview.snapshot.historyRecovery));
  await close(preview.ref);
  const resumed = await continueChat();
  assert.equal(resumed.ok, true, resumed.reason);
  assert.equal(resumed.sessionId, id);
  const handle = f.bridge.get(resumed.ref), nativeId = handle.nativeSessionId;
  const sent = await f.send(handle, 'Perform this turn once.', f.event);
  assert.equal(sent.ok, true, sent.reason);
  assert.deepEqual(admissions, [{ sessionId: nativeId, started: true }]);
  assert.deepEqual(f.turns, [{ adapter: 'pi', text: 'Perform this turn once.' }]);
  await close(resumed.ref);
});

test('a later Pi recovery rechecks a new private binding on the original logical chat after another segment has run', async t => {
  const { f, id, file, continueChat, openView, close } = await unstartedPiContinuation(t, false);
  const writing = await continueChat();
  assert.equal(writing.ok, true, writing.reason);
  const sent = await f.send(f.bridge.get(writing.ref), 'One follow-up.', f.event);
  assert.equal(sent.ok, true, sent.reason);
  await close(writing.ref);
  const unused = await continueChat();
  assert.equal(unused.ok, true, unused.reason);
  await close(unused.ref);
  const preview = await openView();
  assert.equal(preview.ok, true, preview.reason);
  assert.equal(preview.snapshot.execution.canContinueOnDevice, true);
  await close(preview.ref);
  const history = f.installed.deviceHistory, row = await history.store.get(id);
  const openNative = () => require('../main/conversation/native-history-opening.cjs').resolve({ app: f.app, session: f.engine, history, row });
  // The original native-open entry also handles an allocated, unwritten Pi
  // file. It requests recovery using the default refresh option.
  assert.equal((await openNative()).recovery?.row.id, id);

  // The newest checkpoint covers the follow-up. Ordinary-chat authorization
  // still depends on the original logical Pi archive at its own path.
  fs.appendFileSync(file, JSON.stringify({ type: 'custom', customType: 'soduwork.task.binding',
    data: { taskId: 'private-original-task' } }) + '\n');
  const bound = fs.readFileSync(file);
  const native = await openNative();
  assert.equal(native.readOnly, true);
  assert.equal(native.recovery, undefined);
  const next = await continueChat();
  assert.equal(next.ok, false, 'A new private binding on the original must prevent ordinary continuation.');
  assert.deepEqual(f.turns, [{ adapter: 'pi', text: 'One follow-up.' }]);
  assert.deepEqual(fs.readFileSync(file), bound);
});

test('upgraded checkpoints with a healthy started Pi journal retain ordinary continuation and current ownership checks', async t => {
  for (const protectedOriginal of [false, true]) await t.test(protectedOriginal ? 'new private binding' : 'ordinary original', async t => {
    const { f, id, file, segments, continueChat, close } = await unstartedPiContinuation(t);
    const running = await continueChat();
    assert.equal(running.ok, true, running.reason);
    const sent = await f.send(f.bridge.get(running.ref), 'A completed follow-up.', f.event);
    assert.equal(sent.ok, true, sent.reason);
    await close(running.ref);
    const manifest = segments.read(f.app, id);
    assert.equal(manifest.active.started, true);
    assert.equal(fs.existsSync(manifest.active.path), true);
    const oldPart = ({ piAdmissionVersion, piRetiredUnwritten, ...part }) => part;
    await segments.save(f.app, { ...manifest, active: oldPart(manifest.active), segments: manifest.segments.map(oldPart) });
    // The previous release persisted the current native digest and complete
    // snapshot, but no per-source commitments for a frozen logical prefix.
    const store = f.installed.deviceHistory.store, row = await store.get(id);
    const { localFrozenPiSources, digest, savedAt, ...legacyBody } = await store.deviceHistory(id);
    assert.equal((await store.saveDeviceHistory(id, legacyBody, {
      expectedRevision: row.replicaRevision, expectedHistoryDigest: digest, expectedTransferId: '',
    })).ok, true);
    if (protectedOriginal) fs.appendFileSync(file, JSON.stringify({ type: 'custom',
      customType: 'soduwork.task.binding', data: { taskId: 'private-upgrade' } }) + '\n');
    const next = await continueChat();
    assert.equal(next.ok, !protectedOriginal, next.reason);
    if (next.ok) {
      assert.equal(next.sessionId, id);
      await close(next.ref);
    }
    assert.deepEqual(f.turns, [{ adapter: 'pi', text: 'A completed follow-up.' }]);
  });
});

test('later recovery refuses a restored Pi journal from an earlier unsent allocation', async t => {
  const { f, id, record, segments, continueChat, close } = await unstartedPiContinuation(t);
  for (let attempt = 0; attempt < 2; attempt++) {
    const unused = await continueChat();
    assert.equal(unused.ok, true, unused.reason);
    await close(unused.ref);
  }
  const latest = segments.read(f.app, id);
  assert.deepEqual(latest.segments.map(segment => segment.started), [false, false]);
  assert.equal(latest.segments[0].sessionId, record.active.sessionId);
  const { SessionManager } = await import('../node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.js');
  const restored = SessionManager.create(record.cwd, path.dirname(record.active.path), { id: record.active.sessionId });
  restored.appendMessage({ role: 'user', content: 'Previously unaccounted work.', timestamp: Date.now() });
  fs.renameSync(restored.getSessionFile(), record.active.path);
  const bytes = fs.readFileSync(record.active.path);
  const opened = await continueChat();
  assert.equal(opened.ok, false, 'The earlier recovered work must be verified before issuing another native segment.');
  assert.deepEqual(fs.readFileSync(record.active.path), bytes);
  assert.deepEqual(f.turns, []);
});

test('the first recovered Pi send rechecks the desktop account and workspace after the admission write', async t => {
  for (const change of ['account', 'workspace']) await t.test(change, async t => {
    const { f, record, admissions, segments, continueChat, close } = await unstartedPiContinuation(t, false);
    const resumed = await continueChat();
    assert.equal(resumed.ok, true, resumed.reason);
    const handle = f.bridge.get(resumed.ref), save = segments.save;
    let pause, release;
    const started = new Promise(resolve => { pause = resolve; });
    const wait = new Promise(resolve => { release = resolve; });
    t.mock.method(segments, 'save', async function (...args) {
      if (args[1]?.active?.sessionId === handle.nativeSessionId && args[1].active.started === true) {
        pause();
        await wait;
      }
      return save(...args);
    });
    const pending = f.send(handle, 'Do not dispatch to a changed account or workspace.', f.event);
    try {
      await Promise.race([started, pending.then(() => { throw Error('Expected a pending admission write'); })]);
      if (change === 'account') assert.equal((await f.login()).ok, true);
      else { fs.renameSync(record.cwd, record.cwd + '-original'); fs.mkdirSync(record.cwd); }
    } finally { release(); }
    const result = await pending;
    assert.equal(result.ok, false);
    assert.deepEqual(admissions, []);
    assert.deepEqual(f.turns, []);
    await close(resumed.ref);
  });
});

test('a started or damaged Pi recovery segment never grants another send based on its frozen prefix', async t => {
  for (const failure of ['started', 'damaged', 'removed-after-allocation', 'unfinished-tool', 'unconfirmed-user',
    'replaced-old-tool', 'late-private-binding']) await t.test(failure, async t => {
    const { f, id, file, archiveBytes, record, segments, openView, continueChat, close } = await unstartedPiContinuation(t);
    if (failure === 'started') await segments.save(f.app, { ...record, active: { ...record.active, started: true } });
    if (failure === 'damaged') fs.writeFileSync(record.active.path, '{"type":"session","id":' + JSON.stringify(record.active.sessionId) + '}\n{"type":');
    if (failure === 'removed-after-allocation' || failure === 'unfinished-tool') {
      const header = { type: 'session', id: record.active.sessionId, cwd: record.cwd, timestamp: new Date().toISOString() };
      const call = { type: 'message', id: 'pending', message: { role: 'assistant', stopReason: 'toolUse',
        content: [{ type: 'toolCall', name: 'write', id: 'not-settled', arguments: { path: 'untouched.txt' } }] } };
      fs.writeFileSync(record.active.path, [header, call].map(value => JSON.stringify(value)).join('\n') + '\n');
      if (failure === 'removed-after-allocation') fs.unlinkSync(record.active.path);
    }
    if (failure === 'unconfirmed-user') {
      const row = await f.installed.deviceHistory.store.get(id);
      const written = await f.installed.deviceHistory.store.saveConversationTranscript(id, [
        ...record.prefix.messages, { role: 'user', text: 'This queued turn might already be running.' },
      ], { expectedRevision: row.replicaRevision, expectedCatalogRevision: row.revision, expectedTransferId: '' });
      assert.equal(written.ok, true, JSON.stringify(written));
    }
    if (failure === 'replaced-old-tool') {
      const changed = archiveBytes.toString('utf8').replace('"id":"write-delivery"', '"id":"wrong-delivery"');
      assert.equal(Buffer.byteLength(changed), archiveBytes.length);
      assert.notEqual(changed, archiveBytes.toString('utf8'));
      fs.writeFileSync(file, changed);
    }
    if (failure === 'late-private-binding') fs.appendFileSync(file, JSON.stringify({
      type: 'custom', customType: 'soduwork.task.binding', data: { taskId: 'new-private-task' },
    }) + '\n');
    const beforeOpen = fs.readFileSync(file);
    const view = await openView();
    if (view.ok) {
      assert.equal(view.snapshot.execution.canContinueOnDevice, false);
      await close(view.ref);
    }
    const resumed = await continueChat();
    assert.equal(resumed.ok, false, 'Uncertain work cannot be silently skipped.');
    assert.deepEqual(f.turns, []);
    assert.deepEqual(fs.readFileSync(file), beforeOpen);
  });
});

require('./fixture/runner-upgrade-history.cjs').register(fixture);
