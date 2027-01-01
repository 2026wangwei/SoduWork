'use strict';

// Set SODUWORK_DIRECT_KIT to the unpacked SDK root for live SQLite tests.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const kit = process.env.SODUWORK_DIRECT_KIT;
const entry = path.resolve(kit || __dirname, 'index.cjs');
const { connect } = require(entry);
const options = process.env.SODUWORK_DIRECT_PYTHON ? { python: process.env.SODUWORK_DIRECT_PYTHON } : {};
const python = options.python || (process.platform === 'win32' ? 'python.exe' : 'python3');
const integration = { skip: !kit && 'set SODUWORK_DIRECT_KIT to the unpacked SDK root' };

function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'connector kit '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function settings(file) {
  return { provider: 'sqlite', env: { SQLITE_PATH: file } };
}

function fixture(t) {
  const file = path.join(temporary(t), 'test.db');
  execFileSync(python, ['-I', '-B', '-c', [
    'import sqlite3, sys',
    'db = sqlite3.connect(sys.argv[1])',
    'db.executescript("""',
    'CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT NOT NULL, tracking INTEGER);',
    "INSERT INTO orders VALUES (42, 'pending', 9223372036854775807);",
    '""")',
    'db.close()',
  ].join('\n'), file]);
  return settings(file);
}

const update = { operation: 'update', table: 'orders', where: { id: 42 }, values: { status: '已发货' } };
const read = db => db.call('read_rows', { table: 'orders', where: { id: 42 }, columns: ['status'] });

test('tool discovery shares one successful validation per connection and retries failures', integration, async t => {
  const dir = temporary(t);
  for (const name of ['index.cjs', 'drivers.json']) fs.copyFileSync(path.join(kit, name), path.join(dir, name));
  // The fixture records worker launches only, never its request.
  fs.writeFileSync(path.join(dir, 'worker.py'), [
    'from pathlib import Path',
    'import json, sys',
    'sys.stdin.buffer.read()',
    'counter = Path("launches")',
    'run = int(counter.read_text()) + 1 if counter.exists() else 1',
    'counter.write_text(str(run))',
    'print(json.dumps({"ok": False, "code": "FAILED"} if run == 1 else {"ok": True, "value": [{"run": run}]}))',
  ].join('\n'));
  const open = () => require(path.join(dir, 'index.cjs')).connect(settings('unused'), options);
  const first = open(), second = open();
  try {
    await assert.rejects(first.listTools(), { code: 'FAILED' });
    const [a, b] = await Promise.all([first.listTools(), first.listTools()]);
    a[0].run = 0;
    assert.equal(b[0].run, 2);
    assert.equal((await first.listTools())[0].run, 2);
    assert.equal((await second.listTools())[0].run, 3);
    await first.close();
    await assert.rejects(first.listTools(), { code: 'CLOSED' });
  } finally { await Promise.all([first.close(), second.close()]); }
});

test('server config is strict and tool inputs cannot silently change during JSON encoding', async () => {
  const config = settings('unused');
  for (const invalid of [{ ...config, confirmed: true }, { ...config, _databaseApproved: true },
    { ...config, tools: [] }, { ...config, tools: ['read_rows'] }, { ...config, env: { allow: true } }]) {
    assert.throws(() => connect(invalid), { code: 'INVALID_REQUEST' });
  }
  for (const key of ['ALLOW_WRITES', 'READ_TABLES', 'SQL_QUERY_TABLES', 'DATA_WRITE_SCOPE',
    'DATA_INSERT_SCOPE', 'DATA_UPDATE_SCOPE', 'DATA_DELETE_SCOPE', 'SCHEMA_WRITE_SCOPE',
    'SQLITE_INSERT_TABLES', 'MYSQL_INSERT_TABLES', 'PG_INSERT_TABLES', 'MONGO_INSERT_COLLECTIONS',
    'REDIS_INSERT_PREFIXES']) {
    for (const value of ['', key === 'ALLOW_WRITES' ? 'false' : 'orders']) {
      const legacy = { ...config, env: { ...config.env, [key]: value } };
      assert.throws(() => connect(legacy), { code: 'INVALID_REQUEST' });
    }
  }
  for (const invalid of [{ python: './runtime' }, { cwd: '/' }, { shell: true }])
    assert.throws(() => connect(config, invalid), { code: 'INVALID_REQUEST' });
  const db = connect(config, options);
  for (const invalid of [null, [], { where: { id: undefined } }, { get table() { throw Error('private'); } },
    { toJSON: () => ({}) }, { id: 3n }, { id: 2 ** 53 }, { values: [NaN] }, { values: Array(2) },
    { values: { status: 'a'.repeat(1024 * 1024) } }])
    await assert.rejects(db.autocommit(invalid), { code: 'INVALID_REQUEST' });
  await assert.rejects(db.call('database_change', update), { code: 'INVALID_REQUEST' });
  await assert.rejects(db.call('bad name'), { code: 'INVALID_REQUEST' });
  assert.equal(Object.isFrozen(db), true);
});

