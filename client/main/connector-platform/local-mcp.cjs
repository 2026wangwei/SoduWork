'use strict';

const { createHash } = require('node:crypto');
const { argumentsFor } = require('./read-contract.cjs');
const schema = require('./local-mcp-schema.cjs');

const version = '2026-07-28';
const prefix = 'io.modelcontextprotocol/';
const { identifier, privateName, validSuffix } = schema;
const visibleCodes = new Set(['AUTH_POLICY_REQUIRED', 'AUTH_REQUIRED', 'STALE_BINDING', 'SCHEMA_CHANGED', 'UNSUPPORTED',
  'SCOPE_DENIED', 'INVALID_ARGUMENT', 'RESULT_MISMATCH', 'LIMIT_EXCEEDED', 'UNAVAILABLE', 'OUTCOME_UNKNOWN']);
const deny = code => { throw Object.assign(Error(code), { code }); };
const invalid = () => deny('AUTH_POLICY_REQUIRED');

function fields(value) {
  return schema.object(value) && Object.entries(value).every(([key, field]) =>
    identifier(key) && !privateName(key) && schema.keys(field, ['type', 'required']) &&
    schema.isScalar(field.type) && typeof field.required === 'boolean');
}

// The host has preflighted the declaration. Narrow its MCP subset here and
// require independent authorization for every value copied into HTTP headers.
function supportsTool(tool) {
  const output = tool?.output;
  return tool?.access === 'read' && identifier(tool.name) && fields(tool.inputs) && fields(output?.fields) &&
    identifier(output.items) && identifier(output.key) && Object.hasOwn(output.fields, output.key) &&
    output.fields[output.key].required && output.fields[output.key].type !== 'boolean' && !output.links && !output.checks;
}

function review(tool, mcp) {
  if (!supportsTool(tool) || !schema.keys(mcp, ['protocolVersion', 'toolDigest', 'mirrors']) || mcp.protocolVersion !== version ||
      typeof mcp.toolDigest !== 'string' || !/^[a-f0-9]{64}$/.test(mcp.toolDigest) ||
      !Array.isArray(mcp.mirrors) || mcp.mirrors.length > 16) invalid();
  const seenNames = new Set(), seenFields = new Set();
  const mirrors = mcp.mirrors.map(entry => {
    if (!schema.keys(entry, ['path', 'type', 'suffix'])) invalid();
    const { path, type, suffix } = entry;
    if (!Array.isArray(path) || path.length !== 1 || typeof path[0] !== 'string' || !Object.hasOwn(tool.inputs, path[0]) ||
        type !== tool.inputs[path[0]].type || seenFields.has(path[0]) || !validSuffix(suffix) ||
        seenNames.has(suffix.toLowerCase())) invalid();
    seenNames.add(suffix.toLowerCase());
    seenFields.add(path[0]);
    return Object.freeze({ path: Object.freeze([path[0]]), type, suffix });
  });
  return Object.freeze({ protocolVersion: version, toolDigest: mcp.toolDigest, mirrors: Object.freeze(mirrors) });
}

// Digest the complete tool, including annotations. Both the offline reviewer
// and runtime receive bounded JSON from the strict byte parser.
function toolDigest(remoteTool) {
  function ordered(value) {
    if (Array.isArray(value)) return value.map(ordered);
    if (!schema.object(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])]));
  }
  return createHash('sha256').update(JSON.stringify(ordered(remoteTool))).digest('hex');
}

function checkCatalog(tool, mcp, remoteTool) {
  const approved = review(tool, mcp);
  const hints = remoteTool?.annotations;
  if (!schema.keys(remoteTool, ['name', 'title', 'description', 'annotations', 'inputSchema', 'outputSchema']) ||
      remoteTool.name !== tool.name || toolDigest(remoteTool) !== approved.toolDigest ||
      !schema.keys(hints, ['title', 'readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint']) ||
      hints.readOnlyHint !== true ||
      (Object.hasOwn(hints, 'destructiveHint') && hints.destructiveHint !== false) ||
      !schema.matches(tool, remoteTool, approved.mirrors)) deny('SCHEMA_CHANGED');
  return true;
}

