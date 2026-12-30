'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { identity, backendAvailable } = require('./helpers/platform-session-fixture.cjs');
const local = require('../main/personal-connectors/index.cjs');
const runtime = require('../main/runner-runtime');
const grants = require('../main/pi-session/plugin-grant');
const files = require('../../skills/mcp-tools/scripts/lease-file.cjs');
const connectors = require('../main/conversation-connectors.cjs');

test('a database preflight rejects a different owner or an approval lease expiring during validation', async t => {
  const { grant } = require('../main/personal-connectors/lease.cjs');
  const actor = identity(), other = identity('two'), signal = new AbortController().signal;
  let time = Date.now(), calls = 0;
  t.mock.method(Date, 'now', () => time);
  const row = { name: 'Records', id: 'local-1', readRevision: 'v1', enabled: true, approved: true, writeTool: 'database_change' };
  const choice = { kind: 'personal', id: row.id, server: row.name, revision: row.readRevision,
    mode: 'confirm', writeTool: row.writeTool };
  const lease = grant({ async invoke() {
    calls++;
    time += 15 * 60 * 1000;
    return { valid: true };
  } }, actor, row, choice, 'a'.repeat(64));
  await assert.rejects(lease.validateChange(other, {}, signal));
  assert.equal(calls, 0);
  await assert.rejects(lease.validateChange(actor, {}, signal));
  await assert.rejects(lease.validateChange(actor, {}, signal));
  assert.equal(calls, 1);
});

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-personal-'));
  const app = { getPath: () => root };
  const state = { current: identity(), available: true };
  const safeStorage = { isEncryptionAvailable: () => state.available,
    encryptString: s => Buffer.from(s).map(b => b ^ 187), decryptString: b => b.map(x => x ^ 187).toString() };
  const settings = { app, safeStorage, identityOf: async () => state.current, ipcMain: { handle() {} } };
  const start = () => local.install(settings);
  const service = start();
  const dbFile = path.join(root, 'records.sqlite');
  const db = new DatabaseSync(dbFile);
  db.exec("CREATE TABLE items(id INTEGER PRIMARY KEY, title TEXT); INSERT INTO items VALUES (41, 'pending')");
  t.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const server = { id: 'local-1', name: 'Records', type: 'stdio', templateKey: 'connector-sqlite',
    approved: true, enabled: true, approvedTarget: 'connector-sqlite', tags: ['订单'],
    env: { SQLITE_PATH: dbFile, ALLOW_WRITES: 'true', DATA_WRITE_SCOPE: 'items' } };
  const manage = (action, args) => service.manage(state.current, action, args);
  return { ...settings, server, db, root, state, start, manage, service };
}

if (process.env.SODUWORK_TEST_PYTHON) {
  const spec = runtime.connectorRuntime;
  runtime.connectorRuntime = app => ({ ...spec(app), bin: process.env.SODUWORK_TEST_PYTHON });
}
const needsRunner = { skip: !backendAvailable() };

