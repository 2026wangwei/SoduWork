'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { project } = require('../main/connector-platform/author-openapi.cjs');
const contract = require('../main/connector-platform/read-contract.cjs');
const rest = require('../main/connector-platform/local-rest.cjs');
const sample = require('../../docs/superpowers/plans/connector-platform/observatory.openapi.example.json');
const plan = require('../../docs/superpowers/plans/connector-platform/observatory.author.example.json');
const endpoint = '/night/v3/windows';

function fixture() {
  const doc = structuredClone(sample);
  const item = doc.paths[endpoint];
  const op = item.get;
  const [take] = op.parameters;
  const ok = op.responses[200];
  const body = ok.content['application/json'].schema;
  const list = body.properties.windows;
  return { doc, item, op, take, ok, body, list, row: list.items };
}

function refuse(code, cases) {
  for (const mutate of cases) {
    const f = fixture();
    mutate(f);
    assert.throws(() => project(f.doc, plan), { message: code }, String(mutate));
  }
}

test('a projected operation keeps the wire names and constraints used by the existing REST driver', () => {
  const tool = project(sample, plan);
  const args = contract.argumentsFor(tool, { take: 1, fromHour: 13 });
  assert.throws(() => contract.argumentsFor(tool, { take: 1, fromHour: 24 }), /INVALID_ARGUMENT/);
  assert.throws(() => contract.argumentsFor(tool, { take: 1 }), /INVALID_ARGUMENT/);
  assert.throws(() => contract.argumentsFor(tool, { ...args, headers: {} }), /INVALID_ARGUMENT/);
  const url = rest.execute({ tool, args, get: (path, query) => path + '?' + query });
  assert.equal(url, '/night/v3/windows?take=1&fromHour=13');
  const record = { windowId: 'A', dome: 'West', minutes: 20, available: true, observer: 'internal' };
  const read = (...windows) => contract.project(tool, plan.expose, args, { windows });
  assert.deepEqual(read(record), [{ key: 'A', data: { dome: 'West', minutes: 20, available: true } }]);
  assert.throws(() => read(record, { ...record, windowId: 'B' }), /LIMIT_EXCEEDED/);
  assert.throws(() => read({ ...record, observer: 1 }), /SCHEMA_CHANGED/);
});

test('OpenAPI 3.0 and 3.1 select a GET by exact id and ignore document prose, examples and private origin', () => {
  const expected = project(sample, plan);
  const { doc, item, op, take, ok, row } = fixture();
  doc.openapi = '3.0.3';
  doc.paths['/unrelated'] = { post: { operationId: 'create' } };
  op.security = doc.security;
  delete doc.security;
  doc.components.securitySchemes.personal.scheme = 'Bearer';
  item.parameters = [op.parameters.shift()];
  op.description = take.example = ok.content['application/json'].example = row.properties.dome.example = 'untrusted';
  doc.servers = [{ url: 'https://alternate.example.invalid/' }];
  assert.deepEqual(project(doc, plan), expected);
  delete doc.servers;
  assert.deepEqual(project(doc, plan), expected);
  assert.deepEqual(project(sample, plan), expected);
});

test('rejects unsupported sources, ambiguous operations and path or server substitutions', () => {
  refuse('SOURCE_UNSUPPORTED', [null, [], {}, '3.1', '3.1.x', '3.2.0'].map(version => ({ doc }) => doc.openapi = version));
  refuse('OPERATION_UNSUPPORTED', [
    ({ op }) => op.operationId = 'other',
    ({ doc, item }) => doc.paths['/second'] = item,
    ({ item, op }) => item.post = op,
    ({ doc }) => doc.paths['/other'] = { $ref: 'https://other.invalid' },
    ({ doc, item }) => doc.paths = { [endpoint]: { post: item.get } },
    ({ op }) => op.requestBody = {},
    ({ op }) => op.callbacks = {},
    ({ op }) => op.servers = [],
    ({ item }) => item.servers = [],
    ({ doc }) => doc.servers.push(doc.servers[0]),
    ...['//other', '/{id}', '/x?fixed=1', '/%2e', '/..', '/a\\b', '/' + 'a'.repeat(240)]
      .map(path => ({ doc, item }) => doc.paths = { [path]: item }),
    ...['http://service.invalid', 'https://service.invalid/v1', 'https://service.invalid/?a=b',
      'https://user@service.invalid', 'https://{subdomain}.invalid'].map(url => ({ doc }) => doc.servers = [{ url }]),
  ]);
});

test('missing, anonymous, compound, indirect or overridden auth never falls back to bearer', () => {
  refuse('AUTH_UNSUPPORTED', [
    ({ doc }) => delete doc.security,
    ({ doc }) => delete doc.components,
    ({ doc }) => doc.components.securitySchemes.personal = { $ref: '#/components/securitySchemes/auth' },
    ({ doc }) => doc.components.securitySchemes.personal.scheme = 'basic',
    ({ doc }) => doc.components.securitySchemes.personal.type = 'apiKey',
    ...[null, {}, [], [{}], [{ personal: 'scope' }], [{ personal: ['scope'] }], [{ personal: [], other: [] }],
      [{ personal: [] }, {}], [{ missing: [] }]].map(security => ({ op }) => op.security = security),
  ]);
});

test('rejects parameter overrides and constraints the REST query cannot preserve', () => {
  refuse('INPUT_UNSUPPORTED', [
    ({ op }) => delete op.parameters,
    ({ item, take }) => item.parameters = [take],
    ({ op, take }) => op.parameters.push(take),
    ({ take }) => take.required = false,
    ({ take }) => take.in = 'header',
    ({ take }) => take.name = 'invalid.name',
    ({ take }) => take.schema.type = 'number',
    ({ take }) => take.schema.minimum = 0,
    ({ take }) => delete take.schema.maximum,
    ({ take }) => take.schema.enum = [1, 3],
    ({ take }) => take.schema.$ref = '#/components/schemas/count',
    ({ op, take }) => op.parameters.push(...Array.from({ length: 15 }, (_, i) => ({ ...take, name: 'p' + i }))),
    ...[-1, -0, 1.5, '1', null, 10, Number.MAX_SAFE_INTEGER + 1].map(value => ({ take }) => take.schema.minimum = value),
  ]);
  assert.throws(() => project(sample, { ...plan, maxItemsFrom: 'fromHour' }), /INPUT_UNSUPPORTED/);
  assert.throws(() => project(sample, { ...plan, maxItemsFrom: 'missing' }), /INPUT_UNSUPPORTED/);
});

test('rejects response shapes and type constraints the existing REST reader cannot enforce', () => {
  refuse('OUTPUT_UNSUPPORTED', [
    ({ op }) => delete op.responses[200],
    ({ op }) => op.responses[201] = {},
    ({ ok }) => ok.content['text/plain'] = {},
    ({ ok }) => ok.headers = { 'Next-Page': {} },
    ({ body }) => body.properties.other = { type: 'integer' },
    ({ body }) => body.required = [],
    ({ list }) => list.type = 'object',
    ({ list }) => list.maxItems = 2,
    ({ row }) => row.required.pop(),
    ({ row }) => row.required[0] = 'dome',
    ({ row }) => row.additionalProperties = false,
    ({ row }) => row.properties.dome.type = 'object',
    ({ row }) => row.properties.dome.nullable = true,
    ({ row }) => row.properties.dome.format = 'uuid',
    ({ row }) => row.properties.dome = { $ref: '#/components/schemas/dome' },
    ({ row }) => row.properties.minutes.minimum = 1,
  ]);
});
