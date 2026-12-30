// One admitted process, one host decision, at most one business call. No
// discovery cache or tool grant survives the child. Never accept a declaration
// here: the host supplies the executable and the independently reviewed tools.
import { isDeepStrictEqual } from 'node:util';
import { isAbsolute } from 'node:path';
import validation from '../connectors/validation.cjs';

const { plain, input } = validation;
const revision = '2026-07-28';
const modernErrors = new Map([
  [-32020, 'HEADER_MISMATCH'], [-32021, 'CAPABILITY_REQUIRED'], [-32022, 'VERSION_UNSUPPORTED'],
]);
const meta = {
  'io.modelcontextprotocol/protocolVersion': revision,
  'io.modelcontextprotocol/clientCapabilities': {},
  'io.modelcontextprotocol/clientInfo': { name: 'soduwork', version: '1.0' },
};

function stop(code) {
  throw Object.assign(new Error(code), { readCode: code });
}

// Inspect key tokens before JSON.parse can merge duplicate names. Keep parsed
// trees bounded even for ignored fields, diagnostics and tool descriptions.
function parse(line) {
  const stack = [];
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '{' || ch === '[') {
      if (stack.length >= 32) throw new RangeError();
      stack.push(ch === '{' ? new Set() : null);
    } else if (ch === '}' || ch === ']') stack.pop();
    else if (ch === '"') {
      const start = i;
      while (++i < line.length && line[i] !== '"') if (line[i] === '\\') i++;
      const text = JSON.parse(line.slice(start, i + 1));
      if (/[\uD800-\uDFFF]/u.test(text)) throw new SyntaxError();
      while (/\s/.test(line[i + 1] || '')) i++;
      if (line[i + 1] === ':') {
        const keys = stack.at(-1);
        if (!keys || keys.has(text)) throw new SyntaxError();
        keys.add(text);
      }
    }
  }
  return JSON.parse(line, (_, value) => {
    if (typeof value === 'number' && (!Number.isFinite(value) ||
        (Number.isInteger(value) && !Number.isSafeInteger(value)))) throw new SyntaxError();
    return value;
  });
}

// Only the closed subset enforced by the bundled validator is supported.
// A schema supplied by the peer is never compiled or used as an approval.
const keywords = {
  object: ['properties', 'required', 'additionalProperties', 'maxProperties'],
  array: ['items', 'minItems', 'maxItems'],
  string: ['maxLength', 'enum'],
  integer: ['minimum', 'maximum', 'enum'],
  number: ['minimum', 'maximum', 'enum'],
  boolean: ['enum'],
};
function supported(schema, depth = 0) {
  if (!plain(schema) || depth > 12 || typeof schema.type !== 'string' ||
      !Object.hasOwn(keywords, schema.type) || (!depth && schema.type !== 'object')) return false;
  const allowed = ['type', 'description', 'title', 'x-mcp-header', ...keywords[schema.type]];
  if (!depth && schema.$schema === 'https://json-schema.org/draft/2020-12/schema') allowed.push('$schema');
  if (Object.keys(schema).some(k => !allowed.includes(k))) return false;
  for (const key of ['minItems', 'maxItems', 'maxProperties', 'maxLength']) {
    if (Object.hasOwn(schema, key) && (!Number.isSafeInteger(schema[key]) || schema[key] < 0)) return false;
  }
  if (schema.type === 'array') return !(schema.minItems > schema.maxItems) && supported(schema.items, depth + 1);
  if (schema.type === 'object') {
    const { properties = {}, required = [], additionalProperties = false } = schema;
    return plain(properties) && additionalProperties === false && Array.isArray(required) &&
      new Set(required).size === required.length && required.every(k => typeof k === 'string' && Object.hasOwn(properties, k)) &&
      Object.values(properties).every(s => supported(s, depth + 1));
  }
  return (schema.minimum === undefined || Number.isFinite(schema.minimum)) &&
    (schema.maximum === undefined || Number.isFinite(schema.maximum)) &&
    !(schema.minimum > schema.maximum) &&
    (schema.enum === undefined || Array.isArray(schema.enum) && schema.enum.length > 0 && schema.enum.length <= 256 &&
      new Set(schema.enum).size === schema.enum.length && schema.enum.every(v =>
        schema.type === 'integer' ? Number.isSafeInteger(v) : typeof v === schema.type));
}

function validate(value, schema, code) {
  try { input(value, schema); } catch { stop(code); }
}

function complete(result, modern, cacheable = false) {
  if (result.resultType === 'input_required') stop('INPUT_REQUIRED');
  if (result.resultType !== 'complete' && (modern || Object.hasOwn(result, 'resultType'))) stop('INVALID_RESULT');
  if (result.isError === true) stop('TOOL_ERROR');
  if (Object.hasOwn(result, 'isError') && result.isError !== false) stop('INVALID_RESULT');
  if (modern && cacheable && (!Number.isSafeInteger(result.ttlMs) || result.ttlMs < 0 ||
      !['private', 'public'].includes(result.cacheScope))) stop('INVALID_RESULT');
  return result;
}

