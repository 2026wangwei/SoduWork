'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const products = require('../../skills/mcp-studio/references/connectors.json');

function fixture() {
  const probes = [], saves = [], displayed = [], disposers = [];
  const catalog = products.map(row => ({
    key: 'connector-' + row.id, name: row.name, configurable: true, setup: row.setup,
    connectionFields: row.fields, tools: row.tools,
    template: { type: 'stdio', command: 'soduwork-connector', args: [row.id] },
  }));
  const api = {
    taskStorageKey: () => 'setup-fixture', hubBase: () => 'https://hub.invalid',
    capabilityCatalog: async () => ({ mcpTemplates: catalog }),
    myMcpServers: async () => ({ personal: [], company: [], enabledCompany: [] }),
    connectorOAuthProviders: async () => ({ providers: [] }),
    preflightMyMcpServer: async spec => ({ ok: true, target: spec.approvedTarget }),
    probeMyMcpServer: async spec => {
      probes.push(spec);
      return { ok: true, connectionState: 'verified', authenticationTested: true, target: spec.approvedTarget,
        connectivityTested: true, verificationScope: spec.env?.VERIFY_TABLE ? 'table_read' : 'database' };
    },
    saveMyMcpServer: async spec => {
      saves.push(spec);
      return { ok: true, personal: [{ id: spec.id, name: spec.name, enabled: spec.enabled }] };
    },
  };
  const window = { crypto: webcrypto, SoduWorkAPI: api, soduWorkAPI: {}, setTimeout, clearTimeout };
  const sandbox = { window, URL, URLSearchParams, TextEncoder, setTimeout, clearTimeout };
  for (const name of ['../../core/creation-credentials', '../../core/connector-brand', '../../core/connector-tags',
    '../../core/connector-database-input', '../../core/connector-setup', '../../core/connector-setup-language',
    'connector-config', 'plugin-mcp-gate', 'connector-chat-service', 'connector-setup-dialogue',
    'connector-database-conversation', 'connector-chat-guide'])
    vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../components/panels', name + '.js'), 'utf8'), sandbox);
  let handler, live = true;
  const close = () => { live = false; handler = undefined; for (const dispose of disposers.splice(0)) dispose(); };
  const flow = {
    current: () => live, onDispose(fn) { disposers.push(fn); },
    prompt(text, reply) { displayed.push(text); handler = reply; },
    finish(title, detail) { displayed.push([title, detail].join(' ')); close(); },
    skip() { assert.fail('Unexpected fallthrough to generation'); },
    ask() { assert.fail('Unexpected option card'); }, form() { assert.fail('Unexpected form'); },
    questions() { assert.fail('Unexpected question dialog'); },
  };
  return { window, probes, saves, displayed, flow, api, last: () => displayed.at(-1), close,
    start(text, options) {
      const input = window.SoduWorkConnectorSetupLanguage.parse(text);
      assert.ok(input?.provider, input?.invalid || 'setup intent missing');
      return window.SoduWorkConnectorChat.start(flow, { name: input.provider, input, ...options });
    },
    reply(text) {
      const consume = handler;
      handler = null;
      assert.equal(typeof consume, 'function', displayed.join('\n'));
      return consume(text);
    } };
}

const details = '主机=db.invalid 账号=demo 库名=orders 密码=fixture-only';
const full = '连接 MySQL，' + details;

test('known service inline credentials are bound to the exact template and test-only remains local', async () => {
  for (const testing of [true, false]) {
    const f = fixture();
    const api = f.window.SoduWorkConnectorSetupConversation;
    const request = api.serviceRequest((testing ? '只测试' : '连接') + ' Gmail，只读，令牌=fixture-only');
    assert.equal(request.exactTemplate, 'connector-gmail');
    assert.doesNotMatch(JSON.stringify(request), /fixture-only/);
    await f.window.SoduWorkConnectorChat.start(f.flow, request);
    assert.equal(f.probes.length, 1, f.displayed.join('\n'));
    assert.equal(f.probes[0].env.GOOGLE_ACCESS_TOKEN, 'fixture-only');
    assert.equal(f.saves.length, testing ? 0 : 1, f.displayed.join('\n'));
    assert.doesNotMatch(f.displayed.join('\n'), /fixture-only|请补充/);
    assert.equal(api.serviceRequest('连接 Gmail，只读，令牌=fixture-only', { templateKey: 'connector-jira' }), undefined);
    assert.equal(api.serviceRequest('连接 Demo，只读，令牌=fixture-only'), undefined);
  }
});

