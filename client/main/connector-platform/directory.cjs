'use strict';

const { randomUUID } = require('node:crypto');
const upgrade = require('./upgrade.cjs');
const { definitionVault } = require('../personal-connectors/vault.cjs');

const failure = (code, path = '') => ({ ok: false, code, path });

// Neither the raw declaration nor author-supplied prose crosses the renderer
// boundary. Keep this projection independent from the executable catalog.
function describe({ spec, configuration, report }) {
  return {
    id: spec.id, version: spec.version, driver: spec.driver,
    tools: spec.tools.map(tool => tool.name), authNeeds: spec.authNeeds.slice(),
    configuration: configuration.slice(), enabled: false, definition: report.definition,
  };
}

function create(options) {
  const store = definitionVault(options);
  const lifetimes = new Map();
  const preflight = bytes => require('./declaration.cjs').preflight(bytes);

  function read(owner) {
    const state = store.read(owner);
    if (state.generation && state.format !== 'definitions-v1') throw Error('Unsupported definition store');
    return state;
  }

  function list(owner, { checkBundle = false } = {}) {
    const items = read(owner).entries.map(({ installationId, summary, origin, spec }) => {
      const item = { ...summary, installationId };
      // A user file can contain an exact copy of a bundled definition. Only
      // an actual built-in install is linked to the current desktop build.
      if (checkBundle && origin === 'builtin') {
        try {
          const adapter = require('./builtins/registry.cjs').find(spec);
          if (adapter && adapter.definition === summary.definition && spec.version === summary.version &&
              spec.id === summary.id && spec.driver === summary.driver &&
              !require('../conversation/connector-provider.cjs').directoryFlags(adapter.provider).disabled)
            item.bundledDefinition = adapter.definition;
        } catch { /* A missing bundle must not prevent inspection or removal. */ }
      }
      return item;
    });
    return { ok: true, items };
  }

  function review(owner, bytes) {
    const result = preflight(bytes);
    if (!result.report.valid) return failure(result.report.code, result.report.path);
    const summary = describe(result);
    const state = read(owner);
    const previous = state.entries.find(entry => entry.summary.id === summary.id);
    if (previous) {
      if (!upgrade.enabled()) return failure('DUPLICATE_ID');
      const replacement = upgrade.inspect(previous, result);
      if (replacement.code) return failure(replacement.code);
      return { ok: true, summary, generation: state.generation, replacement };
    }
    if (state.entries.length >= 64) return failure('LIMIT_EXCEEDED');
    return { ok: true, summary, generation: state.generation };
  }

  async function install(owner, bytes, receipt, validate) {
    const result = preflight(bytes);
    if (!result.report.valid || result.report.definition !== receipt.definition) return failure('STALE_REVIEW');
    const summary = describe(result);
    const state = read(owner);
    if (state.generation !== receipt.generation) return failure('STALE_REVIEW');
    if (state.entries.some(entry => entry.summary.id === summary.id)) return failure('DUPLICATE_ID');
    if (state.entries.length >= 64) return failure('LIMIT_EXCEEDED');
    const installationId = randomUUID();
    state.format = 'definitions-v1';
    state.entries.push({ installationId, summary, spec: result.spec, origin: receipt.origin });
    await store.save(owner, state, validate);
    return { ok: true, summary: { ...summary, installationId } };
  }

  // Only trusted host services receive the definition. Removal ends all reads
  // pinned to this particular installation, including in-flight requests.
  function acquire(owner, installationId, definition) {
    const entry = read(owner).entries.find(item => item.installationId === installationId);
    if (!entry || entry.summary.definition !== definition) return;
    const result = preflight(Buffer.from(JSON.stringify(entry.spec)));
    if (!result.report.valid || result.report.definition !== definition) return;
    const key = owner + ':' + installationId;
    if (!lifetimes.has(key)) lifetimes.set(key, new AbortController());
    return { spec: result.spec, signal: lifetimes.get(key).signal };
  }

  function retire(owner, installationId) {
    const key = owner + ':' + installationId;
    lifetimes.get(key)?.abort();
    lifetimes.delete(key);
  }

  // A candidate has no directory entry or executable lifetime until commit.
  function prepare(owner, bytes, receipt) {
    const { replacement, definition, generation, origin } = receipt;
    const { previousId, previousContent, details } = replacement;
    const result = preflight(bytes);
    if (!result.report.valid || result.report.definition !== definition || read(owner).generation !== generation)
      upgrade.stale();
    const old = acquire(owner, previousId, details.previousDefinition);
    if (!old) upgrade.stale();
    const installationId = randomUUID();
    const summary = describe(result);
    function commit(validate) {
      const state = read(owner);
      const index = state.entries.findIndex(row => row.installationId === previousId &&
        row.summary.definition === details.previousDefinition && row.summary.id === summary.id);
      if (index < 0 || generation !== state.generation || old.signal.aborted) upgrade.stale();
      state.entries[index] = { installationId, summary, spec: result.spec, origin, previousContent };
      store.saveNow(owner, state, validate);
      retire(owner, previousId);
      return { ok: true, summary: { ...summary, installationId } };
    }
    return { installationId, definition, spec: result.spec, signal: old.signal, commit };
  }

  async function remove(owner, installationId, validate) {
    const state = read(owner);
    const index = state.entries.findIndex(item => item.installationId === installationId);
    if (index < 0) return failure('STALE_REVIEW');
    state.entries.splice(index, 1);
    await store.save(owner, state, validate);
    retire(owner, installationId);
    return { ok: true };
  }

  function close() {
    for (const lifetime of lifetimes.values()) lifetime.abort();
    lifetimes.clear();
  }

  return Object.freeze({ review, install, prepare, list, remove, acquire, close });
}

module.exports = { create, failure };
