'use strict';

// Offline schema evidence. Neither the author plan nor a matching hash conveys a grant.
const { createHash } = require('node:crypto');
const { isDeepStrictEqual: equal } = require('node:util');
const { preflight, parse } = require('../../../client/main/connector-platform/declaration.cjs');
const { identifier, object, keys, isScalar } = require('../../../client/main/connector-platform/local-mcp-schema.cjs');

class Refusal extends Error {
  constructor(code, toolIndex) { super(code); this.toolIndex = toolIndex; }
}
function need(ok, code, index) {
  if (!ok) throw new Refusal(code, index);
}
const same = (a, b) => Array.isArray(a) && a.length === b.length &&
  new Set(a).size === a.length && a.every(name => b.includes(name));
const managed = auth => same(auth, ['organizationHeader', 'userOAuth']);

// The bounded JSON reader permits ASCII keys and safe integer tokens only.
// Emit keys directly in lexical order, including numeric-looking keys.
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (object(value)) return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  need(!Object.is(value, -0), 'INVALID_JSON');
  return JSON.stringify(value);
}
const digest = schema => createHash('sha256').update(canonical(schema)).digest('hex');

function catalog(source) {
  need(keys(source, ['tools']) && Array.isArray(source.tools) && source.tools.length > 0 &&
    source.tools.length <= 500, 'SOURCE_UNSUPPORTED');
  const entries = new Map();
  for (const tool of source.tools) {
    need(typeof tool?.name === 'string' && tool.name.trim() && !entries.has(tool.name), 'SOURCE_UNSUPPORTED');
    entries.set(tool.name, tool);
  }
  return entries;
}

// Use a deliberately narrow subset of the Hub schema reader. Never evaluate
// references, infer a missing output type, or accept new mirror requirements.
const schemaKeys = (node, allowed) => keys(node, ['title', 'description', ...allowed]) &&
  [node.title, node.description].every(value => value === undefined || typeof value === 'string');
function record(node, i, code) {
  need(schemaKeys(node, ['type', 'properties', 'required', 'additionalProperties']) &&
    node.type === 'object' && object(node.properties) &&
    (node.additionalProperties === undefined || typeof node.additionalProperties === 'boolean'), code, i);
  const { properties, required = [] } = node;
  need(Array.isArray(required) && new Set(required).size === required.length &&
    required.every(k => typeof k === 'string' && Object.hasOwn(properties, k)), code, i);
  return { properties, required };
}

function inputType(field, i) {
  if (schemaKeys(field, ['type']) && ['integer', 'number', 'string'].includes(field.type)) return field.type;
  need(schemaKeys(field, ['anyOf']) && Array.isArray(field.anyOf) && field.anyOf.length === 2 &&
    field.anyOf.every(x => schemaKeys(x, ['type'])) &&
    same(field.anyOf.map(x => x.type), ['number', 'string']), 'INPUT_UNSUPPORTED', i);
  return 'numberOrString';
}

function selected(entries, name, i) {
  const remote = entries.get(name);
  need(remote && keys(remote, ['name', 'annotations', 'description', 'title', 'inputSchema', 'outputSchema']) &&
    remote.annotations?.readOnlyHint === true &&
    (remote.annotations.destructiveHint === undefined || remote.annotations.destructiveHint === false),
    'OPERATION_UNSUPPORTED', i);
  return remote;
}

function rows(schema, items, parentField, i) {
  const code = 'OUTPUT_UNSUPPORTED';
  let row = record(schema, i, code);
  if (items !== undefined) {
    const array = row.properties[items];
    need(row.required.includes(items) && schemaKeys(array, ['type', 'items']) && array.type === 'array', code, i);
    if (parentField !== undefined) {
      const key = row.properties[parentField];
      need(row.required.includes(parentField) && schemaKeys(key, ['type']) && key.type === 'integer', code, i);
    }
    need(Object.keys(row.properties).length === (parentField === undefined ? 1 : 2), code, i);
    row = record(array.items, i, code);
  }
  const columns = Object.keys(row.properties);
  need(columns.length <= 48 && same(row.required, columns) && columns.every(k =>
    identifier(k) && schemaKeys(row.properties[k], ['type']) && isScalar(row.properties[k].type)), code, i);
  return Object.fromEntries(columns.map(k => [k, { type: row.properties[k].type, required: true }]));
}

