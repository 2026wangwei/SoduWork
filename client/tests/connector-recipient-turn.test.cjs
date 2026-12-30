'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { identity } = require('./helpers/platform-session-fixture.cjs');
const { installPlugin, installSkill } = require('./fixtures/connector-recipient.cjs');
const grants = require('../main/pi-session/plugin-grant');
const skills = require('../main/pi-session/skill-turn');
const plugins = require('../main/pi-session/plugin-turn');
const recipients = require('../main/pi-session/connector-recipient.cjs');
const reader = require('../main/pi-session/connector-reader.cjs');
const transport = require('../main/agent-runtime/process-reader.cjs');

const dependency = { version: 1, slot: 'ppm', definition: 'a'.repeat(64), tool: 'product_list' };
const text = '查询最近的邮件';

function fixture(t, dependencyValue = dependency) {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'recipient-turn-')));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const app = { getPath: () => cwd }, owner = identity();
  const plugin = installPlugin(app, dependencyValue), skill = installSkill(app, owner, dependencyValue);
  const calls = [], legacy = [], released = [];
  const opts = {
    app, cwd, identity: owner,
    resolvePlugins: pluginIds => grants.resolve({ app, cwd, pluginIds }),
    resolveSkills: skills.resolver({ app, identity: owner, identityOf: () => owner,
      fetchPolicy: async () => ({ ok: true, skills: [], enabled: [] }) }),
    resolveAgentReader(request) {
      calls.push(request);
      return { reader: {}, cleanup() { released.push(request); } };
    },
    resolveConnectors(query) { legacy.push(query); return { servers: [] }; },
  };
  const pluginTurn = { pluginIds: [plugin.id], interactiveRecipient: true, submissionId: 'selected-plugin' };
  const skillTurn = { skills: [skill.id], interactiveConnectors: true, submissionId: 'selected-skill' };
  return { opts, app, plugin, skill, pluginTurn, skillTurn, calls, legacy, released };
}

test('dequeued plugin and skill use their own verified dependency and an idempotent lease', async t => {
  const f = fixture(t);
  for (const [turn, installed] of [[f.pluginTurn, f.plugin], [f.skillTurn, f.skill]]) {
    const input = { ...turn, inputPreparation: { userText: text }, recipient: { id: 'spoof' } };
    const selected = await skills.prepare(f.opts, input, {});
    assert.equal(selected.ok, true, selected.reason);
    const selection = await plugins.authorize(f.opts, input, turn.pluginIds || [], {}, selected.recipient);
    assert.equal(selection.ok, true, selection.reason);
    const { digest, ...pin } = selection.recipient;
    assert.match(digest, /^[a-f0-9]{64}$/);
    assert.deepEqual(pin, installed);
    assert.equal(f.calls.length, f.released.length);
    const prepared = await selection.activate(() => false, 'Expanded prompt');
    assert.equal(prepared.ok, true, prepared.reason);
    assert.deepEqual(f.calls.at(-1), { text, submissionId: input.submissionId, recipient: selection.recipient });
    assert.deepEqual(prepared.readRoots, []);
    assert.deepEqual(prepared.resourceBundles, []);
    assert.deepEqual(selected.skills, []);
    const prompt = prepared.augment(text) + selected.prompt;
    assert.match(prompt, /Use the declared read-only connector/);
    assert.doesNotMatch(prompt, /soduwork-connector\.json|plugin-resource-cache|SKILL\.md|approved-items.*\/|product_list|spoof/);
    prepared.cleanup(); selection.cleanup();
    assert.deepEqual(f.calls, f.released);
  }
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.legacy, []);
});

test('a lease arriving after cancellation is cleaned once and never retried as a chat lookup', async t => {
  const f = fixture(t);
  let cancelled = false, finish;
  const selection = await plugins.authorize({ ...f.opts,
    resolveAgentReader: request => new Promise(resolve => { finish = () => resolve(f.opts.resolveAgentReader(request)); }),
  }, f.pluginTurn, [f.plugin.id]);
  const pending = selection.activate(() => cancelled, text);
  cancelled = true;
  selection.cleanup();
  finish();
  assert.equal((await pending).cancelled, true);
  selection.cleanup();
  assert.equal(f.released.length, 1);
  assert.deepEqual(f.legacy, []);
});

