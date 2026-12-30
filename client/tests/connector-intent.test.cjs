'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { requested } = require('../main/conversation/connector-intent.cjs');

test('ordinary conversation does not activate the connector host', () => {
  for (const text of ['你好，今天怎么样', '帮我写一个数据库设计说明', '如何使用 Gmail', '发送 password=secret 到 Gmail'])
    assert.equal(requested(text), false, text);
});

test('authoring a package describes future capabilities without requesting an account', () => {
  for (const text of ['创建一个统计邮件的即用', '创建即用：按日期显示 Gmail 邮件', '请帮我制作一个查询数据库的插件',
    '我想创建一个统计邮件的即用', '帮我做一个统计邮件的即用吧', '打开邮件插件', '打开 Gmail 即用',
    '打开邮箱设置', 'Please open the Gmail app', 'Open Gmail settings',
    '把刚才统计邮件的流程做成技能', '创建一个能查询 #华东 数据库的技能', '帮我写一个统计邮件的即用',
    'Create a Gmail reporting app', 'Build a plugin that reads Gmail'])
    assert.equal(requested(text), false, text);
  for (const text of ['查询邮件里提到的即用', '创建一个 GitHub issue：反馈即用问题', '使用 Gmail 发送插件文档',
    '在 MySQL 创建插件表', '查询订单表前十条数据，然后做成插件', 'Create a GitHub issue for the app',
    'Create a MySQL table named plugin'])
    assert.equal(requested(text), true, text);
});

test('explicit external data requests activate the connector host', () => {
  for (const text of [
    '查询 MySQL orders 表前十条数据',
    '查询最近的邮件',
    '打开第二封邮件',
    '看看 #财务库 的订单',
    'search GitHub issues assigned to me',
    '查询代码仓库中的 issue',
  ]) assert.equal(requested(text), true, text);
});

test('only explicit SQLite query commands supply a read verb and SQL identifiers cannot select an account', () => {
  const { intent } = require('../main/conversation/connector-routing.cjs');
  const personal = ['test', 'prod'].map(name => ({ name, tags: [name], templateKey: 'connector-sqlite' }));
  const catalog = { company: [], personal };
  for (const text of ['请在 SQLite 执行 SELECT id FROM orders', 'SQLite 运行 WITH t AS (SELECT id FROM orders) SELECT * FROM t',
    '请在 SQLite 执行自定义 SQL', '使用 SQLite 运行自定义 SQL：SELECT * FROM test;', 'Run on SQLite SELECT id FROM prod']) {
    assert.equal(requested(text), true, text);
    const target = intent(text, catalog);
    assert.equal(target.provider, 'sqlite', text);
    assert.equal(target.writing, false, text);
    assert.equal(target.ask, true, text);
    assert.deepEqual(target.rows, personal, text);
  }
  for (const text of ['SELECT id FROM orders', 'SQLite SELECT id FROM orders', '请在 Gmail 执行 SELECT id FROM orders',
    '如何在 SQLite 执行 SELECT id FROM orders', 'SQLite 运行 SELECT id FROM orders 的示例',
    '请在 SQLite 执行 SELECT id FROM orders WHERE password=private', 'SQLite 运行 SELECT * FROM orders; DELETE FROM orders',
    '请在 SQLite 执行 WITH t AS (SELECT id FROM orders) UPDATE orders SET x = 1', 'SQLite 执行 DELETE FROM orders',
    'SQLite 执行自定义 SQL: PRAGMA table_info(orders)', 'SQLite 运行 WITH test', 'SQLite 运行 SELECT * FROM orders #prod',
    'SQLite 执行 SELECT * FROM orders，然后查询 Gmail', 'SQLite 运行 SELECT * FROM orders 能成功吗？',
    'SQLite 执行 SELECT * FROM orders\n连接另一台服务器']) {
    assert.equal(requested(text), false, text);
    assert.equal(intent(text, catalog), undefined, text);
  }
});

test('parameterized writes preserve original scalars and reject ambiguous or lossy requests', () => {
  const { sqlWrite } = require('../main/conversation/connector-intent.cjs');
  const command = '请在 SQLite 执行 UPDATE items SET title = ? WHERE id = ? 参数 ';
  assert.deepEqual(sqlWrite(command + '["Ａ９",41]').change.values, { title: 'Ａ９' });
  assert.equal(requested(command + '["Ａ９",41]'), true);
  for (const params of ['["x",9007199254740993]', '["x",1.00000000000000001]', '[1e-999,41]',
    '[0.12345678901234567890,41]', '["x",null]', '[true]', '["x",1] #prod', '[[1],41]', '["x", 1, 2]']) {
    assert.equal(sqlWrite(command + params).change, undefined, params);
    assert.equal(requested(command + params), false, params);
  }
});

test('an unrecognized DML prefix cannot use a parameter to choose a writable connection', () => {
  const { intent } = require('../main/conversation/connector-routing.cjs');
  const personal = ['test', 'prod'].map(name => ({ name, tags: [name], templateKey: 'connector-mysql' }));
  const catalog = { company: [], personal };
  const statement = 'UPDATE orders SET note=? WHERE id=? 参数 ["test",1]';
  const target = intent('请 在 MySQL 执行 ' + statement, catalog);
  assert.equal(target?.sqlWrite, true);
  assert.equal(target.ask, true);
  assert.deepEqual(target.rows, personal);
  assert.equal(requested('Please insert into the Notion database the summary'), true);
  for (const command of ['MySQL ' + statement, 'MySQL #prod 执行 ' + statement, 'Run MySQL ' + statement,
    'MySQL DELETE /* one */ FROM orders WHERE id=1', 'MySQL INSERT/* comment */INTO orders (id) VALUES (1)',
    '用 MySQL 执行以下 SQL：' + statement, 'MySQL DELETE FROM orders WHERE id=42',
    'MySQL INSERT INTO orders (note) VALUES (?) 参数 ["test"]', 'MySQL 执行 SQL：' + statement + ';',
    'MySQL 执行 /* data */ UPDATE orders SET note=? WHERE id=? 参数 ["prod",1]']) {
    assert.equal(requested(command), false, command);
    assert.equal(intent(command, catalog), undefined, command);
  }
});

