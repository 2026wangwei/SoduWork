'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { preflight } = require('../../../client/main/connector-platform/declaration.cjs');
const { compare } = require('../../../client/main/connector-platform/declaration-changes.cjs');
const ppm = require('../../../docs/superpowers/plans/connector-platform/ppm.connector.json');
const extended = require('../../../docs/superpowers/plans/connector-platform/ppm.extended.connector.json');
const rest = require('../../../docs/superpowers/plans/connector-platform/observatory.connector.json');

function check(spec) {
  const result = preflight(Buffer.from(JSON.stringify(spec)));
  assert.ok(result.report.valid, result.report.code);
  return result.spec;
}

function change(base, update, version = '2.0.0') {
  const next = structuredClone(base);
  next.version = version;
  update(next, ...next.tools);
  return check(next);
}

const version = { code: 'VERSION_CHANGED' };
const mapping = { code: 'CAPABILITIES_CHANGED' };
const identical = { ok: true, changed: false, changes: [] };
const refused = { ok: false, code: 'VERSION_NOT_INCREASED' };

test('the PPM upgrade adds a tool and another use of the existing product reference', () => {
  const report = compare(check(ppm), check(extended));
  assert.deepEqual(report, { ok: true, changed: true, changes: [
    version, mapping, { code: 'LINKS_CHANGED', before: 0, after: 0 }, { code: 'TOOL_ADDED', after: 3 },
  ] });
  assert.deepEqual(compare(extended, ppm), refused);
  assert.deepEqual(compare(extended, { ...ppm, version: '0.4.0' }).changes,
    [version, mapping, { code: 'LINKS_CHANGED', before: 0, after: 0 }, { code: 'TOOL_REMOVED', before: 3 }]);
});

test('host-equivalent reordered object keys and signed zero are unchanged, arrays remain ordered', () => {
  const old = check(rest);
  const next = check(rest);
  next.tools[0].inputs.hour.minimum = -0;
  next.tools[0].inputs = Object.fromEntries(Object.entries(next.tools[0].inputs).reverse());
  assert.deepEqual(compare(old, next), identical);
  next.tools[0].output.expose.reverse();
  assert.deepEqual(compare(old, next), refused);
  next.version = '1.0.1';
  assert.deepEqual(compare(old, next).changes, [version, { code: 'EXPOSURE_REORDERED', before: 0, after: 0 }]);
});

test('identity and strictly increasing versions are required even above Number.MAX_SAFE_INTEGER', () => {
  assert.deepEqual(compare(ppm, rest), { ok: false, code: 'ID_MISMATCH' });
  assert.deepEqual(compare(ppm, { ...extended, version: ppm.version }), refused);
  for (const [a, b] of [
    ['1.9.9', '1.10.0'], ['9.10.11', '10.0.0'], ['0.0.9007199254740992', '0.0.9007199254740993'],
    ['9999999999999999999999.0.1', '10000000000000000000000.0.0'],
  ]) {
    const old = check({ ...ppm, version: a });
    const next = check({ ...ppm, version: b });
    assert.deepEqual(compare(old, next), { ok: true, changed: true, changes: [version] });
    assert.deepEqual(compare(next, old), refused);
  }
});

test('order, capability reassignment and description edits use both positions without echoing content', () => {
  const next = change(ppm, (candidate, product) => {
    candidate.capabilities['private.area'] = candidate.capabilities['products.read'];
    delete candidate.capabilities['products.read'];
    product.terms.push('private example');
    candidate.tools.reverse();
  });
  const snapshot = structuredClone(next);
  assert.deepEqual(compare(ppm, next).changes, [
    version, mapping, { code: 'TOOL_ORDER_CHANGED' },
    { code: 'CAPABILITY_REMAPPED', before: 0, after: 2 },
    { code: 'DESCRIPTION_CHANGED', before: 0, after: 2 },
  ]);
  assert.deepEqual(next, snapshot);
  const renamed = change(rest, (candidate, tool) => {
    tool.name = 'private_method';
    candidate.capabilities['observatory.viewing'] = [tool.name];
  });
  assert.deepEqual(compare(rest, renamed).changes, [
    version, mapping, { code: 'TOOL_REMOVED', before: 0 }, { code: 'TOOL_ADDED', after: 0 },
  ]);
});

test('REST routing, bounds, new disclosure, removed disclosure and result constraints are independent', () => {
  const next = change(rest, (_, tool) => {
    tool.http.path = '/changed/private';
    tool.inputs.hour.minimum = 1;
    tool.output.maxItemsFrom = 'hour';
    tool.output.fields.minutes.type = 'string';
    tool.output.expose = ['minutes', 'available', 'observer'];
  });
  const codes = ['INPUTS_CHANGED', 'HTTP_CHANGED', 'OUTPUT_CHANGED',
    'EXPOSURE_ADDED', 'EXPOSURE_REMOVED', 'CONSTRAINTS_CHANGED'];
  assert.deepEqual(compare(rest, next).changes, [version, ...codes.map(code => ({ code, before: 0, after: 0 }))]);
});

test('driver, authentication, selection and row validation changes do not disappear during review', () => {
  const next = change(ppm, (candidate, _, bugs) => {
    candidate.authNeeds = ['personalKey'];
    bugs.inputs.status.selection.values.pop();
    bugs.output.checks[0].field = 'product';
  });
  assert.deepEqual(compare(ppm, next).changes, [version, { code: 'AUTH_CHANGED' },
    { code: 'INPUTS_CHANGED', before: 1, after: 1 }, { code: 'CONSTRAINTS_CHANGED', before: 1, after: 1 }]);
  const switched = change(rest, (candidate, tool) => {
    candidate.driver = 'mcp.http/1';
    delete tool.http;
    delete tool.output.maxItemsFrom;
    tool.inputs = {};
  });
  assert.deepEqual(compare(rest, switched).changes, [version, { code: 'DRIVER_CHANGED' },
    { code: 'INPUTS_CHANGED', before: 0, after: 0 }, { code: 'HTTP_CHANGED', before: 0, after: 0 },
    { code: 'CONSTRAINTS_CHANGED', before: 0, after: 0 }]);
});