test('mixed, inherited and non-interactive turns cannot request the new or legacy grant', async t => {
  const f = fixture(t);
  const run = async (turn, opts = {}) => {
    const result = await plugins.prepare({ ...f.opts, ...opts }, { ...f.pluginTurn, ...turn }, undefined, {}, text);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'SCOPE_DENIED');
    assert.equal(result.notSent, true);
  };
  for (const field of ['internal', 'controlled', 'taskId', 'taskExecution', 'goalMode', 'workflow', 'inheritedPluginSelection'])
    await run({ [field]: true });
  for (const turn of [{ skills: ['other'] }, { interactiveRecipient: false }, { source: 'automation' },
    { pluginIds: [f.plugin.id, 'enterprise'] }]) await run(turn);
  for (const options of [{ readOnly: true }, { accessPolicy: { mode: 'readonly' } }, { appContext: {} },
    { taskRef: 'task' }, { resolveAgentReader: undefined }, { resolveAgentReader: () => null },
    { resolveAgentReader: () => { throw Error('private-diagnostic'); } }]) await run({}, options);
  const selected = await skills.prepare(f.opts, f.skillTurn, {});
  const mixed = await plugins.authorize(f.opts, f.skillTurn, [f.plugin.id], {}, selected.recipient);
  assert.equal(mixed.code, 'SCOPE_DENIED');
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.legacy, []);
});

test('invalid installations cannot downgrade to ordinary grants, and plain packages ignore forged claims', async t => {
  const bad = fixture(t, { ...dependency, endpoint: 'private-diagnostic' });
  const rejected = await plugins.prepare(bad.opts, bad.pluginTurn, undefined, {}, text);
  const invalid = await skills.prepare(bad.opts, bad.skillTurn, {});
  for (const result of [rejected, invalid]) {
    assert.equal(result.code, 'SCOPE_DENIED');
    assert.equal(result.notSent, true);
    assert.doesNotMatch(JSON.stringify(result), /private-diagnostic/);
  }
  assert.deepEqual([bad.calls, bad.legacy], [[], []]);
  const f = fixture(t, null);
  const input = { ...f.pluginTurn, recipient: { ...bad.plugin, digest: 'b'.repeat(64) }, activeRecipient: bad.plugin };
  const prepared = await plugins.prepare(f.opts, input, undefined, {}, 'hello');
  assert.equal(prepared.ok, true, prepared.reason);
  assert.equal(prepared.reader, undefined);
  prepared.cleanup();
  assert.equal((await f.opts.resolveSkills(f.skillTurn.skills)).recipient, undefined);
  assert.deepEqual(f.calls, []);
});

test('a remote skill named like a personal skill cannot assert local package ownership', async t => {
  const f = fixture(t), remote = { name: 'remote', downloadable: true, scope: 'company', sourceKey: 'device-personal' };
  const resolve = skills.resolver({ app: f.app, identity: f.opts.identity, identityOf: () => f.opts.identity,
    fetchPolicy: async () => ({ ok: true, skills: [remote], enabled: [] }),
    ensure: async () => ({ ok: true, contracts: [{ ...remote, checksum: f.skill.checksum,
      path: f.opts.cwd, installed: true, recipient: f.skill }] }) });
  const resolved = await resolve([remote.name]);
  assert.equal(resolved.recipient, undefined);
});

test('Runner never forwards a declared recipient to job.dispatch or job.comment', async t => {
  const f = fixture(t), calls = [];
  const adapter = require('../main/agent-runtime/runner-adapter').createRunnerRuntimeAdapter({
    app: f.app, runtimeSpec: require('../main/agent-runtime/runtime-catalog').runtime('dsh'),
    modelConfig: { fetchModel: async () => ({ ok: true, model: { id: 'fixture', key: 'fixture' } }) },
    runnerRuntime: { async rpc(method, payload) {
      if (method === 'runtime.detect') return require('./fixture/runner-access.cjs').runnerDetected(payload.key);
      calls.push(method);
      throw Error('Unexpected job');
    } },
  });
  const session = await adapter.createSession({ native: { runner: { openOptions: { ...f.opts, ref: 'recipient' } } } });
  t.after(() => session.dispose());
  for (const options of [f.pluginTurn, f.skillTurn]) {
    const result = await session.send({ text, options }).completion;
    assert.equal(result.code, 'UNSUPPORTED', result.reason);
    assert.equal(result.notSent, true);
  }
  assert.deepEqual([calls, f.calls, f.legacy], [[], [], []]);
});