test('service credentials use the same spacing and delimiters on initial and follow-up turns', async () => {
  for (const token of ['令牌= fixture-only', '访问令牌 是 fixture-only', 'TOKEN = fixture-only', '令牌 ： fixture-only']) {
    for (const inline of [true, false]) {
      const f = fixture();
      const api = f.window.SoduWorkConnectorSetupConversation;
      const command = '只测试 Gmail 只读' + (inline ? '，' + token : '');
      const request = api.serviceRequest(command);
      assert.equal(request?.exactTemplate, 'connector-gmail');
      assert.doesNotMatch(f.window.CreationCredentials.publicText(inline ? command : token), /fixture-only/);
      assert.doesNotMatch(JSON.stringify(request), /fixture-only/);
      await f.window.SoduWorkConnectorChat.start(f.flow, request);
      if (!inline) await f.reply(token);
      assert.equal(f.probes.length, 1, f.displayed.join('\n'));
      assert.equal(f.probes[0].env.GOOGLE_ACCESS_TOKEN, 'fixture-only');
      assert.equal(f.saves.length, 0);
      assert.doesNotMatch(f.displayed.join('\n'), /fixture-only/);
      assert.equal(api.serviceRequest('连接 Gmail ' + token, { templateKey: 'connector-jira' }), undefined);
    }
  }
});

test('a lost save receipt for a verified service is terminal and cannot repeat', async () => {
  const f = fixture();
  let attempts = 0;
  f.api.saveMyMcpServer = async () => { attempts++; throw Error('lost response fixture-only'); };
  const request = f.window.SoduWorkConnectorSetupConversation.serviceRequest('连接 Gmail 只读 TOKEN=fixture-only');
  await f.window.SoduWorkConnectorChat.start(f.flow, request);
  assert.equal(attempts, 1, f.displayed.join('\n'));
  assert.equal(f.flow.current(), false);
  assert.match(f.last(), /核对|检查/);
  assert.doesNotMatch(f.displayed.join('\n'), /fixture-only|lost response/);
});

test('complete setup probes once and saves without intermediate questions', async () => {
  const f = fixture();
  await f.start(full + ' 只读 开启TLS 保存');
  assert.equal(f.saves.length, 1, f.displayed.join('\n'));
  assert.equal(f.probes.length, 1);
  assert.equal(f.saves[0].env.MYSQL_PASSWORD, 'fixture-only');
  assert.equal(f.saves[0].env.MYSQL_PORT, '3306');
  assert.equal(f.saves[0].env.ALLOW_WRITES, 'false');
  assert.equal(f.saves[0].env.DISABLE_TLS, 'false');
  assert.doesNotMatch(f.displayed.join('\n'), /fixture-only|db\.invalid|demo|orders|请补充|还是/);
  assert.match(f.last(), /已保存/);
});

test('test only never requests a permanent grant or saves, including on a later answer', async () => {
  for (const initial of [true, false]) {
    const f = fixture();
    if (initial) await f.start('只测试 MySQL ' + details);
    else {
      await f.start('连接 MySQL，主机=db.invalid 账号=demo');
      assert.match(f.last(), /数据库名/);
      assert.doesNotMatch(f.last(), /数据库主机|数据库用户|端口|TLS/);
      await f.reply('库名=orders 密码=fixture-only 只测试，不保存');
    }
    assert.equal(f.probes.length, 1, f.displayed.join('\n'));
    assert.equal(f.saves.length, 0);
    assert.match(f.last(), /未保存/);
  }
});

