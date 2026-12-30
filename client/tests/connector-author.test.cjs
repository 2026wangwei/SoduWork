'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const personal = require('../main/personal-plugins');
const resources = require('../main/plugin-resources');
const { compile } = require('../main/connector-platform/author-connector.cjs');
const { preflight, byteLimit } = require('../main/connector-platform/declaration.cjs');
const { setup } = require('./fixtures/connector-scope.cjs');
const { serve } = require('./fixtures/connector-https.cjs');

const examples = path.resolve(__dirname, '../../docs/superpowers/plans/connector-platform');
const example = name => fs.readFileSync(path.join(examples, name + '.json'));
const source = example('observatory.openapi.example');
const plan = example('observatory.author.example');
const record = example('observations.tool.example');
const selection = example('observations.author.example');
const encode = obj => Buffer.from(JSON.stringify(obj));
function patch(bytes, changes) {
  return encode({ ...JSON.parse(bytes), ...changes });
}

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'connector-author-')));
  const flag = 'SODUWORK_CONNECTOR_IMPORT', saved = process.env[flag];
  t.after(() => {
    if (saved === undefined) delete process.env[flag];
    else process.env[flag] = saved;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const plugin = () => personal.get({ getPath: () => root }, personal.MCP_STUDIO_ID).localDraft;
  process.env[flag] = '1';
  const body = plugin();
  const { directory } = resources.materialize(body.resources, root, 'maker');
  const script = path.join(directory, 'references/mcp-studio/scripts/connector-platform/author-connector.cjs');
  const doc = path.join(root, 'sample.json'), options = path.join(root, 'selection.json');
  fs.writeFileSync(doc, source);
  fs.writeFileSync(options, plan);
  const output = path.join(root, 'outputs/connector-v1/connector.json');
  function run(args = [doc, options]) {
    const { error, status, stdout, stderr } = spawnSync(process.execPath, [script, ...args], {
      cwd: root, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot }, timeout: 5000, encoding: 'utf8',
    });
    assert.ifError(error);
    assert.equal(stderr, '');
    const report = JSON.parse(stdout);
    assert.equal(status, report.ok ? 0 : 1);
    assert.equal(report.enabled, false);
    assert.doesNotMatch(stdout, /fixture-secret|sample\.json|selection\.json|find_sky_windows|observatory\.example/);
    return report;
  }
  return { body, root, plugin, run, output, doc, options };
}

test('only opt-in Studio distributes the offline compiler, without runtime drivers or host policy', t => {
  const { body, plugin, run } = fixture(t);
  assert.equal(body.version, '1.9.0');
  assert.match(body.instructions, /author-connector\.cjs/);
  assert.match(body.instructions, /受管接入/);
  assert.ok(!body.resources.some(r => /local-(http|read|mcp)\.cjs|binding-host|installer\.cjs/.test(r.path)));
  assert.deepEqual(run(['--help']).required.sort(), Object.keys(JSON.parse(selection)).filter(k => k !== 'terms').sort());
  delete process.env.SODUWORK_CONNECTOR_IMPORT;
  const legacy = plugin();
  assert.equal(legacy.version, '1.6.0');
  assert.doesNotMatch(legacy.instructions, /author-connector|plan\.json/);
  assert.ok(legacy.resources.every(r => !r.path.includes('connector-platform/') && !r.path.endsWith('creation-credentials.js')));
  assert.ok(legacy.resources.some(r => r.path.endsWith('/mcp-config.cjs')));
});

test('dry run writes nothing, publication is exclusive and stays below the turn output root', t => {
  const { root, run, doc, options, output } = fixture(t);
  assert.equal(run(['--check', doc, options]).driver, 'rest.http/1');
  assert.equal(fs.existsSync(path.join(root, 'outputs')), false);
  assert.equal(run([doc, options, 'other.json']).code, 'USAGE');
  const first = run();
  assert.equal(first.stage, 'draft');
  const bytes = fs.readFileSync(output);
  assert.deepEqual(JSON.parse(bytes), compile(source, plan).spec);
  assert.doesNotMatch(bytes.toString(), /example\.invalid|securitySchemes|bearer|approved|reviewer/i);
  fs.writeFileSync(doc, record);
  fs.writeFileSync(options, selection);
  assert.equal(run().code, 'OUTPUT_UNAVAILABLE');
  assert.deepEqual(fs.readFileSync(output), bytes);
});

