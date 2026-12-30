'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash, randomBytes } = require('node:crypto');
const dns = require('node:dns');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { test, before, after } = require('node:test');

const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'network connector ')));
const kit = process.env.SODUWORK_NETWORK_KIT || path.join(temp, 'unpacked');
const python = process.env.SODUWORK_DIRECT_PYTHON || (process.platform === 'win32' ? 'python.exe' : 'python3');
const py = (...args) => execFileSync(python, ['-I', '-B', '-S', ...args], { cwd: temp, timeout: 15000, stdio: 'pipe' });
const build = name => py(path.join(__dirname, 'build.py'), name);
const read = name => fs.readFileSync(path.join(kit, name));
const json = data => Buffer.from(JSON.stringify(data));
const fixture = name => read('examples/' + name + '.json');
let connect, ConnectorError, tls;

before(() => {
  build('first.zip');
  if (!process.env.SODUWORK_NETWORK_KIT) py('-m', 'zipfile', '-e', 'first.zip', kit);
  ({ connect, ConnectorError } = require(kit));
});

after(() => fs.rmSync(temp, { recursive: true, force: true }));

function settings(rpc = false) {
  const credential = randomBytes(24).toString('hex');
  return rpc ? {
    credential, declaration: fixture('observations.mcp.connector'), target: 'https://archive.invalid/mcp',
    catalog: fixture('observations.tool.example'), mirrors: { list_observations: { limit: 'Limit' } },
  } : { credential, declaration: fixture('observatory.connector'), target: 'https://schedule.invalid' };
}

function fault(code, secret) {
  return error => error instanceof ConnectorError && error.code === code &&
    !String(error.stack).includes(secret) && !JSON.stringify(error).includes(secret) &&
    !String(error.stack).includes('.invalid') && !error.cause;
}

function certificate() {
  if (tls) return tls;
  fs.writeFileSync(path.join(temp, 'fixture.cnf'), [
    '[req]', 'distinguished_name = dn', 'x509_extensions = v3', 'prompt = no',
    '[dn]', 'CN = schedule.invalid', '[v3]', 'subjectAltName = DNS:schedule.invalid,DNS:archive.invalid',
  ].join('\n') + '\n');
  execFileSync('openssl', ['req', '-x509', '-nodes', '-newkey', 'rsa:2048', '-days', '1',
    '-keyout', 'fixture.key', '-out', 'fixture.crt', '-config', 'fixture.cnf'], {
    cwd: temp, timeout: 15000, stdio: 'pipe',
  });
  tls = { cert: fs.readFileSync(path.join(temp, 'fixture.crt')), key: fs.readFileSync(path.join(temp, 'fixture.key')) };
  return tls;
}

// Only the test intercepts DNS, port and trust root. Real HTTPS sockets and
// all protocol, certificate, size and response checks remain in use.
async function loopback(t, respond) {
  const records = [];
  const server = https.createServer(certificate(), async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const record = { method: req.method, headers: req.headers, url: req.url, body: body ? JSON.parse(body) : null };
    records.push(record);
    res.setHeader('Content-Type', 'application/json');
    respond(record, res);
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  const original = https.request;
  t.mock.method(https, 'request', (url, options, cb) => {
    assert.ok(['schedule.invalid', 'archive.invalid'].includes(url.hostname));
    assert.equal(options.rejectUnauthorized, true);
    assert.equal(options.agent, false);
    assert.equal(typeof options.lookup, 'function');
    assert.equal(options.headers.Authorization, undefined);
    const lookup = (_name, opts, done) => process.nextTick(() => opts.all
      ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4));
    return original(url, { ...options, lookup, port: server.address().port, ca: tls.cert }, cb);
  });
  return records;
}

function schedule() {
  return { windows: [{ windowId: 'private-id', observer: 'private-name', dome: 'A', minutes: 40, available: true }] };
}

function rpcResult(body, catalog) {
  const result = { resultType: 'complete', ttlMs: 0, cacheScope: 'private' };
  if (body.method === 'server/discover') {
    result.capabilities = { tools: {} };
    result.supportedVersions = ['2026-07-28'];
  } else if (body.method === 'tools/list') result.tools = [catalog];
  else result.structuredContent = { observations: [{ id: 23, station: 'Summit', status: 'open' }] };
  return { id: body.id, jsonrpc: '2.0', result };
}