test('testing a writable database needs no write scope and issues no write grant', async () => {
  for (const mode of ['读写 只测试', '自定义权限 新增范围=orders 仅验证，不需要保存']) {
    const f = fixture();
    await f.start(full + ' 测试表=orders ' + mode);
    assert.equal(f.probes.length, 1, f.displayed.join('\n'));
    assert.equal(f.probes[0].env.VERIFY_TABLE, 'orders');
    assert.notEqual(f.probes[0].env.ALLOW_WRITES, 'true');
    assert.ok(!f.probes[0].env.DATA_INSERT_SCOPE);
    assert.equal(f.saves.length, 0);
  }
  const f = fixture();
  await f.start(full + ' 读写');
  await f.reply('只测试，不保存');
  assert.equal(f.probes.length, 1, f.displayed.join('\n'));
  assert.equal(f.saves.length, 0);
});

function authChallenge(f, attempts = 1) {
  const probe = f.api.probeMyMcpServer;
  f.api.probeMyMcpServer = async spec => {
    if (attempts-- <= 0) return probe(spec);
    f.probes.push(spec);
    return { ok: false, connectionState: 'needs_auth', message: 'upstream fixture-only' };
  };
}

test('a rejected anonymous Redis probe requests only a password for the same default user', async () => {
  const f = fixture();
  authChallenge(f);
  await f.start('只测试 Redis 主机=cache.invalid 端口=6380');
  assert.match(f.last(), /请补充密码/);
  assert.doesNotMatch(f.last(), /请补充.*(?:端口|用户|主机)/);
  await f.reply('  fixture-only  ');
  assert.equal(f.probes.length, 2, f.displayed.join('\n'));
  assert.equal(f.probes[1].env.REDIS_PASSWORD, '  fixture-only  ');
  assert.equal(f.probes[1].env.REDIS_HOST, 'cache.invalid');
  assert.equal(f.probes[1].env.REDIS_PORT, '6380');
  assert.equal(f.saves.length, 0);
  assert.match(f.last(), /仅测试/);
  assert.doesNotMatch(f.displayed.join('\n'), /fixture-only/);
});

test('Elasticsearch accepts either API key or Basic credentials after an anonymous probe', async () => {
  for (const replies of [['fixture-only'], ['API Key = fixture-only'], ['账号=viewer 密码=fixture-only'], ['账号=viewer', 'fixture-only']]) {
    const f = fixture();
    authChallenge(f);
    await f.start('只测试 Elasticsearch 地址=https://search.invalid');
    assert.match(f.last(), /API Key/);
    assert.match(f.last(), /账号.*密码/);
    for (const reply of replies) await f.reply(reply);
    const basic = replies[0].startsWith('账号');
    assert.equal(f.probes.length, 2, f.displayed.join('\n'));
    const env = f.probes[1].env;
    assert.equal(env.ES_URL, 'https://search.invalid');
    assert.equal(env[basic ? 'ES_PASSWORD' : 'ES_API_KEY'], 'fixture-only');
    assert.equal(!!env.ES_USERNAME, basic);
    assert.ok(!env[basic ? 'ES_API_KEY' : 'ES_PASSWORD']);
    assert.equal(f.saves.length, 0);
    assert.doesNotMatch(f.displayed.join('\n'), /fixture-only/);
  }
});

test('Elasticsearch binds a labeled password only after asking for the missing account', async () => {
  for (const [password, user] of [
    ['密码=fixture-only，只测试', 'viewer'],
    ['密码=fixture-only', '账号=viewer，不保存'],
    ['密码=fixture-only', 'viewer，只测试'],
  ]) {
    const f = fixture();
    authChallenge(f);
    await f.start('连接 Elasticsearch 只读 地址=https://search.invalid');
    await f.reply(password);
    assert.equal(f.probes.length, 1);
    assert.match(f.last(), /请补充用户名/);
    assert.doesNotMatch(f.last(), /API Key|密码|地址/);
    await f.reply(user);
    assert.equal(f.probes.length, 2, f.displayed.join('\n'));
    const env = f.probes[1].env;
    assert.equal(env.ES_USERNAME, 'viewer');
    assert.equal(env.ES_PASSWORD, 'fixture-only');
    assert.ok(!env.ES_API_KEY);
    assert.equal(f.saves.length, 0);
    assert.doesNotMatch(f.displayed.join('\n'), /fixture-only/);
  }
});

