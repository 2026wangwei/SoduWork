'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { before, after, test } = require('node:test');
const { preflight } = require('../../../client/main/connector-platform/declaration.cjs');

const python = process.env.CONNECTOR_CONTRACT_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'offline kit ')));
const directory = path.join(root, 'unpacked');
const env = { HOME: root, USERPROFILE: root, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
  TMP: root, TEMP: root, TMPDIR: root };
const options = { cwd: root, env, encoding: 'utf8', timeout: 20000 };
const entry = path.join(directory, 'connector.cjs');
const source = name => path.join(directory, 'examples', name + '.json');
const json = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const draft = cwd => path.join(cwd, 'outputs/connector-v1/connector.json');
const sha = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

after(() => fs.rmSync(root, { recursive: true, force: true }));
before(() => {
  function run(...args) {
    const result = spawnSync(python, ['-I', '-B', ...args], options);
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  const archive = path.join(root, 'deliverable.zip');
  const digest = run(path.join(__dirname, 'build_author_kit.py'), archive);
  assert.equal(digest, sha(archive));
  run('-m', 'zipfile', '-e', archive, directory);
  const inventory = fs.readFileSync(path.join(directory, 'SHA256SUMS'), 'utf8').trim().split('\n');
  for (const line of inventory) {
    const [checksum, name] = line.split('  ');
    assert.equal(sha(path.join(directory, name)), checksum, name);
    assert.doesNotMatch(name, /(?:policy\.example|local-http\.cjs|binding-host|installer\.cjs|\.env$|\.test\.cjs$)/);
  }
  fs.writeFileSync(path.join(root, 'offline.cjs'),
    "require('node:net').Socket.prototype.connect = () => process.exit(88);\n" +
    "const fs = require('node:fs'), open = fs.openSync;\n" +
    "fs.openSync = function(file, flags, ...args) {\n" +
    "  if (flags === 'wx' && fs.existsSync('fail-first-write')) throw Error('No file handles');\n" +
    "  return open(file, flags, ...args);\n" +
    "};\n" +
    "require('node:dns').lookup = () => process.exit(89);\n");
});

// No access to the checkout, global module lookup, child processes, addons or
// workers. Only generation can write, and only to this isolated output root.
function invoke(cwd, ...args) {
  const flags = ['--no-global-search-paths', '--permission', '--allow-fs-read=' + root,
    '--require', path.join(root, 'offline.cjs')];
  if (['generate', 'managed-draft', 'managed-prepare', 'browser-draft', 'reference'].includes(args[0])) flags.push('--allow-fs-write=' + cwd);
  const result = spawnSync(process.execPath, [...flags, entry, ...args], { ...options, cwd });
  assert.ifError(result.error);
  assert.equal(result.stderr, '');
  assert.doesNotMatch(result.stdout, /private-fixture|Fixture member|North ridge|archive\.invalid|list_observations|\.local\//);
  const report = JSON.parse(result.stdout);
  assert.equal(result.status, report.ok ? 0 : 1);
  assert.equal(report.enabled, false);
  assert.equal(report.reviewRequired, true);
  assert.equal(report.format, 'soduwork.connector-check/v1alpha1');
  if (!report.ok) assert.equal(report.definition, undefined);
  return report;
}

function workspace() {
  return fs.mkdtempSync(path.join(root, 'author-'));
}

function fixture(folder, value) {
  const file = path.join(folder, 'private-fixture.json');
  fs.writeFileSync(file, JSON.stringify(value));
  return file;
}

test('doctor separates static compatibility from execution and never requests credentials', () => {
  const cwd = workspace(), ppm = source('ppm.extended.connector'), personal = source('observations.mcp.connector');
  const result = invoke(cwd, 'doctor', ppm);
  assert.equal(result.ok, true);
  assert.equal(result.scope, 'declaration');
  assert.equal(result.targets.desktop.route, 'managed');
  assert.equal(result.targets.standalone.compatible, false);
  assert.equal(result.targets.managed.compatible, true);
  assert.ok(result.targets.managed.requires.includes('userOAuth'));
  assert.ok(result.targets.managed.requires.includes('organizationHeader'));
  const denied = invoke(cwd, 'doctor', ppm, 'standalone');
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'AUTH_UNSUPPORTED');
  assert.equal(invoke(cwd, 'doctor', personal, 'managed').code, 'AUTH_UNSUPPORTED');
  const direct = invoke(cwd, 'doctor', personal);
  assert.equal(direct.targets.desktop.route, 'local');
  assert.ok(direct.targets.desktop.requires.includes('localPolicy'));
  assert.ok(direct.targets.standalone.requires.includes('catalog'));
  assert.ok(!direct.targets.standalone.requires.includes('localPolicy'));
  assert.equal(invoke(cwd, 'doctor', personal, 'standalone').ok, true);
  assert.equal(invoke(cwd, 'doctor', personal, 'constructor').code, 'USAGE');
  assert.equal(invoke(cwd, 'doctor', personal, 'desktop', 'extra').code, 'USAGE');
  assert.deepEqual(fs.readdirSync(cwd), []);
  const unsupported = { ...json(ppm), authNeeds: ['personalKey'] };
  assert.equal(invoke(cwd, 'doctor', fixture(cwd, unsupported), 'desktop').code, 'TOOL_UNSUPPORTED');
  const invalid = fixture(cwd, { ...json(personal), secret: 'private-fixture' });
  assert.equal(invoke(cwd, 'doctor', invalid).ok, false);
});

test('the published commands work from the extracted archive without a desktop or repository', () => {
  const guide = name => fs.readFileSync(path.join(directory, name), 'utf8').split('\x60\x60\x60sh\n')
    .slice(1).map(block => block.split('\n\x60\x60\x60')[0]);
  const [commands, revision, managed] = guide('README.md');
  assert.deepEqual(guide('README.zh-CN.md'), [commands, revision, managed]);
  const results = commands.split('\n').map(line => {
    const [node, file, ...args] = line.split(' ');
    assert.equal(node, 'node');
    assert.equal(file, 'connector.cjs');
    const report = invoke(directory, ...args);
    assert.ok(report.ok, report.code);
    return report;
  });
  const [help, generated, verified, checked, mcp, replay, diff, extended, reference, validated] = results;
  assert.deepEqual(help.managedPrepare, {
    submitToHub: help.output, offlineDiagnostics: 'outputs/connector-v1/report.json',
    comparisonOnly: 'outputs/connector-v1/candidate.json',
  });
  assert.deepEqual(Object.keys(help.commands).sort(), ['browser-check', 'browser-diff', 'browser-draft', 'browser-replay', 'check', 'diff', 'doctor', 'generate', 'managed-check', 'managed-draft', 'managed-prepare', 'managed-template', 'reference', 'reference-check', 'replay', 'verify']);
  assert.equal(verified.definition, generated.definition);
  assert.equal(verified.scope, 'source');
  assert.equal(verified.definition, preflight(fs.readFileSync(draft(directory))).report.definition);
  assert.deepEqual(verified.configuration, ['target', 'personalKey']);
  const rest = invoke(directory, 'doctor', draft(directory), 'standalone');
  assert.equal(rest.ok, true);
  assert.deepEqual(rest.targets.standalone.requires, ['target', 'personalKey']);
  assert.deepEqual(rest.targets.desktop.requires, ['target', 'personalKey', 'localPolicy', 'binding']);
  assert.equal(rest.targets.managed.compatible, false);
  assert.equal(mcp.definition, checked.definition);
  assert.equal(mcp.catalog.mirrorCount, 1);
  assert.deepEqual(replay.configuration, ['managedPolicy', 'userOAuth']);
  assert.equal(replay.definition, diff.definition);
  assert.equal(replay.steps, 3);
  assert.equal(replay.scope, 'declaration');
  assert.ok(diff.changes.some(change => change.code === 'TOOL_ADDED' && change.after === 3));
  assert.equal(diff.nextTools, 4);
  assert.equal(extended.definition, diff.nextDefinition);
  assert.equal(extended.steps, 4);
  assert.equal(reference.output, 'outputs/reference-v1/references/soduwork-connector.json');
  for (const result of [reference, validated]) {
    assert.equal(result.definition, generated.definition);
    assert.equal(result.bindingRequired, true);
    assert.equal(result.code, 'AUTH_POLICY_REQUIRED');
  }
  assert.deepEqual(json(path.join(directory, reference.output)), {
    version: 1, definition: generated.definition, slot: 'viewing', tool: 'find_sky_windows',
  });
  const folder = path.join(directory, 'managed');
  fs.mkdirSync(folder);
  const steps = managed.split('\n').filter(line => line.startsWith('node '));
  assert.equal(steps.length, 1);
  const [, script, ...args] = steps[0].split(' ');
  assert.equal(path.resolve(folder, script), entry);
  const prepared = invoke(folder, ...args);
  assert.equal(prepared.ok, true, prepared.code);
  assert.equal(prepared.scope, 'managed-plan');
  assert.equal(prepared.definition, extended.definition);
  assert.equal(prepared.steps, 4);
  assert.equal(prepared.targets.standalone.code, 'AUTH_UNSUPPORTED');
  assert.equal(prepared.catalog.candidateCompared, true);
  assert.equal(prepared.catalog.warning, 'EXAMPLE_AUTH_PLACEHOLDERS');
  const destination = path.dirname(draft(folder));
  assert.deepEqual(fs.readdirSync(destination).sort(), ['candidate.json', 'connector.json', 'report.json']);
  assert.deepEqual(json(draft(folder)), json(source('ppm.extended.connector')));
  assert.deepEqual(json(path.join(destination, 'report.json')), prepared);
  const candidate = path.join(destination, 'candidate.json');
  const template = invoke(folder, 'managed-template', draft(folder), source('ppm.tools.example'));
  assert.deepEqual(json(candidate), template.candidate);
  assert.equal(invoke(folder, 'managed-check', draft(folder), source('ppm.tools.example'), candidate).ok, true);
  const original = sha(candidate);
  assert.equal(invoke(folder, ...args).code, 'OUTPUT_UNAVAILABLE');
  assert.equal(sha(candidate), original);
  const next = path.join(directory, 'next-draft');
  fs.mkdirSync(next);
  const revised = revision.split('\n').filter(line => line.startsWith('node '));
  assert.equal(revised.length, 2);
  for (const line of revised) {
    const [, script, ...args] = line.split(' ');
    assert.equal(path.resolve(next, script), entry);
    const outcome = invoke(next, ...args);
    assert.equal(outcome.definition, mcp.definition);
  }
});

test('managed preparation verifies the complete offline replay before publishing anything', () => {
  const cwd = workspace();
  const prepare = ['managed-prepare', source('ppm.tools.example'), source('ppm.managed.example')];
  const cases = json(source('ppm.extended.cases.example'));
  assert.equal(invoke(cwd, ...prepare).code, 'USAGE');
  assert.equal(invoke(cwd, ...prepare, fixture(cwd, { version: 1, steps: cases.steps.slice(0, 1) })).code,
    'COVERAGE_INCOMPLETE');
  assert.equal(invoke(cwd, ...prepare, fixture(cwd, { version: 1, steps: [] })).code, 'CASES_INVALID');
  assert.equal(fs.existsSync(path.join(cwd, 'outputs')), false);
  fs.writeFileSync(path.join(cwd, 'outputs'), 'untouched');
  assert.equal(invoke(cwd, ...prepare, source('ppm.extended.cases.example')).code, 'OUTPUT_UNAVAILABLE');
  assert.equal(fs.readFileSync(path.join(cwd, 'outputs'), 'utf8'), 'untouched');
});

test('a failed first file open permits retry but never claims another output directory', () => {
  const cwd = workspace(), marker = path.join(cwd, 'fail-first-write');
  const args = ['managed-prepare', source('ppm.tools.example'), source('ppm.managed.example'),
    source('ppm.extended.cases.example')];
  fs.writeFileSync(marker, '');
  assert.equal(invoke(cwd, ...args).code, 'OUTPUT_UNAVAILABLE');
  fs.unlinkSync(marker);
  const folder = path.dirname(draft(cwd));
  assert.equal(fs.existsSync(folder), false);
  fs.mkdirSync(folder);
  assert.equal(invoke(cwd, ...args).code, 'OUTPUT_UNAVAILABLE');
  assert.ok(fs.statSync(folder).isDirectory());
  fs.rmdirSync(folder);
  assert.equal(invoke(cwd, ...args).ok, true);
});

test('source verification binds the generated definition and does not rewrite it on failures', () => {
  const cwd = workspace(), file = draft(cwd);
  const inputs = [source('observatory.openapi.example'), source('observatory.author.example')];
  const cases = source('observatory.cases.example');
  const generated = invoke(cwd, 'generate', ...inputs);
  assert.equal(generated.code, 'AUTH_POLICY_REQUIRED');
  const original = sha(file);
  const doc = json(inputs[0]);
  doc.paths['/night/v3/windows'].get.parameters[0].schema.maximum++;
  assert.equal(invoke(cwd, 'verify', file, cases, fixture(cwd, doc), inputs[1]).code, 'DEFINITION_MISMATCH');
  assert.equal(invoke(cwd, 'verify', file, cases, ...inputs, 'take=Take').code, 'UNEXPECTED_MIRRORS');
  assert.equal(invoke(cwd, 'generate', ...inputs).code, 'OUTPUT_UNAVAILABLE');
  assert.equal(sha(file), original);
  assert.equal(invoke(cwd, 'diff', file, file).changed, false);
  const changed = json(file);
  changed.tools[0].output.expose.push('observer');
  assert.equal(invoke(cwd, 'diff', file, fixture(cwd, changed)).code, 'VERSION_NOT_INCREASED');
  changed.version = '1.2.0';
  assert.ok(invoke(cwd, 'diff', file, fixture(cwd, changed)).changes.some(change => change.code === 'EXPOSURE_ADDED'));
});

test('MCP verification independently exercises mirror selection and advertised constraints', () => {
  const cwd = workspace(), file = draft(cwd);
  const record = json(source('observations.tool.example'));
  const input = fixture(cwd, { tools: [record] });
  const plan = source('observations.author.example');
  const cases = source('observations.cases.example');
  const generated = invoke(cwd, 'generate', input, plan);
  assert.equal(generated.definition, preflight(fs.readFileSync(source('observations.mcp.connector'))).report.definition);
  const verify = (...names) => invoke(cwd, 'verify', file, cases, input, plan, ...names);
  assert.equal(verify().ok, false);
  assert.equal(verify('limit=private-fixture').ok, false);
  const first = verify('limit=Limit');
  assert.equal(first.ok, true);
  record.description = 'private-fixture';
  fixture(cwd, { tools: [record] });
  const second = verify('limit=Limit');
  assert.equal(first.definition, second.definition);
  assert.notEqual(first.catalog.toolDigest, second.catalog.toolDigest);
  record.inputSchema.properties.limit.minimum = 2;
  fixture(cwd, { tools: [record] });
  assert.equal(invoke(cwd, 'replay', file, cases).ok, true);
  assert.equal(verify('limit=Limit').code, 'INVALID_ARGUMENT');
  record.inputSchema.properties.limit.minimum = 1;
  record.outputSchema.properties.observations.items.properties.status.enum = ['OTHER'];
  fixture(cwd, { tools: [record] });
  const mismatch = verify('limit=Limit');
  assert.equal(mismatch.code, 'RESULT_MISMATCH');
  assert.equal(mismatch.step, 0);
});

test('managed declarations retain both requirements and cannot reuse incomplete evidence', () => {
  const cwd = workspace();
  const ppm = source('ppm.connector'), cases = source('ppm.cases.example');
  const extended = source('ppm.extended.connector');
  assert.equal(invoke(cwd, 'replay', extended, cases).code, 'COVERAGE_INCOMPLETE');
  assert.equal(invoke(cwd, 'verify', ppm, cases, source('observations.tool.example'),
    source('observations.author.example')).code, 'SOURCE_UNSUPPORTED');
  const plan = json(source('observations.author.example'));
  plan.authNeeds = json(ppm).authNeeds;
  assert.equal(invoke(cwd, 'generate', source('observations.tool.example'), fixture(cwd, plan)).code, 'AUTH_UNSUPPORTED');
  assert.equal(fs.existsSync(draft(cwd)), false);
});

test('the CLI refuses private or malformed inputs without including source text in diagnostics', () => {
  const cwd = workspace();
  const file = path.join(cwd, 'private-fixture.json');
  assert.equal(invoke(cwd, 'unknown').code, 'USAGE');
  assert.equal(invoke(cwd, 'verify', file).code, 'USAGE');
  assert.equal(invoke(cwd, 'check', file).code, 'INPUT_UNAVAILABLE');
  fs.writeFileSync(file, '{"id":1,"id":2}');
  assert.equal(invoke(cwd, 'check', file).code, 'INVALID_JSON');
  assert.equal(invoke(cwd, 'replay', source('ppm.connector'), file).code, 'INVALID_JSON');
  fs.writeFileSync(file, Buffer.alloc(1024 * 1024 + 1));
  assert.equal(invoke(cwd, 'check', file).code, 'LIMIT_EXCEEDED');
  const remote = json(source('observations.mcp.connector'));
  remote.tools[0].purpose = 'Bearer private-fixture';
  assert.equal(invoke(cwd, 'check', fixture(cwd, remote)).code, 'PRIVATE_DATA');
});

test('managed draft requires explicit dual credentials, closed inputs, safe relationships and typed outputs', () => {
  const cwd = workspace();
  const catalog = source('ppm.tools.example'), plan = source('ppm.managed.example');
  const changes = [
    [(c, p) => p.authNeeds.pop(), 'AUTH_UNSUPPORTED'],
    [(c, p) => p.tools[1].from.tool = 'missing', 'PLAN_INVALID'],
    [(c, p) => p.tools[1].from.field = 'missing', 'OUTPUT_UNSUPPORTED'],
    [(c, p) => p.tools[1].select = undefined, 'INPUT_UNSUPPORTED'],
    [(c, p) => {
      const schema = c.tools[1].inputSchema;
      schema.properties.ProductId = schema.properties.status;
      delete schema.properties.status;
      p.tools[1].select.parameter = 'ProductId';
    }, 'INPUT_UNSUPPORTED'],
    [c => c.nextCursor = 'private-fixture', 'SOURCE_UNSUPPORTED'],
    [c => c.tools.push(c.tools[1]), 'SOURCE_UNSUPPORTED'],
    [c => c.tools[3].annotations.destructiveHint = true, 'OPERATION_UNSUPPORTED'],
    [c => c.tools[2].inputSchema.properties.bug.anyOf.pop(), 'INPUT_UNSUPPORTED'],
    [c => c.tools[1].inputSchema.properties.status['x-mcp-header'] = 'Mirror', 'INPUT_UNSUPPORTED'],
    [c => c.tools[2].outputSchema = undefined, 'OUTPUT_UNSUPPORTED'],
    [c => c.tools[0].outputSchema.properties.products.items.properties.id.type = 'string', 'OUTPUT_UNSUPPORTED'],
    [(c, p) => p.tools[1].expose = ['id'], 'SCHEMA_UNSUPPORTED'],
    [(c, p) => p.tools[1].terms = ['Bearer private-fixture'], 'PRIVATE_DATA'],
  ];
  const input = path.join(cwd, 'catalog.json');
  for (const [change, code] of changes) {
    const c = json(catalog), p = json(plan);
    change(c, p);
    fs.writeFileSync(input, JSON.stringify(c));
    assert.equal(invoke(cwd, 'managed-draft', input, fixture(cwd, p)).code, code);
    assert.equal(fs.existsSync(draft(cwd)), false);
  }
  const c = json(catalog), p = json(plan);
  p.id = 'test.portfolio';
  c.tools[0].description = 'private-fixture';
  c.tools[0].name = p.tools[0].name = p.tools[1].from.tool = p.tools[3].from.tool = 'read_team';
  fs.writeFileSync(input, JSON.stringify(c));
  assert.ok(invoke(cwd, 'managed-draft', input, fixture(cwd, p)).ok);
  assert.equal(json(draft(cwd)).tools[0].name, 'read_team');
  assert.doesNotMatch(fs.readFileSync(draft(cwd), 'utf8'), /private-fixture/);
  assert.equal(invoke(cwd, 'managed-draft', input, fixture(cwd, p)).code, 'OUTPUT_UNAVAILABLE');
});

test('an external operator can prepare a comparison worksheet without a deployment or the repository', () => {
  const cwd = workspace(), spec = source('ppm.extended.connector'), sourceCatalog = source('ppm.tools.example');
  const plan = source('ppm.managed.example'), cases = source('ppm.extended.cases.example');
  const verified = invoke(cwd, 'verify', spec, cases, sourceCatalog, plan);
  assert.equal(verified.scope, 'managed-plan');
  assert.equal(verified.catalog.pins.length, 4);
  assert.equal(invoke(cwd, 'verify', spec, cases, sourceCatalog, plan, 'key=Value').code, 'UNEXPECTED_MIRRORS');
  const changed = json(plan);
  changed.version = '9.0.0';
  assert.equal(invoke(cwd, 'verify', spec, cases, sourceCatalog, fixture(cwd, changed)).code, 'DEFINITION_MISMATCH');
  const closed = json(sourceCatalog);
  closed.tools[0].outputSchema.properties.products.items.additionalProperties = false;
  const invalid = invoke(cwd, 'verify', spec, cases, fixture(cwd, closed), plan);
  assert.equal(invalid.code, 'RESULT_MISMATCH');
  assert.equal(invalid.step, 0);
  const { candidate } = invoke(cwd, 'managed-template', spec, sourceCatalog);
  const binding = candidate.deployment.bindings[0];
  for (const key of ['url', 'userIds', 'clientId']) assert.ok(!Object.hasOwn(binding, key));
  assert.ok(!Object.hasOwn(candidate.review, 'subjects'));
  const check = () => invoke(cwd, 'managed-check', spec, sourceCatalog, fixture(cwd, candidate));
  assert.equal(check().catalog.candidateCompared, true);
  binding.tools[1].schemaDigest = '0'.repeat(64);
  assert.equal(check().code, 'INPUT_DIGEST_MISMATCH');
  binding.tools[1].schemaDigest = verified.catalog.pins[1].schemaDigest;
  candidate.review.related.bug_detail.outputDigest = '0'.repeat(64);
  assert.equal(check().code, 'OUTPUT_DIGEST_MISMATCH');
  assert.equal(fs.existsSync(draft(cwd)), false);
});

test('operator compares separate schema digests against an independent synthetic candidate outside the ZIP', () => {
  const cwd = workspace(), spec = source('ppm.extended.connector');
  const input = path.join(cwd, 'tools.json');
  const candidate = json(path.resolve(__dirname,
    '../../../docs/superpowers/plans/connector-platform/ppm.extended-policy.example.json'));
  const catalog = json(source('ppm.tools.example'));
  function verify() {
    fs.writeFileSync(input, JSON.stringify(catalog));
    return invoke(cwd, 'managed-check', spec, input, fixture(cwd, candidate));
  }
  const detailKey = json(spec);
  detailKey.tools[2].output.key = 'id';
  fs.writeFileSync(input, JSON.stringify(catalog));
  assert.equal(invoke(cwd, 'managed-check', fixture(cwd, detailKey), input).code, 'OUTPUT_UNSUPPORTED');
  const baseline = verify();
  assert.equal(baseline.catalog.candidateCompared, true);
  assert.equal(baseline.catalog.warning, undefined);
  assert.equal(baseline.catalog.pins.length, 4);
  assert.equal(baseline.configuration.join(','), 'managedPolicy,userOAuth');
  const binding = candidate.deployment.bindings[0];
  const original = structuredClone(binding);
  for (const change of [{ personalHeader: 'X-User' }, { organizationHeader: 'Authorization' },
    { issuerRef: '' }, { organizationHeader: 'Mcp-Session-Id' }, { organizationHeader: 'X-Forwarded-For' }]) {
    Object.assign(binding, change);
    assert.equal(verify().code, 'CANDIDATE_MISMATCH');
    delete binding.personalHeader;
    Object.assign(binding, original);
  }
  delete binding.tools[0].parameters;
  delete binding.tools[0].required;
  [binding.tools[1], binding.tools[2]] = [binding.tools[2], binding.tools[1]];
  assert.deepEqual(verify(), baseline);
  const ref = binding.organizationKeyRef;
  delete binding.organizationKeyRef;
  assert.equal(verify().code, 'CANDIDATE_MISMATCH');
  binding.organizationKeyRef = ref;
  binding.tools[1].fixed = { productId: 1 };
  assert.equal(verify().code, 'CANDIDATE_MISMATCH');
  delete binding.tools[1].fixed;
  catalog.tools.reverse();
  catalog.tools[0].description = 'private-fixture';
  assert.deepEqual(verify(), baseline);
  catalog.tools[0].inputSchema.description = 'private-fixture';
  assert.equal(verify().code, 'INPUT_DIGEST_MISMATCH');
  assert.equal(verify().toolIndex, 3);
  delete catalog.tools[0].inputSchema.description;
  catalog.tools[1].outputSchema.required.reverse();
  assert.equal(verify().code, 'OUTPUT_DIGEST_MISMATCH');
  catalog.tools[1].outputSchema.required.reverse();
  delete catalog.tools[0].outputSchema;
  assert.equal(verify().code, 'OUTPUT_DIGEST_MISMATCH');
  delete candidate.review.related.todo_list.outputDigest;
  assert.equal(verify().catalog.pins[3].outputDigest, '');
  candidate.review.related.todo_list.fields.push('id');
  assert.equal(verify().code, 'CANDIDATE_MISMATCH');
  assert.equal(fs.existsSync(draft(cwd)), false);
});

test('browser drafts pin the Hub recipe, keep disabled, reject drift and distinguish versioned scope changes', () => {
  for (const site of ['ppm', 'erp']) {
    const cwd = workspace();
    const plan = source(site + '.browser-plan');
    const spec = source(site + '.browser');
    const created = invoke(cwd, 'browser-draft', plan);
    assert.equal(created.ok, true);
    assert.deepEqual(json(draft(cwd)), json(spec));
    const checked = invoke(cwd, 'browser-check', draft(cwd));
    assert.equal(checked.definition, created.definition);
    assert.equal(checked.recipeDigest, created.recipeDigest);
    assert.equal(checked.definition, site === 'ppm'
      ? '0b9c70b4c0e3fd2823d0e41e7cc59b416373d660e717a260fcf49ea7e7b6fe4b'
      : '8f3555ffcc47165d28f0e9b7cefa04ef2f202dd9166d2f5f9ab969d4f9fe2dc3');
    assert.equal(invoke(cwd, 'browser-draft', plan).code, 'OUTPUT_UNAVAILABLE');
    const old = json(spec);
    for (const change of [{ site: 'unknown' }, { authNeeds: [] }, { id: 'example.nosuffix' },
      { actions: ['navigate'] }, { fields: ['id'] }, { fields: ['date', 'status'] },
      { view: { ...old.view, label: 'renamed' } }, { view: { ...old.view, selectors: [] } },
      { coverage: 'all' }, { version: '01.0.0' }, { replayDigest: '0'.repeat(64) }]) {
      const file = fixture(cwd, { ...old, ...change });
      assert.equal(invoke(cwd, 'browser-check', file).ok, false);
      assert.equal(invoke(cwd, 'browser-replay', file).ok, false);
    }
    const narrow = fixture(cwd, { ...old, fields: ['status'], version: '0.0.9' });
    const diff = invoke(cwd, 'browser-diff', narrow, spec);
    assert.deepEqual(diff.added, ['date']);
    assert.equal(diff.expandsScope, true);
    assert.equal(invoke(cwd, 'browser-diff', spec, narrow).code, 'VERSION_REQUIRED');
    assert.equal(invoke(cwd, 'browser-diff', narrow, source((site === 'ppm' ? 'erp' : 'ppm') + '.browser')).code,
      'IDENTITY_CHANGED');
    fs.writeFileSync(narrow, '{"site":"ppm","site":"erp"}');
    assert.equal(invoke(cwd, 'browser-check', narrow).code, 'INVALID_JSON');
  }
});

test('a personal multi-tool catalog verifies each declared tool and its own argument mirrors', () => {
  const cwd = workspace();
  const { id, version, authNeeds, ...one } = json(source('observations.author.example'));
  const two = { ...one, tool: 'second_read' };
  const record = json(source('observations.tool.example'));
  const catalog = fixture(cwd, { tools: [record, { ...record, name: two.tool }] });
  const plan = fixture(workspace(), { id, version, authNeeds, operations: [one, two] });
  const first = json(source('observations.cases.example')).steps[0];
  const cases = fixture(workspace(), { version: 1, steps: [first, { ...first, tool: two.tool }] });
  assert.equal(invoke(cwd, 'generate', catalog, plan).tools, 2);
  const reference = invoke(cwd, 'reference', draft(cwd), 'readings', one.tool);
  const check = ['reference-check', draft(cwd), path.join(cwd, reference.output)];
  assert.equal(invoke(cwd, ...check, 'readings', one.tool).ok, true);
  assert.equal(invoke(cwd, ...check).code, 'USAGE');
  assert.equal(invoke(cwd, ...check, 'readings', two.tool).code, 'REFERENCE_MISMATCH');
  assert.equal(invoke(cwd, ...check, 'other', one.tool).code, 'REFERENCE_MISMATCH');
  const args = ['verify', draft(cwd), cases, catalog, plan];
  assert.equal(invoke(cwd, ...args, 'limit=Limit').code, 'UNEXPECTED_MIRRORS');
  const pins = [one, two].map(item => item.tool + '.limit=Limit');
  assert.equal(invoke(cwd, ...args, pins[0]).ok, false);
  const replay = invoke(cwd, ...args, ...pins);
  assert.ok(replay.ok, replay.code);
  assert.equal(replay.catalog.records.length, 2);
  assert.notEqual(replay.catalog.records[0].toolDigest, replay.catalog.records[1].toolDigest);
  fs.writeFileSync(cases, JSON.stringify({ version: 1, steps: [first] }));
  assert.equal(invoke(cwd, ...args, ...pins).code, 'COVERAGE_INCOMPLETE');
});

test('an unbound kit reference installs with distinct principals and never imports the author’s authority', () => {
  const { inspect } = require('../../../client/main/connector-platform/installed-recipient.cjs');
  const { installPlugin, installSkill } = require('../../../client/tests/fixtures/connector-recipient.cjs');
  const { identity } = require('../../../client/tests/helpers/platform-session-fixture.cjs');
  const cwd = workspace();
  const spec = source('observations.mcp.connector');
  const args = ['reference', spec, 'observations', 'list_observations'];
  const report = invoke(cwd, ...args);
  assert.ok(report.ok, report.code);
  assert.equal(report.bindingRequired, true);
  const file = path.join(cwd, report.output);
  const value = fs.readFileSync(file, 'utf8');
  assert.deepEqual(JSON.parse(value), { version: 1, slot: args[2], tool: args[3], definition: report.definition });
  const principals = new Set();
  for (const id of ['one', 'two']) {
    const actor = identity(id), profile = workspace(), app = { getPath: () => profile };
    for (const selected of [installPlugin(app, value), installSkill(app, actor, value)]) {
      const { principal, label, checksum, ...request } = inspect(app, actor, selected);
      assert.deepEqual({ version: 1, ...request }, JSON.parse(value));
      principals.add(principal.digest);
    }
  }
  assert.equal(principals.size, 4);
  assert.equal(invoke(cwd, ...args).code, 'OUTPUT_UNAVAILABLE');
  assert.equal(fs.readFileSync(file, 'utf8'), value);
  assert.equal(invoke(cwd, 'reference-check', spec, file, args[2], args[3]).bindingRequired, true);
  const latest = fixture(cwd, { ...json(spec), version: '1.1.0' });
  assert.equal(invoke(cwd, 'reference-check', latest, file, args[2], args[3]).code, 'DEFINITION_MISMATCH');
  for (const key of ['account', 'target', 'credential', 'grant', 'fields', 'instanceId', 'policyRevision']) {
    const copy = fixture(cwd, { ...json(file), [key]: 'private-fixture' });
    assert.equal(invoke(cwd, 'reference-check', spec, copy, args[2], args[3]).code, 'INVALID_REFERENCE');
  }
  const invalid = path.join(cwd, 'bad.json');
  for (const broken of [value.replace('{', '{"slot":"another",'), value + ' '.repeat(1024)]) {
    fs.writeFileSync(invalid, broken);
    assert.equal(invoke(cwd, 'reference-check', spec, invalid, args[2], args[3]).code, 'INVALID_REFERENCE');
  }
  const empty = workspace();
  assert.equal(invoke(empty, 'reference', spec, '../private-fixture', args[3]).code, 'INVALID_REFERENCE');
  assert.equal(invoke(empty, 'reference', spec, 'observations', 'missing').code, 'TOOL_UNSUPPORTED');
  assert.equal(invoke(empty, 'reference', source('ppm.connector'), 'ppm', 'list_products').code, 'RECIPIENT_UNSUPPORTED');
  assert.equal(invoke(empty, 'reference-check', source('ppm.connector'), file, args[2], args[3]).code, 'RECIPIENT_UNSUPPORTED');
  assert.deepEqual(fs.readdirSync(empty), []);
});

test('an unregistered OpenAPI service goes from an extracted kit to four separately authorized callers', async t => {
  const { setup } = require('../../../client/tests/fixtures/connector-scope.cjs');
  const { serve } = require('../../../client/tests/fixtures/connector-https.cjs');
  const cwd = workspace(), slot = 'dockyard', tool = 'find_dock_visits';
  // No provider, product taxonomy, routing rule or vendor-specific runtime.
  const item = { type: 'object', required: ['visit', 'bay', 'state', 'internal'],
    properties: { visit: { type: 'integer' }, bay: { type: 'string' }, state: { type: 'string' }, internal: { type: 'string' } } };
  const schema = { type: 'object', required: ['visits'], properties: { visits: { type: 'array', items: item } } };
  const api = fixture(cwd, { openapi: '3.1.0', info: { title: 'Synthetic dock scheduling', version: '1.0.0' },
    components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } }, security: [{ bearer: [] }],
    paths: { '/yard/visits': { get: { operationId: tool, parameters: [{ in: 'query', name: 'take', required: true,
      schema: { type: 'integer', minimum: 1, maximum: 5 } }],
    responses: { 200: { description: 'Dock visits', content: { 'application/json': { schema } } } } } } } });
  const plan = fixture(workspace(), { id: 'freight.docks', version: '1.0.0', tool, capability: 'visits.read',
    purpose: 'List scheduled dock visits and assigned bays.', terms: ['到港预约', '泊位'],
    authNeeds: ['personalKey'], key: 'visit', expose: ['bay', 'state'], maxItemsFrom: 'take' });
  const created = invoke(cwd, 'generate', api, plan);
  assert.ok(created.ok, created.code);
  const generated = invoke(cwd, 'reference', draft(cwd), slot, tool);
  assert.ok(generated.ok, generated.code);
  const file = path.join(cwd, generated.output);
  assert.equal(invoke(cwd, 'reference-check', draft(cwd), file, slot, tool).bindingRequired, true);
  const call = { slot, tool, args: { take: 1 } };
  const f = await setup(t, undefined, { spec: json(draft(cwd)), reference: fs.readFileSync(file, 'utf8'),
    call, text: '查询到港预约的泊位', target: 'https://archive.invalid', fields: ['bay', 'state'], resources: [71],
    scope: () => ({ fields: ['state'], resources: [71], purpose: 'Check dock visit status' }) });
  const { calls } = await serve(t, res => res.end(JSON.stringify({
    visits: [{ visit: 71, bay: 'West', state: 'OPEN', internal: 'Private notes' }],
  })));
  for (const kind of ['skill', 'plugin']) assert.equal(f.open(kind).ok, false);
  assert.equal((await f.page()).ok, false);
  assert.equal(calls.length, 0);
  const chat = f.chat();
  assert.ok(chat?.reader, chat?.code);
  const search = await chat.reader.search('到港预约');
  assert.ok(search.ok && JSON.stringify(search.value).includes(tool));
  assert.deepEqual((await chat.reader.call(call)).value.rows[0].data, { bay: 'West', state: 'OPEN' });
  for (const kind of ['skill', 'plugin', 'page']) {
    assert.equal((await f.change(kind)).ok, true);
    const response = kind === 'page' ? await f.page() : await f.open(kind).reader.call(call);
    assert.deepEqual(response.value.rows[0].data, { state: 'OPEN' });
  }
  assert.equal(calls.length, 4);
  assert.ok(calls.every(r => r.method === 'GET' && r.path === '/yard/visits?take=1'));
  assert.equal((await f.change('plugin', false)).ok, true);
  assert.equal(f.open('plugin').ok, false);
  assert.ok(f.open('skill').reader);
  assert.equal(calls.length, 4);
});
