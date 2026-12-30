'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { compare } = require('./review-mcp.cjs');

const base = path.resolve(__dirname, '../../../docs/superpowers/plans/connector-platform');
const declaration = path.join(base, 'observations.mcp.connector.json');
const catalog = path.join(base, 'observations.tool.example.json');
const encode = value => Buffer.from(JSON.stringify(value));
const spec = readFileSync(declaration);
const remote = readFileSync(catalog);
function invoke(...args) {
  const output = spawnSync(process.execPath, [require.resolve('./review-mcp.cjs'), ...args],
    { encoding: 'utf8', timeout: 10000 });
  assert.equal(output.stderr, '');
  const result = JSON.parse(output.stdout);
  assert.equal(output.status, result.valid ? 0 : 1);
  return result;
}

test('offline MCP review reproduces the operator example without granting a binding', () => {
  const { definition, tool, mcp } = require(path.join(base, 'observations.policy.example.json')).bindings[0];
  const candidate = invoke(declaration, catalog, 'limit=Limit');
  assert.deepEqual(candidate, { valid: true, enabled: false, reviewRequired: true, definition, tool, mcp });
  assert.equal(invoke(declaration, catalog).valid, false);
  assert.equal(invoke(declaration, path.join(base, 'private-missing-file')).code, 'INVALID_SOURCE');
  assert.equal(invoke().code, 'INVALID_ARGUMENT');
});

test('mirror consent cannot be inferred from annotations, repeated, or extended to a second header', () => {
  for (const names of [[], ['limit=Other'], ['limit=Limit', 'limit=Limit'], ['other=Limit'],
    ['limit=Limit=Extra'], ['limit=Limit\nAuthorization'], ['limit=Limit', 'private=Other']]) {
    assert.equal(compare(spec, remote, names).valid, false);
  }
  const without = JSON.parse(remote);
  delete without.inputSchema.properties.limit['x-mcp-header'];
  assert.deepEqual(compare(spec, encode(without), []).mcp.mirrors, []);
  assert.equal(compare(spec, encode(without), ['limit=Limit']).valid, false);
});

test('no managed downgrade, duplicate JSON, unsafe advertised tool or diagnostic echo', () => {
  const args = ['limit=Limit'];
  for (const name of ['ppm', 'ppm.product-only', 'erp']) {
    const other = readFileSync(path.join(base, name + '.connector.json'));
    assert.equal(compare(other, remote, args).code, 'UNSUPPORTED');
  }
  const invalid = Buffer.from('{"name":"x","\\u006eame":"list_observations"}');
  assert.equal(compare(invalid, remote, args).code, 'DECLARATION_REJECTED');
  assert.equal(compare(spec, invalid, args).code, 'INVALID_CATALOG');
  const other = JSON.parse(remote);
  other.description = 'synthetic-private-operator-notes';
  const result = compare(spec, encode(other), args);
  assert.notEqual(result.mcp.toolDigest, compare(spec, remote, args).mcp.toolDigest);
  assert.doesNotMatch(JSON.stringify(result), /synthetic-private/);
  other.annotations.destructiveHint = true;
  assert.deepEqual(compare(spec, encode(other), args), { valid: false, enabled: false, code: 'SCHEMA_CHANGED' });
  other.name = other.description;
  assert.deepEqual(compare(spec, encode(other), args), { valid: false, enabled: false, code: 'TOOL_NOT_DECLARED' });
});