test('changing the Elasticsearch destination before supplying the account drops the pending password', async () => {
  const f = fixture();
  authChallenge(f);
  await f.start('只测试 Elasticsearch 地址=https://search.invalid');
  await f.reply('ES_PASSWORD = fixture-only');
  assert.equal(f.probes.length, 1);
  assert.match(f.last(), /请补充用户名/);
  await f.reply('地址改成 https://other.invalid 账号=viewer');
  assert.equal(f.probes[1]?.env.ES_URL, 'https://other.invalid');
  assert.doesNotMatch(JSON.stringify(f.probes), /fixture-only/);
  assert.doesNotMatch(f.displayed.join('\n'), /fixture-only/);
  assert.equal(f.saves.length, 0);
});

test('only the latest explicit credential is used while awaiting the Elasticsearch account', async () => {
  for (const key of [true, false]) {
    const f = fixture();
    authChallenge(f);
    await f.start('只测试 Elasticsearch 地址=https://search.invalid');
    await f.reply('密码=old-fixture');
    await f.reply(key ? 'API Key=new-fixture' : '密码=new-fixture');
    if (!key) await f.reply('viewer');
    assert.equal(f.probes.length, 2);
    const env = f.probes[1].env;
    assert.equal(env[key ? 'ES_API_KEY' : 'ES_PASSWORD'], 'new-fixture');
    assert.ok(!env[key ? 'ES_PASSWORD' : 'ES_API_KEY']);
    assert.doesNotMatch(JSON.stringify(f.probes), /old-fixture/);
    assert.doesNotMatch(f.displayed.join('\n'), /fixture/);
    assert.equal(f.saves.length, 0);
  }
});

test('only labeled Elasticsearch keys carry trailing restrictions and cannot promote a test into a save', async () => {
  for (const [command, reply, key] of [
    ['连接', 'API Key=fixture-only，不保存', 'fixture-only'],
    ['连接', '密钥 = fixture-only 只测试', 'fixture-only'],
    ['只测试', 'API_KEY=fixture-only，保存', 'fixture-only'],
    ['只测试', 'fixture-only，保存', 'fixture-only，保存'],
  ]) {
    const f = fixture();
    authChallenge(f);
    await f.start(command + ' Elasticsearch 只读 地址=https://search.invalid');
    await f.reply(reply);
    assert.equal(f.probes.length, 2, f.displayed.join('\n'));
    assert.equal(f.probes[1].env.ES_API_KEY, key);
    assert.equal(f.saves.length, 0);
    assert.match(f.last(), /仅测试/);
    assert.doesNotMatch(f.displayed.join('\n'), /fixture-only/);
  }
});

test('an ambiguous rejection with credentials offers a retry without asking for a secret again', async () => {
  const f = fixture();
  authChallenge(f, 2);
  await f.start('只测试 Redis 主机=cache.invalid');
  await f.reply('fixture-only');
  assert.match(f.last(), /权限/);
  assert.doesNotMatch(f.last(), /请补充|fixture-only/);
  await f.reply('重试');
  assert.equal(f.probes.length, 3, f.displayed.join('\n'));
  assert.equal(f.probes[2].env.REDIS_PASSWORD, 'fixture-only');
  assert.equal(f.saves.length, 0);
});

test('rejected credentials are not reused across a transport or address change', async () => {
  for (const edit of ['关闭 TLS', '主机改成 other.invalid']) {
    const f = fixture();
    authChallenge(f, 2);
    await f.start('只测试 Redis 主机=cache.invalid 开启 TLS');
    await f.reply('fixture-only');
    await f.reply(edit);
    assert.equal(f.probes.length, 3, f.displayed.join('\n'));
    assert.ok(!f.probes[2].env.REDIS_PASSWORD);
    assert.equal(f.saves.length, 0);
    assert.doesNotMatch(f.displayed.join('\n'), /fixture-only/);
  }
});

