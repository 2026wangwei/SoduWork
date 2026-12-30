'use strict';

const { index, select, intent } = require('./read-index.cjs');
const { openReader } = require('./read-session.cjs');
const { contentProblem } = require('./declaration.cjs');

const pins = ['owner', 'installationId', 'definition', 'instanceId', 'revision', 'policyRevision', 'driver', 'slot', 'caller'];
const id = value => typeof value === 'string' && value.length <= 160 && Boolean(value.trim());

function approved(binding, record, now) {
  return record?.approved === true && Number.isSafeInteger(record.expiresAt) && record.expiresAt > now &&
    pins.every(name => id(binding[name]) && record[name] === binding[name]) &&
    id(record.reviewRevision) && record.fields && typeof record.fields === 'object' && !Array.isArray(record.fields);
}

function current(check) {
  try { return check() === true; } catch { return false; }
}

// The composition root supplies both decisions and a trusted executor. There
// is deliberately no renderer, manifest or Agent method for registering one.
// A managed authority runs where the private data lives, never on the desktop.
function create({ directory, registry, authority = 'local', now = Date.now, enabled = () => true, audit }) {
  const bindings = new Set();
  // Retain only the public slot name after revocation to disambiguate later
  // requests. This index dies with the application and contains no grants.
  const slots = new Map();
  let closed = false;
  function register(binding, proxy) {
    const { owner, slot, review, consent, current: valid, signal, execute, verify, pagedTool } = binding;
    const time = now();
    if (closed || !current(enabled) || !/^[0-9a-f]{32}$/.test(owner) ||
        !/^[a-z][a-z0-9_-]{0,47}$/.test(slot) || binding.caller !== 'chat' ||
        !approved(binding, review, time) || !approved(binding, consent, time) ||
        review.readOnly !== true || !id(review.reviewer) || review.reviewRevision !== consent.reviewRevision ||
        !id(consent.grantRevision) || !(signal instanceof AbortSignal) || signal.aborted ||
        (!proxy && typeof execute !== 'function') || !current(valid) || contentProblem(slot)) throw Error('SCOPE_DENIED');
    const { installationId, definition, instanceId, revision, driver } = binding;
    const acquired = directory.acquire(owner, installationId, definition);
    if (!acquired || acquired.spec.driver !== driver || acquired.signal.aborted) throw Error('STALE_BINDING');
    const { spec } = acquired;
    const managed = spec.authNeeds.includes('organizationHeader');
    // Only the private registry can supply a Hub proxy. It handles projected
    // pages and cannot be used as a desktop executor for raw managed data.
    if (proxy) {
      if (!managed || authority !== 'local' || execute ||
          typeof proxy.turn !== 'function' || typeof proxy.visible !== 'function') throw Error('UNSUPPORTED');
    } else if (managed ? authority !== 'managed' || typeof verify !== 'function' : authority !== 'local') {
      throw Error('UNSUPPORTED');
    }
    const known = slots.get(owner) || new Map();
    if (!known.has(slot) && known.size >= 256) throw Error('LIMIT_EXCEEDED');
    const catalog = index(spec, slot, review.fields, consent.fields);
    if (!catalog.size || (proxy && catalog.size !== spec.tools.length)) throw Error('SCOPE_DENIED');
    // Only a trusted local executor can opt an approved root list into paging.
    if (pagedTool !== undefined) {
      const tool = catalog.get(pagedTool)?.tool;
      if (managed || !tool?.output.items || Object.values(tool.inputs).some(input => input.fromRef))
        throw Error('UNSUPPORTED');
    }
    const expires = Math.min(review.expiresAt, consent.expiresAt);
    const controller = new AbortController();
    const lifetime = AbortSignal.any([signal, acquired.signal, controller.signal]);
    const revoke = () => controller.abort();
    const bindingScope = Object.freeze({ owner, installationId, definition, instanceId, revision, driver,
      slot, caller: 'chat', policyRevision: binding.policyRevision, reviewRevision: review.reviewRevision,
      grantRevision: consent.grantRevision });
    const entry = {
      owner, slot, catalog, lifetime, revoke, execute, verify, proxy, pagedTool, bindingScope, expires,
      explicitSlot: binding.explicitSlot === true, acceptsIntent: binding.acceptsIntent,
      live() {
        if (closed || lifetime.aborted || now() >= expires || !current(enabled) || !current(valid)) {
          revoke();
          return false;
        }
        return true;
      },
    };
    // Replacing the same instance retires everything it previously issued.
    // Distinct instances sharing a slot remain ambiguous until one is removed.
    for (const old of bindings) {
      if (old.expires <= time || (old.owner === owner && old.bindingScope.instanceId === instanceId)) old.revoke();
    }
    if (bindings.size >= 64 || lifetime.aborted) throw Error('SCOPE_DENIED');
    lifetime.addEventListener('abort', () => {
      bindings.delete(entry);
      binding.retire?.();
    }, { once: true });
    known.set(slot, !entry.explicitSlot);
    slots.set(owner, known);
    bindings.add(entry);
    return revoke;
  }

  function candidates(owner, text, prior) {
    if (!current(enabled)) {
      for (const binding of bindings) binding.revoke();
    }
    if (closed) return [];
    const request = intent(text);
    if (!request) return registry?.reserved(owner, text) ? [{ blocked: true }] : [];
    registry?.restore(owner, register);
    const bareSlots = Array.from(slots.get(owner) || []).filter(([, bare]) => bare).map(([slot]) => slot);
    const available = select(bindings, owner, text, bareSlots, request);
    // Never hand a known, explicitly named slot to an older resolver
    // after the user withdraws access. Untagged chat retains its old route.
    const missing = available?.length === 0 && [...request.selectors].some(name => slots.get(owner)?.has(name));
    if (missing || registry?.blocked(owner, text) ||
        (available?.length === 0 && request.selectors.size && registry?.reserved(owner, text)))
      return [{ blocked: true }];
    if (available?.length === 0) {
      const previous = require('./read-continuation.cjs').followUp(request, prior, now());
      if (previous) {
        const binding = [...bindings].find(item => item.lifetime === previous.lifetime && item.owner === owner && item.live());
        return [binding || { blocked: true }];
      }
    }
    return available;
  }

  function open({ owner, caller, sessionId, turnId, current: valid, signal, text, continuation }) {
    if (closed || caller !== 'chat' || !id(sessionId) || !id(turnId) ||
        !(signal instanceof AbortSignal) || signal.aborted || !current(valid)) return { code: 'SCOPE_DENIED' };
    const matches = candidates(owner, text, continuation?.prior);
    if (matches?.length === 0) return null;
    if (matches?.length !== 1) return { code: 'AMBIGUOUS_TARGET' };
    const [binding] = matches;
    if (binding.blocked) return { code: 'SCOPE_DENIED' };
    return openReader({ binding, sessionId, turnId, signal, now, audit, continuation,
      current: () => current(valid) && binding.live() });
  }

  // Non-chat readers live under this Cordis service as well. A replacement
  // service cannot continue leases minted by its predecessor.
  const lifetime = new AbortController();
  function recipient(method, input) {
    if (closed || !current(enabled) || !(input?.signal instanceof AbortSignal) || !registry?.[method])
      return { ok: false, code: 'SCOPE_DENIED' };
    return registry[method]({ ...input, signal: AbortSignal.any([lifetime.signal, input.signal]) });
  }
  function close() {
    closed = true;
    lifetime.abort();
    for (const binding of bindings) binding.revoke();
    bindings.clear();
    slots.clear();
  }

  return Object.freeze({ bind: binding => register(binding),
    openAgent: input => recipient('openAgent', input), readPage: input => recipient('readPage', input),
    matches: (owner, text, prior) => candidates(owner, text, prior)?.length !== 0, open, close });
}

module.exports = { create };
