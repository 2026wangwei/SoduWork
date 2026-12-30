'use strict';

// Compare an author's declaration with one independently obtained tools/list
// record. Never fetch the catalog, infer header permission, or save a grant.
const path = require('node:path');
const snapshot = require('../../../client/main/conversation/metadata-snapshot.cjs');
const { byteLimit, preflight } = require('../../../client/main/connector-platform/declaration.cjs');
const { evidence } = require('./mcp-evidence.cjs');

const refused = code => ({ valid: false, enabled: false, code });
function compare(declaration, record, names) {
  return evidence(preflight(declaration), record, names);
}

function read(file) {
  const absolute = path.resolve(file);
  return snapshot.read(path.dirname(absolute), absolute, { maxBytes: byteLimit }).bytes;
}

function run([declaration, record, ...names]) {
  if (!declaration || !record || names.length > 16) return refused('INVALID_ARGUMENT');
  try { return compare(read(declaration), read(record), names); }
  catch { return refused('INVALID_SOURCE'); }
}

module.exports = { compare };
if (require.main === module) {
  const outcome = run(process.argv.slice(2));
  console.log(JSON.stringify(outcome));
  if (!outcome.valid) process.exitCode = 1;
}