test('snapshot rejects nested proxies without invoking traps or dropping fields', async () => {
  let inspected = 0;
  const wrap = value => new Proxy(value, {
    ownKeys() { inspected++; return []; },
    getPrototypeOf() { inspected++; return Object.prototype; },
  });
  const config = settings('unused');
  const env = wrap({ ...config.env, ALLOW_WRITES: 'false' });
  assert.throws(() => connect({ ...config, env }), { code: 'INVALID_REQUEST' });
  assert.throws(() => connect(config, wrap({})), { code: 'INVALID_REQUEST' });
  const db = connect(config, options);
  try {
    await assert.rejects(db.autocommit({ ...update, where: wrap(update.where) }), { code: 'INVALID_REQUEST' });
    await assert.rejects(db.call('read_rows', { table: 'orders', columns: wrap(['id']) }), { code: 'INVALID_REQUEST' });
    assert.equal(inspected, 0);
  } finally { await db.close(); }
});

test('private pipe, generic diagnostics and no replay on uncertain delivery', async t => {
  const dir = temporary(t);
  fs.copyFileSync(entry, path.join(dir, 'index.cjs'));
  fs.copyFileSync(path.join(path.dirname(entry), 'drivers.json'), path.join(dir, 'drivers.json'));
  fs.writeFileSync(path.join(dir, 'worker.py'), [
    'import json, os, sys',
    'assert sys.flags.isolated and sys.flags.dont_write_bytecode',
    'assert len(sys.argv) == 1 and "SODUWORK_DIRECT_KIT" not in os.environ',
    'request = json.load(sys.stdin)',
    'assert request["connection"] == {"provider":"sqlite","env":{"SQLITE_PATH":"synthetic-marker"}}',
    'with open("dispatches", "a") as out: out.write(request["action"] + "\\n")',
    'if request["action"] == "health":',
    '    print(json.dumps({"ok":False,"code":"NOT_ALLOWED","message":"synthetic-marker"}))',
    'else:',
    '    print("synthetic-marker", file=sys.stderr)',
    '    print("synthetic-marker")',
    '    sys.exit(1)',
  ].join('\n'));
  const sdk = require(path.join(dir, 'index.cjs'));
  const db = sdk.connect(settings('synthetic-marker'), options);
  for (const [run, code] of [[() => db.health(), 'NOT_ALLOWED'], [() => read(db), 'FAILED'],
    [() => db.autocommit(update), 'OUTCOME_UNKNOWN']]) {
    await assert.rejects(run(), error => error instanceof sdk.ConnectorError &&
      error.code === code && !String(error.stack).includes('synthetic-marker'));
  }
  assert.equal(fs.readFileSync(path.join(dir, 'dispatches'), 'utf8'), 'health\ncall\nautocommit\n');
});

