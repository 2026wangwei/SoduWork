'use strict';

// Only bundled adapters can receive an independently reviewed binding.
// They have no credential, socket, account or IPC access via this interface.
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const recipients = require('./recipient-policy.cjs');
const snapshot = require('../conversation/metadata-snapshot.cjs');
const { publicUrl } = require('../personal-connectors/oauth-transport.cjs');
const transport = require('./local-http.cjs');
const mcp = require('./local-mcp.cjs');
const { parse, preflight, contentProblem } = require('./declaration.cjs');
const { argumentsFor, project } = require('./read-contract.cjs');

function failure(code) {
  return Object.assign(Error(code), { code });
}

const visibleErrors = new Set(['AUTH_REQUIRED', 'SCOPE_DENIED', 'STALE_BINDING', 'SCHEMA_CHANGED',
  'LIMIT_EXCEEDED', 'RESULT_MISMATCH', 'UNSUPPORTED', 'UNAVAILABLE', 'INVALID_ARGUMENT', 'OUTCOME_UNKNOWN']);
const exact = (record, keys) => record && typeof record === 'object' && !Array.isArray(record) &&
  Object.keys(record).length === keys.length && keys.every(key => Object.hasOwn(record, key));
const unique = (items, limit) => Array.isArray(items) && items.length && items.length <= limit &&
  new Set(items).size === items.length;

const drivers = new Map([
  ['rest.http/1', require('./local-rest.cjs')],
  ['mcp.http/1', {
    namespace: 'local-mcp',
    enabled: () => process.env.SODUWORK_CONNECTOR_LOCAL_MCP === '1',
    keys: ['mcp'],
    review(tool, binding, url, version) {
      if (version !== 2 || url.href !== binding.target || !/^\/(?:[\w.~-]+\/)*[\w.~-]*$/.test(url.pathname) ||
          contentProblem(url.pathname)) throw failure('AUTH_POLICY_REQUIRED');
      return { mcp: mcp.review(tool, binding.mcp) };
    },
    execute: mcp.execute,
  }],
]);

function supports(spec) {
  return drivers.has(spec.driver) && isDeepStrictEqual(spec.authNeeds, ['personalKey']);
}

function available(spec) {
  return supports(spec) && drivers.get(spec.driver).enabled();
}

function disclosures({ mcp }) {
  if (!mcp) return [];
  return ['MCP · ' + mcp.protocolVersion, ...(mcp.mirrors.length
    ? ['以下参数也将通过 HTTP 请求头发送。', ...mcp.mirrors.map(item => item.path[0] + ' → Mcp-Param-' + item.suffix)]
    : ['不向 HTTP 请求头复制工具参数。'])];
}

function policy() {
  const file = process.env.SODUWORK_CONNECTOR_LOCAL_POLICY;
  const pin = process.env.SODUWORK_CONNECTOR_LOCAL_POLICY_SHA256;
  if (!file || !path.isAbsolute(file) || path.resolve(file) !== file || !pin || !/^[a-f0-9]{64}$/.test(pin))
    throw failure('AUTH_POLICY_REQUIRED');
  const result = snapshot.read(path.dirname(file), file, { maxBytes: 128 * 1024 });
  if (result.stat.nlink !== 1n || result.revision !== pin) throw failure('AUTH_POLICY_REQUIRED');
  return result;
}

