'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const catalog = require('../../skills/mcp-studio/references/connectors.json');
const window = {
  CreationCredentials: require('../core/creation-credentials'),
  SoduWorkConnectorTags: require('../core/connector-tags'),
};
for (const file of ['core/connector-setup', 'components/panels/connector-config',
  'core/connector-database-input', 'core/connector-setup-language']) {
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', file + '.js'), 'utf8'), { window, URL, URLSearchParams });
}
const { parse } = window.SoduWorkConnectorSetupLanguage;
function plan(id) {
  const setup = window.SoduWorkConnectorConfig.setup({ key: 'connector-' + id });
  return { database: id, setup, fields: catalog.find(item => item.id === id).fields };
}

test('a complete natural-language request yields explicit choices and one destination-bound password', () => {
  const input = parse('请帮我连接一个 MySQL，主机是db.invalid:3307、用户名是viewer，密码="a ; #x 读写" 库名=orders，叫订单查询，' +
    '只读，开启 TLS，测试后保存');
  assert.equal(input.provider, 'mysql');
  assert.equal(input.requested, 'mysql');
  assert.equal(input.name, '订单查询');
  assert.equal(input.intent, 'save');
  assert.equal(input.access, 'read');
  assert.equal(input.tls, true);
  assert.deepEqual([...input.tags], []);
  assert.deepEqual({ ...input.values }, {
    MYSQL_HOST: 'db.invalid', MYSQL_PORT: '3307', MYSQL_USER: 'viewer', MYSQL_DATABASE: 'orders',
  });
  assert.doesNotMatch(JSON.stringify(input), /#x|读写/);
  const mysql = plan('mysql');
  for (const field of Object.keys(input.values))
    assert.equal(input.takePassword(mysql, { ...input.values, [field]: 'other' }, 'MYSQL_PASSWORD'), undefined);
  assert.equal(input.takePassword(plan('postgres'), input.values, 'MYSQL_PASSWORD'), undefined);
  assert.equal(input.takePassword(mysql, input.values, 'TLS_CA_PEM'), undefined);
  assert.equal(input.takePassword(mysql, input.values, 'MYSQL_PASSWORD'), 'a ; #x 读写');
  assert.equal(input.takePassword(mysql, input.values, 'MYSQL_PASSWORD'), undefined);
});

test('one reply can add multiple fields, revise the port and fill an unambiguous remaining field', () => {
  const mysql = plan('mysql');
  const first = parse('新增 MySQL 服务器=db.invalid，端口=不清楚 只测试，不保存');
  assert.equal(first.intent, 'test');
  assert.equal(first.fresh, true);
  assert.equal(first.access, undefined);
  assert.equal(first.tls, undefined);
  assert.deepEqual({ ...first.values }, { MYSQL_HOST: 'db.invalid' });
  const next = parse('请帮我把端口改成 3307，账号为viewer', { plan: mysql, values: first.values });
  assert.deepEqual({ ...next.values }, { MYSQL_PORT: '3307', MYSQL_USER: 'viewer' });
  const values = { ...first.values, ...next.values };
  const single = parse('orders', { plan: mysql, values, field: mysql.fields.find(item => item.key === 'MYSQL_DATABASE') });
  assert.deepEqual({ ...single.values }, { MYSQL_DATABASE: 'orders' });
  Object.assign(values, single.values);
  const final = parse('密码改为new#fixture，读写 写入范围=orders,items，保存', { plan: mysql, values });
  assert.equal(final.intent, 'save');
  assert.equal(final.access, 'write');
  assert.deepEqual({ ...final.values }, {});
  assert.deepEqual({ ...final.scopes }, { WRITE_SCOPE: 'orders,items' });
  values.MYSQL_PORT = '3308';
  assert.equal(final.takePassword(mysql, values, 'MYSQL_PASSWORD'), undefined);
  assert.equal(final.takePassword(mysql, { ...values, MYSQL_PORT: '3307' }, 'MYSQL_PASSWORD'), 'new#fixture');
});

test('missing identity discards the secret, while an explicit password answer can reuse a known target', () => {
  for (const raw of ['MySQL 密码=fixture', 'MySQL 主机=db.invalid 密码=fixture', 'MySQL 账号=viewer 密码=fixture',
    'MongoDB 主机=db.invalid 密码=fixture', 'MySQL 账号=未知 主机=db.invalid 密码=fixture']) {
    const delta = parse(raw);
    assert.equal(delta.needsPassword, true);
    assert.equal(delta.takePassword, undefined);
    assert.doesNotMatch(JSON.stringify(delta), /fixture/);
  }
  const values = { MYSQL_HOST: 'db.invalid', MYSQL_USER: 'viewer' };
  const mysql = plan('mysql');
  const fresh = parse('新增 MySQL 密码=fixture', { plan: mysql, values });
  assert.equal(fresh.takePassword, undefined);
  assert.equal(fresh.needsPassword, true);
  const input = parse('password:demo@fixture', { plan: mysql, values });
  assert.equal(input.takePassword(mysql, { ...values, MYSQL_PORT: '3307' }, 'MYSQL_PASSWORD'), undefined);
  assert.equal(input.takePassword(mysql, { ...values, MYSQL_PORT: '3306' }, 'MYSQL_PASSWORD'), 'demo@fixture');
});

test('a lone password answer stays opaque even if it resembles an instruction or URI', () => {
  const context = { plan: plan('postgres'), values: { PG_HOST: 'db.invalid', PG_USER: 'viewer' }, field: 'PG_PASSWORD' };
  for (const raw of ['读写', '保存', '  含 空格  ', '关闭TLS', '全部资源', '#private', 'MySQL', 'redis://remote.invalid/1',
    '先测一下，暂时别保存', '等我确认再保存', 'test only', '是否保存？']) {
    const input = parse(raw, context);
    assert.equal(input.provider, 'postgres');
    assert.equal(input.access, undefined);
    assert.equal(input.tls, undefined);
    assert.equal(input.intent, undefined);
    assert.equal(input.scopes, undefined);
    assert.deepEqual([...input.tags], []);
    assert.deepEqual({ ...input.values }, {});
    assert.equal(input.takePassword(context.plan, context.values, 'PG_PASSWORD'), raw);
  }
  const combined = parse('只读 开启TLS 自定义SQL表=a 密码=fixture 只测试，不保存', context);
  assert.equal(combined.tls, true);
  assert.equal(combined.access, 'read');
  assert.equal(combined.intent, 'test');
  assert.equal(combined.scopes.SQL_QUERY_TABLES, 'a');
  assert.equal(combined.takePassword(context.plan, context.values, 'PG_PASSWORD'), 'fixture');
});

test('legacy private pastes separate a trailing restriction from the destination-bound password', () => {
  for (const [phrase, intent] of [['先测一下，暂时别保存', 'test'], ['等我确认再保存', 'wait'], ['保存吗？', 'ask']]) {
    const input = window.SoduWorkDatabaseInput.privatePaste(
      '连接 MySQL\nhost=db.invalid\nuser=viewer\npassword=fixture-only ' + phrase);
    assert.equal(input.intent, intent);
    assert.equal(input.takePassword(plan('mysql'), input.values, 'MYSQL_PASSWORD'), 'fixture-only');
    assert.doesNotMatch(JSON.stringify(input), /fixture-only/);
  }
});

test('access, TLS and save intent are optional, independent and never inferred from a negated request', () => {
  for (const [raw, key, expected] of [
    ['只读', 'access', 'read'], ['可读写', 'access', 'write'], ['自定义权限', 'access', 'custom'],
    ['关闭 TLS', 'tls', false], ['启用 SSL', 'tls', true], ['TLS=true', 'tls', true],
    ['仅测试，不保存', 'intent', 'test'], ['只测试不保存', 'intent', 'test'],
    ['重试', 'intent', 'retry'], ['保存', 'intent', 'save'], ['新增连接', 'intent', 'add'],
  ]) assert.equal(parse(raw)[key], expected, raw);
  for (const raw of ['不要读写', '不要关闭TLS', '不允许写入', '启用写入吗？', '怎么连接 MySQL？',
    'ALLOW_WRITES=true', 'DISABLE_TLS=true', 'hostile=demo'])
    assert.equal(parse(raw, { plan: plan('mysql') }), undefined, raw);
  for (const raw of ['只读 读写', '启用TLS 关闭 TLS', '只测试 保存', '读写 只读', '新增范围=orders 新增范围=items'])
    assert.ok(parse(raw).invalid, raw);
});

test('only explicit scope phrases produce a scope delta, and only 全部资源 permits a wildcard', () => {
  const input = parse('自定义权限 新增范围=orders 修改范围=orders 删除范围=items 结构变更范围=logs');
  assert.deepEqual({ ...input.scopes }, {
    DATA_INSERT_SCOPE: 'orders', DATA_UPDATE_SCOPE: 'orders', DATA_DELETE_SCOPE: 'items', SCHEMA_WRITE_SCOPE: 'logs',
  });
  const query = parse('测试表=orders 读取范围=orders、items 自定义 SQL 表=orders');
  assert.deepEqual({ ...query.scopes }, { VERIFY_TABLE: 'orders', READ_TABLES: 'orders,items', SQL_QUERY_TABLES: 'orders' });
  assert.equal(query.access, undefined);
  assert.equal(parse('全部资源').scopes.WRITE_SCOPE, '*');
  assert.equal(parse('写入范围=全部资源').scopes.WRITE_SCOPE, '*');
  for (const raw of ['*', '写入范围=*', '新增范围=abc,*', '测试表=*', '自定义SQL表=全部资源', '读写 *'])
    assert.ok(parse(raw).invalid, raw);
});

test('URI handling reuses the existing protocol, TLS and one-use checks', () => {
  const pg = parse('只测试 jdbc:postgresql://viewer:synthetic%23only@db.invalid/orders 只读 开启TLS');
  assert.equal(pg.intent, 'test');
  assert.equal(pg.uri, true);
  assert.equal(pg.provider, 'postgres');
  assert.equal(pg.tls, true);
  assert.equal(pg.takePassword(plan('postgres'), pg.values, 'PG_PASSWORD'), 'synthetic#only');
  assert.equal(parse('rediss://:fixture@db.invalid/0').tls, true);
  assert.ok(parse('rediss://:fixture@db.invalid/0 关闭 TLS').invalid);
  const mongo = parse('连接 MongoDB，账号=view 主机=db.invalid 密码=fixture 认证库=admin 库名=orders');
  assert.equal(mongo.takePassword(plan('mongodb'), { ...mongo.values, MONGO_AUTH_DB: 'other' }, 'MONGO_PASSWORD'), undefined);
  assert.equal(mongo.takePassword(plan('mongodb'), mongo.values, 'MONGO_PASSWORD'), 'fixture');
  const redis = parse('Redis 主机=localhost 密码=fixture');
  assert.equal(redis.takePassword(plan('redis'), { ...redis.values, REDIS_USER: 'other' }, 'REDIS_PASSWORD'), undefined);
  assert.equal(redis.takePassword(plan('redis'), redis.values, 'REDIS_PASSWORD'), 'fixture');
});

test('ambiguous or untrusted declarations cannot carry a credential, access choice or partial scope', () => {
  for (const raw of ['MySQL 主机=one 主机=two 用户名=viewer 密码=fixture',
    'MySQL 主机=one:3310 端口=3311 用户名=viewer 密码=fixture',
    'MySQL 主机=one 账号=viewer 用户名=admin 密码=fixture',
    'MySQL 主机=one 用户名=viewer 密码=fixture 密码=duplicate',
    'MySQL 主机=one 用户名=viewer 密码="fixture 读写 开启TLS',
    'MySQL 主机=one 用户名=viewer 密码=fixture token=unknown',
    'MySQL mysql://viewer:fixture@one/orders mysql://other:fixture@two/orders',
    'MySQL mysql://viewer:fixture@one/orders?token=unknown',
    'Elasticsearch 地址=https://viewer:fixture@one 用户名=viewer 密码=fixture',
    'ClickHouse 地址=https://one 关闭TLS 用户名=viewer 密码=fixture']) {
    const input = parse(raw);
    assert.ok(!input || input.invalid, raw);
    assert.doesNotMatch(JSON.stringify(input || {}), /fixture|unknown/);
  }
  assert.equal(parse('x'.repeat(50001)), undefined);
});