test('reproducible directory and archive include pinned validation dependencies and no host policy', () => {
  build('second.zip');
  assert.deepEqual(fs.readFileSync(path.join(temp, 'first.zip')), fs.readFileSync(path.join(temp, 'second.zip')));
  assert.throws(() => build('second.zip'));
  build('directory');
  assert.throws(() => build('directory'));
  const sums = read('SHA256SUMS');
  assert.deepEqual(sums, fs.readFileSync(path.join(temp, 'directory', 'SHA256SUMS')));
  const names = new Set();
  for (const row of sums.toString().trimEnd().split('\n')) {
    const [digest, name] = row.split('  ');
    names.add(name);
    assert.equal(createHash('sha256').update(read(name)).digest('hex'), digest);
    assert.doesNotMatch(name, /(?:\.env|\.test\.|policy|binding-host|local-read|local-account|read-host|recipient-|electron)/i);
  }
  for (const dep of ['ajv', 'fast-uri', 'fast-deep-equal', 'json-schema-traverse', 'require-from-string']) {
    assert.ok([...names].some(name => name.toLowerCase() === 'client/node_modules/' + dep + '/license'));
  }
  assert.equal(JSON.parse(read('package.json')).scripts, undefined);
  const output = execFileSync(process.execPath, ['--no-global-search-paths', path.join(kit, 'example.cjs')], {
    cwd: temp, encoding: 'utf8', timeout: 15000,
  });
  assert.match(output, /find_sky_windows.*No request sent/);
  assert.match(output, /list_observations.*No request sent/);
});

test('discovery and health are local, stable and do not reveal credentials or private fields', async t => {
  const request = t.mock.method(https, 'request', () => { throw Error(); });
  for (const rpc of [false, true]) {
    const config = settings(rpc);
    const connection = connect(config);
    assert.equal(connection.driver, rpc ? 'mcp.http/1' : 'rest.http/1');
    assert.equal(Object.isFrozen(connection), true);
    const health = await connection.health();
    const [tool] = await connection.listTools();
    assert.equal(health.connectionState, 'configured');
    assert.equal(health.connectivityTested, false);
    assert.equal(health.authenticationTested, false);
    assert.equal(tool.annotations.readOnlyHint, true);
    const visible = tool.outputSchema.properties.rows.items.properties;
    assert.deepEqual(Object.keys(visible), rpc ? ['status', 'station'] : ['dome', 'minutes', 'available']);
    if (rpc) assert.equal(tool.inputSchema.properties.limit.maximum, 10);
    const text = JSON.stringify({ tool, health, connection });
    assert.ok(!text.includes(config.credential) && !text.includes('.invalid'));
    tool.name = 'different';
    assert.notEqual((await connection.listTools())[0].name, tool.name);
    connection.close();
    connection.close();
    await assert.rejects(connection.listTools(), fault('CLOSED', config.credential));
    await assert.rejects(connection.call(tool.name), fault('CLOSED', config.credential));
  }
  assert.equal(request.mock.callCount(), 0);
});

test('reject policy injection, untrusted destinations, malformed declarations and catalog mismatches before I/O', async t => {
  const request = t.mock.method(https, 'request', () => { throw Error(); });
  const rest = settings();
  const rpc = settings(true);
  for (const target of ['http://schedule.invalid', 'https://localhost', 'https://127.0.0.1', 'https://127.1',
    'https://schedule.invalid:8443', 'https://user@schedule.invalid', 'https://schedule.invalid/a/../',
    'https://schedule.invalid/a', 'https://schedule.invalid/?query', 'https://schedule.invalid#fragment']) {
    assert.throws(() => connect({ ...rest, target }), fault('INVALID_REQUEST', rest.credential));
  }
  const bad = Buffer.from(rest.declaration.toString().replace('"id":', '"id":"first", "id":'));
  for (const changes of [{ declaration: bad }, { credential: 'bad\ntext' }, { headers: {} }, { allowedTools: [] },
    { scopes: [] }, { policy: {} }, { mirrors: {} }, { catalog: rpc.catalog }, { driver: 'rest' }]) {
    assert.throws(() => connect({ ...rest, ...changes }), fault('INVALID_REQUEST', rest.credential));
  }
  const changed = JSON.parse(rpc.catalog);
  changed.annotations.readOnlyHint = false;
  for (const changes of [{ catalog: undefined }, { catalog: json(changed) }, { mirrors: {} },
    { mirrors: { list_observations: { limit: 'Other' } } }, { target: 'https://archive.invalid/../mcp' },
    { catalog: json({ tools: [JSON.parse(rpc.catalog), JSON.parse(rpc.catalog)] }) }]) {
    assert.throws(() => connect({ ...rpc, ...changes }), fault('INVALID_REQUEST', rpc.credential));
  }
  const managed = JSON.parse(rpc.declaration);
  managed.authNeeds = ['organizationHeader', 'personalKey'];
  assert.throws(() => connect({ ...rpc, declaration: json(managed) }), { code: 'UNSUPPORTED' });
  const connection = connect(rpc);
  for (const args of [{ get limit() { throw Error('unexpected'); } }, {}, { limit: 11 }, { limit: 1, url: rest.target }])
    await assert.rejects(connection.call('list_observations', args), fault('INVALID_REQUEST', rpc.credential));
  assert.equal(request.mock.callCount(), 0);
});