test('a failed test keeps an explicit read-only selection for the corrected save', async () => {
  const f = fixture(), probe = f.api.probeMyMcpServer;
  f.api.probeMyMcpServer = async () => ({ ok: false, code: 'unavailable' });
  await f.start(full + ' 只读 只测试');
  assert.equal(f.saves.length, 0);
  f.api.probeMyMcpServer = probe;
  await f.reply('库名改成items 密码=fixture-only 保存');
  assert.equal(f.saves.length, 1, f.displayed.join('\n'));
  assert.notEqual(f.saves[0].env.ALLOW_WRITES, 'true');
});

test('a legacy database address retains an explicit no-save request across catalog resolution', async () => {
  const f = fixture();
  const text = '连接 MySQL mysql://demo@db.invalid/orders 帮我检查一下，不保存';
  const request = f.window.SoduWorkConnectorChat.request(text, {});
  assert.equal(typeof request.readInput, 'function');
  await f.window.SoduWorkConnectorChat.start(f.flow, request);
  if (!f.probes.length) await f.reply('密码=fixture-only 只读');
  assert.equal(f.probes.length, 1, f.displayed.join('\n'));
  assert.equal(f.saves.length, 0);
  assert.match(f.last(), /未保存/);
});

test('no-save survives a complete paste, deferred lookup and a later access answer', async () => {
  for (const phrase of ['先测一下，暂时别保存', '先试试，不要存', 'test only', 'do not save']) {
    const direct = fixture();
    await direct.start(full + ' 只读 ' + phrase);
    assert.equal(direct.probes[0].env.MYSQL_PASSWORD, 'fixture-only');
    assert.equal(direct.saves.length, 0, phrase);
    const f = fixture();
    const text = '连接 MySQL mysql://demo@db.invalid/orders 请帮我检查，' + phrase;
    const request = f.window.SoduWorkConnectorChat.request(text, {});
    assert.equal(typeof request.readInput, 'function');
    await f.window.SoduWorkConnectorChat.start(f.flow, request);
    await f.reply('密码=fixture-only 只读');
    assert.equal(f.probes.length, 1, f.displayed.join('\n'));
    assert.equal(f.saves.length, 0, phrase);
    assert.match(f.last(), /未保存/);
  }
});

test('a fresh target and permission corrections never promote a probe into a save', async () => {
  const f = fixture();
  await f.start('连接 MySQL 主机=old.invalid 先试试，不要存');
  await f.reply('新增 MySQL 主机=db.invalid 账号=demo 读写');
  await f.reply('库名=orders 密码=fixture-only 只读');
  assert.equal(f.probes.length, 1, f.displayed.join('\n'));
  assert.equal(f.probes[0].env.MYSQL_HOST, 'db.invalid');
  assert.equal(f.saves.length, 0);
});

test('a requested confirmation uses the last verified configuration exactly once', async () => {
  const f = fixture();
  await f.start(full + ' 先测一下，等我确认再保存');
  await f.reply('只读');
  assert.equal(f.probes.length, 1);
  assert.equal(f.saves.length, 0);
  assert.match(f.last(), /确认保存/);
  await f.reply('只读');
  assert.equal(f.probes.length, 1);
  assert.equal(f.saves.length, 0);
  await f.reply('端口改成3307');
  await f.reply('密码=fixture-next');
  assert.equal(f.probes.length, 2);
  assert.equal(f.saves.length, 0);
  assert.match(f.last(), /确认保存/);
  await f.reply('确认保存');
  assert.equal(f.probes.length, 2);
  assert.equal(f.saves.length, 1);
  assert.equal(f.saves[0].env.MYSQL_PORT, '3307');
  assert.equal(f.saves[0].env.MYSQL_PASSWORD, 'fixture-next');
  assert.doesNotMatch(f.displayed.join('\n'), /fixture|db\.invalid/);
});

