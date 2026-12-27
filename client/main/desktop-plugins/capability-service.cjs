'use strict';

const { validateId } = require('./state.cjs');

function denied(code = 'CAPABILITY_DENIED') {
  return Object.assign(Error(code), { code });
}

// Trusted host API only. A grant belongs to one call, never to the catalog.
// Runtime capabilities describe compatibility; they do not grant permissions.
function createCapabilityService(registry) {
  const entries = new Map();
  let closed = false;
  function register({ id, source, permission, requires = [] }, handler) {
    if (closed) throw denied('CAPABILITY_UNAVAILABLE');
    if (entries.has(validateId(id))) throw denied('CAPABILITY_DUPLICATE');
    if (typeof handler !== 'function' || !Array.isArray(requires)) throw TypeError('Invalid capability provider');
    const info = Object.freeze({ id, source: validateId(source), permission: validateId(permission),
      requires: Object.freeze([...new Set(requires.map(validateId))]) });
    const calls = new Set();
    const entry = { info, handler, calls, unregister };
    function unregister() {
      if (entries.get(id) !== entry) return false;
      entries.delete(id);
      for (const call of calls) call.abort();
      return true;
    }
    entries.set(id, entry);
    return unregister;
  }

  function compatible(info, adapter) {
    return info.requires.every(key => adapter?.capabilities.some(cap => cap.id === key));
  }

  function list({ source, adapterId } = {}) {
    const adapter = adapterId == null ? null : registry.describe(adapterId);
    if (adapterId != null && !adapter) return [];
    return [...entries.values()].map(entry => entry.info).filter(info =>
      (source == null || info.source === source) && (adapterId == null || compatible(info, adapter)));
  }

  async function invoke(id, payload, scope) {
    const entry = entries.get(id);
    if (!entry) throw denied('CAPABILITY_UNAVAILABLE');
    const { info, calls } = entry;
    const { adapterId, source, authorize, signal } = scope || {};
    const adapter = adapterId == null ? null : registry.describe(adapterId);
    if (source !== info.source || typeof authorize !== 'function' ||
        (adapterId != null && !adapter) || !compatible(info, adapter)) throw denied();
    if (calls.size >= 128) throw denied('CAPABILITY_BUSY');
    const controller = new AbortController();
    const current = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
    function validate() {
      if (current.aborted) throw denied('CAPABILITY_REVOKED');
      if (authorize(info) !== true) throw denied();
      if (current.aborted || entries.get(id) !== entry ||
          (adapter && registry.describe(adapterId) !== adapter)) throw denied('CAPABILITY_REVOKED');
    }
    calls.add(controller);
    let cancel;
    try {
      validate();
      // Start synchronously so the IPC owner sees its pending request before
      // another message arrives. Revoke even if a handler ignores cancellation.
      const result = await new Promise((resolve, reject) => {
        cancel = () => reject(denied('CAPABILITY_REVOKED'));
        current.addEventListener('abort', cancel, { once: true });
        Promise.resolve(entry.handler(payload, scope, current)).then(resolve, reject);
      });
      validate();
      return result;
    } finally {
      if (cancel) current.removeEventListener('abort', cancel);
      calls.delete(controller);
    }
  }

  function dispose() {
    closed = true;
    for (const entry of entries.values()) entry.unregister();
  }
  return { service: Object.freeze({ register, list, invoke }), dispose };
}

function register(plugins) {
  plugins.register(require('./capability-service.plugin.json'), ctx => {
    const { service, dispose } = createCapabilityService(ctx.get('soduWorkAgentRuntime'));
    ctx.on('dispose', dispose);
    ctx.set('soduWorkCapabilities', service);
  });
}

module.exports = { register, createCapabilityService };