async function discover(rpc, initialize, modernOnly) {
  let result;
  try {
    result = await rpc('server/discover', { _meta: meta });
  } catch (error) {
    // There is one supported modern revision. A -32022 rejecting it leaves
    // no different modern revision to try, even if the peer echoes it.
    if (!error.probeTimeout && (error.rpcCode === undefined || modernErrors.has(error.rpcCode))) throw error;
    if (modernOnly) stop('VERSION_UNSUPPORTED');
    const legacy = complete(await initialize(), false);
    if (!plain(legacy.capabilities?.tools)) stop('CAPABILITY_REQUIRED');
    return false;
  }
  complete(result, true, true);
  if (!Array.isArray(result.supportedVersions) || !result.supportedVersions.includes(revision) ||
      !result.supportedVersions.every(v => typeof v === 'string')) stop('VERSION_UNSUPPORTED');
  if (!plain(result.capabilities?.tools)) stop('CAPABILITY_REQUIRED');
  return true;
}

export function prepare({ approval, spec, server, action, tool, args, maxResultChars }) {
  if (process.env.SODUWORK_CONNECTOR_MCP !== '1') stop('DISABLED');
  if (!plain(approval) || approval.server !== server || !plain(spec) || spec.type !== 'stdio' ||
      typeof spec.command !== 'string' || !isAbsolute(spec.command) ||
      (spec.args !== undefined && (!Array.isArray(spec.args) || spec.args.some(arg => typeof arg !== 'string'))) ||
      (spec.env !== undefined && (!plain(spec.env) || Object.values(spec.env).some(v => typeof v !== 'string'))) ||
      (approval.modernOnly !== undefined && typeof approval.modernOnly !== 'boolean') ||
      !Array.isArray(approval.tools) || !approval.tools.length || approval.tools.length > 500) stop('SCOPE_DENIED');

  const reviewed = new Map();
  for (const t of approval.tools) {
    if (!plain(t) || typeof t.name !== 'string' || !t.name.trim() || reviewed.has(t.name) ||
        (t.annotations !== undefined && !plain(t.annotations)) ||
        ![undefined, true].includes(t.annotations?.readOnlyHint) ||
        ![undefined, false].includes(t.annotations?.destructiveHint)) stop('SCOPE_DENIED');
    if (!supported(t.inputSchema) || !supported(t.outputSchema)) stop('UNSUPPORTED_SCHEMA');
    reviewed.set(t.name, t);
  }
  const sensitive = Object.values(spec.env || {}).map(v =>
    JSON.stringify(v.replace(/^Bearer /, '')).slice(1, -1)).filter(Boolean);
  const approved = reviewed.get(tool);
  if (action === 'call') {
    if (!approved) stop('SCOPE_DENIED');
    validate(args, approved.inputSchema, 'INVALID_ARGUMENTS');
    const raw = JSON.stringify(args);
    if (Buffer.byteLength(raw) > 65536) stop('LIMIT_EXCEEDED');
    if (sensitive.some(s => raw.includes(s))) stop('PRIVATE_ARGUMENT');
  }

  // Do not pass sibling plans, app tokens or inherited Node options to a peer.
  const env = { ...spec.env };
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(path|systemroot|pathext|temp|tmp|tmpdir|lang|lc_all)$/i.test(key) && !Object.hasOwn(env, key)) env[key] = value;
  }

  async function read({ rpc, initialize, listTools }) {
    const modern = await discover(rpc, initialize, approval.modernOnly);
    const request = (method, params) => rpc(method, modern ? { ...params, _meta: meta } : params);
    const catalog = await listTools(async (method, params) => {
      const page = complete(await request(method, params), modern, true);
      if (page.nextCursor === null) stop('INVALID_CATALOG');
      return page;
    });
    const tools = catalog.tools.filter(t => isDeepStrictEqual(t, reviewed.get(t.name)));
    if (action === 'list') return bounded({ tools });
    if (!tools.some(t => t.name === tool)) stop('REVIEW_REQUIRED');

    // No protocol selection or retry is reachable after this point.
    const result = complete(await request('tools/call', { name: tool, arguments: args }), modern);
    if (result.content !== undefined && (!Array.isArray(result.content) ||
        result.content.some(c => c?.type !== 'text' || typeof c.text !== 'string'))) stop('RESULT_MISMATCH');
    validate(result.structuredContent, approved.outputSchema, 'RESULT_MISMATCH');
    return bounded({ structuredContent: result.structuredContent });
  }
  function bounded(projected) {
    const text = JSON.stringify(projected);
    if (text.length > maxResultChars || Buffer.byteLength(text) > 262144) stop('LIMIT_EXCEEDED');
    if (sensitive.some(s => text.includes(s))) stop('RESULT_MISMATCH');
    return projected;
  }
  async function execute(transport) {
    try { return await read(transport); }
    catch (error) {
      if (modernErrors.has(error.rpcCode)) stop(modernErrors.get(error.rpcCode));
      throw error;
    }
  }
  return { execute, env, parse };
}
