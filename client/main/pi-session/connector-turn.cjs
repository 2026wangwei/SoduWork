'use strict';
const intent = require('../conversation/connector-intent.cjs');
const context = require('./connector-context.cjs');
const unavailable = '本轮额外会话连接器暂时无法确认。正常处理不需要连接器的请求；需要外部数据时如实说明暂不可用，不声称已查询或成功执行。显式插件已有的授权保持独立。';

// Bind the owner at open. Handle, skill policy and current identity stay live
// across queued submissions, account changes and adapter switches.
function resolver({ app, identity, identityOf, ref, getHandle, isActive, openingConnection, publish, allowed, selectedSkills }) {
  const resolve = require('../conversation-connectors.cjs').resolver({
    app, identity, identityOf, ref, allowed, explicitlySelected: selectedSkills.includes('mcp-tools'),
    sessionId: () => getHandle()?.sessionId,
    activeHandle: () => {
      const handle = getHandle();
      return handle && isActive(handle) ? handle : null;
    },
    interact: require('../conversation/connector-checkpoint.cjs').create({
      app, openingConnection, identityOf, getHandle, publish,
    }),
  });
  return async (turn = {}) => {
    // A queued chat may have become a task or goal since IPC admission.
    // Fixed plugin grants still require their independent conflict check.
    if (turn.submissionId || turn.protectConnectors) {
      const handle = getHandle();
      if (!handle || handle.taskRef || handle.taskIds?.length || handle.appPluginId || handle.goalView?.()?.mode === 'goal')
        return { guide: '', servers: [] };
    }
    return resolve(turn);
  };
}

// Resolve the actual host after queue edits and plugin inheritance. A fixed
// binding only checks for conflicts and cannot become an interactive grant.
function request(options, turn, text, plugins = [], excludeServers = []) {
  if (!options) return;
  const original = turn.inputPreparation?.userText;
  const fallback = turn.taskId || turn.internal ? '' : text;
  const userText = typeof original === 'string' ? original : fallback;
  if (plugins.length) {
    const excludePlatforms = plugins.flatMap(item => require('../../core/plugin-platforms').forItem(item));
    const target = { text: userText, excludePlatforms, excludeServers };
    if (intent.hasBinding(target) && (typeof options.resolveConnectors === 'function' || intent.requiresBindingCheck(target)))
      return target;
    return;
  }
  if (typeof options.resolveConnectors !== 'function' || turn.interactiveConnectors !== true ||
      turn.internal || turn.taskId || turn.controlled || turn.goalMode || options.taskRef ||
      options.intent === 'goal' || options.appContext || turn.source === 'automation') return;
  // A selected skill is a dependency, never proof of a trusted desktop.
  if (turn.skills?.length) {
    if (!Array.isArray(turn.skills) || !turn.skills.includes('mcp-tools')) return;
  } else if (!intent.requested(userText)) return;
  const target = { text: userText, excludePlatforms: [], excludeServers };
  return turn.submissionId ? { ...target, submissionId: turn.submissionId } : { ...target, protectConnectors: true };
}

function ordinaryText(options, turn, text, plugins) {
  if (turn.interactiveConnectors !== true || plugins.length || turn.skills?.length ||
      turn.plugins?.length || turn.pluginIds?.length) return '';
  return userText(options, turn, text);
}

function userText(options, turn, text) {
  if (!options || options.readOnly || options.accessPolicy?.mode === 'readonly' || options.taskRef ||
      options.intent === 'goal' || options.appContext || turn.internal || turn.controlled || turn.taskId ||
      turn.goalMode || turn.source === 'automation') return '';
  const original = turn.inputPreparation?.userText;
  return typeof original === 'string' ? original : text;
}

function matchesReader(options, turn, text) {
  if (typeof options?.matchConnectorReader !== 'function') return false;
  const query = ordinaryText(options, turn, text, []);
  if (!query) return false;
  try {
    // A worker can receive an RPC proxy for discovery. Only an explicit
    // miss may continue to another resolver, even for an async callback.
    const match = options.matchConnectorReader(query);
    if (typeof match?.then === 'function') return match.then(value => value !== false, () => true);
    return match !== false;
  } catch { return true; }
}

