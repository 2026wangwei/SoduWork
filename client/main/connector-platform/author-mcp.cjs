'use strict';

// Project a strictly parsed, offline record. A remote list conveys neither
// authentication requirements nor permission to mirror arguments into headers.
const schema = require('./local-mcp-schema.cjs');
const protocol = 'io.modelcontextprotocol/protocolVersion';
const server = 'io.modelcontextprotocol/serverInfo';

function metadata(meta) {
  if (!schema.keys(meta, [protocol, server]) || (Object.hasOwn(meta, protocol) && meta[protocol] !== '2026-07-28'))
    return false;
  const info = meta[server];
  return info === undefined || (schema.keys(info, ['name', 'version']) &&
    typeof info.name === 'string' && typeof info.version === 'string');
}

function complete(source) {
  if (schema.keys(source, ['tools'])) return true;
  const { _meta: meta } = source;
  return schema.keys(source, ['tools', 'resultType', '_meta', 'isError', 'ttlMs', 'cacheScope']) &&
    source.resultType === 'complete' && (source.isError === undefined || source.isError === false) &&
    Number.isSafeInteger(source.ttlMs) && source.ttlMs >= 0 && ['private', 'public'].includes(source.cacheScope) &&
    (meta === undefined || metadata(meta));
}

function select(source, name) {
  if (!schema.object(source)) throw Error('SOURCE_UNSUPPORTED');
  let entries = [source];
  if (Object.hasOwn(source, 'tools')) {
    if (!Array.isArray(source.tools) || source.tools.length > 500 || !complete(source)) throw Error('SOURCE_UNSUPPORTED');
    entries = source.tools;
  }
  let tool;
  const seen = new Set();
  for (const entry of entries) {
    const key = entry?.name;
    if (typeof key !== 'string' || !key.trim() || key.length > 200 || seen.has(key)) throw Error('SOURCE_UNSUPPORTED');
    seen.add(key);
    if (key === name) tool = entry;
  }
  const hints = tool?.annotations;
  if (!schema.keys(tool, ['name', 'title', 'description', 'annotations', 'inputSchema', 'outputSchema']) ||
      !schema.keys(hints, ['title', 'readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint']) ||
      hints.readOnlyHint !== true || (hints.destructiveHint !== undefined && hints.destructiveHint !== false) ||
      [hints.idempotentHint, hints.openWorldHint].some(v => v !== undefined && typeof v !== 'boolean') ||
      [hints.title, tool.title, tool.description].some(v => v !== undefined && typeof v !== 'string'))
    throw Error('OPERATION_UNSUPPORTED');
  return tool;
}

function fields(record, limit, error) {
  const { properties = {}, required = [] } = record || {};
  if (!schema.object(properties) || Object.keys(properties).length > limit || !Array.isArray(required) || required.length > limit)
    throw Error(error);
  const mandatory = new Set(required);
  return Object.fromEntries(Object.entries(properties).map(([name, property]) => {
    if (!schema.identifier(name) || schema.privateName(name) || !schema.isScalar(property?.type)) throw Error(error);
    return [name, { type: property.type, required: mandatory.has(name) }];
  }));
}

function argumentsOf(inputSchema) {
  const inputs = fields(inputSchema, 16, 'INPUT_UNSUPPORTED');
  const mirrors = [];
  const seen = new Set();
  for (const name of Object.keys(inputs)) {
    const suffix = inputSchema.properties[name]['x-mcp-header'];
    if (suffix === undefined) continue;
    if (!schema.validSuffix(suffix) || seen.has(suffix.toLowerCase())) throw Error('INPUT_UNSUPPORTED');
    seen.add(suffix.toLowerCase());
    mirrors.push({ path: [name], suffix });
  }
  // Use mirrors only to check the advertised schema. Independent policy
  // review must still approve every mirror against the pinned tool record.
  if (!schema.matchesInput(inputs, inputSchema, mirrors)) throw Error('INPUT_UNSUPPORTED');
  return inputs;
}

function project(source, plan) {
  const { inputSchema, outputSchema } = select(source, plan.tool);
  const inputs = argumentsOf(inputSchema);
  const props = outputSchema?.properties;
  if (!schema.object(props) || Object.keys(props).length !== 1) throw Error('OUTPUT_UNSUPPORTED');
  const [items] = Object.keys(props);
  if (!schema.identifier(items) || schema.privateName(items)) throw Error('OUTPUT_UNSUPPORTED');
  const output = { items, key: plan.key, expose: plan.expose,
    fields: fields(props[items]?.items, 48, 'OUTPUT_UNSUPPORTED') };
  if (!schema.matchesOutput(output, outputSchema)) throw Error('OUTPUT_UNSUPPORTED');
  return { inputs, output };
}

module.exports = { project };