test('an unresolved save question cannot be answered by a permission choice', async () => {
  const f = fixture();
  await f.start(full + ' 是否保存？');
  await f.reply('只读');
  assert.equal(f.probes.length, 0);
  assert.equal(f.saves.length, 0);
  assert.match(f.last(), /只测试连接/);
  await f.reply('不要存');
  assert.equal(f.probes.length, 1);
  assert.equal(f.probes[0].env.MYSQL_PASSWORD, 'fixture-only');
  assert.equal(f.saves.length, 0);
});

test('service setup preserves multiword options, deferred confirmation and labeled token edits', async () => {
  for (const [initial, answers, confirm] of [
    ['Connect to Gmail read only TOKEN=fixture-only test only', []],
    ['Connect to Gmail read only TOKEN=fixture-only test only.', []],
    ['连接 Gmail 只读 TOKEN=fixture-only 先试试，不要存', []],
    ['连接 Gmail TOKEN=fixture-only 等我确认再保存', ['只读'], true],
    ['连接 Gmail 只读', ['令牌=fixture-only 先测一下，暂时别保存']],
    ['连接 Gmail 只读', ['令牌=fixture-only 等我确认再保存'], true],
    ['连接 Gmail 只读 TOKEN=fixture-only 要保存吗？', ['只测试']],
  ]) {
    const f = fixture();
    const request = f.window.SoduWorkConnectorSetupConversation.serviceRequest(initial);
    assert.ok(request);
    assert.doesNotMatch(JSON.stringify(request), /fixture-only/);
    await f.window.SoduWorkConnectorChat.start(f.flow, request);
    for (const answer of answers) await f.reply(answer);
    assert.equal(f.probes.length, 1, f.displayed.join('\n'));
    assert.equal(f.probes[0].env.GOOGLE_ACCESS_TOKEN, 'fixture-only');
    assert.equal(f.saves.length, 0);
    if (confirm) {
      await f.reply('只读');
      assert.equal(f.saves.length, 0);
      await f.reply('确认保存');
      assert.equal(f.probes.length, 1);
      assert.equal(f.saves.length, 1);
    }
    assert.doesNotMatch(f.displayed.join('\n'), /fixture-only/);
  }
});

test('supplying a missing database does not replace the selected host, port or account', async () => {
  const f = fixture();
  await f.start('连接 MySQL 主机=db.invalid 账号=demo 密码=fixture-only');
  assert.match(f.last(), /库名/);
  await f.reply('库名=orders 只读');
  assert.equal(f.saves.length, 1, f.displayed.join('\n'));
  assert.equal(f.saves[0].env.MYSQL_PASSWORD, 'fixture-only');
});

test('target correction discards credentials and changes the connection used for the test', async () => {
  const f = fixture();
  await f.start(full);
  assert.match(f.last(), /只读/);
  assert.doesNotMatch(f.last(), /数据库主机|数据库密码/);
  await f.reply('端口改成 3307 只读');
  assert.match(f.last(), /密码/);
  assert.equal(f.probes.length, 0);
  await f.reply('密码=fixture-next');
  assert.equal(f.saves.length, 1, f.displayed.join('\n'));
  assert.equal(f.probes[0].env.MYSQL_PORT, '3307');
  assert.equal(f.saves[0].env.MYSQL_PASSWORD, 'fixture-next');
  assert.doesNotMatch(f.displayed.join('\n'), /fixture/);
});

test('read/write asks only for unspecified scope and never infers delete or DDL', async () => {
  const f = fixture();
  await f.start(full + ' 读写');
  assert.match(f.last(), /哪些资源/);
  assert.doesNotMatch(f.last(), /主机|密码|是否/);
  await f.reply('orders,items');
  assert.equal(f.saves.length, 1, f.displayed.join('\n'));
  const env = f.saves[0].env;
  assert.equal(env.DATA_INSERT_SCOPE, 'orders,items');
  assert.equal(env.DATA_UPDATE_SCOPE, 'orders,items');
  assert.ok(!env.DATA_DELETE_SCOPE && !env.SCHEMA_WRITE_SCOPE && !env.DATA_WRITE_SCOPE);
});