test('a lost commit acknowledgement is never replayed or mistaken for rollback', async t => {
  const dir = temporary(t);
  fs.copyFileSync(entry, path.join(dir, 'index.cjs'));
  fs.copyFileSync(path.join(path.dirname(entry), 'drivers.json'), path.join(dir, 'drivers.json'));
  fs.writeFileSync(path.join(dir, 'worker.py'), [
    'import json, sys',
    'assert sys.argv[1:] == ["--transaction"]',
    'for seq, line in enumerate(sys.stdin):',
    '    request = json.loads(line)',
    '    assert request["seq"] == seq and ("connection" in request) == (seq == 0)',
    '    with open("dispatches", "a") as out: out.write(request["action"] + "\\n")',
    '    if request["action"] == "commit":',
    '        print("synthetic-marker", file=sys.stderr)',
    '        sys.exit(1)',
    '    print(json.dumps({"seq":seq, "ok":True, "value":None}), flush=True)',
  ].join('\n'));
  const sdk = require(path.join(dir, 'index.cjs'));
  const tx = await sdk.connect(settings('synthetic-marker'), options).begin();
  await assert.rejects(tx.commit(), error => error instanceof sdk.ConnectorError &&
    error.code === 'OUTCOME_UNKNOWN' && !String(error.stack).includes('synthetic-marker'));
  await assert.rejects(tx.commit(), { code: 'INVALID_REQUEST' });
  await tx.rollback();
  assert.equal(fs.readFileSync(path.join(dir, 'dispatches'), 'utf8'), 'begin\ncommit\n');
});

test('application owns save and cancellation and exposes only a business function to a plugin', integration, async t => {
  const { shippingService } = require(path.resolve(kit, 'example-app.cjs'));
  assert.deepEqual(await shippingService('/unused.db').submit(42, 'cancel'), { saved: false });
  const config = fixture(t);
  const app = shippingService(config.env.SQLITE_PATH, options.python);
  const db = connect(config, options);
  // The trusted caller binds the order, table and columns. The plugin receives
  // only a function for this order and cannot choose another record through it.
  const trackingPlugin = loadStatus => ({ async label() { return 'Order 42 • ' + await loadStatus(); } });
  const tracking = trackingPlugin(async () => (await read(db)).rows[0][0]);
  assert.deepEqual(await app.submit(42, 'cancel'), { saved: false });
  await assert.rejects(app.submit(42, 'delete'), /Invalid submission/);
  await assert.rejects(app.submit('42', 'save'), /Invalid submission/);
  assert.equal(await tracking.label(), 'Order 42 • pending');
  assert.deepEqual(await app.submit(42, 'save'), { saved: true });
  assert.equal(await tracking.label(), 'Order 42 • shipped');
});

test('query preflight is local, scoped and separate from a caller transaction', integration, async t => {
  const missing = path.join(temporary(t), 'never-opened.db');
  const sql = 'SELECT id FROM private_marker WHERE id = ?';
  for (const config of [
    settings(missing),
    { provider: 'mysql', env: { MYSQL_HOST: 'db.invalid', MYSQL_DATABASE: 'shop', MYSQL_USER: 'a', MYSQL_PASSWORD: 'fixture' } },
    { provider: 'postgres', env: { PG_HOST: 'db.invalid', PG_DATABASE: 'shop', PG_USER: 'a', PG_PASSWORD: 'fixture' } },
  ]) {
    const db = connect(config, options);
    const args = { sql, params: ['private_value'] };
    const result = db.validateQuery(args);
    args.params.length = 0;
    const dialect = db.driver;
    assert.deepEqual(await result, { ok: true, dialect, connectivityTested: false,
      verificationScope: dialect === 'sqlite' ? 'parameters' : 'compiled' });
    await assert.rejects(db.validateQuery(args), e => e.code === 'INVALID_REQUEST' && !/private_/.test(e.stack));
    await db.close();
    await assert.rejects(db.validateQuery(args), { code: 'CLOSED' });
  }
  assert.equal(fs.existsSync(missing), false);
  const db = connect(fixture(t), options);
  t.after(() => db.close());
  const tx = await db.begin();
  await tx.call('database_change', update);
  await assert.rejects(db.validateQuery({ sql }), { code: 'INVALID_REQUEST' });
  assert.deepEqual((await read(tx)).rows, [['已发货']]);
  await tx.rollback();
  assert.deepEqual((await read(db)).rows, [['pending']]);
});