test('unavailable or broken key protection cannot persist a configuration or replace a working snapshot', async t => {
  const f = fixture(t);
  const { vault, locked } = require('../main/personal-connectors/vault.cjs');
  const owner = require('../main/platform-connections/runtime.cjs').connectionScope(f.state.current);
  const folder = path.join(f.root, 'platform-connections', 'personal');
  const file = path.join(folder, owner + '.bin');
  const store = vault(f);
  const state = store.read(owner);
  state.entries.push({ name: 'Fixture account', env: { PG_PASSWORD: 'synthetic-value', PG_HOST: 'fixture.invalid' } });
  const fail = () => { throw Error('private-keystore-detail'); };
  for (const broken of [
    { isEncryptionAvailable: fail },
    { getSelectedStorageBackend: fail },
    { getSelectedStorageBackend: () => 'basic_text' },
    ...process.platform === 'linux' ? [
      { getSelectedStorageBackend: () => 'unknown' },
      { getSelectedStorageBackend: () => 'gnome_libsecret',
        encryptString: value => Buffer.from('v10' + value), decryptString: bytes => bytes.subarray(3).toString() },
    ] : [],
    { encryptString: fail },
    { encryptString: () => Buffer.alloc(0) },
    { encryptString: value => Buffer.from(value), decryptString: bytes => bytes.toString() },
    { encryptString: value => Buffer.from(value, 'base64'), decryptString: bytes => bytes.toString('base64') },
    { decryptString: fail },
    { decryptString: () => Buffer.alloc(32).toString('base64') },
  ]) {
    const failing = vault({ ...f, safeStorage: { ...f.safeStorage, ...broken } });
    await assert.rejects(failing.save(owner, state), { message: locked });
    assert.equal(state.generation, '');
    assert.ok(!fs.existsSync(folder));
  }
  await store.save(owner, state);
  const original = fs.readFileSync(file, 'utf8');
  assert.deepEqual(Object.keys(JSON.parse(original)).sort(), ['data', 'iv', 'key', 'tag', 'version']);
  assert.doesNotMatch(original, /Fixture account|PG_PASSWORD|synthetic-value|fixture\.invalid/);
  assert.throws(() => vault({ ...f, safeStorage: { isEncryptionAvailable: fail } }).read(owner), { message: locked });
  const broken = vault({ ...f, safeStorage: { ...f.safeStorage, encryptString: () => Buffer.from('unusable') } });
  await assert.rejects(broken.update(owner, draft => { draft.entries = []; }), { message: locked });
  assert.deepEqual(fs.readdirSync(folder), [owner + '.bin']);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  assert.deepEqual(vault(f).read(owner), state);
});

test('an interrupted vault replacement leaves only recoverable encrypted state for the original account', async t => {
  const f = fixture(t);
  const { vault, locked } = require('../main/personal-connectors/vault.cjs');
  const { connectionScope } = require('../main/platform-connections/runtime.cjs');
  const owner = connectionScope(f.state.current);
  const store = vault(f);
  const current = store.read(owner);
  current.entries.push({ env: { PG_PASSWORD: 'original-private-value' } });
  await store.save(owner, current);
  const interrupted = store.read(owner);
  interrupted.entries[0].env.PG_PASSWORD = 'updated-private-value';
  let staged;
  const rename = t.mock.method(fs, 'renameSync', source => {
    staged = fs.readFileSync(source, 'utf8');
    throw Error('private-system-diagnostic');
  });
  await assert.rejects(store.save(owner, interrupted), { message: locked });
  rename.mock.restore();
  assert.ok(staged);
  assert.doesNotMatch(staged, /private-value|PG_PASSWORD/);
  const folder = path.join(f.root, 'platform-connections', 'personal');
  assert.deepEqual(fs.readdirSync(folder), [owner + '.bin']);
  f.state.available = false;
  assert.throws(() => vault(f).read(owner), { message: locked });
  f.state.available = true;
  f.state.current = identity('two');
  await assert.rejects(vault(f).save(owner, interrupted), /切换/);
  assert.deepEqual(vault(f).read(connectionScope(f.state.current)).entries, []);
  f.state.current = identity();
  assert.deepEqual(vault(f).read(owner), current);
});