function draft(entries, plan) {
  need(keys(plan, ['id', 'version', 'authNeeds', 'tools']) && Array.isArray(plan.tools) &&
    plan.tools.length >= 1 && plan.tools.length <= 8, 'PLAN_INVALID');
  need(managed(plan.authNeeds), 'AUTH_UNSUPPORTED');
  const tools = [], capabilities = new Map();
  for (const [i, item] of plan.tools.entries()) {
    need(keys(item, ['name', 'purpose', 'terms', 'capability', 'items', 'key', 'expose', 'from', 'select']) &&
      identifier(item.name) && typeof item.capability === 'string' &&
      (i === 0 ? item.from === undefined && item.select === undefined && identifier(item.items)
        : keys(item.from, ['tool', 'parameter', 'field']) && identifier(item.from.parameter) && identifier(item.from.field)) &&
      (item.items === undefined ? item.key === undefined : identifier(item.items) && identifier(item.key)), 'PLAN_INVALID', i);
    const { name, purpose, terms, capability, items, key, expose, from, select } = item;
    const remote = selected(entries, name, i);
    const { properties, required } = record(remote.inputSchema, i, 'INPUT_UNSUPPORTED');
    const fields = rows(remote.outputSchema, items, from?.field, i);
    need(!items || fields[key]?.type === 'integer', 'OUTPUT_UNSUPPORTED', i);
    const inputs = Object.create(null), checks = [];
    if (from) {
      const parent = tools.find(t => t.name === from.tool);
      need(parent?.output.items && required.includes(from.parameter), 'PLAN_INVALID', i);
      (parent.output.links ??= []).push({ tool: name, parameter: from.parameter });
      inputs[from.parameter] = { type: inputType(properties[from.parameter], i), required: true, fromRef: true };
      checks.push({ scope: 'root', field: from.field, op: 'equals', input: from.parameter });
    }
    if (select !== undefined) {
      need(items && keys(select, ['parameter', 'field', 'values']) && identifier(select.parameter) &&
        select.parameter !== from.parameter && inputType(properties[select.parameter], i) === 'string', 'PLAN_INVALID', i);
      inputs[select.parameter] = { type: 'string', required: required.includes(select.parameter),
        selection: { encoding: 'commaSeparated', values: select.values } };
      checks.push({ scope: 'row', field: select.field, op: 'inSelection', input: select.parameter });
    }
    need(same(Object.keys(inputs), Object.keys(properties)), 'INPUT_UNSUPPORTED', i);
    const output = { items, key, expose, fields, ...(checks.length ? { checks } : {}) };
    tools.push({ name, purpose, terms, access: 'read', inputs, output });
    if (!capabilities.has(capability)) capabilities.set(capability, []);
    capabilities.get(capability).push(name);
  }
  return { apiVersion: 'soduwork.connector/v1alpha1', kind: 'Connector', driver: 'mcp.http/1',
    id: plan.id, version: plan.version, authNeeds: plan.authNeeds, capabilities: Object.fromEntries(capabilities), tools };
}

// Check the parts of the managed profile that do not depend on a remote catalog.
function profile(spec) {
  need(spec.driver === 'mcp.http/1' && managed(spec.authNeeds), 'AUTH_UNSUPPORTED');
  need(spec.tools.length <= 8, 'LIMIT_EXCEEDED');
  return spec.tools.map(({ inputs, output }, i) => {
    const names = Object.keys(inputs);
    const parent = names.find(k => inputs[k].fromRef);
    need(i === 0 ? !names.length && output.items : parent && inputs[parent].required, 'RELATION_UNSUPPORTED', i);
    need(new Set(names.map(k => k.toLowerCase())).size === names.length && names.every(identifier) &&
      names.every(k => k === parent ? inputs[k].type !== 'string' : inputs[k].selection && output.items),
      'INPUT_UNSUPPORTED', i);
    const field = output.checks?.find(c => c.input === parent)?.field;
    need((output.items ? output.fields[output.key]?.type === 'integer' : !('key' in output || 'links' in output)) &&
      (!field || !output.expose.includes(field)) && (!field || output.items || output.fields[field]?.type === 'integer') &&
      Object.values(output.fields).every(f => f.required && isScalar(f.type)) &&
      new Set((output.checks || []).map(c => c.scope + '.' + c.field)).size === names.length, 'OUTPUT_UNSUPPORTED', i);
    return { names, field };
  });
}