test('explicit network SQL commands route only by dialect, never SQL identifiers or account-like values', () => {
  const { intent } = require('../main/conversation/connector-routing.cjs');
  const personal = ['mysql', 'postgres', 'sqlite'].flatMap(provider =>
    ['test', 'prod'].map(name => ({ name, tags: [name], templateKey: 'connector-' + provider })));
  const catalog = { company: [], personal };
  for (const [provider, commands] of [
    ['mysql', ['Please select MySQL and show orders from yesterday',
      '请在 MySQL 执行 SELECT id FROM test', '使用 MySQL 运行自定义 SQL：SELECT count(*) FROM prod;',
      'Run on MySQL SELECT id FROM orders WHERE department = ?', 'MySQL execute custom SQL']],
    ['postgres', ['请在 PostgreSQL 上执行 SELECT id FROM public.test', '麻烦帮我用 Postgres 运行自定义 SQL',
      'Please execute in PostgreSQL: SELECT id FROM prod', 'Run on Postgres custom SQL: SELECT * FROM sales.orders',
      'PG 执行 SELECT id FROM test', 'please run on pg select id from orders where region = \'prod\'']],
  ]) {
    for (const text of commands) {
      assert.equal(requested(text), true, text);
      const target = intent(text, catalog);
      assert.equal(target.provider, provider, text);
      assert.equal(target.writing, false, text);
      assert.equal(target.ask, true, text);
      assert.deepEqual(target.rows, personal.filter(row => row.templateKey === 'connector-' + provider), text);
    }
  }
  for (const text of [
    'MySQL SELECT COUNT(*) FROM prod', 'SELECT count(*) FROM mysql.orders', 'PG #prod 执行 SELECT count(*) FROM orders',
    'Please SELECT COUNT(*) FROM mysql.orders', 'Run SELECT COUNT(*) FROM postgres.orders',
    'MySQL 运行 WITH t AS (SELECT id FROM orders) SELECT * FROM t',
    'Execute on Postgres custom SQL: WITH t AS (SELECT count(*) FROM orders) SELECT * FROM t',
    '请在 PG 执行 UPDATE orders SET id = 1', 'PG 执行 SELECT * INTO archive FROM orders',
    '执行自定义 SQL', 'PG 运行 SELECT', 'MySQL 运行 SELECT * FROM orders; SELECT * FROM prod',
    'MySQL 运行 SELECT * FROM orders #prod', 'MySQL 运行 SELECT * FROM orders＃prod',
    'PG 运行 SELECT id FROM orders -- test', 'Postgres 运行 SELECT id FROM orders，然后查询 MySQL',
    '请在 MySQL 运行 SELECT * FROM test WHERE password=fixture',
    "Run on pg SELECT id FROM prod WHERE api_key = 'fixture'", 'MySQL 运行 SELECT * FROM orders\n使用生产库',
    '如何在 PG 上执行 SELECT id FROM orders', 'Please run on PostgreSQLBackup SELECT id FROM orders',
  ]) {
    assert.equal(requested(text), false, text);
    assert.equal(intent(text, catalog), undefined, text);
  }
});

test('page, setup, selection and result references use the same cues as account routing', () => {
  for (const text of ['下一页', 'next page', '连接 PostgreSQL', '再接一个 Gmail', '#财务库',
    '使用 custom-api 查询', '使用华东，查询最新数据', '使用华东', '切换到 inbox-east', '查询库存服务的订单', '回复这封邮件',
    '查询订单表前十条数据', '将第一条数据的状态修改为已完成', '重新查询刚才修改的记录',
    '查一下 `sample_orders` 表', '发送 Gmail 报价单\n' + '合成正文'.repeat(600)])
    assert.equal(requested(text), true, text.slice(0, 40));
  for (const text of ['用中文回答', '用英文回复', '用户反馈', '检查系统日志', '帮我打开系统设置', '选择新的主题', '使用 Python 写一个网页', '查看本地文件', '修改项目文档', '打开这个项目', '如何查看下一页', '不要查询 Gmail',
    '帮我修改第三段文字', 'PR #123', '查看第一个城市的旅游攻略', '看附件\n查询 Gmail', '继续'])
    assert.equal(requested(text), false, text);
});

test('queued edits replace both the original target and the need for preflight', async () => {
  const pluginTurn = require('../main/pi-session/plugin-turn');
  const queue = require('../main/pi-session/turn-queue').createTurnQueue();
  const calls = [];
  const options = { resolveConnectors: async query => { calls.push(query.text); return { guide: '' }; } };
  for (const [before, after, expected] of [['普通问题', '查询最近的邮件', true], ['查询 MySQL', '普通问题', false]]) {
    const item = queue.add({ text: before, options: {
      interactiveConnectors: true, inputPreparation: { userText: before },
    } });
    assert.equal(queue.edit(item.id, after), true);
    const turn = queue.take();
    assert.equal(pluginTurn.needsPreparation(options, turn.options, turn.text), expected);
    const prepared = await pluginTurn.prepare(options, turn.options, undefined, {}, turn.text);
    prepared.cleanup();
  }
  assert.deepEqual(calls, ['查询最近的邮件']);
});