test('SQL input errors stay distinct from failures after dispatch', integration, async t => {
  const db = connect(fixture(t), options);
  t.after(() => db.close());
  for (const [sql, params, code] of [
    ['SELECT status FROM orders WHERE id = :private_marker', [42], 'INVALID_REQUEST'],
    ['SELECT status FROM orders WHERE id = ?', [42, 'private_marker'], 'INVALID_REQUEST'],
    ['SELECT status FROM missing_private_marker WHERE id = ?', [42], 'FAILED'],
  ]) {
    await assert.rejects(db.call('query_sql', { sql, params }), error => {
      assert.equal(error.code, code);
      assert.doesNotMatch(error.stack, /private_marker/);
      return true;
    });
  }
  assert.deepEqual((await read(db)).rows, [['pending']]);
});

test('explicit single-change commits support insert, update and delete', integration, async t => {
  const config = fixture(t);
  const db = connect(config, options);
  config.env.SQLITE_PATH = '/unused.db';
  assert.equal((await db.health()).ok, true);
  const tools = await db.listTools();
  assert.ok(tools.some(tool => tool.name === 'read_rows'));
  const sqlTool = tools.find(tool => tool.name === 'query_sql').execution;
  assert.deepEqual(sqlTool.modes, ['call', 'transaction']);
  assert.equal(sqlTool.query.grammar, 'sqlite-select');
  assert.equal(sqlTool.query.placeholder, '?');
  assert.deepEqual(tools.find(tool => tool.name === 'read_rows').execution.modes, ['call', 'transaction']);
  const change = tools.find(tool => tool.name === 'database_change');
  assert.deepEqual(change.execution.operations.update, {
    modes: ['autocommit', 'transaction'], required: ['operation', 'table', 'values', 'where'], optional: [],
  });
  assert.deepEqual(change.execution.operations.drop_table.modes, ['autocommit']);
  for (const name of ['insert', 'update', 'delete'])
    assert.ok(change.inputSchema.properties.operation.enum.includes(name));
  const ids = await db.call('read_rows', { table: 'orders', columns: ['id', 'tracking'] });
  assert.deepEqual(ids.rows, [[42, '9223372036854775807']]);
  await assert.rejects(db.call('database_change', update), { code: 'INVALID_REQUEST' });
  const receipt = await db.autocommit({
    operation: 'insert', table: 'orders', values: { status: 'packed' },
  });
  assert.equal(receipt.inserted, 1);
  const where = { id: receipt.insertId };
  const status = async () => (await db.call('read_rows', { table: 'orders', where, columns: ['status'] })).rows;
  assert.deepEqual(await status(), [['packed']]);
  const request = { ...update, where, values: { status: 'processed' } };
  const pending = db.autocommit(request);
  request.values.status = 'unexpected';
  assert.equal((await pending).completed, true);
  assert.deepEqual(await status(), [['processed']]);
  const query = await db.call('query_sql', {
    sql: 'SELECT status FROM orders WHERE id = ?', params: [receipt.insertId],
  });
  assert.deepEqual(query.rows, [['processed']]);
  assert.equal((await db.autocommit({ operation: 'delete', table: 'orders', where })).completed, true);
  assert.deepEqual(await status(), []);
  await assert.rejects(db.call('unknown'), { code: 'INVALID_REQUEST' });
  await assert.rejects(db.autocommit({ ...update, confirmed: true }), { code: 'INVALID_REQUEST' });
  assert.deepEqual((await read(db)).rows, [['pending']]);
});

test('close discards a pending transaction and never disables another connection', integration, async t => {
  const config = fixture(t), db = connect(config, options), observer = connect(config, options);
  assert.deepEqual(db.capabilities(), { driver: 'sqlite', transactions: true, querySql: true, writes: 'explicit' });
  const tx = await db.begin();
  assert.equal((await tx.call('database_change', update)).pending, true);
  await db.close();
  await db.close();
  await assert.rejects(tx.commit(), { code: 'INVALID_REQUEST' });
  for (const call of [db.health, db.listTools, db.begin, () => db.autocommit(update), () => read(db)])
    await assert.rejects(call(), { code: 'CLOSED' });
  assert.throws(() => db.capabilities(), { code: 'CLOSED' });
  assert.deepEqual((await read(observer)).rows, [['pending']]);
  assert.equal((await observer.autocommit(update)).completed, true);
  await observer.close();
});

