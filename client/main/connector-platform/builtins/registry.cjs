'use strict';

// An adapter can narrow an existing local provider. A declaration supplied
// by an author is data and cannot add to this table or select a module.
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { provider } = require('../../conversation/connector-provider.cjs');
const { preflight } = require('../declaration.cjs');

// Pin the reviewed provider contract including transport, scopes, field
// selection and commands. A change requires reviewing the projection too.
const registrations = new Map([
  ['gmail', ['58f65f59cab0a2998b09aa2d20edc57a0f5de273361f21d1a0657743e5c1ca35', () => require('./gmail.cjs')]],
  ['google-drive', ['8cf8d66cf9922f1674ab149a77124979238dc364f721eca417f3d199e9244abd', () => require('./google-drive.cjs')]],
  ['jira', ['d51fb29dc7de2afbff6ccd73fe135e8d0ca4e535cf20ba5b7a9809a1214f882e', () => require('./jira.cjs')]],
  ['hubspot', ['054bd23dd9f67d689c14090d9dd606a57d44790fba4dc2cff3db09354291b9c1', () => require('./hubspot.cjs')]],
  ['mysql', ['caadcf00f6ee9ea93b0f248e473f581110a351b8285bdae8819c69b89a841361', () => require('./mysql.cjs')]],
  ['mongodb', ['d9ac48929e1f58ebe36aad3c4e38ea0816ae206f0ff9b917c4abf50ab91ecd69', () => require('./mongodb.cjs')]],
]);

function matches(doc, pin, adapter) {
  if (!doc || createHash('sha256').update(JSON.stringify(doc)).digest('hex') !== pin ||
      typeof adapter.command !== 'function' || typeof adapter.project !== 'function' ||
      typeof adapter.disclosure !== 'string' || !adapter.disclosure.trim() ||
      doc.id !== adapter.provider || !/^[a-z][a-z0-9-]{24,47}$/.test(adapter.slot)) return false;
  const { driver, tools } = adapter.declaration;
  if (driver !== (doc.accountLogin ? 'builtin.oauth/1' : 'builtin.local/1')) return false;
  const root = adapter.pagedTool || adapter.rootTool;
  return tools.some(t => t.name === root) && tools.every(t =>
    t.access === 'read' && doc.tools.some(source => source.name === t.name && source.readOnly === true));
}

function compile(id, pin, load) {
  try {
    const doc = provider(id);
    if (!doc) return;
    const adapter = load();
    if (!matches(doc, pin, adapter)) return;
    const { report } = preflight(Buffer.from(JSON.stringify(adapter.declaration)));
    if (report.valid) return Object.freeze({ ...adapter, pin, name: doc.name, definition: report.definition,
      database: doc.setup?.kind === 'database' });
  } catch {
    // Isolate a broken bundled module. Inventory checks still fail the
    // build if any shipped definition is missing from this registry.
    return;
  }
}

let compiled;
function entries() {
  if (compiled) return compiled;
  const result = [], slots = new Set(), ids = new Set();
  for (const [id, [pin, load]] of registrations) {
    const adapter = compile(id, pin, load);
    if (!adapter) continue;
    if (slots.has(adapter.slot) || ids.has(adapter.declaration.id)) throw Error('Duplicate built-in reader');
    slots.add(adapter.slot);
    ids.add(adapter.declaration.id);
    result.push(adapter);
  }
  compiled = Object.freeze(result);
  return compiled;
}

const find = spec => entries().find(item => isDeepStrictEqual(item.declaration, spec));
const byProvider = id => registrations.has(id) ? entries().find(item => item.provider === id) : undefined;
module.exports = Object.freeze({ entries, find, byProvider, matches });