test('desktop account vault survives restart, masks credentials and isolates changes', needsRunner, async t => {
  const f = fixture(t);
  const server = { id: 'http-1', name: 'Inbox', type: 'http', enabled: true, approved: true,
    approvedTarget: 'https://fixture.invalid/mcp', url: 'https://fixture.invalid/mcp',
    headers: { Authorization: 'Bearer private-fixture' } };
  const first = await f.manage('save', { server });
  const [row] = first.personal;
  assert.equal(row.storage, 'local');
  assert.equal(row.headers.Authorization, '••••');
  const folder = path.join(f.root, 'platform-connections', 'personal');
  const [file] = fs.readdirSync(folder);
  const encoded = fs.readFileSync(path.join(folder, file), 'utf8');
  assert.doesNotMatch(encoded, /Inbox|fixture|Bearer|Authorization/);
  assert.deepEqual(await f.start().manage(identity('renewed'), 'list'), first);
  f.state.available = false;
  await assert.rejects(f.manage('list'), /存储/);
  f.state.available = true;
  f.state.current = identity('two');
  assert.deepEqual((await f.manage('list')).personal, []);
  await assert.rejects(f.service.manage(identity(), 'list'), /切换/);
  f.state.current = identity();
  const target = 'https://other.invalid/mcp';
  await assert.rejects(f.manage('save', { server: { ...row, url: target, approvedTarget: target }, original: row }));
  await f.manage('tags', { id: row.id, tags: ['测试'], originalTags: [] });
  await assert.rejects(f.manage('save', { server: row, original: row }), /刷新/);
  await f.manage('name', { id: row.id, name: 'Drafts', originalName: row.name });
  await f.manage('delete', { id: row.id });
  assert.deepEqual((await f.manage('list')).personal, []);
  const vault = path.join(folder, file);
  const packet = JSON.parse(fs.readFileSync(vault));
  packet.data = 'AAAA' + packet.data.slice(4);
  fs.writeFileSync(vault, JSON.stringify(packet));
  await assert.rejects(f.manage('list'), /存储/);
});

async function databaseTurns(t, f, approve = () => true) {
  const { server } = f;
  const probe = await f.manage('probe', { server });
  assert.equal(probe.verificationScope, 'file');
  await f.manage('save', { server });
  const [row] = local.localRows(identity());
  assert.equal(row.writeTool, server.env.ALLOW_WRITES === 'true' ? 'database_change' : '');
  assert.ok(!JSON.stringify(row).includes(f.root));
  const requests = [], approvals = [];
  const resolve = connectors.resolver({ app: f.app, identity: identity(), identityOf: f.identityOf,
    allowed: true, ref: 'private', sessionId: () => 'local-chat', platformList: async () => ({ ok: true, items: [] }),
    fetchPolicy: async () => ({ ok: true, skills: [{ name: 'mcp-tools' }], enabled: ['mcp-tools'] }),
    fetchImpl: async (url, opts) => {
      requests.push([new URL(url).pathname, opts.method, !!opts.body]);
      assert.equal(opts.method, 'GET');
      return Response.json({ company: [], personal: [], conversationReads: 1 });
    },
    interact: async question => {
      if (question.kind === 'select') return { action: 'select', key: '0' };
      approvals.push(question);
      return { action: approve(question) ? 'approve' : 'cancel' };
    } });
  async function turn(text, submissionId) {
    const a = await resolve({ text, submissionId });
    t.after(a.cleanup);
    assert.deepEqual(a.servers, [server.name], a.guide.slice(0, 180));
    assert.ok(!a.guide.includes(f.root + '/records.sqlite'));
    const handle = JSON.parse(a.guide.match(/--config (".*?") list/)[1]);
    const lease = files.load(handle).servers[grants.SERVER_NAME];
    return async (tool, input = {}) => {
      const body = { jsonrpc: '2.0', id: 7, method: 'tools/call',
        params: { name: tool ? 'plugin_mcp_call' : 'plugin_mcp_list',
          arguments: { server: server.name, tool, arguments: input } } };
      const response = await fetch(lease.url, { method: 'POST', headers: lease.headers, body: JSON.stringify(body) });
      return (await response.json()).result;
    };
  }
  return { turn, approvals, requests };
}