test('worker queue evidence cannot be inherited or replayed after stop, and other tool families remain hidden', () => {
  const recipient = { kind: 'plugin', id: 'test', checksum: 'a'.repeat(64), digest: 'b'.repeat(64) };
  const active = { options: { recipient, interactiveRecipient: true, pluginIds: [recipient.id] } };
  assert.equal(recipients.selected(active), undefined);
  const clear = recipients.bind(active, recipient);
  assert.equal(recipients.selected({ ...active }), undefined);
  const stale = { options: { ...active.options } };
  recipients.bind(stale, recipient);
  stale.options.pluginIds = ['other'];
  assert.equal(recipients.selected(stale), undefined);
  stale.options.pluginIds = [recipient.id];
  assert.equal(recipients.selected(stale), undefined);
  const ctx = { opts: { resolveAgentReader() {} }, accessPolicy: { mode: 'standard', revision: 1 },
    inFlight: true, handle: {}, activePluginIds: [], turnQueue: { active: () => active },
    liveAccess: { changing: () => false }, accessChanges: { pending: () => false },
    resources: { resourceLoader: { getExtensions: () => ({ extensions: [] }), getSkills: () => ({ skills: [] }) } } };
  const ordinary = { name: 'bash' };
  const definitions = [ordinary, ...reader.definitions(ctx, ctx.accessPolicy, ctx.resources)];
  const session = ctx.piSession = {
    agent: { state: { tools: [ordinary] } },
    getActiveToolNames() { return this.agent.state.tools.map(tool => tool.name); },
    getToolDefinition: name => definitions.find(tool => tool.name === name),
    setActiveToolsByName(names) { this.agent.state.tools = definitions.filter(tool => names.includes(tool.name)); },
  };
  const end = reader.prepare(ctx, {}, true, () => false, recipient);
  assert.equal(session.getActiveToolNames().length, 4);
  assert.ok(session.getActiveToolNames().every(name => name.startsWith('soduwork_connector_')));
  assert.equal(reader.admit(session, { toolCall: { name: 'bash' } }), false);
  active.stopRequested = true;
  assert.equal(recipients.selected(active), undefined);
  const args = { query: 'ppm' };
  const context = { args, toolCall: { id: 'search', name: definitions[1].name, arguments: args }, context: session.agent.state };
  assert.equal(reader.admit(session, context), false);
  ctx.accessPolicy = { mode: 'full', revision: 2 };
  end(); clear();
  assert.deepEqual(session.getActiveToolNames(), ['bash']);
});

test('RPC refuses a mismatched grant and suppresses late output after a recipient changes', async () => {
  const recipient = { kind: 'plugin', id: 'test', checksum: 'a'.repeat(64), digest: 'b'.repeat(64) };
  const queue = { activeQueueId: 'first', activeRecipient: recipient };
  const state = { execution: { turnQueue: queue }, accessPolicy: { mode: 'standard', revision: 1 }, activePlugins: ['test'] };
  const session = { state: { data: { state } }, handle: { inFlight: () => true } };
  const wire = transport.channel(new Map([['ref', session]]), () => true);
  let finish, count = 0;
  const read = () => new Promise(resolve => { finish = resolve; });
  const issue = owner => wire.encode(transport.attachReader({
    reader: { search: read, call: read, describe: read, result: read }, cleanup() { count++; },
  }, 'ref', owner)).data;
  assert.equal(issue(undefined), null);
  assert.equal(issue({ ...recipient, kind: 'skill' }), null);
  state.activePlugins = ['other'];
  assert.equal(issue(recipient), null);
  state.activePlugins = [];
  const id = issue(recipient);
  assert.ok(id);
  const reply = wire.invoke(id, 'call', {}, new AbortController().signal);
  queue.activeRecipient = { ...recipient, digest: 'c'.repeat(64) };
  finish({ ok: true, value: 'late output' });
  assert.equal((await reply).code, 'SCOPE_DENIED');
  assert.equal(wire.size, 0);
  assert.equal(count, 4);
});
