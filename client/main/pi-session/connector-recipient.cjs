'use strict';

// Only checked installation rows from the main-process resolvers reach here.
// Forward an inert identity, never the dependency, credentials or filesystem.
function installed(app, identity, selection) {
  const item = require('../connector-platform/installed-recipient.cjs').resolve(app, identity, selection);
  if (!item) return;
  return { recipient: { ...selection, digest: item.principal.digest }, readerInstructions: item.instructions };
}

function verify(resolved, kind, id, row) {
  const value = resolved?.recipient;
  if (value === undefined) return;
  const pin = text => typeof text === 'string' && /^[0-9a-f]{64}$/.test(text);
  if (!value || value.kind !== kind || value.id !== id || !id || resolved.items?.length !== 1 ||
      !pin(value.checksum) || value.checksum !== row?.checksum || !pin(value.digest) ||
      (kind === 'plugin' ? row.personal !== true || row.pluginId !== id :
        row.sourceKey !== 'device-personal' || row.name !== id)) throw Error('SCOPE_DENIED');
  return Object.freeze({ kind, id, checksum: value.checksum, digest: value.digest });
}

function plugin(app, items, options) {
  for (const row of items) {
    const { sidecar } = require('../connector-platform/installed-recipient.cjs');
    if (!row.personal || !row.capabilities?.resources?.some(resource => resource.path.toLowerCase() === sidecar)) continue;
    const declared = installed(app, undefined, { kind: 'plugin', id: row.pluginId, checksum: row.checksum });
    if (!declared || options.appContext || options.personalMcpServers?.length || options.pluginIds.length !== 1 ||
        !declared.readerInstructions) throw Error('SCOPE_DENIED');
    // The generic resource guide embeds cache paths and asks Pi to read
    // files. This turn has only its own installed instructions and reader.
    // Installed method plugins have no executable dependencies. Project
    // neither the generated self-skill alias nor the raw resource metadata.
    const { pluginId, name, version, checksum, scopeLabel, personal } = row;
    const item = { pluginId, name, version, checksum, scopeLabel, personal, context: declared.readerInstructions };
    return { items: [item], grant: null, recipient: declared.recipient };
  }
}

function skill(app, identity, names, checked) {
  for (const id of names) {
    const row = checked.get(id);
    if (row?.sourceKey !== 'device-personal') continue;
    const declared = installed(app, identity, { kind: 'skill', id, checksum: row.checksum });
    if (!declared) continue;
    if (names.length !== 1) throw Error('SCOPE_DENIED');
    return declared;
  }
}

function failure(code, detail) {
  const ambiguity = {
    MISSING_TARGET: '指定的连接不可用，请核对连接名称后重试。',
    DUPLICATE_SLOT: '多个账号使用相同的连接名称，请区分名称后重试。',
    MULTIPLE_MATCHES: '有多个可用连接匹配，请先明确目标连接。',
  };
  const reasons = {
    UNSUPPORTED: '当前运行时无法隔离本轮连接器工具，请切换到支持的运行时。',
    AMBIGUOUS_TARGET: Object.hasOwn(ambiguity, detail) ? ambiguity[detail] : ambiguity.MULTIPLE_MATCHES,
    SCOPE_DENIED: '无法确认本轮连接器权限，请重新核对账号和授权。',
  };
  const key = Object.hasOwn(reasons, code) ? code : 'SCOPE_DENIED';
  return { ok: false, notSent: true, code: key,
    ...(key === 'AMBIGUOUS_TARGET' && Object.hasOwn(ambiguity, detail) ? { detail } : {}),
    failureKind: 'connector-reader', retrySafe: false, reason: reasons[key] };
}

function explicit(turn, recipient) {
  if (!turn || !recipient || turn.internal || turn.controlled || turn.taskId || turn.taskExecution ||
      turn.goalMode || turn.source === 'automation' || turn.acceptanceReportPath || turn.inheritedPluginSelection ||
      turn.pluginDebug || turn.workflow || turn.workflowContinuation || turn.continuing || turn.plugins?.length) return false;
  if (recipient.kind === 'plugin') return (turn.interactiveRecipient === true || turn.interactiveConnectors === true) &&
    !turn.clearPluginSelection && !turn.skills?.length && Array.isArray(turn.pluginIds) &&
    turn.pluginIds.length === 1 && turn.pluginIds[0] === recipient.id;
  return recipient.kind === 'skill' && turn.interactiveConnectors === true && !turn.pluginIds?.length &&
    Array.isArray(turn.skills) && turn.skills.length === 1 && turn.skills[0] === recipient.id;
}

// Bind the executing queue object, never a turn option supplied over IPC.
// No inherited selection, replayed submission or next queue item gets this.
const recipients = new WeakMap();
function bind(active, recipient) {
  if (!explicit(active?.options, recipient) || active.stopRequested || recipients.has(active)) throw Error('SCOPE_DENIED');
  recipients.set(active, recipient);
  return () => recipients.delete(active);
}
function selected(active) {
  const recipient = recipients.get(active);
  if (!recipient) return;
  if (!active.stopRequested && explicit(active.options, recipient)) return recipient;
  recipients.delete(active);
}

// activePlugins is a persistent selection. A one-turn dependency must
// never enter that list or be inherited by a later submission.
function compatible(activePlugins, recipient) {
  return !activePlugins?.length ||
    recipient?.kind === 'plugin' && activePlugins.length === 1 && activePlugins[0] === recipient.id;
}

module.exports = { plugin, skill, verify, bind, selected, compatible, explicit, failure };