function profileProblem(spec) {
  try { profile(spec); }
  catch (error) {
    if (error instanceof Refusal) return { code: error.message, toolIndex: error.toolIndex };
    throw error;
  }
}

function pins(entries, spec) {
  const tools = profile(spec);
  return spec.tools.map(({ name, inputs, output }, i) => {
    const { names, field } = tools[i];
    const { inputSchema, outputSchema } = selected(entries, name, i);
    const { properties, required } = record(inputSchema, i, 'INPUT_UNSUPPORTED');
    need(same(Object.keys(properties), names) && same(required, names.filter(k => inputs[k].required)) &&
      names.every(k => inputType(properties[k], i) === inputs[k].type), 'INPUT_UNSUPPORTED', i);
    if (outputSchema !== undefined) {
      const fields = rows(outputSchema, output.items, field, i);
      need(Object.keys(output.fields).every(k => equal(fields[k], output.fields[k])), 'OUTPUT_UNSUPPORTED', i);
    }
    return { schemaDigest: digest(inputSchema), outputDigest: outputSchema === undefined ? '' : digest(outputSchema) };
  });
}

// A comparison worksheet intentionally lacks deployment and approval data.
// Only selected public identifiers and schema digests leave the local catalog.
function template(spec, definition, pins) {
  const tools = spec.tools.map(({ name, inputs }, i) => ({
    name, scope: 'resource', readOnly: true,
    parameters: Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, v.type])),
    required: Object.keys(inputs).filter(k => inputs[k].required),
    schemaDigest: pins[i].schemaDigest,
  }));
  const projection = i => ({ fields: spec.tools[i].output.expose,
    ...(pins[i].outputDigest ? { outputDigest: pins[i].outputDigest } : {}) });
  const related = Object.fromEntries(tools.slice(1).map(({ name }, i) => [name, projection(i + 1)]));
  return {
    deployment: { schemaVersion: 2, bindings: [{
      id: 'example', transport: 'mcpHttp', flow: 'authorizationCodePkce', issuerRef: 'example',
      organizationHeader: 'X-Example-Organization', organizationKeyRef: 'REVIEW_REQUIRED', tools,
    }] },
    review: { provider: 'managed:example', definition, ...projection(0), related },
  };
}

// Keep this list aligned with the managed OAuth binding's protected headers.
const locked = new Set(['authorization', 'host', 'content-type', 'content-length', 'connection', 'cookie',
  'transfer-encoding', 'accept', 'upgrade', 'te', 'forwarded', 'user-agent']);

function dualAuth(binding) {
  const header = binding.organizationHeader;
  return (binding.personalHeader === undefined || binding.personalHeader === '') &&
    [binding.issuerRef, binding.organizationKeyRef].every(k => typeof k === 'string' && k.trim()) &&
    typeof header === 'string' && /^[a-z][a-z0-9_-]{0,62}$/i.test(header) &&
    !locked.has(header.toLowerCase()) && !/^(proxy-|x-forwarded-|mcp-)/i.test(header);
}

