'use strict';

const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { connectionScope } = require('../platform-connections/runtime.cjs');
const { bindingVault, locked } = require('../personal-connectors/vault.cjs');
const { index, select, intent, explicitSlots } = require('./read-index.cjs');
const local = require('./local-read.cjs');
const recipients = require('./recipient-host.cjs');
const account = require('./local-account.cjs');
const hub = require('./hub-reader.cjs');
const upgrade = require('./upgrade.cjs');

const bindingsEnabled = () => process.env.SODUWORK_CONNECTOR_BINDINGS === '1' &&
  process.env.SODUWORK_CONNECTOR_READS === '1' && process.env.SODUWORK_CHAT_CONNECTOR_READS !== '0';
const leaseMs = 30 * 24 * 60 * 60 * 1000;
const codes = new Set(['INVALID_ARGUMENT', 'STALE_REVIEW', 'AUTH_POLICY_REQUIRED', 'AUTH_REQUIRED', 'LOCAL_AUTH_REQUIRED', 'LOCAL_READ_REQUIRED',
  'SCOPE_DENIED', 'UNSUPPORTED', 'DISABLED', 'CANCELLED', 'UNAVAILABLE', 'LIMIT_EXCEEDED']);
const fail = code => { throw Object.assign(Error(code), { code }); };
function summary({ slot, target, tool, fields, account, label, mcp }) {
  const { [tool]: root, ...related } = structuredClone(fields);
  return { slot, target, tool, ...(account ? { label } : {}), fields: root,
    ...(mcp ? { mcp: { protocolVersion: mcp.protocolVersion, mirrors: structuredClone(mcp.mirrors) } } : {}),
    ...(Object.keys(related).length ? { related } : {}) };
}

