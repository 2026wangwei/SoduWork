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
  for (const guide of ['README.md', 'README.zh-CN.md']) {
    const quickStart = load(guide).toString();
    assert.match(quickStart, /node connector-sdk\/example\.cjs/);
    for (const [, file] of quickStart.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
      assert.ok(!file.startsWith('../') && fs.statSync(path.join(root, file)).isFile(), file);
    }
  }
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
  assert.deepEqual(JSON.parse(output).missing, [{ key: 'MYSQL_PASSWORD', secret: true }]);
});

test('offline field descriptions match each packaged database and the source checkout', () => {
  const checkout = require('./index.cjs');
  const databases = kit.drivers().filter(row => row.writes !== 'none');
  assert.equal(databases.length, 7);
  for (const { driver, fields } of databases) {
    const schema = kit.describeConnection(driver);
    assert.deepEqual(checkout.describeConnection(driver), schema);
    assert.equal(schema.driver, driver);
    assert.deepEqual(schema.fields.map(f => f.key), fields);
    const manifest = JSON.parse(load('connector-runtime/soduwork_connector/providers/' + driver + '.json'));
    const required = manifest.fields.filter(f => f.required).map(f => f.key);
    assert.deepEqual(kit.validateConfig(driver, {}), { ok: false, missing: required, invalid: [] });
    for (const [i, field] of schema.fields.entries()) {
      const source = manifest.fields[i];
      assert.equal(field.secret, source.secret);
      assert.equal(field.required, source.required);
      assert.equal(field.pattern, source.pattern);
      assert.equal(field.default, source.secret ? undefined : source.default);
      assert.equal(field.type, source.pattern === '^(true|false)$' ? 'boolean' : 'string');
      assert.equal('label' in field || 'example' in field, false);
    }
    schema.fields[0].required = false;
    schema.fields.pop();
    assert.deepEqual(kit.describeConnection(driver), checkout.describeConnection(driver));
  }
});

test('a planner can inspect a database without a connection, interpreter or child process', () => {
  const script = `
    const kit = require('.');
    const first = kit.describeTools('mysql');
    first[0].inputSchema.type = 'mutated';
    first.pop();
    process.stdout.write(JSON.stringify(kit.describeTools('mysql')));
  `;
  const result = execFileSync(process.execPath, ['--permission', '--allow-fs-read=' + root, '-e', script],
    { cwd: root, env: { SystemRoot: process.env.SystemRoot }, encoding: 'utf8' });
  const tools = JSON.parse(result);
  assert.equal(tools.length, 5);
  assert.equal(tools[0].inputSchema.type, 'object');
  for (const driver of ['mcp.http/1', 'rest.http/1', '__proto__', null, { toString() { throw Error(); } }])
    assert.throws(() => kit.describeTools(driver), { code: 'INVALID_REQUEST' });
});

