'use strict';

// Declaration checks operate on bytes. They confer no origin, policy or execution rights.
const { createHash } = require('node:crypto');
const { byteLimit, parse, contentProblem, privateField } = require('./declaration-data.cjs');
const drivers = require('./driver-catalog.cjs');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function ordered(value) {
  if (Array.isArray(value)) return value.map(ordered);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(k => [k, ordered(value[k])]));
  }
  return value;
}

function issue(stage, code, path = '', requiredCapability = null, affectedTools = []) {
  return { valid: false, enabled: false, stage, code, path, requiredCapability, affectedTools };
}

// Never forward an author-supplied key, name, value or validator error.
const publicSegments = new Set([
  'apiVersion', 'kind', 'id', 'version', 'driver', 'authNeeds', 'tools', 'capabilities',
  'name', 'purpose', 'terms', 'access', 'inputs', 'output', 'http', 'method', 'path', 'query',
  'items', 'key', 'fields', 'expose', 'links', 'checks', 'maxItemsFrom'
]);
function shapeIssue(error) {
  const parts = error.instancePath.split('/').slice(1);
  const safe = [];
  for (const part of parts) {
    if (!publicSegments.has(part) && !/^(0|[1-9][0-9]?)$/.test(part)) break;
    safe.push(part);
    if (['capabilities', 'fields', 'inputs', 'query'].includes(part)) break;
  }
  const path = safe.length ? '/' + safe.join('/') : '';
  const tool = path.match(/^\/tools\/\d+/);
  return issue('shape', 'SCHEMA_UNSUPPORTED', path, null, tool ? [tool[0]] : []);
}

function semantics({ tools, capabilities, driver }) {
  const invalid = (index, field) => issue('semantics', 'SCHEMA_UNSUPPORTED',
    '/tools/' + index + '/' + field, null, ['/tools/' + index]);
  const byName = new Map();
  for (const [i, tool] of tools.entries()) {
    if (byName.has(tool.name)) return invalid(i, 'name');
    byName.set(tool.name, tool);
    const { key, fields, expose } = tool.output;
    if (expose.some(k => k === key || !Object.hasOwn(fields, k))) return invalid(i, 'output/expose');
    if (key && (!Object.hasOwn(fields, key) || !fields[key].required ||
        !['integer', 'string'].includes(fields[key].type))) return invalid(i, 'output/key');
  }
  const mapped = Object.values(capabilities).flat();
  if (mapped.length !== tools.length || new Set(mapped).size !== tools.length ||
      mapped.some(name => !byName.has(name))) return issue('semantics', 'SCHEMA_UNSUPPORTED', '/capabilities');

  const sources = new Map();
  const reachable = new Set();
  for (const [i, { name, inputs, output }] of tools.entries()) {
    const count = Object.values(inputs).filter(field => field.fromRef).length;
    if (count > 1) return invalid(i, 'inputs');
    if (!count) reachable.add(name);
    for (const { tool, parameter } of output.links || []) {
      const dest = byName.get(tool)?.inputs;
      const type = output.fields[output.key].type;
      if (!dest || !Object.hasOwn(dest, parameter) || !dest[parameter].fromRef ||
          !drivers.accepts(type, dest[parameter].type) || sources.has(tool)) return invalid(i, 'output/links');
      sources.set(tool, type);
    }
  }
  // Set iteration visits newly reached tools once, regardless of declaration order.
  for (const name of reachable) {
    for (const edge of byName.get(name).output.links || []) reachable.add(edge.tool);
  }
  for (const [i, tool] of tools.entries()) {
    if (!reachable.has(tool.name)) return invalid(i, 'inputs');
    const problem = drivers.toolProblem(driver, tool, sources.get(tool.name));
    if (problem) return invalid(i, problem);
  }
}

function inspect(bytes) {
  let spec;
  try {
    spec = parse(bytes);
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof TypeError || error instanceof RangeError)) throw error;
    return { report: issue('parse', error instanceof RangeError ? 'LIMIT_EXCEEDED' : 'INVALID_JSON') };
  }
  if (spec?.kind !== 'Connector' || spec.apiVersion !== drivers.apiVersion) {
    return { report: issue('shape', 'SCHEMA_UNSUPPORTED', spec?.kind !== 'Connector' ? '/kind' : '/apiVersion') };
  }
  const shape = drivers.validate(spec);
  if (shape.missing) return { report: issue('shape', 'DRIVER_MISSING', '/driver', 'registeredDriver') };
  if (!shape.valid) return { report: shapeIssue(shape) };
  // Ajv 8's optimized string uniqueness check uses a plain object. A term
  // named "__proto__" can repeat without entering that index.
  const duplicate = spec.tools.findIndex(({ terms }) => terms && new Set(terms).size !== terms.length);
  if (duplicate >= 0) {
    const path = '/tools/' + duplicate;
    return { report: issue('shape', 'SCHEMA_UNSUPPORTED', path + '/terms', null, [path]) };
  }
  const problem = semantics(spec);
  if (problem) return { report: problem };
  const canonical = Buffer.from(JSON.stringify(['definition-alpha1', ordered(spec)]));
  const report = issue('disabled', 'AUTH_POLICY_REQUIRED', '', 'independentReview',
    spec.tools.map((_, i) => '/tools/' + i));
  return { spec, canonical, report: { ...report, valid: true, definition: hash(canonical) } };
}

function check(bytes) {
  return inspect(bytes).report;
}

// Only the main process consumes spec and canonical. A refusal intentionally
// contains no source text, definition digest or other payload for installation.
function preflight(bytes) {
  const result = inspect(bytes);
  if (!result.report.valid) return result;
  const { spec } = result;
  const configuration = drivers.configuration(spec.driver, spec.authNeeds);
  if (!configuration) return { report: issue('shape', 'SCHEMA_UNSUPPORTED', '/authNeeds') };
  // Scan only shape-bounded strings and reuse decisions only within this check.
  const seen = new Set();
  const identity = contentProblem(spec.id, seen) || contentProblem(spec.capabilities, seen);
  if (identity) return { report: issue('content', identity) };
  for (const [i, tool] of spec.tools.entries()) {
    const fields = [...Object.keys(tool.inputs), ...Object.keys(tool.output.fields),
      ...Object.values(tool.http?.query || {}), ...(tool.output.checks || []).map(check => check.field)];
    const sensitive = fields.some(privateField);
    const code = sensitive ? 'PRIVATE_DATA' : contentProblem(tool, seen);
    if (code) {
      const path = '/tools/' + i;
      return { report: issue('content', code, path, null, [path]) };
    }
  }
  return { ...result, configuration };
}

module.exports = { check, inspect, preflight, contentProblem, byteLimit, parse };