function rejected(code, reason) {
  return { cleanup() {}, blocked: require('./connector-recipient.cjs').failure(code, reason) };
}

function recipientText(options, turn, text, plugins, recipient) {
  if (!require('./connector-recipient.cjs').explicit(turn, recipient)) return '';
  if (recipient.kind === 'plugin' ? plugins.length !== 1 || plugins[0].pluginId !== recipient.id : plugins.length) return '';
  const query = userText(options, turn, text);
  return query.trim() ? query : '';
}

async function prepare(options, cancelled = () => false, excludeServers = [],
    { text = '', turn = {}, plugins = [], recipient } = {}) {
  // A matched new binding never falls back to the legacy CLI, even if it
  // vanished while the runtime was preparing the same submission.
  if (options?.connectorTransport === 'runner' || typeof options?.matchConnectorReader === 'function') {
    if (recipient || options.connectorReaderMatched || await matchesReader(options, turn, text)) return rejected('UNSUPPORTED');
  } else if (typeof options?.resolveAgentReader === 'function') {
    const query = recipient ? recipientText(options, turn, text, plugins, recipient) : ordinaryText(options, turn, text, plugins);
    if (query && !cancelled() && (!recipient || !excludeServers.length)) {
      let lease;
      try { lease = await options.resolveAgentReader({ text: query, submissionId: turn.submissionId || '',
        ...(recipient ? { recipient } : {}) }); }
      catch { return rejected('SCOPE_DENIED'); }
      if (lease !== null) {
        if (!lease?.reader || typeof lease.cleanup !== 'function') {
          if (typeof lease?.cleanup === 'function') lease.cleanup();
          if (lease?.cancelled) return { cleanup() {}, blocked: {
            ok: true, cancelled: true, manualStop: true, notSent: true, reason: '已取消选择连接，原消息尚未发出。',
          } };
          return rejected(lease?.code, lease?.reason);
        }
        let released = false;
        const cleanup = () => { if (!released) { released = true; lease.cleanup(); } };
        if (cancelled()) cleanup();
        return { reader: lease.reader, cleanup, redact: value => String(value || ''), augment: context.augment };
      }
    }
  }
  // An installed declaration requires its own lease, even on a host with
  // the feature disabled. Never retry it with chat, MCP or the legacy CLI.
  if (recipient) return rejected();
  const target = request(options, turn, text, plugins, excludeServers);
  if (!target) return { cleanup() {}, redact: value => String(value || ''), augment: context.augment };
  let grant = null, cleaned = false;
  const cleanup = () => { if (!cleaned) { cleaned = true; try { grant?.cleanup?.(); } catch (_) {} } };
  const redact = value => grant?.redact ? grant.redact(String(value || '')) : String(value || '');
  try {
    grant = await options.resolveConnectors?.({
      readOnly: Boolean(options.readOnly || options.accessPolicy?.mode === 'readonly'),
      cancelled, ...target,
    });
  } catch (_) {
    // Optional lookup failures must never leak diagnostics or authorize a
    // conflicting target when a plugin owns a fixed binding.
    grant = null;
  }
  if (cancelled()) { cleanup(); return { cleanup, redact, augment: value => value }; }
  if (grant?.cancelled) return { cleanup, redact, blocked: {
    ok: true, cancelled: true, manualStop: true, notSent: true, reason: '连接已暂停，原消息尚未发出。',
  } };
  if (grant?.conflict === true || (intent.requiresBindingCheck(target) && grant?.conflict !== false)) return { cleanup, redact, blocked: {
    ok: false, failureKind: 'plugin-grant', retrySafe: true,
    reason: '无法确认所选连接与插件的固定绑定一致。请确认连接名称和标签，或取消选择该插件后重试。',
  } };
  return { cleanup, redact, hasSecrets: Boolean((grant?.servers?.length || grant?.platformLease) && grant?.redact),
    augment: (value, extraGuide) => context.augment(value, [grant?.guide ?? unavailable, extraGuide].filter(Boolean).join('\n\n')) };
}
module.exports = { resolver, prepare, request, matchesReader };
