'use strict';

const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'direct kit ')));
const root = path.join(dir, 'release');
const python = process.env.SODUWORK_DIRECT_PYTHON || (process.platform === 'win32' ? 'python.exe' : 'python3');
const py = (...args) => execFileSync(python, ['-I', '-B', '-S', ...args], { cwd: dir, timeout: 30000 });
const load = name => fs.readFileSync(path.join(root, name));
const example = name => load('connector-network-runtime/examples/' + name + '.json');
let kit;

before(() => {
  py(path.join(__dirname, 'build.py'), 'first.zip');
  py('-m', 'zipfile', '-e', 'first.zip', root);
  kit = require(root);
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('the two independent components keep their contents and versions in a reproducible kit', () => {
  py(path.join(__dirname, 'build.py'), 'second.zip');
  assert.deepEqual(fs.readFileSync(path.join(dir, 'first.zip')), fs.readFileSync(path.join(dir, 'second.zip')));
  for (const [folder, version] of Object.entries(JSON.parse(load('versions.json')))) {
    assert.equal(JSON.parse(load(folder + '/package.json')).version, version);
    assert.ok(require(path.join(root, folder)).connect);
  }
  for (const line of load('SHA256SUMS').toString().trimEnd().split('\n')) {
    const [digest, name] = line.split('  ');
    assert.equal(createHash('sha256').update(load(name)).digest('hex'), digest);
    assert.doesNotMatch(name, /\.env$|host_database_policy|host_query|test_live|entitlements|package-lock/);
  }
  const output = execFileSync(process.execPath, ['--no-global-search-paths', 'connector-sdk/example.cjs'],
    { cwd: root, encoding: 'utf8', timeout: 15000 });
  assert.equal(JSON.parse(output).verification, 'configuration');
});

test('all nine driver profiles agree with their runtime and keep account data private', async () => {
  const profiles = kit.drivers();
  assert.equal(profiles.length, 9);
  assert.equal(new Set(profiles.map(x => x.driver)).size, profiles.length);
  const credential = randomBytes(24).toString('hex');
  for (const { fields, ...capabilities } of profiles) {
    const { driver } = capabilities;
    assert.ok(!fields.some(key => /SCOPE|ALLOWED|ALLOW_WRITES|READ_TABLES/.test(key)));
    let settings;
    if (driver === 'rest.http/1') {
      settings = { credential, target: 'https://schedule.invalid', declaration: example('observatory.connector') };
    } else if (driver === 'mcp.http/1') {
      settings = { credential, target: 'https://archive.invalid/mcp', declaration: example('observations.mcp.connector'),
        catalog: example('observations.tool.example'), mirrors: { list_observations: { limit: 'Limit' } } };
    } else {
      settings = { provider: driver, env: {} };
    }
    const db = kit.connect(settings);
    assert.deepEqual(db.capabilities(), capabilities);
    assert.equal(db.driver, driver);
    if (capabilities.writes === 'none') {
      const tools = await db.listTools();
      assert.ok(tools.length && tools.every(t => t.annotations.readOnlyHint));
      assert.equal((await db.health()).connectivityTested, false);
      assert.equal(db.begin, undefined);
      assert.equal(JSON.stringify([db, tools, capabilities]).includes(credential), false);
    }
    await db.close();
    await assert.rejects(db.listTools(), { code: 'CLOSED' });
  }
  profiles[0].fields.length = 0;
  assert.ok(kit.drivers()[0].fields.length > 0);
});

test('no ambiguous routing, fallback, implicit authorization or transaction from a model', () => {
  const db = { provider: 'sqlite', env: { SQLITE_PATH: '/unused.db' } };
  for (const settings of [{}, null, { ...db, declaration: example('observatory.connector') },
    { ...db, provider: 'unknown' }, { ...db, confirmed: true }, { ...db, env: { ALLOW_WRITES: 'true' } },
    { ...db, env: { HOST_APPROVED: 'yes' } }, { ...db, transaction: 'current' }]) {
    assert.throws(() => kit.connect(settings), { code: 'INVALID_REQUEST' });
  }
});

test('portable transaction flow from a clean directory with no host runtime', async () => {
  const file = path.join(dir, 'orders.sqlite');
  py('-c', "import sqlite3,sys; sqlite3.connect(sys.argv[1]).executescript(" +
    "\"CREATE TABLE orders(id INTEGER PRIMARY KEY, status TEXT); INSERT INTO orders VALUES (1,'open');\")", file);
  const app = kit.connect({ provider: 'sqlite', env: { SQLITE_PATH: file } },
    path.isAbsolute(python) ? { python } : {});
  const change = { operation: 'update', table: 'orders', where: { id: 1 }, values: { status: 'done' } };
  try {
    assert.equal((await app.health()).connectivityTested, true);
    const write = (await app.listTools()).find(t => t.name === 'database_change');
    assert.deepEqual(write.execution.operations.update.modes, ['autocommit', 'transaction']);
    assert.deepEqual(write.execution.operations.create_table.modes, ['autocommit']);
    await assert.rejects(app.call('database_change', change), { code: 'INVALID_REQUEST' });
    const tx = await app.begin();
    assert.equal((await tx.call('database_change', change)).pending, true);
    await tx.rollback();
    assert.deepEqual((await app.call('read_rows', { table:'orders' })).rows, [[1,'open']]);
    await app.autocommit(change);
    assert.deepEqual((await app.call('query_sql', {
      sql: 'SELECT status FROM orders WHERE id = ?', params: [1],
    })).rows, [['done']]);
  } finally { await app.close(); }
});