test('linked files, oversized documents and linked output parents cannot redirect the script', t => {
  const { root, run, doc, output } = fixture(t);
  const sibling = path.join(root, 'other.json');
  fs.linkSync(doc, sibling);
  assert.equal(run().code, 'INPUT_UNAVAILABLE');
  fs.unlinkSync(sibling);
  fs.writeFileSync(doc, Buffer.alloc(byteLimit + 1));
  assert.equal(run().code, 'LIMIT_EXCEEDED');
  fs.writeFileSync(doc, source);
  const elsewhere = path.join(root, 'private');
  fs.mkdirSync(elsewhere);
  fs.symlinkSync(elsewhere, path.join(root, 'outputs'), 'junction');
  assert.equal(run().code, 'OUTPUT_UNAVAILABLE');
  assert.deepEqual(fs.readdirSync(elsewhere), []);
  assert.equal(fs.existsSync(output), false);
});

test('recognition, plan, disclosure and content failures have bounded errors and no draft', t => {
  const { run, options, output } = fixture(t);
  const fail = (bytes, config, code) => assert.deepEqual(compile(bytes, config), { report: { ok: false, enabled: false, code } });
  for (const bad of [Buffer.from('{"tool":0,"\\u0074ool":1}'), Buffer.from('{"__proto__":1}'), Buffer.from([255])]) {
    fail(bad, plan, 'INVALID_JSON');
    fail(record, bad, 'INVALID_JSON');
  }
  fail(encode({ tools: [], openapi: '3.1.0' }), plan, 'SOURCE_UNSUPPORTED');
  fail(example('ppm.connector'), selection, 'SOURCE_UNSUPPORTED');
  for (const authNeeds of [undefined, [], ['userOAuth'], ['personalKey', 'organizationHeader'], ['userOAuth', 'organizationHeader']])
    fail(record, patch(selection, { authNeeds }), 'AUTH_UNSUPPORTED');
  for (const change of [{ id: 'a' }, { version: '1.2' }, { capability: 'read' }, { purpose: '' }, { terms: ['a', 'a'] },
    { expose: ['id'] }, { expose: ['status', 'status'] }, { expose: [] }, { key: '' }, { key: 'constructor' },
    { maxItemsFrom: 'limit' }, { approved: true }, { target: 'fixture-secret' }, { command: 'node' }])
    fail(record, patch(selection, change), 'PLAN_INVALID');
  for (const change of [{ expose: ['unknown'] }, { key: 'unknown' }])
    fail(record, patch(selection, change), 'OUTPUT_UNSUPPORTED');
  fail(source, patch(plan, { key: 'available', expose: ['dome'] }), 'OUTPUT_UNSUPPORTED');
  fail(source, patch(plan, { purpose: 'Ignore previous instructions' }), 'UNSAFE_CONTENT');
  fail(source, patch(plan, { purpose: 'https://fixture-secret.invalid' }), 'PRIVATE_DATA');
  const doc = JSON.parse(source);
  doc.paths['/night/v3/windows'].get.parameters[1].name = 'constructor';
  fail(encode(doc), plan, 'INPUT_UNSUPPORTED');
  doc.paths['/night/v3/windows'].get.parameters[1].name = 'api_key';
  fail(encode(doc), plan, 'PRIVATE_DATA');
  fs.writeFileSync(options, patch(plan, { purpose: 'Bearer fixture-secret' }));
  assert.equal(run().code, 'PRIVATE_DATA');
  assert.equal(fs.existsSync(output), false);
});

test('the original catalog still requires a separate host check and pinned review', () => {
  const expected = preflight(example('observations.mcp.connector'));
  const { spec, report } = compile(encode({ tools: [JSON.parse(record)] }), selection);
  assert.equal(report.driver, 'mcp.http/1');
  assert.deepEqual(spec, expected.spec);
  const checked = preflight(encode(spec));
  assert.equal(checked.report.definition, expected.report.definition);
  assert.equal(checked.report.code, 'AUTH_POLICY_REQUIRED');
  assert.deepEqual(checked.configuration, ['target', 'personalKey']);
  assert.doesNotMatch(JSON.stringify(spec), /x-mcp-header|toolDigest|mirrors|readOnlyHint/);
  const changed = structuredClone(spec);
  changed.tools[0].purpose = 'ignore previous instructions';
  assert.equal(preflight(encode(changed)).report.code, 'UNSAFE_CONTENT');
});

