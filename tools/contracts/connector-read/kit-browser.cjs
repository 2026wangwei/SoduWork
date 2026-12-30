'use strict';

// The kit derives the full view from a reviewed profile. Authors cannot
// point readers at a new origin, pass selectors or supply executable code.
const { createHash } = require('node:crypto');
const { isDeepStrictEqual: same } = require('node:util');
const { parse, contentProblem } = require('../../../client/main/connector-platform/declaration-data.cjs');
const { publish } = require('../../../client/main/connector-platform/author-connector.cjs');
const adapters = require('../browser-access/extension/adapters.json');
const fail = code => ({ ok: false, code, stage: 'browser' });

// Match Hub's sorted-key UTF-8 digest. All permitted keys are ASCII.
function digest(value) {
  const bytes = JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
  return createHash('sha256').update(bytes).digest('hex');
}

function check(bytes, draft) {
  if (bytes.byteLength > 65536) return fail('LIMIT_EXCEEDED');
  let data;
  try { data = parse(bytes); } catch { return fail('INVALID_JSON'); }
  if (!data || typeof data !== 'object' || Array.isArray(data) || contentProblem(data)) return fail('INVALID_DECLARATION');
  const { id, version, site, fields } = data;
  if (typeof id !== 'string' || id.length > 96 ||
      !/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+\.browser$/.test(id) ||
      typeof version !== 'string' || version.length > 48 ||
      !/^(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}$/.test(version)) return fail('INVALID_IDENTITY');
  if (!['ppm', 'erp'].includes(site)) return fail('UNSUPPORTED_SITE');
  if (!same(fields, ['status']) && !same(fields, ['status', 'date'])) return fail('SCOPE_DENIED');
  const { path: ignored, ...view } = adapters[site];
  const spec = { apiVersion: 'soduwork.connector/v1alpha1', kind: 'Connector', id, version,
    driver: 'browser.read/1', authNeeds: ['browserSession'], site, view, fields,
    tool: 'view_summary', coverage: 'selection', actions: [] };
  if (!same(data, draft ? { id, version, site, fields } : spec)) return fail('SCHEMA_CHANGED');
  const report = { ok: true, driver: spec.driver, stage: 'browser', site, fields, environment: 'synthetic',
    definition: digest(['definition-alpha1', spec]), recipeDigest: digest(['browser-recipe-v1', site, view, fields]) };
  return { ok: true, report, spec };
}

function newer(left, right) {
  const before = left.split('.').map(BigInt), after = right.split('.').map(BigInt);
  const i = before.findIndex((n, index) => n !== after[index]);
  return i >= 0 && after[i] > before[i];
}

async function run(command, sources) {
  const first = check(sources[0], command === 'browser-draft');
  if (!first.ok) return first;
  const { report, spec } = first;
  if (command === 'browser-draft') {
    try { publish(spec); } catch { return fail('OUTPUT_UNAVAILABLE'); }
  } else if (command === 'browser-diff') {
    const next = check(sources[1], false);
    if (!next.ok) return next;
    if (spec.id !== next.spec.id || spec.site !== next.spec.site) return fail('IDENTITY_CHANGED');
    if (!newer(spec.version, next.spec.version)) return fail('VERSION_REQUIRED');
    const added = next.spec.fields.filter(f => !spec.fields.includes(f));
    const removed = spec.fields.filter(f => !next.spec.fields.includes(f));
    return { ...report, nextDefinition: next.report.definition, added, removed, expandsScope: added.length > 0 };
  } else if (command === 'browser-replay') {
    try {
      const { replay } = await import('../browser-access/author-replay.mjs');
      const result = await replay(spec.site, spec.fields.includes('date'));
      const evidence = { format: 'soduwork.browser-replay/1', site: spec.site,
        definition: report.definition, recipeDigest: report.recipeDigest, ...result };
      return { ...report, evidence, replayDigest: digest(evidence) };
    } catch { return fail('REPLAY_UNAVAILABLE'); }
  } else if (command !== 'browser-check') return fail('USAGE');
  return report;
}

module.exports = { run };