test('a personal SQLite lease supports scoped SQL without granting writes or leaking the connection', needsRunner, async t => {
  const f = fixture(t);
  f.server.env = { SQLITE_PATH: f.server.env.SQLITE_PATH, SQL_QUERY_TABLES: 'items,labels', ALLOW_WRITES: 'false' };
  f.db.exec("CREATE TABLE labels(item_id INTEGER, title TEXT); INSERT INTO labels VALUES(41,'region'); CREATE TABLE hidden(id INTEGER)");
  const { turn, approvals } = await databaseTurns(t, f);
  const query = await turn('使用 #订单 的 SQLite 数据库自定义 SQL 查询订单统计', 'report');
  const list = await query();
  assert.equal(list.isError, false, list.content[0].text);
  const tool = JSON.parse(list.content[0].text).tools.find(item => item.name === 'query_sql');
  assert.equal(tool.annotations.readOnlyHint, true);
  assert.doesNotMatch(list.content[0].text, /items,labels|records\.sqlite|database_change/);
  const sql = 'WITH active AS (SELECT id FROM items WHERE title = ?)\n' +
    'SELECT l.title, COUNT(*) AS amount FROM active a JOIN labels l ON l.item_id = a.id GROUP BY l.title';
  const result = await query('query_sql', { sql, params: ['pending'] });
  assert.equal(result.isError, false, result.content[0].text);
  assert.deepEqual(JSON.parse(result.content[0].text).result,
    { columns: ['title', 'amount'], rows: [['region', 1]], truncated: false });
  for (const sql of ['SELECT COUNT(*) FROM hidden', 'DELETE FROM items']) {
    const denied = await query('query_sql', { sql });
    assert.equal(denied.isError, true);
    assert.ok(!denied.content[0].text.includes(f.root));
  }
  assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM items').get().count, 1);
  assert.deepEqual(approvals, []);
  const [prior] = local.localRows(identity());
  const [original] = (await f.manage('list')).personal;
  const server = { ...f.server, env: { ...f.server.env } };
  delete server.env.SQL_QUERY_TABLES;
  await f.manage('save', { server, original });
  const previous = { kind: 'personal', mode: 'read', id: prior.id, server: prior.name, revision: prior.readRevision };
  await assert.rejects(f.service.invoke(identity(), previous, { action: 'call', tool: 'query_sql',
    arguments: { sql, params: ['pending'] } }));
  const [fresh] = local.localRows(identity());
  assert.notEqual(fresh.readRevision, prior.readRevision);
  const tools = await f.service.invoke(identity(), { ...previous, revision: fresh.readRevision }, { action: 'list' });
  assert.ok(tools.tools.some(item => item.name === 'read_rows'));
  assert.ok(!tools.tools.some(item => item.name === 'query_sql'));
});

test('a real SQLite lease advertises only granted changes and rejects other operations before confirmation', needsRunner, async t => {
  const f = fixture(t);
  delete f.server.env.DATA_WRITE_SCOPE;
  Object.assign(f.server.env, { DATA_INSERT_SCOPE: 'items', DATA_UPDATE_SCOPE: 'items' });
  f.db.exec('CREATE TABLE other(id INTEGER PRIMARY KEY, title TEXT)');
  const { turn, approvals } = await databaseTurns(t, f);
  const insert = await turn('在 #订单 的 SQLite 数据库 items 表新增一条记录', 'add');
  const list = await insert();
  assert.equal(list.isError, false, list.content[0].text);
  const { tools } = JSON.parse(list.content[0].text);
  const change = tools.find(tool => tool.name === 'database_change');
  assert.deepEqual(change.inputSchema.properties.operation.enum, ['insert', 'update']);
  assert.ok(!tools.some(tool => tool.name === 'insert_row'));
  const args = { operation: 'insert', table: 'items', values: { title: 'added' } };
  const added = await insert('database_change', args);
  assert.equal(added.isError, false, added.content[0].text);
  const update = await turn('将 #订单 的 SQLite 数据库 items 表的记录修改为 done', 'edit');
  const edited = await update('database_change', {
    operation: 'update', table: 'items', where: { id: 42 }, values: { title: 'done' },
  });
  assert.equal(edited.isError, false, edited.content[0].text);
  assert.equal(approvals.length, 2);
  for (const [id, proposal] of [
    ['remove', { operation: 'delete', table: 'items', where: { id: 42 } }],
    ['ddl', { operation: 'drop_table', table: 'items' }],
    ['outside', { ...args, table: 'other' }],
  ]) {
    const call = await turn('修改 #订单 的 SQLite 数据库 items 表记录', id);
    const result = await call('database_change', proposal);
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /未执行/);
    assert.equal(approvals.length, 2);
  }
  assert.equal(f.db.prepare('SELECT title FROM items WHERE id=42').get().title, 'done');
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM other').get().n, 0);
});

