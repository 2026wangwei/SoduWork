'use strict';

// Offline projection of a single operation from strictly parsed JSON. This
// module also ships in Quick Setup and has no driver or account privileges.
const object = value => !!value && typeof value === 'object' && !Array.isArray(value);
const only = (value, keys) => object(value) && Object.keys(value).every(key => keys.includes(key));
const field = value => typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(value);
const bound = value => Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0);
const metadata = ['title', 'description', 'example', 'examples'];
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];

// The host binds a reviewed origin separately. Dropping a server prefix
// would change the operation path, so refuse prefixes and server overrides.
function origin(servers) {
  if (!Array.isArray(servers) || servers.length !== 1 || !only(servers[0], ['url', 'description'])) return false;
  const { url } = servers[0];
  return typeof url === 'string' && /^https:\/\/[^/?#@\\{}\s]+\/?$/i.test(url) && URL.canParse(url);
}

function select(source, tool) {
  if (!only(source, ['openapi', 'info', 'servers', 'paths', 'components', 'security', 'tags', 'externalDocs']) ||
      typeof source.openapi !== 'string' || !/^3\.[01]\.(0|[1-9][0-9]*)$/.test(source.openapi) ||
      !object(source.paths)) throw Error('SOURCE_UNSUPPORTED');
  if (!field(tool) || (Object.hasOwn(source, 'servers') && !origin(source.servers))) throw Error('OPERATION_UNSUPPORTED');

  let found;
  for (const [path, item] of Object.entries(source.paths)) {
    if (!only(item, [...methods, 'summary', 'description', 'parameters'])) throw Error('OPERATION_UNSUPPORTED');
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const op = item[method];
      if (!object(op) || Object.hasOwn(op, '$ref')) throw Error('OPERATION_UNSUPPORTED');
      if (op.operationId !== tool) continue;
      if (found || method !== 'get' || path.length > 240 || !/^(\/[A-Za-z0-9_-]+)+$/.test(path) ||
          !only(op, ['operationId', 'summary', 'description', 'tags', 'externalDocs', 'security', 'parameters', 'responses']))
        throw Error('OPERATION_UNSUPPORTED');
      found = { path, item, op };
    }
  }
  if (!found) throw Error('OPERATION_UNSUPPORTED');
  return found;
}

function checkAuth(source, op) {
  const security = Object.hasOwn(op, 'security') ? op.security : source.security;
  const schemes = source.components?.securitySchemes;
  if (!Array.isArray(security) || security.length !== 1 || !object(security[0]) || !object(schemes))
    throw Error('AUTH_UNSUPPORTED');
  const entries = Object.entries(security[0]);
  if (entries.length !== 1) throw Error('AUTH_UNSUPPORTED');
  const [[name, scopes]] = entries;
  const scheme = Object.hasOwn(schemes, name) && schemes[name];
  if (!/^[A-Za-z0-9_.-]+$/.test(name) || !Array.isArray(scopes) || scopes.length ||
      !only(scheme, ['type', 'scheme', 'description', 'bearerFormat']) ||
      scheme.type !== 'http' || typeof scheme.scheme !== 'string' || !/^bearer$/i.test(scheme.scheme))
    throw Error('AUTH_UNSUPPORTED');
}

function queryInputs(item, op, maxItemsFrom) {
  const inputs = {};
  for (const owner of [item, op]) {
    if (!Object.hasOwn(owner, 'parameters')) continue;
    if (!Array.isArray(owner.parameters)) throw Error('INPUT_UNSUPPORTED');
    for (const param of owner.parameters) {
      if (!only(param, ['name', 'in', 'required', 'schema', 'description', 'example', 'examples']) ||
          param.in !== 'query' || param.required !== true || !field(param.name) || Object.hasOwn(inputs, param.name) ||
          !only(param.schema, ['type', 'minimum', 'maximum', ...metadata])) throw Error('INPUT_UNSUPPORTED');
      const { type, minimum, maximum } = param.schema;
      if (type !== 'integer' || !bound(minimum) || !bound(maximum) || minimum > maximum)
        throw Error('INPUT_UNSUPPORTED');
      inputs[param.name] = { type, required: true, minimum, maximum };
    }
  }
  if (Object.keys(inputs).length > 16 || !field(maxItemsFrom) || !Object.hasOwn(inputs, maxItemsFrom) ||
      inputs[maxItemsFrom].minimum < 1) throw Error('INPUT_UNSUPPORTED');
  return inputs;
}

// REST drops unknown columns. It cannot enforce additionalProperties:false,
// enum, format, or other schema assertions. Never silently strip constraints.
function properties(schema, min, max) {
  if (!only(schema, ['type', 'properties', 'required', ...metadata]) || schema.type !== 'object' ||
      !object(schema.properties) || !Array.isArray(schema.required)) throw Error('OUTPUT_UNSUPPORTED');
  const names = Object.keys(schema.properties);
  const required = new Set(schema.required);
  if (names.length < min || names.length > max || names.length !== required.size ||
      names.length !== schema.required.length || !names.every(key => field(key) && required.has(key)))
    throw Error('OUTPUT_UNSUPPORTED');
  return schema.properties;
}

function response(responses, { key, expose, maxItemsFrom }) {
  if (!object(responses) || Object.keys(responses).some(code => !/^(200|[45]([0-9]{2}|XX)|default)$/.test(code)))
    throw Error('OUTPUT_UNSUPPORTED');
  const ok = responses['200'];
  if (!only(ok, ['description', 'content']) || !only(ok.content, ['application/json'])) throw Error('OUTPUT_UNSUPPORTED');
  const json = ok.content['application/json'];
  if (!only(json, ['schema', 'example', 'examples'])) throw Error('OUTPUT_UNSUPPORTED');
  const [[items, array]] = Object.entries(properties(json.schema, 1, 1));
  if (!only(array, ['type', 'items', ...metadata]) || array.type !== 'array') throw Error('OUTPUT_UNSUPPORTED');
  const fields = {};
  for (const [name, schema] of Object.entries(properties(array.items, 2, 48))) {
    if (!only(schema, ['type', ...metadata]) || !['string', 'integer', 'boolean'].includes(schema.type))
      throw Error('OUTPUT_UNSUPPORTED');
    fields[name] = { type: schema.type, required: true };
  }
  return { items, maxItemsFrom, key, expose, fields };
}

function project(source, plan) {
  const { path, item, op } = select(source, plan.tool);
  checkAuth(source, op);
  const inputs = queryInputs(item, op, plan.maxItemsFrom);
  const query = Object.fromEntries(Object.keys(inputs).map(name => [name, name]));
  const http = { method: 'GET', path, query, successStatus: 200, mediaType: 'application/json' };
  return { inputs, http, output: response(op.responses, plan) };
}

module.exports = { project };
