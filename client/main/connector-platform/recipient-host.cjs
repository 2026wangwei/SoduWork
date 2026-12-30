'use strict';

// Only the application-owned registry can create leases. Neither IPC used
// for approval nor the page bridge accepts a principal from its caller.
const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { connectionScope } = require('../platform-connections/runtime.cjs');
const { index } = require('./read-index.cjs');
const { openReader, limits } = require('./read-session.cjs');
const { digest, enabled } = require('./recipient-policy.cjs');
const local = require('./local-read.cjs');

const labels = new Map([['plugin', '插件'], ['skill', '技能'], ['page', '即用页面']]);
const deny = (code = 'SCOPE_DENIED') => { throw Object.assign(Error(code), { code }); };
const refused = () => ({ ok: false, code: 'SCOPE_DENIED' });
const savedFor = (entry, scope) => entry.approvals?.find(a => a.digest === digest(scope));
const pin = (entry, scope) => digest([entry.grant, scope, savedFor(entry, scope)?.revision || null]);
const scopes = entry => entry?.mode === 'local' ? entry.choice.recipients || [] : [];

function summary(entry, active) {
  if (!scopes(entry).length) return {};
  return { recipients: scopes(entry).map(scope => {
    const { kind, origin } = scope.principal;
    return { kind, ...(origin ? { origin } : {}), label: scope.label, purpose: scope.purpose,
      fields: scope.fields.slice(), approved: !!savedFor(entry, scope),
      available: active && enabled(kind), pin: pin(entry, scope) };
  }) };
}