test('reject DNS with a private address before emitting an HTTP request', async t => {
  const lookup = t.mock.method(dns, 'lookup', (_host, _opts, done) => process.nextTick(done, null, [
    { address: '127.0.0.1', family: 4 },
  ]));
  const rest = settings();
  const connection = connect(rest);
  await assert.rejects(connection.call('find_sky_windows', { count: 1, hour: 20 }), fault('FAILED', rest.credential));
  assert.equal(lookup.mock.callCount(), 1);
});

test('one independent server uses both protocols over TLS, with isolated settings and caller-selected mirrors', async t => {
  const rest = settings();
  const rpc = settings(true);
  const secrets = [rest.credential, rpc.credential];
  const catalog = JSON.parse(rpc.catalog);
  const records = await loopback(t, ({ body }, res) => {
    if (!body) return res.end(json(schedule()));
    const reply = rpcResult(body, catalog);
    if (body.method !== 'tools/call') return res.end(json(reply));
    res.setHeader('Content-Type', 'text/event-stream');
    res.end('data: ' + JSON.stringify(reply) + '\n\n');
  });
  const a = connect(rest);
  const b = connect(rpc);
  rest.target = 'https://other.invalid';
  rest.declaration.fill(0);
  rpc.credential = 'replacement';
  rpc.mirrors.list_observations.limit = 'Other';
  rpc.catalog.fill(0);
  const service = require(path.join(kit, 'example.cjs')).observatory(a, b);
  assert.deepEqual(await service.status(), { available: true, status: 'open' });
  assert.deepEqual(records.map(r => r.method), ['GET', 'POST', 'POST', 'POST']);
  assert.equal(records[0].url, '/night/v3/windows?take=1&fromHour=20');
  assert.deepEqual(records.slice(1).map(r => r.body.method), ['server/discover', 'tools/list', 'tools/call']);
  assert.ok(records.slice(1).every(r => r.url === '/mcp' && r.headers['mcp-protocol-version'] === '2026-07-28'));
  assert.equal(records[3].headers['mcp-param-limit'], '1');
  assert.equal(records[3].headers['mcp-name'], 'list_observations');
  assert.ok(records.every((r, i) => r.headers.authorization === 'Bearer ' + secrets[i === 0 ? 0 : 1]));
  const scheduleResult = await a.call('find_sky_windows', { count: 1, hour: 20 });
  assert.deepEqual(scheduleResult, { rows: [{ dome: 'A', minutes: 40, available: true }] });
  assert.deepEqual(await b.call('list_observations', { limit: 1 }), { rows: [{ station: 'Summit', status: 'open' }] });
});