test('explicit SQLite DML goes through the real lease, preflight, approval and transaction', needsRunner, async t => {
  const f = fixture(t);
  f.db.exec('CREATE UNIQUE INDEX unique_title ON items(title)');
  delete f.server.env.DATA_WRITE_SCOPE;
  Object.assign(f.server.env, { DATA_INSERT_SCOPE: 'items', DATA_UPDATE_SCOPE: 'items', DATA_DELETE_SCOPE: 'items' });
  let approve = false;
  const { turn, approvals } = await databaseTurns(t, f, () => approve);
  const inspect = () => f.db.prepare('SELECT title FROM items ORDER BY id').all().map(row => row.title);
  const statement = 'SQLite 执行 INSERT INTO items (title) VALUES (?) 参数 ["Ａ区"]';
  const change = { operation: 'insert', table: 'items', values: { title: 'Ａ区' } };
  const tool = 'database_change';
  const cancel = await turn(statement, 'skip');
  assert.equal((await cancel(tool, change)).isError, true);
  assert.equal(approvals.length, 1);
  assert.deepEqual(inspect(), ['pending']);
  approve = true;
  assert.equal((await cancel(tool, change)).isError, true);
  const add = await turn(statement, 'insert');
  assert.equal((await add(tool, { ...change, values: { ...change.values, title: 'A区' } })).isError, true);
  assert.equal((await add('insert_row', { table: 'items', values: change.values })).isError, true);
  assert.equal((await add('read_rows', { table: 'items' })).isError, true);
  assert.equal(approvals.length, 1);
  const inserted = await add(tool, change);
  assert.equal(inserted.isError, false, inserted.content[0].text);
  assert.deepEqual(inspect(), ['pending', 'Ａ区']);
  assert.equal((await add(tool, change)).isError, true);
  assert.equal(approvals.length, 2);
  const update = async title => {
    const call = await turn('SQLite 执行 UPDATE items SET title=? WHERE id=? 参数 ' + JSON.stringify([title, 42]), 'edit-' + title);
    return call(tool, { operation: 'update', table: 'items', values: { title }, where: { id: 42 } });
  };
  assert.equal((await update('pending')).isError, true);
  assert.deepEqual(inspect(), ['pending', 'Ａ区']);
  assert.equal((await update('final')).isError, false);
  assert.deepEqual(inspect(), ['pending', 'final']);
  const offScope = await turn('SQLite 执行 DELETE FROM other WHERE id=? 参数 [42]', 'denied');
  assert.equal((await offScope(tool, { operation: 'delete', table: 'other', where: { id: 42 } })).isError, true);
  assert.equal(approvals.length, 4);
  const remove = await turn('SQLite 执行 DELETE FROM items WHERE id=? 参数 [42]', 'remove');
  assert.equal((await remove(tool, { operation: 'delete', table: 'items', where: { id: 42 } })).isError, false);
  assert.deepEqual(inspect(), ['pending']);
  assert.equal(approvals.length, 5);
  for (const question of approvals) {
    assert.equal(question.previewFormat, 'sql');
    assert.match(question.preview, /直接影响 1 行/);
    assert.doesNotMatch(question.preview, /records\.sqlite|SQLITE_PATH|参数 \[/);
  }
});

test('a real Runner reads SQLite through the turn lease and durably fences a confirmed write', needsRunner, async t => {
  const f = fixture(t);
  const { turn, requests, approvals } = await databaseTurns(t, f);
  const read = await turn('查询 #订单 的 SQLite 数据库 items 表前十条记录', 'first');
  const list = await read();
  assert.equal(list.isError, false);
  assert.doesNotMatch(list.content[0].text, /database_change|query_sql/);
  const update = { operation: 'update', table: 'items', values: { title: 'done' }, where: { id: 41 } };
  assert.equal((await read('database_change', update)).isError, true);
  const found = await read('read_rows', { table: 'items', limit: 1 });
  assert.equal(found.isError, false, found.content[0].text);
  const change = await turn('将第一条记录的 title 修改为 done', 'second');
  assert.equal((await change('database_change', { ...update, where: { id: 1 } })).isError, true);
  assert.equal(approvals.length, 0);
  const done = await change('database_change', update);
  assert.equal(done.isError, false, done.content[0].text);
  assert.equal(approvals.length, 1);
  assert.equal(f.db.prepare('SELECT title FROM items WHERE id=41').get().title, 'done');
  assert.equal((await change('database_change', update)).isError, true);
  const [fresh] = local.localRows(identity());
  const choice = { kind: 'personal', mode: 'confirm', server: fresh.name, id: fresh.id, revision: fresh.readRevision,
    provider: 'sqlite', writeTool: 'database_change' };
  const { operationId } = require('../main/conversation/connector-write.cjs');
  const owner = require('../main/platform-connections/runtime.cjs').scope(identity());
  await assert.rejects(f.start().invoke(identity(), choice, { action: 'call', tool: 'database_change', confirmed: true,
    operationId: operationId(owner, identity().clientId, 'second'), arguments: update }));
  await f.manage('selection', { changes: [{ kind: 'personal', id: fresh.id, enabled: false }] });
  await assert.rejects(f.service.invoke(identity(), choice, { action: 'list' }));
  assert.ok(requests.length && requests.every(([url, method, body]) => url === '/api/v1/mcp-servers' && method === 'GET' && !body));
});

test('a delayed personal probe cannot report success after its connection was removed', async t => {
  const f = fixture(t);
  const entered = Promise.withResolvers();
  const result = Promise.withResolvers();
  const run = async (_app, { action, spec }) => {
    if (action === 'prepare') return { spec, view: { id: spec.id, canDelete: true }, summary: { readRevision: 'revision' } };
    assert.equal(action, 'probe');
    entered.resolve();
    return result.promise;
  };
  const service = local.install({ ...f, run });
  const manage = (action, input) => service.manage(identity(), action, input);
  await manage('save', { server: f.server });
  const pending = manage('probe', { server: f.server });
  await entered.promise;
  await manage('delete', { id: f.server.id });
  result.resolve({ ok: true });
  await assert.rejects(pending, /刷新/);
  assert.deepEqual((await manage('list')).personal, []);
});

test('masked credentials require the same MySQL target and a single transport', needsRunner, async t => {
  const f = fixture(t);
  const key = 'connector-mysql';
  const server = { id: 'db-1', name: 'Orders', type: 'stdio', templateKey: key, approvedTarget: key,
    approved: true, enabled: true, env: { MYSQL_HOST: 'db.invalid', MYSQL_DATABASE: 'sample',
      MYSQL_USER: 'sample', MYSQL_PASSWORD: 'synthetic-value' } };
  const [row] = (await f.manage('save', { server })).personal;
  assert.equal(row.env.MYSQL_PASSWORD, '••••');
  const folder = path.join(f.root, 'platform-connections', 'personal');
  const [file] = fs.readdirSync(folder);
  const record = fs.readFileSync(path.join(folder, file), 'utf8');
  assert.doesNotMatch(record, /MYSQL_|db\.invalid|Orders|sample|synthetic-value/);
  const restarted = f.start();
  assert.deepEqual(restarted.list(identity()), [row]);
  const [summary] = restarted.list(identity(), true);
  for (const key of ['MYSQL_HOST', 'MYSQL_DATABASE', 'MYSQL_USER', 'MYSQL_PASSWORD'])
    assert.equal(summary.env[key], '••••');
  assert.doesNotMatch(JSON.stringify(summary), /db\.invalid|sample|synthetic-value/);
  const updated = { ...row, name: 'Orders 2' };
  await f.manage('preflight', { server: updated });
  await assert.rejects(f.manage('preflight', { server: { ...updated,
    env: { ...row.env, MYSQL_HOST: 'other.invalid' } } }));
  await assert.rejects(f.manage('preflight', { server: { ...updated, apiDefinition: { tools: [] } } }));
  const clock = { id: row.id, name: row.name, type: 'stdio', templateKey: 'mcp-time', approved: true,
    approvedTarget: 'mcp-time', enabled: false };
  await assert.rejects(f.manage('save', { server: clock, original: row }));
  const saved = await f.manage('save', { server: updated, original: row });
  assert.equal(saved.personal[0].name, updated.name);
});

test('only the first instance of each built-in is protected against removal', needsRunner, async t => {
  const f = fixture(t);
  for (const id of ['clock-a', 'clock-b']) {
    await f.manage('save', { server: { id, name: id, type: 'stdio', templateKey: 'mcp-time',
      approvedTarget: 'mcp-time', approved: true, enabled: false } });
  }
  const [primary, extra] = (await f.manage('list')).personal;
  assert.equal(primary.canDelete, false);
  assert.equal(extra.canDelete, true);
  await assert.rejects(f.manage('delete', { id: primary.id }));
  assert.deepEqual((await f.manage('delete', { id: extra.id, original: extra })).personal, [primary]);
});

test('personal HTTP MCP requires user selection and a live non-destructive read declaration', needsRunner, async t => {
  const f = fixture(t);
  const calls = [];
  let readOnlyHint = true;
  const listener = require('node:http').createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    if (!raw) return res.writeHead(204).end();
    const { id, method, params } = JSON.parse(raw);
    if (method === 'notifications/initialized') return res.writeHead(202).end();
    const read = { name: 'search', inputSchema: { type: 'object' }, annotations: { readOnlyHint } };
    const catalog = [read, { ...read, name: 'other' }, { ...read, name: 'remove',
      annotations: { readOnlyHint: true, destructiveHint: true } }];
    if (method === 'tools/call') calls.push(params.name);
    const result = method === 'initialize' ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} },
      serverInfo: { name: 'fixture', version: '1' } } : method === 'tools/list' ? { tools: catalog } :
      { content: [{ type: 'text', text: 'found' }] };
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, result }));
  });
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  t.after(() => listener.close());
  const url = 'http://127.0.0.1:' + listener.address().port + '/mcp';
  const server = { id: 'custom', name: 'Search', url, approvedTarget: url, approved: true, type: 'http', enabled: true };
  assert.equal((await f.manage('probe', { server })).requiresReadTools, true);
  await assert.rejects(f.manage('save', { server: { ...server, apiDefinition: { tools: [] } } }));
  server.enabledTools = ['search'];
  assert.equal((await f.manage('probe', { server })).ok, true);
  const [saved] = (await f.manage('save', { server })).personal;
  const choice = { id: server.id, server: server.name, revision: saved.localRevision, mode: 'read' };
  const call = tool => f.service.invoke(identity(), choice, { action: 'call', tool, arguments: {} });
  await call('search');
  await assert.rejects(call('other'));
  await assert.rejects(call('remove'));
  readOnlyHint = false;
  await assert.rejects(call('search'));
  assert.deepEqual(calls, ['search']);
});
