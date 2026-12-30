'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { check, inspect, bindingDigest } = require('./check.cjs');

const dir = path.resolve(__dirname, '../../../docs/superpowers/plans/connector-platform');
const read = name => readFileSync(path.join(dir, name + '.connector.json'));
const first = read('ppm.product-only');
const three = read('ppm');
const four = read('ppm.extended');
const erp = read('erp');
const encode = value => Buffer.from(JSON.stringify(value));
const modify = (bytes, edit) => {
  const spec = JSON.parse(bytes);
  edit(spec, ...spec.tools);
  return encode(spec);
};
const binding = ['https://a.example.invalid', 'fixture-scope', 'fixture-id', 1,
  'fixture-principal', 'fixture-auth-profile', 'fixture-review', 'fixture-policy', 'fixture-grant'];

// Each vector has an independent expected outcome. Agreement alone is insufficient.
const vectors = [];
function add(name, raw, stage, context) {
  vectors.push({ name, raw: Buffer.from(raw), stage, binding: context });
}
const accept = (name, raw, context) => add(name, raw, 'disabled', context);
for (const [name, bytes] of Object.entries({ first, three, four, erp })) accept(name, bytes, binding);
for (const [name, input] of Object.entries({
  malformed: '{', trailing: '{}{}', bom: '\ufeff{}', invalidUtf8: Buffer.from([0xff]),
  repeatedKey: '{"d":1,"d":2}', nestedEscapedDuplicate: '{"a":[{"id":0,"\\u0069d":1}]}',
  unsafeInteger: '{"v":9007199254740992}', negativeOverflow: '[-9007199254740992]',
  rounded: '[1.00000000000000001]', exponent: '[1e1]', underflow: '[1e-400]', nan: '[NaN]',
  surrogate: '["\\ud800"]', badKey: '{"\\udc00":1}', nonAsciiKey: '{"变":1}',
  proto: '{"__pr\\u006fto__":1}', constructor: '{"constructor":0}', prototype: '{"x":{"prototype":0}}',
  shadowMethod: '{"toString":"text"}', shadowValue: '{"valueOf":0}',
  excessiveDepth: '['.repeat(33) + ']'.repeat(33), oversized: Buffer.alloc(1048577, 32)
})) add(name, input, 'parse');
add('depth boundary', '['.repeat(32) + ']'.repeat(32), 'shape');
accept('byte boundary', Buffer.concat([first, Buffer.alloc(1048576 - first.length, 32)]));
accept('unicode and escapes', modify(first, (_, a) => { a.purpose = '订单🚀 \u2028\u2029\\" {}: ]'; }));
accept('max safe integer', modify(erp, (_, a) => { a.inputs.limit.maximum = Number.MAX_SAFE_INTEGER; }));
accept('opaque string keys', modify(three, (_, a, b) => {
  a.output.fields.id.type = 'string';
  b.inputs.productId.type = 'string';
}));
accept('additional system', modify(first, (s, a) => {
  s.id = 'new.vendor'; a.name = 'list_records'; s.capabilities = { 'records.read': [a.name] };
}));