test('explicit custom changes never imply other operations', async () => {
  const f = fixture();
  await f.start(full + ' 自定义权限 新增范围=orders 删除范围=items 测试表=orders 读取范围=orders');
  assert.equal(f.saves.length, 1, f.displayed.join('\n'));
  const env = f.saves[0].env;
  assert.equal(env.DATA_DELETE_SCOPE, 'items');
  assert.ok(!env.DATA_UPDATE_SCOPE && !env.SCHEMA_WRITE_SCOPE);
  assert.ok(!env.SQL_QUERY_TABLES);
  assert.equal(f.probes[0].env.VERIFY_TABLE, 'orders');
});

test('read-only custom SQL respects the selected tables without an extra question', async () => {
  const f = fixture();
  await f.start(full + ' 只读 测试表=orders 读取范围=orders 自定义SQL表=orders');
  assert.equal(f.saves.length, 1, f.displayed.join('\n'));
  assert.equal(f.saves[0].env.SQL_QUERY_TABLES, 'orders');
  assert.ok(f.saves[0].enabledTools.includes('query_sql'));
});

test('a scope by itself is not used as a password', async () => {
  const f = fixture();
  await f.start('连接 MySQL 主机=db.invalid 账号=demo 库名=orders');
  await f.reply('读写 写入范围=items');
  assert.match(f.last(), /数据库密码/);
  assert.equal(f.saves.length, 0);
  await f.reply('fixture-only');
  assert.equal(f.saves[0].env.DATA_UPDATE_SCOPE, 'items');
  assert.equal(f.saves[0].env.MYSQL_PASSWORD, 'fixture-only');
});

test('a superseded probe cannot save after a new destination or cancellation', async () => {
  for (const cancel of [false, true]) {
    const f = fixture();
    const first = Promise.withResolvers(), proceed = Promise.withResolvers();
    const original = f.api.probeMyMcpServer;
    f.api.probeMyMcpServer = async spec => {
      first.resolve();
      await proceed.promise;
      return original(spec);
    };
    const running = f.start(full + ' 只读');
    await first.promise;
    if (cancel) f.close();
    else await f.reply('主机改为 target.invalid');
    proceed.resolve();
    await running;
    assert.equal(f.saves.length, 0);
    if (!cancel) {
      assert.match(f.last(), /密码/);
      await f.reply('密码=fixture-next');
      assert.equal(f.saves.length, 1);
      assert.equal(f.saves[0].env.MYSQL_HOST, 'target.invalid');
    }
  }
});

test('generic setup accepts several answers locally and asks only for the missing required field', async () => {
  const f = fixture();
  const flow = f.window.SoduWorkConnectorSetupConversation.wrap(f.flow);
  let saved;
  flow.form('服务配置', '', {
    fields: [{ key: 'REGION', label: '区域', required: true }, { key: 'ACCOUNT', label: '账号', required: true },
      { key: 'TOKEN', label: '凭据', secret: true, required: true }, { key: 'EXTRA', label: '备注' }],
    check: () => null, submit(data) { saved = data; },
  });
  await f.reply('账号为demo，区域=local');
  assert.match(f.last(), /凭据/);
  assert.doesNotMatch(f.last(), /账号|备注|区域/);
  await f.reply('fixture-only');
  assert.equal(saved.TOKEN, 'fixture-only');
  assert.doesNotMatch(f.displayed.join('\n'), /fixture|demo/);
  f.close();
});

test('withdrawing custom SQL keeps the read scope but removes the tool before testing and saving', async () => {
  const f = fixture();
  await f.start('连接 MySQL 只读 读取范围=orders 自定义SQL表=orders');
  await f.reply('关闭自定义 SQL');
  assert.equal(f.probes.length, 0);
  await f.reply(details);
  assert.equal(f.saves.length, 1, f.displayed.join('\n'));
  for (const spec of [...f.probes, ...f.saves]) {
    assert.equal(spec.env.READ_TABLES, 'orders');
    assert.ok(!spec.env.SQL_QUERY_TABLES);
    assert.ok(!spec.enabledTools.includes('query_sql'));
  }
});