test('a caller can read pending changes in order and choose commit or rollback', integration, async t => {
  const db = connect(fixture(t), options);
  for (const end of ['rollback', 'commit']) {
    const tx = await db.begin();
    try {
      const request = { ...update, values: { status: 'packed' } };
      const insert = tx.call('database_change', { operation: 'insert', table: 'orders', values: { status: 'new' } });
      const query = { sql: 'SELECT status FROM orders WHERE id >= ? ORDER BY id', params: [42] };
      const before = tx.call('query_sql', query);
      const change = tx.call('database_change', request);
      const own = read(tx);
      const after = tx.call('query_sql', query);
      request.values.status = 'changed after dispatch';
      query.params[0] = 43;
      const [added, first, staged, rows, last] = await Promise.all([insert, before, change, own, after]);
      assert.deepEqual(first.rows, [['pending'], ['new']]);
      assert.deepEqual(last.rows, [['packed'], ['new']]);
      for (const result of [added, staged]) {
        assert.equal(result.pending, true);
        assert.equal(Object.hasOwn(result, 'completed'), false);
      }
      assert.equal(added.inserted, 1);
      assert.deepEqual(rows.rows, [['packed']]);
      assert.deepEqual((await read(db)).rows, [['pending']]);
      await tx[end]();
      await assert.rejects(tx.commit(), { code: 'INVALID_REQUEST' });
      await assert.rejects(read(tx), { code: 'INVALID_REQUEST' });
    } finally { await tx.rollback(); }
    const result = await db.call('read_rows', { table: 'orders', columns: ['status'], order_by: 'id' });
    assert.deepEqual(result.rows, end === 'commit' ? [['packed'], ['new']] : [['pending']]);
  }
});

test('failed pending SQL aborts a queued commit without exposing query details', integration, async t => {
  const db = connect(fixture(t), options);
  t.after(() => db.close());
  for (const [sql, params, code] of [
    ['SELECT status FROM orders WHERE id = ?', [42, 'private_marker'], 'INVALID_REQUEST'],
    ['SELECT status FROM missing_private_marker', [], 'FAILED'],
  ]) {
    const tx = await db.begin();
    await tx.call('database_change', update);
    await Promise.all([
      assert.rejects(tx.call('query_sql', { sql, params }), error => {
        assert.equal(error.code, code);
        assert.doesNotMatch(error.stack, /private_marker/);
        return true;
      }),
      assert.rejects(tx.commit(), { code: 'INVALID_REQUEST' }),
    ]);
    assert.deepEqual((await read(db)).rows, [['pending']]);
  }
});

test('one failed step cancels the entire transaction, including a queued commit', integration, async t => {
  const db = connect(fixture(t), options);
  for (const invalid of [{ operation: 'drop_table', table: 'orders' }, { ...update, where: { id: undefined } }]) {
    const tx = await db.begin();
    await tx.call('database_change', update);
    await Promise.all([
      assert.rejects(tx.call('database_change', invalid), { code: 'INVALID_REQUEST' }),
      assert.rejects(tx.commit(), { code: 'INVALID_REQUEST' }),
    ]);
    await tx.rollback();
    assert.deepEqual((await read(db)).rows, [['pending']]);
  }
});

test('a private transaction worker rolls back on EOF, a partial frame or an out-of-order commit', integration, async t => {
  const connection = fixture(t);
  const db = connect(connection, options);
  const requests = [
    { action: 'begin', seq: 0, connection },
    { action: 'call', seq: 1, tool: 'database_change', arguments: update },
  ].map(r => JSON.stringify(r) + '\n').join('');
  for (const extra of ['', '{"action":"commit","seq":2}', '{"action":"commit","seq":3}\n',
    '{"action":"commit","seq":2,"seq":2}\n', '{"action":"commit","seq":2,"connection":{}}\n']) {
    const raw = execFileSync(python, ['-I', '-B', path.join(kit, 'worker.py'), '--transaction'],
      { input: requests + extra, encoding: 'utf8', timeout: 10_000 });
    const replies = raw.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(replies[1].value.pending, true);
    if (extra) assert.equal(replies[2].code, 'INVALID_REQUEST');
    assert.deepEqual((await read(db)).rows, [['pending']]);
  }
});
