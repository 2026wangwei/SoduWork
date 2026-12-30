'use strict';

// Trusted server API. Only protocol data crosses the driver boundary. The caller
// chooses the destination, account and business operation before invoking us.
const { isIP } = require('node:net');
const { types } = require('node:util');
const { parse, preflight, contentProblem } = require('../../client/main/connector-platform/declaration.cjs');
const { describe, argumentsFor, project } = require('../../client/main/connector-platform/read-contract.cjs');
const transport = require('../../client/main/connector-platform/local-http.cjs');
const rest = require('../../client/main/connector-platform/local-rest.cjs');
const mcp = require('../../client/main/connector-platform/local-mcp.cjs');
const schema = require('../../client/main/connector-platform/local-mcp-schema.cjs');

const messages = {
  INVALID_REQUEST: 'Invalid connector settings or tool arguments.',
  UNSUPPORTED: 'Unsupported connector or protocol.',
  NOT_ALLOWED: 'The remote service refused the request.',
  SCHEMA_CHANGED: 'The catalog or response no longer matches the declaration.',
  LIMIT_EXCEEDED: 'A connector limit was exceeded.',
  FAILED: 'The connector could not complete the request.',
  OUTCOME_UNKNOWN: 'The request may have reached the service. Check before retrying.',
  CLOSED: 'Connection closed.',
};

class ConnectorError extends Error {
  constructor(code) {
    super(messages[code]);
    this.name = 'ConnectorError';
    this.code = code;
  }
}

function expect(condition, code = 'INVALID_REQUEST') {
  if (!condition) throw new ConnectorError(code);
}

// Accept only data properties. An author file supplies bytes, never code,
// request headers, environment variables or arbitrary transport options.
function record(value) {
  expect(value && typeof value === 'object' && !types.isProxy(value) &&
    [null, Object.prototype].includes(Object.getPrototypeOf(value)));
  const result = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    const field = Object.getOwnPropertyDescriptor(value, key);
    expect(typeof key === 'string' && field.enumerable && Object.hasOwn(field, 'value'));
    result[key] = field.value;
  }
  return result;
}

function endpoint(value, rpc) {
  expect(typeof value === 'string' && value.length <= 2048 && /^https:\/\/[a-z0-9.-]+(?:\/[\w.~/-]*)?$/.test(value));
  const url = new URL(value);
  const host = url.hostname;
  // Public hostnames only. Literal IPs bypass Node's DNS lookup callback.
  // local-http also checks every resolved address on every new TLS socket.
  expect(host.includes('.') && !isIP(host) && !host.endsWith('.localhost') &&
    !['metadata.google.internal', 'host.docker.internal'].includes(host) &&
    host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)));
  if (rpc) {
    expect(url.href === value && /^\/(?:[\w.~-]+\/)*[\w.~-]*$/.test(url.pathname) && !contentProblem(url.pathname));
    return url.href;
  }
  expect(value === url.origin || value === url.origin + '/');
  return url.origin;
}

// Hold one independently supplied wire schema per declared tool. Header
// mappings must be explicit and identical to the pinned catalog entry.
function pinsFor(tools, bytes, mappings) {
  const source = parse(bytes);
  const entries = Object.hasOwn(source, 'tools') ? source.tools : [source];
  expect(Array.isArray(entries) && entries.length > 0 && entries.length <= 500);
  const catalog = new Map();
  for (const item of entries) {
    expect(typeof item?.name === 'string' && item.name.trim() && item.name.length <= 200 && !catalog.has(item.name));
    catalog.set(item.name, item);
  }
  const byName = mappings === undefined ? Object.create(null) : record(mappings);
  expect(Object.keys(byName).every(name => tools.some(t => t.name === name)));
  const pins = new Map();
  for (const tool of tools) {
    const entry = catalog.get(tool.name);
    expect(entry && mcp.supportsTool(tool), 'UNSUPPORTED');
    const fields = Object.hasOwn(byName, tool.name) ? record(byName[tool.name]) : {};
    const mirrors = Object.entries(fields).map(([name, suffix]) => ({
      path: [name], type: tool.inputs[name]?.type, suffix,
    }));
    const mcpPin = mcp.review(tool, {
      protocolVersion: '2026-07-28', toolDigest: mcp.toolDigest(entry), mirrors,
    });
    mcp.checkCatalog(tool, mcpPin, entry);
    pins.set(tool.name, { mcpPin, input: entry.inputSchema });
  }
  return pins;
}