function changes(bytes, stage, cases) {
  for (const [name, patch] of Object.entries(cases)) add(name, modify(bytes, patch), stage);
}
changes(three, 'shape', {
  obsolete: s => { s.apiVersion = 'soduwork.connector/v1'; },
  wrongKind: s => { s.kind = 'Other'; },
  unknownDriver: s => { s.driver = 'unknown/5'; },
  grant: s => { s.reviewed = true; },
  code: s => { s.command = 'fixture-private'; },
  address: s => { s.url = 'https://example.invalid'; },
  auth: s => { s.headers = { example: 'fixture-private' }; },
  write: (_, a) => { a.access = 'write'; },
  whitespace: (_, a) => { a.purpose = '\ufeff \n'; },
  noPurpose: (_, a) => { delete a.purpose; },
  nameNewline: (_, a) => { a.name += '\n'; },
  singularLink: (_, a) => { a.output.next = a.output.links[0]; },
  linksWithoutKey: (_, a) => { delete a.output.key; },
  arbitraryCheck: (_, a, b) => { b.output.checks[0].op = 'eval'; },
  invalidSelection: (_, a, b) => { b.inputs.status.selection.values[0].value = 'A,B'; },
  optionalReference: (_, a, b) => { b.inputs.productId.required = false; },
  duplicateAuth: s => { s.authNeeds.push(s.authNeeds[0]); }
});
changes(three, 'semantics', {
  duplicateTool: (_, a, b) => { b.name = a.name; },
  duplicateMapping: s => { s.capabilities['extra.read'] = ['product_list']; },
  orphanMapping: s => { delete s.capabilities['products.read']; },
  missingTool: s => { s.capabilities['extra.read'] = ['other']; },
  missingField: (_, a) => { a.output.expose.push('secret'); },
  keyExposed: (_, a) => { a.output.expose.push('id'); },
  optionalKey: (_, a) => { a.output.fields.id.required = false; },
  booleanKey: (_, a) => { a.output.fields.id.type = 'boolean'; },
  lossyKey: (_, a) => { a.output.fields.id.type = 'number'; },
  missingEdge: (_, a) => { delete a.output.links; },
  missingTarget: (_, a) => { a.output.links[0].tool = 'other'; },
  literalTarget: (_, a) => { a.output.links[0].parameter = 'status'; },
  keyType: (_, a) => { a.output.fields.id.type = 'string'; },
  twoInputs: (_, a, b) => { b.inputs.extra = b.inputs.productId; },
  twoSources: (_, a, b) => { a.output.links.push(b.output.links[0]); },
  missingCheck: (_, a, b) => { b.output.checks.pop(); },
  repeatedCheck: (_, a, b) => { b.output.checks.push({ ...b.output.checks[0], field: 'other' }); },
  wrongScope: (_, a, b) => { b.output.checks[0].scope = 'row'; },
  rowType: (_, a, b) => { b.output.fields.status.type = 'integer'; },
  rootList: (_, a, b) => { b.output.checks[0].field = 'bugs'; },
  visibleDetailKey: (_, a, b, c) => { c.output.expose.push('id'); },
  missingDetailKey: (_, a, b, c) => { delete c.output.fields.id; },
  wrongDetailKey: (_, a, b, c) => { c.output.fields.id.type = 'string'; },
  ambiguousValue: (_, a, b) => { b.inputs.status.selection.values[1].value = 'OPEN'; },
  disconnectedCycle: (_, a, b) => {
    delete a.output.links;
    b.output.links.push({ tool: b.name, parameter: 'productId' });
  }
});
changes(erp, 'shape', {
  post: (_, a) => { a.http.method = 'POST'; },
  networkPath: (_, a) => { a.http.path = '//orders'; },
  escapedPath: (_, a) => { a.http.path = '/%2e%2e'; },
  newlinePath: (_, a) => { a.http.path += '\n'; },
  inlineHeader: (_, a) => { a.http.headers = {}; },
  openResponse: (_, a) => { delete a.output.fields; }
});
changes(erp, 'semantics', {
  missingParameter: (_, a) => { a.http.query = {}; },
  extraParameter: (_, a) => { a.http.query.page = 'page'; },
  alias: (_, a) => { a.inputs.page = a.inputs.limit; a.http.query.page = 'limit'; },
  reverseBounds: (_, a) => { a.inputs.limit.maximum = 0; },
  zeroLimit: (_, a) => { a.inputs.limit.minimum = 0; },
  missingLimit: (_, a) => { a.output.maxItemsFrom = 'other'; }
});

accept('unordered graph', modify(four, s => s.tools.reverse()));
accept('escaped surrogate pair', first.toString().replace('产品', '\\ud83d\\ude80'));
accept('escaped key', first.toString().replace('"id"', '"\\u0069d"'), binding);
for (const [name, raw] of [['mcp', first], ['rest', erp]]) {
  add('duplicate reserved search term ' + name,
    modify(raw, (_, a) => { a.terms = ['__proto__', '__proto__']; }), 'shape');
}
add('non-string driver', modify(three, s => { s.driver = {}; }), 'shape');
add('unsupported wire revision', modify(three, s => { s.protocolVersion = '2026-07-28'; }), 'shape');
add('empty catalog', modify(three, s => { s.tools = []; }), 'shape');
add('unsupported type', modify(three, (_, a, b) => { b.inputs.productId.type = 'any'; }), 'shape');
add('wildcard', modify(first, (_, a) => { a.output.expose = ['*']; }), 'shape');
add('empty edges', modify(three, (_, a) => { a.output.links = []; }), 'shape');
add('unsupported encoding', modify(three, (_, a, b) => { b.inputs.status.selection.encoding = 'script'; }), 'shape');
add('exact duplicate edge', modify(three, (_, a) => { a.output.links.push(a.output.links[0]); }), 'shape');
add('inherited key', modify(first, (_, a) => { a.output.key = 'hasOwnProperty'; }), 'semantics');
add('extra check', modify(three, (_, a, b) => { b.output.checks[0].input = 'other'; }), 'semantics');
add('untrusted subject', modify(first, s => { s.principal = 'other'; }), 'shape');

const alternate = ['https://b.example.invalid', 'other-scope', 'other-id', 2, 'other-principal',
  'other-auth', 'other-review', 'other-policy', 'other-grant'];
const bindings = alternate.map((value, i) => binding.with(i, value));
for (const [i, context] of bindings.entries()) accept('binding change ' + i, erp, context);

for (const { name, raw, stage } of vectors) {
  test(name, () => {
    const report = check(raw);
    assert.equal(report.stage, stage);
    assert.equal(report.enabled, false);
    assert.equal(report.valid, stage === 'disabled');
    assert.equal(Object.hasOwn(report, 'definition'), report.valid);
    if (report.valid) assert.equal(report.code, 'AUTH_POLICY_REQUIRED');
    assert.equal(Object.hasOwn(report, 'instance'), false);
    assert.equal(Object.hasOwn(report, 'canonical'), false);
  });
}