function inspect({ definition, spec }) {
  const adapter = drivers.get(spec?.driver);
  if (!adapter || !available(spec)) throw failure('AUTH_POLICY_REQUIRED');
  const source = policy();
  const config = parse(source.bytes);
  if (!exact(config, ['version', 'bindings']) || ![1, 2].includes(config.version) || !Array.isArray(config.bindings) ||
      !config.bindings.length || config.bindings.length > 64) throw failure('AUTH_POLICY_REQUIRED');
  const matches = config.bindings.filter(row => row?.definition === definition);
  if (matches.length !== 1) throw failure('AUTH_POLICY_REQUIRED');
  const [binding] = matches;
  const { slot, target, fields, resources, reviewer, expiresAt } = binding;
  const scoped = config.version === 2 && Object.hasOwn(binding, 'recipients');
  if (!exact(binding, ['definition', 'slot', 'target', 'tool', 'fields', 'resources', 'reviewer', 'expiresAt',
    ...adapter.keys, ...(scoped ? ['recipients'] : [])]) ||
      typeof slot !== 'string' || !/^[a-z][a-z0-9_-]{0,47}$/.test(slot) ||
      typeof reviewer !== 'string' || !reviewer.trim() || reviewer.length > 128 || contentProblem(reviewer) ||
      !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() ||
      !unique(fields, 32) || !unique(resources, 1000)) throw failure('AUTH_POLICY_REQUIRED');

  // Work from the verified byte snapshot even if a caller later mutates spec.
  const checked = preflight(Buffer.from(JSON.stringify(spec)));
  if (!checked.report.valid || checked.report.definition !== definition || checked.spec.driver !== spec.driver || !supports(checked.spec))
    throw failure('AUTH_POLICY_REQUIRED');
  const tool = checked.spec.tools.find(item => item.name === binding.tool);
  if (!tool || !fields.every(name => tool.output.expose.includes(name))) throw failure('AUTH_POLICY_REQUIRED');
  const details = adapter.review(tool, binding, publicUrl(target), config.version);
  const kind = tool.output.fields[tool.output.key].type;
  if (resources.some(id => kind === 'integer' ? !Number.isSafeInteger(id) || Object.is(id, -0)
    : typeof id !== 'string' || !id.trim() || id.length > 1024)) throw failure('AUTH_POLICY_REQUIRED');
  const reviewRevision = recipients.digest([adapter.namespace + '-v' + config.version, binding]);
  const approved = Object.freeze({
    definition, driver: checked.spec.driver, ...details, slot, target, tool: tool.name, reviewer, expiresAt,
    ...(scoped ? { recipients: recipients.inspect(binding) } : {}),
    fields: Object.freeze({ [tool.name]: Object.freeze(fields) }), policyRevision: source.revision, reviewRevision,
  });
  return { approved, tool, adapter, resources: new Set(resources) };
}

function checked(options) {
  try { return inspect(options); }
  catch { throw failure('AUTH_POLICY_REQUIRED'); }
}

function review(options) {
  return checked(options).approved;
}

function create({ spec, definition, policyRevision, credential, recipient }) {
  const { approved, tool, adapter, resources } = checked({ spec, definition });
  if (approved.policyRevision !== policyRevision) throw failure('STALE_BINDING');
  const scope = recipient && approved.recipients?.find(item => isDeepStrictEqual(item, recipient));
  if (recipient && !scope) throw failure('SCOPE_DENIED');
  const caller = scope?.principal.kind || 'chat';
  const permitted = scope ? new Set(scope.resources) : resources;

  function current() {
    if (!adapter.enabled() || Date.now() >= approved.expiresAt) return false;
    try { return policy().revision === policyRevision; }
    catch { return false; }
  }

  async function execute(request, valid) {
    if (!request || request.caller !== caller ||
        (scope && (typeof valid !== 'function' || request.recipient !== scope.principal.digest)) ||
        request.tool !== tool.name || request.driver !== approved.driver ||
        request.slot !== approved.slot || request.definition !== definition || request.policyRevision !== policyRevision ||
        request.reviewRevision !== approved.reviewRevision || !(request.signal instanceof AbortSignal) ||
        request.signal.aborted || !current()) throw failure('SCOPE_DENIED');
    const args = argumentsFor(tool, request.args);
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15000)]);
    const guard = () => {
      if (request.signal.aborted || !current()) throw failure('SCOPE_DENIED');
      valid?.();
    };
    const session = transport.session({ approved, signal, guard, credential });
    try {
      const raw = await adapter.execute({ tool, args, mcp: approved.mcp, ...session.methods });
      guard();
      if (signal.aborted) throw failure('OUTCOME_UNKNOWN');
      const rows = project(tool, scope?.fields || approved.fields[tool.name], args, raw);
      if (rows.some(row => !permitted.has(row.key))) throw failure('SCOPE_DENIED');
      // The trusted in-process reader validates every declared field again,
      // then projects only the intersection with consent and issues row refs.
      // Keep required private fields for that validation and discard extras.
      const fields = Object.keys(tool.output.fields);
      return { [tool.output.items]: raw[tool.output.items].map(row =>
        Object.fromEntries(fields.filter(field => Object.hasOwn(row, field)).map(field => [field, row[field]]))) };
    } catch (error) {
      if (request.signal.aborted) throw failure('SCOPE_DENIED');
      if (signal.aborted) throw failure(session.sent() ? 'OUTCOME_UNKNOWN' : 'LIMIT_EXCEEDED');
      if (visibleErrors.has(error?.code)) throw failure(error.code);
      throw failure(session.sent() ? 'OUTCOME_UNKNOWN' : 'SCOPE_DENIED');
    }
  }

  return Object.freeze({ current, execute });
}

module.exports = { review, create, supports, available, disclosures, validCredential: transport.validCredential };