function description(tool, pin) {
  const { inputSchema, outputSchema } = describe(tool, tool.output.expose);
  // Only scalar constraints are part of discovery. Never echo strings from
  // remote catalog titles, descriptions, URLs, server metadata or headers.
  if (pin) for (const [key, property] of Object.entries(inputSchema.properties)) {
    const source = pin.input.properties[key];
    for (const field of ['minimum', 'maximum', 'minLength', 'maxLength', 'enum']) {
      if (!Object.hasOwn(source, field)) continue;
      expect(!contentProblem(source[field]));
      property[field] = source[field];
    }
  }
  const result = { type: 'object', additionalProperties: false, required: ['rows'],
    properties: { rows: { type: 'array', maxItems: 100, items: outputSchema } } };
  return { name: tool.name, description: tool.purpose, inputSchema, outputSchema: result,
    annotations: { readOnlyHint: true } };
}

function configure(settings) {
  const config = record(settings);
  const { report, spec } = preflight(config.declaration);
  expect(report.valid);
  const rpc = spec.driver === 'mcp.http/1';
  expect((rpc || spec.driver === 'rest.http/1') &&
    spec.authNeeds.length === 1 && spec.authNeeds[0] === 'personalKey', 'UNSUPPORTED');
  const keys = ['declaration', 'target', 'credential', ...(rpc ? ['catalog', 'mirrors'] : [])];
  expect(Object.keys(config).every(k => keys.includes(k)) && transport.validCredential(config.credential));
  const target = endpoint(config.target, rpc);
  const pins = rpc ? pinsFor(spec.tools, config.catalog, config.mirrors) : new Map();
  const definitions = spec.tools.map(tool => description(tool, pins.get(tool.name)));
  expect(!JSON.stringify(definitions).includes(config.credential));
  return { driver: spec.driver, target, credential: config.credential, definitions, pins,
    tools: new Map(spec.tools.map(t => [t.name, t])) };
}

function safeFailure(error, sent) {
  switch (error?.code) {
    case 'AUTH_REQUIRED':
    case 'SCOPE_DENIED': return new ConnectorError('NOT_ALLOWED');
    case 'RESULT_MISMATCH':
    case 'SCHEMA_CHANGED': return new ConnectorError('SCHEMA_CHANGED');
    case 'INVALID_ARGUMENT': return new ConnectorError('INVALID_REQUEST');
    case 'UNSUPPORTED':
    case 'LIMIT_EXCEEDED': return new ConnectorError(error.code);
    case 'OUTCOME_UNKNOWN': return new ConnectorError(sent ? 'OUTCOME_UNKNOWN' : 'FAILED');
    default: return new ConnectorError(sent ? 'OUTCOME_UNKNOWN' : 'FAILED');
  }
}

function connect(settings) {
  let config;
  try { config = configure(settings); }
  catch (error) { throw new ConnectorError(error instanceof ConnectorError ? error.code : 'INVALID_REQUEST'); }
  const lifetime = new AbortController();
  function check() { expect(!lifetime.signal.aborted, 'CLOSED'); }
  return Object.freeze({
    driver: config.driver,
    capabilities() {
      check();
      return { driver: config.driver, transactions: false, querySql: false, writes: 'none' };
    },
    async listTools() {
      check();
      return structuredClone(config.definitions);
    },
    async health() {
      check();
      // A declaration has no separate probe. Do not read business data here.
      return { ok: true, connectionState: 'configured', authenticationTested: false,
        connectivityTested: false, verificationScope: 'configuration', checkedAt: new Date().toISOString(),
        message: 'Configuration checked locally. No request sent.' };
    },
    async call(name, arguments_ = {}) {
      check();
      const tool = config.tools.get(name);
      expect(tool);
      const pin = config.pins.get(name);
      let args;
      try {
        args = argumentsFor(tool, arguments_);
        if (pin) expect(schema.validRecord(pin.input, args));
      } catch { throw new ConnectorError('INVALID_REQUEST'); }

      const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(15000)]);
      const session = transport.session({
        approved: { target: config.target, tool: name, mcp: pin?.mcpPin },
        signal, guard: check, credential: () => config.credential,
      });
      try {
        const driver = pin ? mcp : rest;
        const raw = await driver.execute({ tool, args, mcp: pin?.mcpPin, ...session.methods });
        check();
        return { rows: project(tool, tool.output.expose, args, raw).map(row => row.data) };
      } catch (error) {
        if (signal.aborted && session.sent()) throw new ConnectorError('OUTCOME_UNKNOWN');
        check();
        if (signal.aborted) throw new ConnectorError('LIMIT_EXCEEDED');
        throw safeFailure(error, session.sent());
      }
    },
    close() {
      config.credential = undefined;
      lifetime.abort();
    },
  });
}

module.exports = { connect, ConnectorError };