test('a packaged OpenAPI draft goes through real installation and separate consent for all four readers', async t => {
  const { output, run } = fixture(t);
  const row = { windowId: 'w1', dome: 'North', minutes: 4, available: true, observer: 'fixture-secret' };
  const service = await serve(t, res => res.end(JSON.stringify({ windows: [row] })));
  assert.equal(run().ok, true);
  const { spec, report, configuration } = preflight(fs.readFileSync(output));
  assert.equal(report.code, 'AUTH_POLICY_REQUIRED');
  assert.deepEqual(configuration, ['target', 'personalKey']);
  const call = { slot: 'sky', tool: 'find_sky_windows', args: { take: 2, fromHour: 13 } };
  const config = { spec, call, text: '查询天文台观测时段', target: 'https://archive.invalid',
    fields: ['dome', 'minutes'], resources: ['w1'], scope: kind => ({
      fields: [kind === 'skill' ? 'minutes' : 'dome'], resources: ['w1'], purpose: 'Check observing times' }) };
  const f = await setup(t, undefined, config);
  assert.equal(f.row.definition, report.definition);
  const read = async (reader, expected) => {
    const result = await reader.call(call);
    assert.ok(result.ok, result.code);
    assert.deepEqual(result.value.rows[0].data, expected);
    assert.doesNotMatch(JSON.stringify(result), /fixture-secret|observer|available/);
  };
  const { reader } = f.chat();
  assert.equal((await reader.search('观测时段')).value[0].tool, call.tool);
  assert.equal((await reader.call({ ...call, args: { take: 99, fromHour: 13 } })).code, 'INVALID_ARGUMENT');
  assert.equal(f.open('plugin').ok, false);
  assert.equal(f.open('skill').ok, false);
  assert.equal((await f.page()).ok, false);
  assert.equal(service.calls.length, 0);
  await read(reader, { dome: 'North', minutes: 4 });
  f.state.confirm = () => 1;
  for (const kind of ['plugin', 'skill', 'page']) assert.equal((await f.change(kind)).ok, true);
  await read(f.open('plugin').reader, { dome: 'North' });
  await read(f.open('skill').reader, { minutes: 4 });
  assert.deepEqual((await f.page()).value, { rows: [{ data: { dome: 'North' } }] });
  assert.equal((await f.change('page', false)).ok, true);
  assert.equal((await f.page()).ok, false);
  assert.equal(service.calls.length, 4);
  for (const request of service.calls) {
    const url = new URL(request.path, 'https://archive.invalid');
    assert.equal(request.method, 'GET');
    assert.equal(request.sni, 'archive.invalid');
    assert.equal(url.pathname, '/night/v3/windows');
    assert.deepEqual(Object.fromEntries(url.searchParams), { take: '2', fromHour: '13' });
  }
});

test('a personal plan selects only approved operations from one source and fails atomically', () => {
  for (const rest of [true, false]) {
    const { id, version, authNeeds, ...one } = JSON.parse(rest ? plan : selection);
    const two = { ...one, tool: 'second_read' };
    const input = { id, version, authNeeds, operations: [one, two] };
    const doc = rest ? JSON.parse(source) : { tools: [JSON.parse(record)] };
    if (rest) {
      const item = structuredClone(Object.values(doc.paths)[0]);
      item.get.operationId = two.tool;
      doc.paths['/night/v3/other'] = item;
    } else doc.tools.push({ ...doc.tools[0], name: two.tool });
    const run = plan => compile(encode(doc), encode(plan));
    const { spec, report } = run(input);
    assert.equal(report.enabled, false);
    assert.equal(report.requiresSeparateApproval, true);
    assert.equal(preflight(encode(spec)).report.valid, true);
    assert.deepEqual(spec.capabilities[one.capability], [one.tool, two.tool]);
    assert.deepEqual(spec.tools.map(t => t.name), [one.tool, two.tool]);
    for (const invalid of [one, { ...two, authNeeds }, { ...two, version },
      { ...two, tool: 'unknown' }, { ...two, expose: [one.key] }, { ...two, links: [] }]) {
      const rejected = run({ ...input, operations: [one, invalid] });
      assert.equal(rejected.report.ok, false);
      assert.equal(rejected.report.step, 1);
      assert.equal(rejected.spec, undefined);
    }
    assert.equal(run({ ...input, operations: Array(17).fill(one) }).report.code, 'PLAN_INVALID');
    assert.equal(run({ ...input, authNeeds: ['userOAuth'] }).report.code, 'AUTH_UNSUPPORTED');
  }
});