function create(directory, options) {
  const { app, identityOf, dialog, BrowserWindow, signalOf = require('../device-auth').lifetimeSignal } = options;
  const vault = bindingVault(options);
  const enabled = () => bindingsEnabled() && options.readsAvailable?.() === true;
  // Keep only public names across a plugin restart. The account vault remains
  // authoritative for grants, including a cold start with the plugin disabled.
  const names = new Map();
  const pending = new WeakMap();
  const live = new Map();
  let closed = false, loaded, generationOfReviews = 0;
  function actor(owner) {
    const identity = identityOf(app);
    if (closed || connectionScope(identity) !== owner) fail('SCOPE_DENIED');
    return identity;
  }
  function state(owner) {
    const value = vault.read(owner);
    if (value.generation && value.format !== 'read-bindings-v1') throw Error(locked);
    value.format = 'read-bindings-v1';
    const recovered = upgrade.recover(value, directory, owner);
    const known = names.get(owner) || new Set();
    for (const row of recovered.entries) {
      if (known.size >= 256) break;
      known.add(row.choice.slot);
    }
    if (known.size) names.set(owner, known);
    return recovered;
  }
  function upgradePin(owner, installationId) {
    const before = state(owner);
    const row = before.entries.find(item => item.installationId === installationId);
    const pin = { generation: before.generation, requiresBinding: Boolean(row) };
    if (!row) return pin;
    const { slot, instanceId, policyRevision, reviewRevision } = row.choice;
    return { ...pin, mode: row.mode, slot, instanceId, policyRevision, reviewRevision };
  }
  function source(owner, installationId) {
    const item = directory.list(owner).items.find(row => row.installationId === installationId);
    const acquired = item && directory.acquire(owner, installationId, item.definition);
    if (!acquired) fail('STALE_REVIEW');
    const { spec, signal } = acquired;
    let mode = 'local';
    if (spec.authNeeds.includes('organizationHeader')) mode = 'managed';
    else if (require('./driver-catalog.cjs').isAccount(spec.driver)) mode = 'account';
    if (mode === 'local' && !local.supports(spec)) fail('UNSUPPORTED');
    return { installationId, definition: item.definition, spec, signal, mode };
  }
  function channel(owner) {
    return hub.create({ identity: () => actor(owner), request: options.bindingRequest });
  }
  async function policies(owner, input, signal) {
    if (input.mode === 'account') return account.reviews(actor(owner), input);
    if (input.mode === 'local') {
      if (!local.available(input.spec)) fail('DISABLED');
      return [local.review(input)];
    }
    return channel(owner).resolve(input, signal);
  }
  const recipientHost = recipients.mount({ app, dialog, BrowserWindow, actor, signalOf, state, vault, source, available: enabled });

  function invalidate(installationId) {
    recipientHost.invalidate(installationId);
    if (loaded) loaded.dirty = true;
    live.get(installationId)?.controller.abort();
    live.delete(installationId);
  }
  function reset() {
    for (const key of live.keys()) invalidate(key);
    loaded = undefined;
  }

  // Load the index lazily on account activation. Keep no decrypted personal
  // key in this index or in a callback captured by a long-running session.
  function activate(owner, login, register, { installationId, definition, choice, mode, grant, expiresAt }) {
    if (live.has(installationId)) return;
    const input = source(owner, installationId);
    if (input.definition !== definition || input.mode !== mode) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, login, input.signal]);
    const { fields, slot, policyRevision, reviewRevision } = choice;
    const explicitSlot = mode === 'account';
    const item = { owner, slot, explicitSlot, controller, catalog: index(input.spec, slot, fields, fields),
      live: () => true, retired: true };
    live.set(installationId, item);
    if (Date.now() >= expiresAt) return;
    function current() {
      return enabled() && !signal.aborted && Date.now() < expiresAt && signalOf(actor(owner)) === login;
    }
    function record() {
      if (!current()) fail('SCOPE_DENIED');
      const match = state(owner).entries.find(row => row.installationId === installationId && row.grant === grant);
      if (!match || !isDeepStrictEqual(match.choice, choice)) fail('STALE_BINDING');
      return match;
    }
    const driver = mode === 'account' ? account.create(input, choice, () => actor(owner), record)
      : mode === 'local' && local.create({ ...input, policyRevision, credential: () => record().personalKey });
    const pins = { owner, installationId, definition, slot, caller: 'chat', policyRevision,
      instanceId: installationId, revision: grant, driver: input.spec.driver };
    const data = { ...pins, approved: true, expiresAt, fields, reviewRevision };
    register({ ...pins, signal, explicitSlot, pagedTool: driver?.pagedTool, acceptsIntent: driver?.acceptsIntent,
      current: () => current() && (!driver || driver.current()),
      review: { ...data, reviewer: choice.reviewer, readOnly: true },
      consent: { ...data, grantRevision: grant }, execute: driver ? driver.execute : undefined,
      verify: () => Boolean(record()),
      retire: () => { item.retired = true; } }, mode === 'managed' ? channel(owner).connect(input, choice) : undefined);
    item.retired = false;
  }

  function restore(owner, register) {
    if (closed || !enabled()) { reset(); return; }
    const login = signalOf(actor(owner));
    if (!login || login.aborted) fail('SCOPE_DENIED');
    if (loaded?.owner === owner && loaded.login === login && loaded.register === register) {
      if (!loaded.dirty) return;
    } else reset();
    const entries = state(owner).entries;
    for (const entry of entries) {
      try { activate(owner, login, register, entry); }
      catch (error) {
        if (error.message === locked) throw error;
        // Withdrawn policy and removed installation cannot recreate a grant.
      }
    }
    loaded = { owner, login, register };
  }

  function reserved(owner, text, prior) {
    const selectors = explicitSlots(text);
    if (!selectors.length) {
      const request = prior && intent(text);
      return !!request && !!require('./read-continuation.cjs').followUp(request, prior, Date.now());
    }
    actor(owner);
    // No driver activation, grant acquisition or network when reads are off.
    if (!enabled() || loaded?.owner !== owner || loaded.dirty) state(owner);
    const known = names.get(owner);
    return selectors.some(name => known?.has(name));
  }

  function suspend() {
    generationOfReviews++;
    reset();
    recipientHost.invalidate();
  }

  function blocked(owner, text) {
    const stale = [...live.values()].filter(row => row.retired && row.owner === owner);
    return stale.length > 0 && select(stale, owner, text)?.length > 0;
  }

  function decorate(owner, result) {
    const entries = state(owner).entries;
    for (const item of result.items) {
      const row = entries.find(entry => entry.installationId === item.installationId && entry.definition === item.definition);
      if (!row) continue;
      let active = enabled() && row.expiresAt > Date.now() && !live.get(item.installationId)?.retired;
      if (active && row.mode === 'account') {
        active = account.matches(actor(owner), source(owner, item.installationId), row.choice);
      }
      if (active && row.mode === 'local') {
        try { active = isDeepStrictEqual(local.review(source(owner, item.installationId)), row.choice); }
        catch { active = false; }
      }
      item.binding = { ...summary(row.choice), mode: row.mode, expiresAt: row.expiresAt, active,
        ...recipients.summary(row, active) };
    }
    return result;
  }

  async function revoke(owner, installationId, guard) {
    // Even an unbound installation may have a native dialog in flight.
    generationOfReviews++;
    const before = state(owner);
    const rows = before.entries.filter(row => row.installationId !== installationId);
    if (rows.length !== before.entries.length) {
      before.entries = rows;
      await vault.save(owner, before, guard);
    }
    invalidate(installationId);
    return { ok: true };
  }

  async function replaceDisabled(transition, { owner, event, page, guard }) {
    const { candidate, details, pin, previousId } = transition;
    const epoch = generationOfReviews;
    const active = {};
    pending.set(page, active);
    function validate() {
      guard();
      transition.validate();
      if (closed || candidate.signal.aborted || pending.get(page) !== active || epoch !== generationOfReviews ||
          !isDeepStrictEqual(upgradePin(owner, previousId), pin)) fail('STALE_REVIEW');
    }
    validate();
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed() || win.webContents !== event.sender) fail('SCOPE_DENIED');
    const { response } = await dialog.showMessageBox(win, {
      type: 'question', buttons: ['取消', '确认切换并保持停用'], defaultId: 0, cancelId: 0, noLink: true,
      message: details.rollback ? '回退连接器功能并保持停用？' : '切换连接器版本并保持停用？',
      detail: [candidate.spec.id, ...upgrade.disclosure(transition), '切换不会授权任何读取。'].join('\n'),
    });
    if (response !== 1) fail('CANCELLED');
    await transition.reread();
    const result = candidate.commit(validate);
    pending.delete(page);
    invalidate(previousId);
    return result;
  }

  async function invoke(action, input, { owner, signal, event, page, guard, transition }) {
    try {
      guard();
      if (action === 'bindingRecipient') {
        const epoch = generationOfReviews;
        return await recipientHost.change(input, { owner, event, signal, guard() {
          guard();
          if (input.allow && epoch !== generationOfReviews) fail('STALE_REVIEW');
        } });
      }
      if (action === 'bindingRevoke') return await revoke(owner, input.installationId, guard);
      if (transition && !transition.pin.requiresBinding)
        return await replaceDisabled(transition, { owner, event, page, guard });
      if (!enabled()) fail('DISABLED');
      const frame = event.senderFrame;
      if (action === 'bindingReview') {
        pending.delete(page);
        const src = transition ? { ...transition.candidate, mode: transition.pin.mode } : source(owner, input.installationId);
        const generation = state(owner).generation;
        if (transition && generation !== transition.pin.generation) fail('STALE_REVIEW');
        const review = { owner, signal, frame, src, transition, epoch: generationOfReviews, generation, ticket: randomUUID(),
          until: performance.now() + 300000, choices: new Map() };
        pending.set(page, review);
        const choices = await policies(owner, src, signal);
        guard();
        if (pending.get(page) !== review || review.epoch !== generationOfReviews || src.signal.aborted || !enabled()) fail('STALE_REVIEW');
        transition?.validate();
        for (const choice of choices) {
          if (!transition || upgrade.eligible(transition.pin, choice)) review.choices.set(randomUUID(), choice);
        }
        if (!review.choices.size) fail('AUTH_POLICY_REQUIRED');
        return { ok: true, mode: src.mode, ticket: review.ticket,
          choices: [...review.choices].map(([id, choice]) => ({ id, ...summary(choice) })) };
      }
      const review = pending.get(page);
      if (!review || review.owner !== owner || review.ticket !== input.ticket || review.frame !== frame ||
          review.signal !== signal) fail('STALE_REVIEW');
      if (action === 'bindingCancel') {
        pending.delete(page);
        return { ok: true };
      }
      if (review.consumed) fail('STALE_REVIEW');
      review.consumed = true;
      const { src, generation, transition: replacement } = review;
      const { mode, installationId, definition } = src;
      const choice = review.choices.get(input.id);
      if (action !== 'bindingConfirm' || !choice ||
          Object.keys(input).some(k => !['ticket', 'id', 'personalKey'].includes(k)) ||
          (mode === 'local' ? !local.validCredential(input.personalKey) : Object.hasOwn(input, 'personalKey')))
        fail('INVALID_ARGUMENT');
      const validate = () => {
        guard();
        replacement?.validate();
        if (!enabled() || (mode === 'local' && !local.available(src.spec)) || closed ||
            signalOf(actor(owner)) !== signal || src.signal.aborted ||
            pending.get(page) !== review || review.epoch !== generationOfReviews || performance.now() >= review.until || Date.now() >= choice.expiresAt)
          fail('STALE_REVIEW');
      };
      validate();
      const win = BrowserWindow.fromWebContents(event.sender);
      if (!win || win.isDestroyed() || win.webContents !== event.sender) fail('SCOPE_DENIED');
      let message = '允许普通对话中的 Agent 读取以下数据？';
      if (replacement) message = replacement.details.rollback ? '回退连接器功能并重新授权？' : '切换连接器版本并重新授权？';
      const { response } = await dialog.showMessageBox(win, {
        type: 'question', buttons: ['取消', replacement ? '确认切换并授权' : '允许只读访问'], defaultId: 0, cancelId: 0, noLink: true,
        message,
        detail: [src.spec.id + ' · #' + choice.slot, (mode === 'managed' ? 'Hub 执行 · ' : '本机执行 · ') + choice.target,
          ...(replacement ? upgrade.disclosure(replacement) : []),
          ...(mode === 'account' ? ['本机连接 · ' + choice.label, account.disclosure(src.spec)] : []),
          ...local.disclosures(choice),
          ...Object.entries(choice.fields).map(([name, fields]) => name + ' · ' + fields.join('、')),
          '仅限当前账号和设备，最长 30 天，可随时撤销。'].join('\n'),
      });
      if (response !== 1) fail('CANCELLED');
      validate();
      const fresh = await policies(owner, src, signal);
      if (!fresh.some(row => isDeepStrictEqual(row, choice))) fail('STALE_REVIEW');
      if (replacement) await replacement.reread();
      validate();
      const before = state(owner);
      if (before.generation !== generation) fail('STALE_REVIEW');
      // Apply the same per-owner slot bound as read-service before saving.
      const known = names.get(owner);
      if (known?.size >= 256 && !known.has(choice.slot)) fail('LIMIT_EXCEEDED');
      const grant = { installationId, definition, mode, choice, grant: randomUUID(),
        expiresAt: Math.min(Date.now() + leaseMs, choice.expiresAt),
        ...(mode === 'local' ? { personalKey: input.personalKey } : {}) };
      if (replacement) {
        const { previousId } = replacement;
        if (!before.entries.some(row => row.installationId === previousId)) fail('STALE_REVIEW');
        const result = upgrade.switchGrant(vault, owner, before, previousId, grant, src.commit, () => {
          validate();
          if (mode === 'local' && !isDeepStrictEqual(local.review(src), choice)) fail('STALE_REVIEW');
        });
        pending.delete(page);
        invalidate(previousId);
        return result;
      }
      before.entries = before.entries.filter(row => row.installationId !== installationId);
      if (before.entries.length >= 64) fail('LIMIT_EXCEEDED');
      before.entries.push(grant);
      await vault.save(owner, before, () => {
        validate();
        if (mode === 'account' && !account.matches(actor(owner), src, choice)) fail('STALE_REVIEW');
      });
      invalidate(installationId);
      return { ok: true };
    } catch (error) {
      if (error.message === locked) return { ok: false, code: 'STORAGE_UNAVAILABLE' };
      const code = codes.has(error.code) ? error.code : 'STALE_REVIEW';
      return { ok: false, code, ...(code === 'AUTH_REQUIRED' && error.provider ? { provider: error.provider } : {}) };
    }
  }

  return Object.freeze({ invoke, restore, reserved, suspend, blocked, decorate, revoke, upgradePin,
    canSuggest: () => !closed && enabled() && account.enabled(),
    canBrowse: () => !closed && enabled(),
    catalog: (owner, signal) => channel(owner).catalog(signal),
    publication: (owner, pin, signal) => channel(owner).publication(pin, signal),
    openAgent: recipientHost.openAgent, readPage: recipientHost.readPage,
    close() { closed = true; recipientHost.close(); reset(); names.clear(); } });
}

module.exports = { create };