function callHeaders(name, args, mirrors) {
  const headers = { 'Mcp-Name': name };
  for (const { path: [key], suffix } of mirrors) {
    if (!Object.hasOwn(args, key)) continue;
    let text = String(args[key]);
    if (/\b(?:bearer|basic)\s+\S/i.test(text)) deny('INVALID_ARGUMENT');
    if (/[^\x20-\x7e]|^ | $/.test(text) || (text.startsWith('=?base64?') && text.endsWith('?=')))
      text = '=?base64?' + Buffer.from(text).toString('base64') + '?=';
    if (text.length > 4096) deny('LIMIT_EXCEEDED');
    headers['Mcp-Param-' + suffix] = text;
  }
  const size = Object.entries(headers).reduce((sum, [key, value]) => sum + key.length + value.length + 4, 0);
  if (size > 8192) deny('LIMIT_EXCEEDED');
  return headers;
}

async function rpc(post, id, method, params = {}, extra = {}) {
  const meta = { [prefix + 'protocolVersion']: version, [prefix + 'clientCapabilities']: {},
    [prefix + 'clientInfo']: { name: 'soduwork', version: '1.0' } };
  const request = { jsonrpc: '2.0', id, method, params: { _meta: meta, ...params } };
  const headers = { 'MCP-Protocol-Version': version, 'Mcp-Method': method, ...extra };
  const call = method === 'tools/call';
  let envelope;
  try { envelope = await post({ request, headers }); }
  catch (error) {
    if (visibleCodes.has(error?.code)) deny(error.code);
    deny(call ? 'OUTCOME_UNKNOWN' : 'UNAVAILABLE');
  }
  const mismatch = call ? 'RESULT_MISMATCH' : 'SCHEMA_CHANGED';
  if (!schema.keys(envelope, ['jsonrpc', 'id', 'result', 'error']) || envelope.id !== id ||
      envelope.jsonrpc !== '2.0' || Object.hasOwn(envelope, 'result') === Object.hasOwn(envelope, 'error')) deny(mismatch);
  if (Object.hasOwn(envelope, 'error')) {
    if (envelope.error?.code === -32020) deny('SCHEMA_CHANGED');
    if ([-32021, -32022].includes(envelope.error?.code)) deny('UNSUPPORTED');
    deny(mismatch);
  }
  const { result } = envelope;
  if (!schema.object(result) || result.resultType !== 'complete' ||
      (Object.hasOwn(result, 'isError') && result.isError !== false) || Object.hasOwn(result, 'nextCursor')) deny(mismatch);
  if (Object.hasOwn(result, '_meta') && (!schema.object(result._meta) ||
      (Object.hasOwn(result._meta, prefix + 'protocolVersion') && result._meta[prefix + 'protocolVersion'] !== version)))
    deny('UNSUPPORTED');
  if (!call && (!Number.isSafeInteger(result.ttlMs) || result.ttlMs < 0 ||
      !['private', 'public'].includes(result.cacheScope))) deny(mismatch);
  return result;
}

// Deliberately stateless. A different protocol, incomplete catalog or failed
// business call cannot trigger a handshake, automatic retry or second call.
async function execute({ tool, mcp, args, post }) {
  const approved = review(tool, mcp);
  const values = argumentsFor(tool, args);
  const headers = callHeaders(tool.name, values, approved.mirrors);
  const discovery = await rpc(post, 1, 'server/discover');
  if (!Array.isArray(discovery.supportedVersions) || !discovery.supportedVersions.every(v => typeof v === 'string') ||
      !discovery.supportedVersions.includes(version) || !schema.object(discovery.capabilities?.tools)) deny('UNSUPPORTED');
  const { tools } = await rpc(post, 2, 'tools/list');
  if (!Array.isArray(tools) || tools.length > 500) deny('SCHEMA_CHANGED');
  const names = new Set();
  let selected;
  for (const entry of tools) {
    const name = entry?.name;
    if (typeof name !== 'string' || !name.trim() || name.length > 200 || names.has(name)) deny('SCHEMA_CHANGED');
    names.add(name);
    if (name === tool.name) selected = entry;
  }
  checkCatalog(tool, approved, selected);
  if (!schema.validRecord(selected.inputSchema, values)) deny('INVALID_ARGUMENT');
  const result = await rpc(post, 3, 'tools/call', { name: tool.name, arguments: values }, headers);
  if (!schema.validOutput(selected.outputSchema, tool.output.items, result.structuredContent)) deny('RESULT_MISMATCH');
  return result.structuredContent;
}

module.exports = { supportsTool, review, checkCatalog, execute, toolDigest };