// Compare only catalog pins and visible columns, not identity, deployment
// settings, subject coverage, expiry, or the authority to seal a policy.
function compare(candidate, spec, definition, results) {
  const { deployment, review } = candidate || {};
  const binding = deployment?.bindings?.[0];
  const names = spec.tools.map(t => t.name);
  need(deployment?.schemaVersion === 2 && Array.isArray(deployment.bindings) && deployment.bindings.length === 1 &&
    typeof binding?.id === 'string' && binding.id && review?.provider === 'managed:' + binding.id &&
    binding.transport === 'mcpHttp' && binding.flow === 'authorizationCodePkce' &&
    dualAuth(binding) &&
    review.definition === definition && (review.declaration === undefined || equal(review.declaration, spec)) &&
    Array.isArray(binding.tools) && binding.tools[0]?.name === names[0] &&
    same(binding.tools.map(t => t?.name), names) && (review.related === undefined || object(review.related)) &&
    same(Object.keys(review.related ?? {}), names.slice(1)), 'CANDIDATE_MISMATCH');
  for (const [i, { name, inputs, output }] of spec.tools.entries()) {
    const tool = binding.tools.find(t => t.name === name), entry = i ? review.related[name] : review;
    const parameters = Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, v.type]));
    need(tool?.name === name && tool.scope === 'resource' && tool.readOnly === true &&
      (tool.fixed === undefined || equal(tool.fixed, {})) &&
      (tool.path === undefined || tool.path === '') &&
      equal(tool.parameters === undefined ? {} : tool.parameters, parameters) &&
      same(tool.required === undefined ? [] : tool.required, Object.keys(inputs).filter(k => inputs[k].required)) &&
      Array.isArray(entry?.fields) && entry.fields.length > 0 && new Set(entry.fields).size === entry.fields.length &&
      entry.fields.every(k => output.expose.includes(k)), 'CANDIDATE_MISMATCH', i);
    need(tool.schemaDigest === results[i].schemaDigest, 'INPUT_DIGEST_MISMATCH', i);
    need((entry.outputDigest === undefined ? '' : entry.outputDigest) === results[i].outputDigest,
      'OUTPUT_DIGEST_MISMATCH', i);
  }
  return binding.organizationHeader.toLowerCase() === 'x-example-organization' ||
    binding.organizationKeyRef === 'REVIEW_REQUIRED' || binding.issuerRef === 'example';
}

// Called only after rows() accepted the narrow, non-recursive peer schema.
// A projection may ignore undeclared columns that a closed peer record forbids.
function matches(schema, value) {
  if (schema.type === 'array') return Array.isArray(value) && value.every(item => matches(schema.items, item));
  if (schema.type === 'object') {
    return object(value) && (schema.required || []).every(key => Object.hasOwn(value, key)) &&
      Object.entries(value).every(([key, field]) => Object.hasOwn(schema.properties, key)
        ? matches(schema.properties[key], field) : schema.additionalProperties !== false);
  }
  return schema.type === 'integer' ? Number.isSafeInteger(value) : typeof value === schema.type;
}

function check(command, bytes, cases) {
  try {
    const create = command === 'managed-draft';
    const entries = catalog(parse(bytes[create ? 0 : 1]));
    const checked = preflight(create ? Buffer.from(JSON.stringify(draft(entries, parse(bytes[1])))) : bytes[0]);
    const { spec, report } = checked;
    if (!spec) return { problem: { ...report, ok: false } };
    const results = pins(entries, spec);
    if (cases) {
      for (const [step, item] of cases.steps.entries()) {
        const schema = entries.get(item.tool)?.outputSchema;
        if (!schema || !matches(schema, item.response))
          return { problem: { ok: false, stage: 'catalog', code: 'RESULT_MISMATCH', step } };
      }
    }
    const placeholders = command === 'managed-template' ||
      (bytes.length === 3 && compare(parse(bytes[2]), spec, report.definition, results));
    return { ...checked, catalog: { pins: results, candidateCompared: bytes.length === 3,
      ...(placeholders ? { warning: 'EXAMPLE_AUTH_PLACEHOLDERS' } : {}) },
      ...(command === 'managed-template' ? { candidate: template(spec, report.definition, results) } : {}) };
  } catch (error) {
    if (error instanceof Refusal) return { problem: { ok: false, stage: 'managed', code: error.message,
      toolIndex: error.toolIndex } };
    if (error instanceof RangeError || error instanceof SyntaxError || error instanceof TypeError)
      return { problem: { ok: false, stage: 'managed', code: error instanceof RangeError ? 'LIMIT_EXCEEDED' : 'INVALID_JSON' } };
    throw error;
  }
}

module.exports = { check, profileProblem };