test('new tools use declaration mappings and distinct catalog entries without customer-specific routing', async t => {
  const rest = settings();
  const contract = JSON.parse(rest.declaration);
  const another = structuredClone(contract.tools[0]);
  another.name = 'windows_next_day';
  another.http.path = '/next/windows';
  another.http.query = { count: 'requested', hour: 'start' };
  another.output.expose = ['available'];
  contract.tools.push(another);
  contract.capabilities['observatory.viewing'].push(another.name);
  const a = connect({ ...rest, declaration: json(contract) });
  const rpc = settings(true);
  const declaration = JSON.parse(rpc.declaration);
  const next = structuredClone(declaration.tools[0]);
  next.name = 'list_forecasts';
  declaration.tools.push(next);
  declaration.capabilities['observations.read'].push(next.name);
  const tool = JSON.parse(rpc.catalog);
  const forecast = structuredClone(tool);
  forecast.name = next.name;
  delete forecast.inputSchema.properties.limit['x-mcp-header'];
  forecast.inputSchema.properties.limit.enum = [1, 4];
  const catalog = { tools: [forecast, tool] };
  const b = connect({ ...rpc, declaration: json(declaration), catalog: json(catalog) });
  const records = await loopback(t, ({ body }, res) => {
    if (!body) return res.end(json(schedule()));
    const reply = rpcResult(body, tool);
    if (body.method === 'tools/list') reply.result.tools = catalog.tools;
    res.end(json(reply));
  });
  assert.deepEqual((await a.listTools()).map(tool => tool.name), ['find_sky_windows', another.name]);
  assert.deepEqual(await a.call(another.name, { count: 2, hour: 5 }), { rows: [{ available: true }] });
  assert.equal(records[0].url, '/next/windows?requested=2&start=5');
  const copy = await b.listTools();
  copy[1].inputSchema.properties.limit.enum.push(3);
  await assert.rejects(b.call(next.name, { limit: 3 }), fault('INVALID_REQUEST', rpc.credential));
  assert.equal(records.length, 1);
  assert.deepEqual(await b.call(next.name, { limit: 1 }), { rows: [{ station: 'Summit', status: 'open' }] });
  assert.equal(records[3].headers['mcp-name'], next.name);
  assert.equal(records[3].headers['mcp-param-limit'], undefined);
});

test('failed MCP negotiation never reports an uncertain business outcome', async t => {
  const config = settings(true), catalog = JSON.parse(config.catalog);
  let failed;
  const records = await loopback(t, ({ body }, res) => {
    if (body.method === failed) return res.writeHead(500).end();
    res.end(json(rpcResult(body, catalog)));
  });
  const connection = connect(config);
  const methods = ['server/discover', 'tools/list', 'tools/call'];
  for (failed of methods) {
    const sent = records.length;
    const code = failed === 'tools/call' ? 'OUTCOME_UNKNOWN' : 'FAILED';
    await assert.rejects(connection.call('list_observations', { limit: 1 }), fault(code, config.credential));
    assert.deepEqual(records.slice(sent).map(record => record.body.method), methods.slice(0, methods.indexOf(failed) + 1));
  }
  connection.close();
});

test('catalog drift stops before business dispatch, without replay', async t => {
  const config = settings(true);
  const changed = JSON.parse(config.catalog);
  changed.description = 'Changed record';
  const records = await loopback(t, ({ body }, res) => res.end(json(rpcResult(body, changed))));
  const connection = connect(config);
  await assert.rejects(connection.call('list_observations', { limit: 1 }), fault('SCHEMA_CHANGED', config.credential));
  assert.deepEqual(records.map(r => r.body.method), ['server/discover', 'tools/list']);
});

test('no redirects or replays, no credential echo, no result outside the declared shape', async t => {
  const config = settings();
  let mode;
  const records = await loopback(t, (_record, res) => {
    if (mode === 'redirect') return res.writeHead(302, { Location: 'https://elsewhere.invalid/' }).end();
    if (mode === 'denied') return res.writeHead(401).end(config.credential);
    if (mode === 'lost') return res.destroy();
    const output = schedule();
    if (mode === 'extra') output.windows.push({ ...output.windows[0], windowId: 'two' });
    if (mode === 'echo') output.windows[0].dome = config.credential;
    if (mode === 'drift') output.windows[0].available = 'yes';
    res.end(json(output));
  });
  const connection = connect(config);
  for (const [kind, code] of Object.entries({ redirect: 'NOT_ALLOWED', denied: 'NOT_ALLOWED', lost: 'OUTCOME_UNKNOWN',
    extra: 'LIMIT_EXCEEDED', echo: 'SCHEMA_CHANGED', drift: 'SCHEMA_CHANGED' })) {
    mode = kind;
    const count = records.length;
    await assert.rejects(connection.call('find_sky_windows', { count: 1, hour: 20 }), fault(code, config.credential));
    assert.equal(records.length, count + 1);
  }
});

test('closing a connection cancels the outstanding read without redispatch', async t => {
  const config = settings();
  const connection = connect(config);
  const records = await loopback(t, () => connection.close());
  const call = () => connection.call('find_sky_windows', { count: 1, hour: 20 });
  await assert.rejects(call(), fault('OUTCOME_UNKNOWN', config.credential));
  await assert.rejects(call(), fault('CLOSED', config.credential));
  assert.equal(records.length, 1);
});
