'use strict';

const { createHash } = require('node:crypto');
const { contentProblem } = require('./declaration.cjs');
const { origin } = require('../../core/plugin-package-page.cjs');

const flags = new Map([
  ['plugin', 'SODUWORK_CONNECTOR_PLUGIN_READS'],
  ['skill', 'SODUWORK_CONNECTOR_SKILL_READS'],
  ['page', 'SODUWORK_CONNECTOR_PAGE_READS'],
]);

const enabled = kind => flags.has(kind) && process.env[flags.get(kind)] === '1';
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const text = (value, max) => typeof value === 'string' && value.length <= max &&
  value && value.trim() === value && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value) && !contentProblem(value);
const subset = (values, allowed) => Array.isArray(values) && values.length > 0 && values.length <= allowed.length &&
  new Set(values).size === values.length && values.every(value => allowed.includes(value));

// A policy names an installation, never a discoverable service alias or
// an arbitrary page URL. Neither the manifest nor the caller supplies scope.
function inspect(binding) {
  const rows = binding.recipients;
  if (!Array.isArray(rows) || !rows.length || rows.length > 16) throw Error('Invalid recipients');
  const seen = new Set();
  return Object.freeze(rows.map(row => {
    const { kind, id, digest: hash, label, purpose, fields, resources } = row;
    const page = kind === 'page';
    const key = kind + '/' + id;
    if (!flags.has(kind) || seen.has(key) || typeof id !== 'string' ||
        !(kind === 'skill' ? id.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)
          : /^local:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)) ||
        typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash) ||
        (page && (row.origin !== origin(id) || !text(row.contributionId, 128))) || !text(label, 64) || !text(purpose, 160) ||
        !subset(fields, binding.fields) || !subset(resources, binding.resources) ||
        Object.keys(row).length !== (page ? 9 : 7)) throw Error('Invalid recipient');
    seen.add(key);
    const principal = Object.freeze({ kind, id, digest: hash, ...(page ? { origin: row.origin } : {}) });
    return Object.freeze({ principal, label, purpose, ...(page ? { contributionId: row.contributionId } : {}),
      fields: Object.freeze(fields), resources: Object.freeze(resources) });
  }));
}

module.exports = { enabled, digest, inspect };
