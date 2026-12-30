'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { randomUUID, createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const adapters = require('../main/connector-platform/builtins/registry.cjs');
const personal = require('../main/personal-connectors/index.cjs');
const { provider } = require('../main/conversation/connector-provider.cjs');
const { identity, backendAvailable } = require('./helpers/platform-session-fixture.cjs');
const { connectionScope } = require('../main/platform-connections/runtime.cjs');
const { enable, desktop } = require('./fixtures/connector-binding-host.cjs');
const flag = 'SODUWORK_CONNECTOR_BUILTIN_READS';

function fixture(t) {
  enable(t);
  const prior = process.env[flag];
  process.env[flag] = '1';
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'builtin-')));
  const state = { app: { getPath: () => root }, identity: identity(), login: new AbortController() };
  t.after(() => {
    if (prior === undefined) delete process.env[flag]; else process.env[flag] = prior;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const shell = desktop(t, state);
  const open = text => shell.service().open({ owner: connectionScope(state.identity), caller: 'chat',
    text, sessionId: 'test', turnId: randomUUID(), signal: state.login.signal, current: () => true });
  return { state, shell, open, invoke: shell.invoke };
}

test('only reviewed, read-only definitions bridge a bundled contract', () => {
  const all = adapters.entries();
  assert.deepEqual(all.map(x => x.provider).sort(), ['gmail', 'google-drive', 'hubspot', 'jira', 'mongodb', 'mysql']);
  assert.equal(adapters.byProvider('../gmail'), undefined);
  for (const adapter of all) {
    assert.match(adapter.disclosure, /本机.*Agent/);
    const doc = provider(adapter.provider);
    const pin = createHash('sha256').update(JSON.stringify(doc)).digest('hex');
    assert.equal(adapters.matches(doc, pin, adapter), true);
    assert.equal(adapters.matches({ ...doc, baseUrl: 'https://fixture.invalid' }, pin, adapter), false);
    const copy = structuredClone(adapter.declaration);
    copy.version = '9.8.7';
    assert.equal(adapters.find(copy), undefined);
    copy.tools[0].name = doc.tools.find(t => !t.readOnly).name;
    assert.equal(adapters.matches(doc, pin, { ...adapter, declaration: copy }), false);
    assert.equal(adapters.find(adapter.declaration), adapter);
    assert.deepEqual(require('../core/connector-tags').safe([adapter.slot]), []);
  }
});

test('an invalid bundled module disables only the affected reader at startup', () => {
  const registry = require.resolve('../main/connector-platform/builtins/registry.cjs');
  const jira = require.resolve('../main/connector-platform/builtins/jira.cjs');
  const previousRegistry = require.cache[registry], previousJira = require.cache[jira];
  try {
    delete require.cache[registry];
    require.cache[jira] = { loaded: true, get exports() { throw Error('fixture module unavailable'); } };
    const isolated = require(registry);
    assert.equal(isolated.byProvider('jira'), undefined);
    assert.deepEqual(isolated.entries().map(x => x.provider).sort(), ['gmail', 'google-drive', 'hubspot', 'mongodb', 'mysql']);
  } finally {
    require.cache[registry] = previousRegistry;
    if (previousJira) require.cache[jira] = previousJira;
    else delete require.cache[jira];
  }
});

test('builtin review ignores unapproved sources and rechecks the pilot switch before saving', async t => {
  const { invoke } = fixture(t);
  for (const name of ['SODUWORK_CONNECTOR_BINDINGS', 'SODUWORK_CHAT_CONNECTOR_READS', 'SODUWORK_CONNECTOR_READS']) {
    process.env[name] = '0';
    assert.equal((await invoke('builtinReview', { provider: 'jira' })).ok, false);
    process.env[name] = '1';
  }
  for (const input of [{ provider: 'slack' }, { provider: 'jira', spec: {} }, { provider: '../gmail' }])
    assert.equal((await invoke('builtinReview', input)).ok, false);
  const result = await invoke('builtinReview', { provider: 'jira' });
  assert.ok(result.ok);
  process.env[flag] = '0';
  assert.equal((await invoke('install', { ticket: result.ticket })).ok, false);
  assert.equal((await invoke('builtinReview', { provider: 'jira' })).ok, false);
  assert.deepEqual((await invoke('list')).items, []);
});

test('only a verified bundled install can report this desktop build as its version source', async t => {
  const { state, invoke, shell } = fixture(t);
  const review = await invoke('builtinReview', { provider: 'jira' });
  const saved = await invoke('install', { ticket: review.ticket });
  assert.equal(saved.ok, true);
  assert.deepEqual((await invoke('list')).items, [{ ...saved.summary, bundledDefinition: review.summary.definition }]);
  const policy = require('../main/conversation/connector-provider.cjs');
  const disabled = t.mock.method(policy, 'directoryFlags', () => ({ listed: false, disabled: true }));
  assert.deepEqual((await invoke('list')).items, [saved.summary]);
  disabled.mock.restore();
  assert.ok((await invoke('remove', { installationId: saved.summary.installationId })).ok);
  state.file = path.resolve(__dirname, '../main/connector-platform/builtins/jira.connector.json');
  const imported = await shell.install();
  assert.equal(imported.definition, review.summary.definition);
  assert.deepEqual((await invoke('list')).items, [imported]);
});

test('catalog visibility only narrows discovery and disabled templates cannot start new OAuth', async t => {
  const { state, invoke } = fixture(t);
  const policy = require('../main/conversation/connector-provider.cjs');
  assert.deepEqual(policy.directoryFlags('kling'), { listed: false, disabled: false });
  assert.deepEqual(policy.directoryFlags('jira'), { listed: true, disabled: false });
  t.mock.method(policy, 'directoryFlags', () => ({ listed: false, disabled: true }));
  const start = t.mock.fn();
  const service = require('../main/personal-connectors/directory.cjs').create({
    app: state.app, identityOf: () => state.identity, oauth: { start },
    safeStorage: { isEncryptionAvailable: () => true },
  });
  await assert.rejects(service.manage(state.identity, 'start', { provider: 'gmail', id: randomUUID() }), /停用/);
  assert.equal(start.mock.calls.length, 0);
  assert.equal((await invoke('builtinReview', { provider: 'gmail' })).ok, false);
});

const services = {
  jira: { env: { TENANT: 'fixture', JIRA_EMAIL: 'test@example.invalid', JIRA_API_TOKEN: 'synthetic-test' },
    data: { issues: [{ key: 'DEMO-103', fields: { summary: 'private-row', status: { statusCategory: { key: 'done' } } } }], isLast: true } },
  hubspot: { env: { HUBSPOT_TOKEN: 'synthetic-test' },
    data: { results: [{ id: '10001', archived: false, properties: { email: 'private-row', lifecyclestage: 'lead' } }] } },
  mysql: { env: { MYSQL_HOST: 'db.invalid', MYSQL_DATABASE: 'sample', MYSQL_USER: 'sample', MYSQL_PASSWORD: 'synthetic-test' },
    data: { columns: ['table_name'], rows: [['private-row']], limit: 21, offset: 0,
      notice: '有界读取，非快照；分页需使用唯一排序字段，数据变动仍可能影响分页。' } },
  mongodb: { env: { MONGO_HOST: 'db.invalid', MONGO_DATABASE: 'sample' },
    data: { collections: ['private-row'], limit: 20, has_more: false,
      notice: '有界目录，不提供跨调用游标；可使用 name_prefix 缩小范围。' } },
};

for (const [id, sample] of Object.entries(services)) {
  test(id + ' existing local connection, separate install and native grant, projection and revocation',
    { skip: !backendAvailable() }, async t => {
    const { state, invoke, open } = fixture(t);
    const adapter = adapters.byProvider(id);
    const tool = adapter.rootTool || adapter.pagedTool;
    const slot = adapter.slot;
    const runtime = require('../main/runner-runtime');
    if (process.env.SODUWORK_TEST_PYTHON) {
      const original = runtime.connectorRuntime;
      t.mock.method(runtime, 'connectorRuntime', app => ({ ...original(app), bin: process.env.SODUWORK_TEST_PYTHON }));
    }
    let dispatches = 0;
    const service = require('../main/personal-connectors/directory.cjs').create({
      app: state.app, identityOf: () => state.identity, oauth: {},
      safeStorage: { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s).map(n => n ^ 125),
        decryptString: b => b.map(n => n ^ 125).toString() },
      async run(app, command, signal) {
        if (command.action === 'prepare') return require('../main/personal-connectors/runner.cjs').run(app, command, signal);
        assert.equal(command.action, 'call');
        assert.equal(command.writeTool, '');
        assert.equal(command.tool, tool);
        dispatches++;
        return { server: command.spec.name, tool, result: sample.data };
      },
    });
    t.mock.method(personal, 'current', () => service);
    const templateKey = 'connector-' + id;
    const server = { id: randomUUID(), name: 'Local example', type: 'stdio', approved: true, enabled: true,
      templateKey, approvedTarget: templateKey, enabledTools: adapter.declaration.tools.map(item => item.name), env: sample.env };
    await service.manage(state.identity, 'save', { server });
    const rows = service.list(state.identity, true);
    const eligible = () => require('../main/connector-platform/local-account.cjs').suggestions(state.identity, []);
    const suggestions = await invoke('list');
    assert.deepEqual(suggestions.builtins, [{ provider: id, name: adapter.name, id: adapter.declaration.id, definition: adapter.definition }]);
    assert.doesNotMatch(JSON.stringify(suggestions), /synthetic-test|Local example|db.invalid/);
    const review = await invoke('builtinReview', { provider: id });
    assert.equal(review.summary.enabled, false);
    const installation = await invoke('install', { ticket: review.ticket });
    const installationId = installation.summary.installationId;
    assert.equal((await invoke('list')).builtins, undefined);
    const grant = await invoke('bindingReview', { installationId });
    assert.equal(grant.mode, 'account', grant.code);
    assert.equal(grant.choices[0].tool, tool);
    assert.equal(dispatches, 0);
    let detail;
    state.confirm = options => { detail = options.detail; return 1; };
    const receipt = await invoke('bindingConfirm', { ticket: grant.ticket, id: grant.choices[0].id });
    assert.equal(receipt.ok, true, receipt.code);
    assert.ok(detail.includes(adapter.disclosure));
    assert.doesNotMatch(detail, /synthetic-test|db.invalid/);
    assert.ok(!open('查询 #' + slot + ' 收件箱邮件')?.reader);
    assert.ok(!open('查询 #' + slot + ' 然后更新第一项的更新日期')?.reader);
    assert.ok(!open('查询 #' + slot + ' 第一项的更新日期改为今天')?.reader);
    if (!adapter.database) assert.ok(open('查询 #' + slot + ' 第一项的更新日期')?.reader);
    const question = '查询 #' + slot + ' 统计';
    const turn = open(question);
    assert.ok(turn?.reader, turn?.code);
    assert.equal((await turn.reader.call({ slot, tool, args: { limit: 999 } })).ok, false);
    assert.equal((await turn.reader.call({ slot, tool: 'database_change', args: {} })).ok, false);
    assert.equal(dispatches, 0);
    const result = await turn.reader.call({ slot, tool, args: {} });
    assert.ok(result.ok, result.code);
    assert.equal(result.value.rows.length, 1);
    assert.doesNotMatch(JSON.stringify(result), /private-row|10001|DEMO-103|synthetic-test|db.invalid/);
    if (adapter.database) assert.equal(result.value.rows[0].data.observedCount, 1);
    assert.equal(dispatches, 1);
    const flags = t.mock.method(require('../main/conversation/connector-provider.cjs'), 'directoryFlags',
      () => ({ listed: false, disabled: true }));
    assert.deepEqual(eligible(), []);
    assert.equal((await invoke('bindingReview', { installationId })).code, 'DISABLED');
    assert.equal((await turn.reader.result(result.value.resultRef)).ok, true);
    assert.ok((await invoke('bindingRevoke', { installationId })).ok);
    assert.equal((await turn.reader.result(result.value.resultRef)).ok, false);
    flags.mock.restore();
    assert.equal(dispatches, 1);
    assert.deepEqual(service.list(state.identity, true), rows);
    const original = service.list.bind(service);
    for (const patch of [{ storage: 'hub' }, { env: { ALLOW_WRITES: 'true' } }, { disabledTools: [tool] },
      { oauth: { provider: id } }, ...(adapter.database ? [{ enabledTools: [] }] : [])]) {
      service.list = () => [{ ...rows[0], ...patch }];
      assert.deepEqual(eligible(), []);
      assert.equal((await invoke('bindingReview', { installationId })).code, 'LOCAL_READ_REQUIRED');
    }
    service.list = original;
  });
}
