'use strict';

// The CLI preflights the declaration and strictly parses the case file.
// Exercise the portable read contract only. No transport, approval or grant.
const { isDeepStrictEqual } = require('node:util');
const { argumentsFor, project } = require('../../../client/main/connector-platform/read-contract.cjs');

const publicCodes = new Set(['INVALID_ARGUMENT', 'REF_REQUIRED', 'REF_CONFLICT', 'SCOPE_DENIED',
  'RESULT_MISMATCH', 'SCHEMA_CHANGED', 'LIMIT_EXCEEDED']);
const rejected = (code, step) => ({ ok: false, code, ...(step === undefined ? {} : { step }) });
const index = n => Number.isSafeInteger(n) && n >= 0 && !Object.is(n, -0);

function shape(value, names) {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
}

// Only already-checked rows can provide a synthetic key. A matching key
// from a different relation must never authorize the same lookup.
function resolveKey(history, tool, from) {
  if (!shape(from, ['step', 'row']) || !index(from.step) || !index(from.row)) return;
  const source = history[from.step];
  if (!source || from.row >= source.keys.length) return;
  if (source.links?.some(link => link.tool === tool.name && tool.inputs[link.parameter]?.fromRef))
    return source.keys[from.row];
}

function replay(spec, cases) {
  if (!shape(cases, ['version', 'steps']) || cases.version !== 1 ||
      !Array.isArray(cases.steps) || !cases.steps.length) return rejected('CASES_INVALID');
  if (cases.steps.length > 128) return rejected('LIMIT_EXCEEDED');
  const tools = new Map(spec.tools.map(tool => [tool.name, tool]));
  const covered = new Set();
  const history = [];
  for (const [i, step] of cases.steps.entries()) {
    const fields = ['tool', 'args', 'response', 'expect'];
    if (step && Object.hasOwn(step, 'from')) fields.push('from');
    if (!shape(step, fields) || typeof step.tool !== 'string' || !Array.isArray(step.expect))
      return rejected('CASES_INVALID', i);
    if (step.expect.length > 100) return rejected('LIMIT_EXCEEDED', i);
    const tool = tools.get(step.tool);
    if (!tool) return rejected('TOOL_UNKNOWN', i);
    let key;
    if (Object.hasOwn(step, 'from')) {
      key = resolveKey(history, tool, step.from);
      if (key === undefined) return rejected('REF_INVALID', i);
    }
    try {
      const args = argumentsFor(tool, step.args, key);
      const rows = project(tool, tool.output.expose, args, step.response);
      if (!isDeepStrictEqual(rows.map(row => row.data), step.expect))
        return rejected('EXPECTATION_MISMATCH', i);
      // Empty results are useful edge cases but cannot prove field projection.
      if (rows.some(row => Object.keys(row.data).length)) covered.add(tool.name);
      history.push({ links: tool.output.links, keys: rows.map(row => row.key) });
    } catch (error) {
      return rejected(publicCodes.has(error.code) ? error.code : 'CASES_INVALID', i);
    }
  }
  if (covered.size !== tools.size) return rejected('COVERAGE_INCOMPLETE');
  return { ok: true, steps: history.length, tools: covered.size };
}

module.exports = { replay };