test('canonical bytes and binding digests match the independent Python reader', () => {
  const python = process.env.CONNECTOR_CONTRACT_PYTHON || path.resolve(__dirname, '../../../.local/connector-read',
    process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const result = spawnSync(python, ['-I', '-B', path.join(__dirname, 'reference.py')], {
    input: JSON.stringify(vectors.map(v => ({ raw: v.raw.toString('base64'), binding: v.binding }))),
    encoding: 'utf8', timeout: 30000, maxBuffer: 8 * 1024 * 1024
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const actual = JSON.parse(result.stdout);
  assert.equal(actual.length, vectors.length);
  for (const [i, v] of vectors.entries()) {
    const expected = { stage: v.stage };
    if (v.stage === 'disabled') {
      const { canonical, report } = inspect(v.raw);
      expected.canonical = canonical.toString('base64');
      expected.definition = report.definition;
      if (v.binding) expected.instance = bindingDigest(report.definition, v.binding);
    }
    assert.deepEqual(actual[i], expected, v.name);
  }
});

test('frozen package versions and synthetic binding', () => {
  const definitions = [first, three, four, erp].map(raw => check(raw).definition);
  assert.deepEqual(definitions, [
    '0191348be3fa75a89e80093c6b2c88c1b14378a1116c2e5f810fe57e56a1b4ad',
    '15a5b147dcded8b4255f98a3a9ee03a1621d48fd5dece21f65eb6fe726c25035',
    'a75bbb11ab3163721644135ff59a87ed50f58a6cb4c5ba655682846d37657b67',
    '73d8561a024a89ad746794436bd3e6a5efe9fe7a907e3bf2c2726562ac7d4628'
  ]);
  assert.equal(bindingDigest(definitions[3], binding), '02ea99891673829ef56a52dd03eebe6007d2f76322a2e52e754fcafc024eb33d');
  assert.equal(new Set([binding, ...bindings].map(b => bindingDigest(definitions[3], b))).size, 10);
});

test('field order is immaterial, array order and approved response semantics are bound', () => {
  const spec = JSON.parse(erp);
  spec.tools[0].output = Object.fromEntries(Object.entries(spec.tools[0].output).reverse());
  assert.equal(check(encode(spec)).definition, check(erp).definition);
  const reordered = modify(first, s => s.authNeeds.reverse());
  assert.notEqual(check(reordered).definition, check(first).definition);
  const different = modify(erp, (_, a) => { a.output.fields.id.type = 'string'; });
  assert.equal(check(different).valid, true);
  assert.notEqual(check(different).definition, check(erp).definition);
  assert.notEqual(bindingDigest(check(different).definition, binding), bindingDigest(check(erp).definition, binding));
});

test('declarations cannot fall through to legacy Studio or draft import', () => {
  const studio = require('../../../skills/mcp-studio/scripts/mcp-config.cjs');
  const { prepare } = require('../../../client/main/conversation/connector-draft.cjs');
  for (const raw of [first, three, four, erp]) {
    assert.equal(prepare(raw), undefined);
    assert.throws(() => studio.normalize(JSON.parse(raw)), /mcpServers/);
  }
  const legacy = readFileSync(path.join(dir, 'ppm.draft.json'));
  assert.equal(check(legacy).valid, false);
  assert.equal(prepare(legacy).summary.authHint, 'login');
});

test('only the first package has the same tool set as the legacy policy fixture', () => {
  const deployment = JSON.parse(readFileSync(path.join(dir, 'ppm.policy.example.json'))).bindings[0];
  const names = spec => spec.tools.map(t => t.name);
  assert.deepEqual(names(JSON.parse(first)), names(deployment));
  assert.notDeepEqual(names(JSON.parse(three)), names(deployment));
  assert.notDeepEqual(names(JSON.parse(four)), names(deployment));
  assert.deepEqual(JSON.parse(four).tools.slice(1, 3), JSON.parse(three).tools.slice(1));
});

test('CLI reports status without reflecting content, paths from the input or private bindings', () => {
  const sentinel = 'fixture-private';
  for (const [raw, code] of [
    [first, 'AUTH_POLICY_REQUIRED'],
    [Buffer.from('{"' + sentinel), 'INVALID_JSON'],
    [modify(erp, s => { s.driver = sentinel; }), 'DRIVER_MISSING'],
    [modify(first, (_, a) => { a.inputs[sentinel] = {}; }), 'SCHEMA_UNSUPPORTED'],
    [modify(first, (_, a) => { a.output.expose = ['privateField']; }), 'SCHEMA_UNSUPPORTED'],
    [Buffer.alloc(1048577), 'LIMIT_EXCEEDED']
  ]) {
    const run = spawnSync(process.execPath, [path.join(__dirname, 'check.cjs')], { input: raw, encoding: 'utf8' });
    assert.ifError(run.error);
    assert.equal(run.status, raw === first ? 0 : 1);
    assert.equal(run.stderr, '');
    assert.doesNotMatch(run.stdout, /fixture-private|privateField|example\.invalid|product_list|canonical|instance/);
    const result = JSON.parse(run.stdout);
    assert.equal(result.code, code);
    assert.equal(result.enabled, false);
    assert.deepEqual(result, check(raw));
  }
});