test('only missing fields are requested, with no connectivity check or credential round trip', async () => {
  const draft = Object.freeze({ MYSQL_HOST: 'db.invalid', MYSQL_PORT: '', MYSQL_DATABASE: 'shop', MYSQL_USER: 'app' });
  assert.deepEqual(kit.validateConfig('mysql', draft), { ok: false, missing: ['MYSQL_PASSWORD'], invalid: [] });
  const mongo = { MONGO_HOST: 'db.invalid', MONGO_DATABASE: 'shop' };
  const examples = {
    mysql: { ...draft, MYSQL_PASSWORD: ' do not trim ' },
    postgres: { PG_HOST: '::1', PG_DATABASE: 'sales', PG_USER: 'reader', PG_PASSWORD: 'test' },
    sqlite: { SQLITE_PATH: '/not/opened.sqlite' },
    clickhouse: { CH_URL: 'https://db.invalid', CH_DATABASE: 'sample' },
    mongodb: { ...mongo, MONGO_SRV: 'true' },
    elasticsearch: { ES_URL: 'https://db.invalid:9200', ES_API_KEY: 'sample' },
    redis: { REDIS_HOST: 'cache.invalid', REDIS_PASSWORD: 'sample' },
  };
  for (const [provider, env] of Object.entries(examples)) {
    assert.deepEqual(kit.validateConfig(provider, env), { ok: true, missing: [], invalid: [] });
    // The packaged worker performs its own independent local validation.
    const db = kit.connect({ provider, env }, path.isAbsolute(python) ? { python } : {});
    try {
      const plan = kit.describeTools(provider);
      assert.deepEqual(plan, require('./index.cjs').describeTools(provider));
      const tools = await db.listTools();
      assert.ok(tools.length);
      assert.deepEqual(plan, tools.map(({ name, inputSchema, annotations, execution }, i) => ({
        name, description: plan[i].description, inputSchema, annotations, modes: execution.modes,
        ...(execution.operations && { operationModes: Object.fromEntries(
          Object.entries(execution.operations).map(([op, detail]) => [op, detail.modes])) }),
      })));
      assert.ok(tools.every((tool, index) => plan[index].description && tool.description.startsWith(plan[index].description)));
      tools[0].inputSchema.type = 'mutated';
      assert.equal((await db.listTools())[0].inputSchema.type, 'object');
    }
    finally { await db.close(); }
  }
  for (const [driver, env, key] of [
    ['mongodb', { ...mongo, MONGO_USER: 'app' }, 'MONGO_PASSWORD'],
    ['mongodb', { ...mongo, MONGO_PASSWORD: 'sample' }, 'MONGO_USER'],
    ['redis', { REDIS_HOST: 'cache.invalid', REDIS_USER: 'app' }, 'REDIS_PASSWORD'],
    ['elasticsearch', { ES_URL: 'https://db.invalid', ES_PASSWORD: 'sample' }, 'ES_USERNAME'],
  ]) assert.deepEqual(kit.validateConfig(driver, env), { ok: false, missing: [key], invalid: [] });
  for (const [driver, env, key] of [
    ['mysql', { ...examples.mysql, MYSQL_PORT: '65536' }, 'MYSQL_PORT'],
    ['clickhouse', { ...examples.clickhouse, CH_URL: 'https://db.invalid:0' }, 'CH_URL'],
    ['sqlite', { SQLITE_PATH: 'relative.sqlite' }, 'SQLITE_PATH'],
    ['mongodb', { ...mongo, MONGO_HOST: 'localhost', MONGO_SRV: 'true' }, 'MONGO_HOST'],
    ['redis', { ...examples.redis, REDIS_DB: '16' }, 'REDIS_DB'],
    ['redis', { ...examples.redis, REDIS_TLS: false }, 'REDIS_TLS'],
    ['postgres', { ...examples.postgres, PG_PASSWORD: 'x'.repeat(16385) }, 'PG_PASSWORD'],
  ]) assert.deepEqual(kit.validateConfig(driver, env), { ok: false, missing: [], invalid: [{ field: key, code: 'INVALID_VALUE' }] });
  for (const [driver, env, keys] of [
    ['mongodb', { ...examples.mongodb, MONGO_PORT: '28123' }, ['MONGO_SRV', 'MONGO_PORT']],
    ['postgres', { ...examples.postgres, LOCAL_TLS: 'true', DISABLE_TLS: 'true' }, ['LOCAL_TLS', 'DISABLE_TLS']],
    ['elasticsearch', { ...examples.elasticsearch, ES_PASSWORD: 'sample' }, ['ES_API_KEY', 'ES_PASSWORD']],
  ]) assert.deepEqual(kit.validateConfig(driver, env), {
    ok: false, missing: [], invalid: keys.map(field => ({ field, code: 'CONFLICT' })),
  });
});

test('offline diagnostics neither invoke user code nor echo unknown names or sensitive inputs', () => {
  const secret = randomBytes(24).toString('hex');
  let invoked = false;
  function trap() { invoked = true; throw Error(secret); }
  const draft = { REDIS_HOST: 'db.invalid', [secret]: secret, get REDIS_USER() { return trap(); },
    REDIS_PASSWORD: secret + '\n', ALLOW_WRITES: 'true' };
  assert.deepEqual(kit.validateConfig('redis', draft), {
    ok: false, missing: [], invalid: [{ field: null, code: 'UNKNOWN_FIELD' },
      { field: 'REDIS_USER', code: 'INVALID_VALUE' }, { field: 'REDIS_PASSWORD', code: 'INVALID_VALUE' }],
  });
  for (const driver of ['rest.http/1', 'mcp.http/1', '__proto__', secret, { toString: trap }]) {
    assert.throws(() => kit.describeConnection(driver), { code: 'INVALID_REQUEST' });
    assert.throws(() => kit.validateConfig(driver, {}), { code: 'INVALID_REQUEST' });
  }
  for (const input of [null, [], secret, new Proxy({}, { getPrototypeOf: trap, ownKeys: trap })]) {
    assert.throws(() => kit.validateConfig('sqlite', input), error => {
      assert.equal(error.code, 'INVALID_REQUEST');
      assert.ok(!error.stack.includes(secret));
      return true;
    });
  }
  assert.equal(invoked, false);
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
