'use strict';

// Use the same change classifier as the offline author kit. Only a freshly
// preflighted pair of declarations participates in an upgrade.
const { compare } = require('./declaration-changes.cjs');
const { preflight } = require('./declaration.cjs');
const { locked } = require('../personal-connectors/vault.cjs');

const enabled = () => process.env.SODUWORK_CONNECTOR_UPGRADES === '1';
const stale = () => { throw Object.assign(Error('STALE_REVIEW'), { code: 'STALE_REVIEW' }); };
const digest = spec => preflight(Buffer.from(JSON.stringify(spec))).report.definition;
const content = spec => digest({ ...spec, version: '0.0.0' });

function inspect(previous, next) {
  const old = previous.spec;
  if (previous.summary.definition === next.report.definition) return { code: 'DUPLICATE_ID' };
  if (digest(old) !== previous.summary.definition) throw Error(locked);
  const diff = compare(old, next.spec);
  if (!diff.ok) return { code: diff.code };
  const changes = [...new Set(diff.changes.map(change => change.code))];
  // Do not convert a managed service into a personal key or let an external
  // declaration replace the application's sealed account adapter.
  if (require('./driver-catalog.cjs').isAccount(old.driver) || changes.includes('DRIVER_CHANGED') || changes.includes('AUTH_CHANGED'))
    return { code: 'UPGRADE_INCOMPATIBLE' };
  const tools = next.spec.tools.map(tool => tool.name);
  const prior = old.tools.map(tool => tool.name);
  const previousContent = content(old);
  const rollback = previous.previousContent !== undefined && previous.previousContent !== previousContent &&
    content(next.spec) === previous.previousContent;
  return { previousId: previous.installationId, previousContent,
    details: { previousVersion: old.version, previousDefinition: previous.summary.definition, rollback,
      changes, addedTools: tools.filter(name => !prior.includes(name)), removedTools: prior.filter(name => !tools.includes(name)) } };
}

// The installed UUID is the commit point. On interruption only one of the
// encrypted grants can match it. A deleted definition selects neither grant.
function recover(state, directory, owner) {
  const marker = state.handoff;
  if (marker === undefined) return state;
  if (!Array.isArray(marker) || marker.length !== 2 || !marker.every(id => typeof id === 'string' && id) ||
      marker[0] === marker[1]) throw Error(locked);
  const current = directory.list(owner).items.filter(item => marker.includes(item.installationId));
  if (current.length > 1) throw Error(locked);
  state.entries = state.entries.filter(row => !marker.includes(row.installationId) ||
    (current[0]?.installationId === row.installationId && current[0].definition === row.definition));
  delete state.handoff;
  return state;
}

// No await between writing the two pinned grants and replacing the definition.
// Staged and obsolete rows carry distinct UUIDs. The old row is never edited
// in place, so failure to commit leaves its original approvals intact.
function switchGrant(vault, owner, before, previousId, grant, commit, validate) {
  const marker = [previousId, grant.installationId];
  const staged = { ...before, handoff: marker, entries: [...before.entries, grant] };
  vault.saveNow(owner, staged, validate);
  let committed = false;
  try {
    const result = commit(() => {
      validate();
      if (vault.read(owner).generation !== staged.generation) stale();
    });
    committed = true;
    return result;
  } finally {
    const discard = committed ? previousId : grant.installationId;
    staged.entries = staged.entries.filter(row => row.installationId !== discard);
    delete staged.handoff;
    try { vault.saveNow(owner, staged); }
    catch { /* Recovery filters the inactive row and the next write removes it. */ }
  }
}

function disclosure({ details, candidate }) {
  return [
    details.previousVersion + ' → ' + candidate.spec.version,
    '新定义摘要 · ' + candidate.definition,
    ...(details.addedTools.length ? ['新增工具 · ' + details.addedTools.join('、')] : []),
    ...(details.removedTools.length ? ['移除工具 · ' + details.removedTools.join('、')] : []),
    '切换后旧授权和结果引用失效。插件、技能和即用需单独重新授权。',
  ];
}

// Changing a managed definition requires a separately reviewed deployment.
// A personal policy already selects exactly one definition by digest.
function eligible(pin, choice) {
  return choice.slot === pin.slot && (pin.mode === 'local' ||
    (choice.instanceId !== pin.instanceId && choice.policyRevision !== pin.policyRevision &&
      choice.reviewRevision !== pin.reviewRevision));
}

module.exports = { enabled, inspect, recover, switchGrant, stale, disclosure, eligible };