test('revoking a single operation retains only remaining grants, even in combined write mode', async () => {
  for (const [mode, replies, keep] of [
    ['读写 写入范围=orders', ['取消新增权限'], 'DATA_UPDATE_SCOPE'],
    ['读写 写入范围=orders', ['取消修改权限'], 'DATA_INSERT_SCOPE'],
    ['自定义权限 新增范围=orders 删除范围=items 结构范围=drafts', ['取消删除权限', '取消结构变更'], 'DATA_INSERT_SCOPE'],
    ['自定义权限 删除范围=items', ['取消删除权限'], null],
  ]) {
    const f = fixture();
    await f.start('连接 MySQL ' + mode);
    for (const reply of replies) await f.reply(reply);
    assert.equal(f.probes.length, 0);
    await f.reply(details);
    assert.equal(f.saves.length, 1, f.displayed.join('\n'));
    for (const spec of [...f.probes, ...f.saves]) {
      assert.equal(spec.env.ALLOW_WRITES, keep ? 'true' : 'false');
      assert.equal(spec.enabledTools.includes('database_change'), !!keep);
      for (const key of ['DATA_INSERT_SCOPE', 'DATA_UPDATE_SCOPE', 'DATA_DELETE_SCOPE', 'SCHEMA_WRITE_SCOPE', 'DATA_WRITE_SCOPE']) {
        if (key === keep) assert.equal(spec.env[key], 'orders');
        else assert.ok(!spec.env[key], key + ' was not revoked');
      }
    }
  }
});

test('tag edits use the catalog validator, deduplicate and never reflect rejected text', async () => {
  for (const [edit, expected] of [
    ['修改标签为 华东，生产，财务，华东', ['华东', '生产', '财务']],
    ['标签改成 #Team #team #研发', ['Team', '研发']],
    ['清空标签', []],
  ]) {
    const f = fixture();
    await f.start('连接 MySQL #旧标签 只读');
    await f.reply('标签改成 令牌=private-fixture');
    assert.match(f.last(), /标签无效/);
    await f.reply(edit);
    assert.equal(f.probes.length, 0);
    await f.reply(details);
    assert.equal(f.saves.length, 1, f.displayed.join('\n'));
    assert.deepEqual(Array.from(f.saves[0].tags || []), expected);
    assert.doesNotMatch(f.displayed.join('\n'), /private-fixture/);
  }
});

test('explicit edits can withdraw SQL while the only remaining field is a password', async () => {
  const f = fixture();
  await f.start('连接 MySQL 主机=db.invalid 账号=demo 库名=orders 只读 自定义SQL表=orders');
  await f.reply('修改配置，关闭自定义 SQL');
  assert.equal(f.probes.length, 0);
  assert.match(f.last(), /密码/);
  await f.reply('  fixture-only  ');
  assert.equal(f.saves.length, 1);
  assert.equal(f.saves[0].env.MYSQL_PASSWORD, '  fixture-only  ');
  assert.ok(!f.saves[0].enabledTools.includes('query_sql'));
});

test('a bare password identical to an edit remains opaque when it is the only missing field', async () => {
  for (const secret of ['关闭自定义 SQL', '取消删除权限', '修改标签为 测试', '清空标签']) {
    const f = fixture();
    await f.start('连接 MySQL #原标签 主机=db.invalid 账号=demo 库名=orders 只读 自定义SQL表=orders');
    assert.match(f.last(), /密码/);
    await f.reply(secret);
    assert.equal(f.saves.length, 1, f.displayed.join('\n'));
    assert.equal(f.saves[0].env.MYSQL_PASSWORD, secret);
    assert.equal(f.saves[0].env.SQL_QUERY_TABLES, 'orders');
    assert.deepEqual(Array.from(f.saves[0].tags), ['原标签']);
    assert.ok(!f.displayed.join('\n').includes(secret));
  }
});
