'use strict';

const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { contentProblem, byteLimit } = require('./declaration.cjs');
const personal = require('../personal-connectors/index.cjs');
const { parse, read } = require('../conversation/connector-intent.cjs');
const { services } = require('../../core/connector-tags');

// Only build-time reviewed adapters can bridge an existing login. A file
// with the same name, a subset of tools or a different purpose is not one.
const adapters = require('./builtins/registry.cjs');
const catalog = require('../conversation/connector-provider.cjs');
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const enabled = () => process.env.SODUWORK_CONNECTOR_BUILTIN_READS === '1';
// Only this exact P1.7 contract retains the original OAuth receipt format.
const legacyGmail = '58f65f59cab0a2998b09aa2d20edc57a0f5de273361f21d1a0657743e5c1ca35';
const validRevision = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const fail = code => { throw Object.assign(Error(code), { code }); };

function adapterFor(spec) {
  if (!enabled()) fail('DISABLED');
  return adapters.find(spec) || fail('AUTH_POLICY_REQUIRED');
}

function eligible(row, { provider, declaration, database }) {
  if (!row || row.storage !== 'local' || row.type !== 'stdio' || row.templateKey !== 'connector-' + provider ||
      row.command !== 'soduwork-connector' || !isDeepStrictEqual(row.args, [provider]) ||
      !validRevision(row.readRevision) || row.writeTool !== '' ||
      row.approved !== true || row.enabled !== true || row.readAvailable !== true ||
      typeof row.id !== 'string' || !row.id || typeof row.name !== 'string' || !row.name.trim() ||
      row.name.length > 128 || contentProblem(row.name)) return false;
  if (declaration.driver === 'builtin.oauth/1') {
    if (row.oauth?.provider !== provider || !validRevision(row.oauth.connectionId) ||
        (row.env && Object.hasOwn(row.env, 'ALLOW_WRITES') && !['false', ''].includes(row.env.ALLOW_WRITES))) return false;
  } else {
    // Do not borrow a different login, a writable connection or an
    // unrestricted database grant for a local metadata reader.
    if (row.oauth || !row.env || !['false', ''].includes(row.env.ALLOW_WRITES) ||
        (database && !row.enabledTools?.length)) return false;
  }
  const { enabledTools = [], disabledTools = [] } = row;
  return Array.isArray(enabledTools) && Array.isArray(disabledTools) && declaration.tools.every(({ name }) =>
    (!enabledTools.length || enabledTools.includes(name)) && !disabledTools.includes(name));
}

function reviews(identity, { spec, definition }, existing = false) {
  const adapter = adapterFor(spec);
  if (!existing && catalog.directoryFlags(adapter.provider).disabled) fail('DISABLED');
  const { slot, target, pagedTool } = adapter;
  const rows = personal.current()?.list(identity, true).filter(row => eligible(row, adapter)) || [];
  if (!rows.length) fail(spec.driver === 'builtin.local/1' ? 'LOCAL_READ_REQUIRED' : 'LOCAL_AUTH_REQUIRED');
  const names = rows.map(row => row.name.normalize('NFKC').trim().toLowerCase());
  if (new Set(names).size !== rows.length || new Set(rows.map(r => r.id)).size !== rows.length)
    fail('SCOPE_DENIED');
  const fields = Object.fromEntries(spec.tools.map(t => [t.name, t.output.expose.slice()]));
  const policy = ['bundled-account-v1', definition, target, slot, pagedTool, fields, adapter.profile];
  if (adapter.provider !== 'gmail' || adapter.pin !== legacyGmail) policy.push(adapter.pin);
  const policyRevision = digest(policy);
  return rows.map(row => ({
    slot, target, fields, tool: pagedTool || adapter.rootTool, label: row.name, reviewer: 'SoduWork', policyRevision,
    reviewRevision: digest([policyRevision, row.id, row.readRevision, row.oauth?.connectionId]),
    // The host independently caps every grant at 30 days. A saved login
    // must also be current, including on cache hits and after refresh.
    expiresAt: Number.MAX_SAFE_INTEGER, account: { id: row.id, revision: row.readRevision },
  }));
}

function matches(identity, input, choice) {
  try { return reviews(identity, input, true).some(item => isDeepStrictEqual(item, choice)); }
  catch { return false; }
}

function create(input, choice, identity, verifyGrant) {
  const adapter = adapterFor(input.spec);
  function current() { return matches(identity(), input, choice); }
  async function execute(request, valid) {
    function guard() {
      valid();
      if (request.signal.aborted || !current() || !verifyGrant()) fail('SCOPE_DENIED');
    }
    if (request.caller !== 'chat' || request.definition !== input.definition ||
        request.driver !== input.spec.driver || request.slot !== choice.slot ||
        request.reviewRevision !== choice.reviewRevision || request.policyRevision !== choice.policyRevision ||
        !Object.hasOwn(choice.fields, request.tool)) fail('SCOPE_DENIED');
    guard();
    const command = adapter.command(request);
    if (command.action !== 'call' || command.tool !== request.tool) fail('SCOPE_DENIED');
    const selection = { ...choice.account, server: choice.label, mode: 'read' };
    let reply;
    try {
      reply = await personal.current().invoke(identity(), selection, command, request.signal, guard);
    } catch (error) {
      guard();
      fail(error.code === 'needs_auth' ? 'AUTH_REQUIRED' : 'OUTCOME_UNKNOWN');
    }
    guard();
    if (reply?.server !== selection.server || reply.tool !== command.tool || !reply.result) fail('RESULT_MISMATCH');
    if (Buffer.byteLength(JSON.stringify(reply.result)) > byteLimit) fail('LIMIT_EXCEEDED');
    return adapter.project(request, reply.result);
  }
  function acceptsIntent(text) {
    // A trailing date field is a noun in an explicit read. Do not relax
    // the legacy write detector for edits, other fields or other providers.
    const field = adapter.declaration.tools.flatMap(tool => tool.terms || [])
      .find(term => term === '修改日期' || term === '更新日期');
    const parsed = parse(field && text.endsWith('的' + field) ? text.slice(0, -field.length) + '日期' : text);
    if (parsed?.family && parsed.family !== (adapter.database ? 'database' : adapter.family)) return false;
    return !!parsed && !parsed.writing && !parsed.setupOnly && read.test(parsed.prose) &&
      services(parsed.prose).every(provider => provider === adapter.provider);
  }
  return { current, execute, acceptsIntent, pagedTool: adapter.pagedTool };
}

// A suggestion is a route to the normal install review, never a binding.
// Neither identity, account count nor configuration crosses this boundary.
function suggestions(identity, items) {
  if (!enabled()) return [];
  const rows = personal.current()?.list(identity, true) || [];
  return adapters.entries().filter(adapter =>
    catalog.directoryFlags(adapter.provider).listed &&
    !items.some(item => item.id === adapter.declaration.id) && rows.some(row => eligible(row, adapter)))
    .map(({ provider, name, declaration, definition }) => ({ provider, name, id: declaration.id, definition }));
}

function disclosure(spec) {
  return adapterFor(spec).disclosure || fail('AUTH_POLICY_REQUIRED');
}

module.exports = { reviews, matches, create, suggestions, enabled, disclosure };