function mount({ app, dialog, BrowserWindow, state, vault, source, actor, signalOf, available }) {
  const active = new Set();
  const pages = new Map();
  let closed = false;
  const live = () => !closed;
  function invalidate(installationId, revision) {
    for (const item of active) {
      if ((!installationId || item.installationId === installationId) && (!revision || item.revision === revision))
        item.controller.abort();
    }
  }

  function checkInstallation(owner, entry, scope) {
    const { kind, id } = scope.principal;
    if (kind === 'page') {
      const installed = require('../work-preview-app-reader.cjs').principal(app, id, scope.contributionId);
      if (!isDeepStrictEqual(installed, scope.principal)) deny('STALE_REVIEW');
    } else {
      const installed = require('./installed-recipient.cjs').inspect(app, actor(owner), { kind, id });
      if (!isDeepStrictEqual(installed?.principal, scope.principal) || installed.slot !== entry.choice.slot ||
          installed.definition !== entry.definition || installed.tool !== entry.choice.tool || installed.label !== scope.label)
        deny('STALE_REVIEW');
    }
  }

  async function change(input, { owner, guard, event, signal }) {
    guard();
    if (!live() || Object.keys(input).length !== 3 || typeof input.allow !== 'boolean') deny('INVALID_ARGUMENT');
    const { installationId, allow } = input;
    const before = state(owner);
    const entry = before.entries.find(row => row.installationId === installationId);
    const scope = scopes(entry).find(item => pin(entry, item) === input.pin);
    if (!scope) deny('STALE_REVIEW');
    const previous = savedFor(entry, scope);
    if (Boolean(previous) === allow) deny('STALE_REVIEW');
    const { kind, id, origin, digest: hash } = scope.principal;
    const { target, slot, tool } = entry.choice;
    const deadline = performance.now() + 300000;
    function validate() {
      guard();
      if (!live() || signal.aborted || signalOf(actor(owner)) !== signal) deny();
      if (!allow) return;
      if (!available() || !enabled(kind) || Date.now() >= entry.expiresAt) deny('DISABLED');
      if (performance.now() >= deadline) deny('STALE_REVIEW');
      checkInstallation(owner, entry, scope);
      const input = source(owner, installationId);
      if (input.definition !== entry.definition || input.signal.aborted ||
          !isDeepStrictEqual(local.review(input), entry.choice)) deny('STALE_REVIEW');
    }
    validate();
    if (allow) {
      const win = BrowserWindow.fromWebContents(event.sender);
      if (!win || win.isDestroyed() || win.webContents !== event.sender) deny();
      const { response } = await dialog.showMessageBox(win, {
        type: 'question', buttons: ['取消', '允许此接收方读取'], defaultId: 0, cancelId: 0, noLink: true,
        message: '允许以下接收方读取连接器数据？',
        detail: [labels.get(kind) + ' · ' + scope.label, '安装标识 · ' + id, '安装摘要 · ' + hash,
          ...(origin ? ['数据将交给此页面 · ' + origin, '页面标识 · ' + scope.contributionId] : []), '用途 · ' + scope.purpose,
          target + ' · #' + slot, ...local.disclosures(entry.choice), tool + ' · ' + scope.fields.join('、'),
          '仅限审核清单中的 ' + scope.resources.length + ' 个资源。权限随连接授权到期，可单独撤销。'].join('\n'),
      });
      if (response !== 1) deny('CANCELLED');
      entry.approvals ??= [];
      entry.approvals.push({ digest: digest(scope), revision: randomUUID() });
    } else {
      entry.approvals = entry.approvals.filter(item => item !== previous);
    }
    // The vault compares the complete generation after every dialog and
    // account await, so an older decision cannot overwrite a newer grant.
    await vault.save(owner, before, validate);
    if (previous) invalidate(installationId, previous.revision);
    return { ok: true };
  }

  function open({ owner, principal, slot, tool, definition, sessionId, turnId, signal, current }) {
    const caller = principal.kind;
    if (!live() || !available() || !enabled(caller) || !sessionId || !turnId || active.size >= 64 ||
        !(signal instanceof AbortSignal) || signal.aborted || current() !== true) deny();
    const login = signalOf(actor(owner));
    if (!login || login.aborted) deny();
    const candidates = state(owner).entries.filter(entry =>
      entry.mode === 'local' && entry.choice.slot === slot && entry.choice.tool === tool &&
      (caller === 'page' || entry.definition === definition) &&
      scopes(entry).some(scope => isDeepStrictEqual(scope.principal, principal) && savedFor(entry, scope)));
    if (candidates.length !== 1) deny();
    const [approved] = candidates;
    const { choice, installationId, grant, expiresAt, definition: installed } = approved;
    const input = source(owner, installationId);
    if (input.mode !== 'local' || input.definition !== installed || input.signal.aborted ||
        !isDeepStrictEqual(local.review(input), choice)) deny();
    const scope = choice.recipients.find(item => isDeepStrictEqual(item.principal, principal));
    checkInstallation(owner, approved, scope);
    const { revision } = savedFor(approved, scope);
    const controller = new AbortController();
    const lifetime = AbortSignal.any([controller.signal, input.signal, login, signal]);
    function valid() {
      return live() && available() && enabled(caller) && !lifetime.aborted && Date.now() < expiresAt &&
        signalOf(actor(owner)) === login && current() === true;
    }
    function record() {
      if (!valid()) deny();
      const entry = state(owner).entries.find(item => item.installationId === installationId);
      if (entry?.grant !== grant || savedFor(entry, scope)?.revision !== revision ||
          !isDeepStrictEqual(choice, entry.choice)) deny();
      return entry;
    }
    const { policyRevision, reviewRevision } = choice;
    const driver = local.create({ ...input, policyRevision, recipient: scope, credential: () => record().personalKey });
    const fields = { [tool]: scope.fields };
    const catalog = index(input.spec, slot, fields, fields);
    if (catalog.size !== 1 || !catalog.has(tool) || !valid()) deny();
    let budget;
    if (caller === 'page') {
      // A page gets a fresh one-call lease per request. Bound the aggregate
      // even across document reloads and prevent overlapping deliveries.
      const time = performance.now();
      for (const [key, budget] of pages) if (budget.until <= time) pages.delete(key);
      budget = pages.get(revision) || { until: time + limits.turnMs, calls: 0, bytes: 0 };
      if ((!pages.has(revision) && pages.size >= 512) || ++budget.calls > limits.calls ||
          budget.bytes >= limits.publishedBytes || [...active].some(item => item.revision === revision))
        deny('LIMIT_EXCEEDED');
      pages.set(revision, budget);
    }
    const item = { installationId, revision, controller };
    active.add(item);
    const revoke = () => controller.abort();
    const timer = setTimeout(revoke, Math.min(limits.turnMs, Math.max(0, expiresAt - Date.now()))).unref();
    lifetime.addEventListener('abort', () => { active.delete(item); clearTimeout(timer); }, { once: true });
    const bindingScope = Object.freeze({ caller, recipient: principal.digest, owner, slot, definition: installed,
      driver: input.spec.driver, policyRevision, reviewRevision, installationId, instanceId: installationId,
      revision: grant, grantRevision: revision });
    const binding = { slot, catalog, bindingScope, lifetime, expires: expiresAt, revoke, execute: driver.execute,
      verify: () => !!record() };
    const lease = openReader({ binding, sessionId, turnId, signal, current: () => valid() && driver.current(), now: Date.now });
    function publish(value) {
      if (!budget || !driver.current() || !record()) deny();
      const reply = { ok: true, value };
      budget.bytes += Buffer.byteLength(JSON.stringify(reply));
      if (budget.bytes > limits.publishedBytes) deny('LIMIT_EXCEEDED');
      return reply;
    }
    return { reader: lease.reader, cleanup: revoke, ...(budget ? { publish } : {}) };
  }

  function openAgent(args) {
    try {
      if (!['skill', 'plugin'].includes(args.principal.kind)) return refused();
      return open(args);
    } catch { return refused(); }
  }

  async function readPage({ identity, principal, current, signal, request }) {
    let lease;
    try {
      if (principal.kind !== 'page' || !request || Object.keys(request).length !== 3 ||
          !['slot', 'tool', 'args'].every(k => Object.hasOwn(request, k))) return refused();
      lease = open({ owner: connectionScope(identity), principal, current, signal,
        slot: request.slot, tool: request.tool, sessionId: randomUUID(), turnId: randomUUID() });
      const result = await lease.reader.call(request);
      if (!result.ok) return refused();
      return lease.publish({ rows: result.value.rows.map(({ data }) => ({ data })) });
    } catch (error) {
      return error?.code === 'LIMIT_EXCEEDED' ? { ok: false, code: 'LIMIT_EXCEEDED' } : refused();
    } finally { lease?.cleanup(); }
  }

  function close() {
    closed = true;
    invalidate();
    pages.clear();
  }
  return Object.freeze({ openAgent, readPage, change, invalidate, close });
}

module.exports = { mount, summary };
