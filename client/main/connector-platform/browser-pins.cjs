'use strict';

const { isAsyncFunction } = require('node:util').types;
const { connectionScope } = require('../platform-connections/runtime.cjs');
const { browserVault, changed, locked } = require('../personal-connectors/vault.cjs');

const format = 'browser-pins-v1';
const generation = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const sites = ['ppm', 'erp'];
const subjects = ['A', 'B'];

// The vault authenticates the envelope. Independently reject unknown content
// instead of carrying extra fields through a later read-modify-write.
function valid(state) {
  return Object.keys(state).length === 4 && state.format === format &&
    typeof state.generation === 'string' && generation.test(state.generation) &&
    state.operations.length === 0 && state.entries.length <= sites.length &&
    state.entries.every(item => item && Object.keys(item).length === 2 &&
      sites.includes(item.site) && subjects.includes(item.subject)) &&
    new Set(state.entries.map(item => item.site)).size === state.entries.length;
}

function create({ app, safeStorage, identityOf }) {
  let vault;
  try { vault = browserVault({ app, safeStorage, identityOf }); } catch { throw Error(locked); }
  const issued = new WeakMap();

  function load(owner, site) {
    let active;
    try { active = connectionScope(identityOf(app)); } catch { throw Error(changed); }
    if (active !== owner || !sites.includes(site)) throw Error(changed);
    try {
      const state = vault.read(owner);
      if (state.generation && !valid(state)) throw Error();
      return state;
    } catch { throw Error(locked); }
  }

  // Bind even an empty generation to the account and site that requested
  // it. Nothing from this in-process receipt is serialized into the vault.
  function receipt(owner, site, state) {
    const subject = state.entries.find(entry => entry.site === site)?.subject ?? null;
    const pin = Object.freeze({ subject, generation: state.generation });
    issued.set(pin, { owner, site });
    return pin;
  }

  function read(owner, site) {
    return receipt(owner, site, load(owner, site));
  }

  function save(owner, site, subject, prior, validate) {
    const source = issued.get(prior);
    if (!source || owner !== source.owner || site !== source.site ||
        (subject !== null && (!subjects.includes(subject) || (prior.subject && prior.subject !== subject))) ||
        typeof validate !== 'function' || isAsyncFunction(validate)) throw Error(changed);
    const state = load(owner, site);
    if (state.generation !== prior.generation) throw Error(changed);
    const entries = state.entries.filter(entry => entry.site !== site);
    if (subject !== null) entries.push({ site, subject });
    // Forgetting creates a fresh empty generation so an outstanding dialog
    // cannot reinstate a forgotten pin. Operations must always remain empty.
    const next = { format, generation: prior.generation, entries, operations: [] };
    let rejected = false;
    try {
      vault.saveNow(owner, next, () => {
        rejected = true;
        const decision = validate();
        if ((decision !== undefined && decision !== true) ||
            load(owner, site).generation !== prior.generation) throw Error();
        rejected = false;
      });
    } catch { throw Error(rejected ? changed : locked); }
    return receipt(owner, site, next);
  }

  return Object.freeze({ read, save });
}

module.exports = { create };
