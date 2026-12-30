'use strict';

// Only schemas shipped in this build may describe a driver. Never resolve a
// package, file or module name supplied by a connector declaration.
const mcp = require('./mcp-read.schema.json');
const rest = require('./rest-read.schema.json');
// Bundled account adapters share the typed read graph, without HTTP
// targets or credentials supplied by the declaration author.
const accountSchemas = [['builtin.oauth/1', 'userOAuth'], ['builtin.local/1', 'localAccount']]
  .map(([id, need]) => ({ ...mcp, properties: { ...mcp.properties,
    driver: { const: id }, authNeeds: { const: [need] } } }));
const isAccount = id => accountSchemas.some(schema => schema.properties.driver.const === id);
const apiVersion = mcp.properties.apiVersion.const;
const catalog = new Map();
let compiler;

for (const [schema, problem] of [[mcp, mcpProblem], [rest, restProblem], ...accountSchemas.map(s => [s, mcpProblem])]) {
  const { driver, authNeeds } = schema.properties;
  const id = driver.const;
  const access = schema.$defs.tool.properties.access.const;
  if (catalog.has(id) || schema.properties.apiVersion.const !== apiVersion || access !== 'read') {
    throw Error('Inconsistent built-in connector driver registration');
  }
  const methods = authNeeds.const || authNeeds.items.enum;
  const metadata = Object.freeze({ id, access, authNeeds: Object.freeze([...methods]) });
  catalog.set(id, { metadata, schema, problem });
}

function lookup(id) {
  return catalog.get(id)?.metadata;
}

// Compile on first check, keeping schema compilation off the desktop startup path.
function validate(spec) {
  const record = catalog.get(spec?.driver);
  if (!record) return { missing: true };
  if (!record.validate) {
    const Ajv = require('ajv/dist/2020').default;
    compiler ??= new Ajv({ strict: true, ownProperties: true });
    record.validate = compiler.compile(record.schema);
  }
  if (record.validate(spec)) return { valid: true };
  return { valid: false, instancePath: record.validate.errors[0].instancePath };
}

function configuration(id, needs) {
  const driver = lookup(id);
  if (!driver || !Array.isArray(needs) || !needs.length || needs.length > driver.authNeeds.length ||
      new Set(needs).size !== needs.length || !needs.every(need => driver.authNeeds.includes(need))) return;
  if (isAccount(id)) return [...needs];
  // A managed policy owns both the target and the organization credential.
  const required = [needs.includes('organizationHeader') ? 'managedPolicy' : 'target'];
  for (const method of driver.authNeeds) {
    if (method !== 'organizationHeader' && needs.includes(method)) required.push(method);
  }
  return required;
}

function accepts(source, target) {
  return source === target || target === 'numberOrString' || (source === 'integer' && target === 'number');
}

function restProblem({ inputs, http, output }) {
  const parameters = Object.keys(inputs);
  const names = Object.values(http.query);
  if (names.length !== parameters.length || new Set(names).size !== names.length ||
      parameters.some(key => !Object.hasOwn(http.query, key))) return 'http/query';
  if (Object.values(inputs).some(x => x.minimum > x.maximum)) return 'inputs';
  if (!Object.hasOwn(inputs, output.maxItemsFrom) || inputs[output.maxItemsFrom].minimum < 1) {
    return 'output/maxItemsFrom';
  }
}

function mcpProblem({ inputs, output }, sourceType) {
  const required = new Set();
  for (const [key, input] of Object.entries(inputs)) {
    if (input.fromRef || input.selection) required.add(key);
    if (input.selection) {
      const choices = input.selection.values.map(v => v.value);
      if (new Set(choices).size !== choices.length) return 'inputs';
    }
  }
  for (const check of output.checks || []) {
    if (!required.delete(check.input)) return 'output/checks';
    const input = inputs[check.input];
    const field = Object.hasOwn(output.fields, check.field) ? output.fields[check.field] : {};
    if (input.fromRef) {
      if (check.scope !== 'root' || check.op !== 'equals' || check.field === output.items) return 'output/checks';
      if (!output.items && (!field.required || output.expose.includes(check.field) ||
          !accepts(sourceType, field.type))) return 'output/checks';
    } else if (check.scope !== 'row' || check.op !== 'inSelection' || field.type !== 'string') {
      return 'output/checks';
    }
  }
  if (required.size) return 'output/checks';
}

function toolProblem(id, tool, sourceType) {
  const record = catalog.get(id);
  return record ? record.problem(tool, sourceType) : 'driver';
}

module.exports = Object.freeze({ apiVersion, lookup, isAccount, validate, configuration, accepts, toolProblem });
