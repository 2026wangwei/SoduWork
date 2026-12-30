'use strict';

const { parse, contentProblem } = require('./declaration-data.cjs');

// An inert package dependency. It requests one slot but never supplies
// the execution target, credentials, permitted fields or a grant.
const sidecar = 'references/soduwork-connector.json';
const maxReference = 1024;
const revision = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const deny = () => { throw Object.assign(Error('SCOPE_DENIED'), { code: 'SCOPE_DENIED' }); };

function dependency(bytes) {
  if (!bytes?.length || bytes.length > maxReference) deny();
  let row;
  try { row = parse(bytes); } catch { deny(); }
  if (!row || Array.isArray(row) || typeof row !== 'object' ||
      Object.keys(row).length !== 4 || !['version', 'slot', 'tool', 'definition'].every(key => Object.hasOwn(row, key)) ||
      row.version !== 1 || !revision(row.definition) ||
      typeof row.slot !== 'string' || !/^[a-z][a-z0-9_-]{0,47}$/.test(row.slot) ||
      typeof row.tool !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(row.tool) ||
      ['constructor', 'prototype', 'toString', 'valueOf'].includes(row.tool) ||
      contentProblem([row.slot, row.tool])) deny();
  return { slot: row.slot, tool: row.tool, definition: row.definition };
}

module.exports = { sidecar, maxReference, dependency };
