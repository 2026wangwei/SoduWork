'use strict';
const credentials = require('../../core/creation-credentials');
const secretFile = require('../../core/connector-secret-file');

// Only host-owned catalog IDs confer a creation context. A name, key, prompt,
// renderer flag or reference to a creator in an attachment cannot activate it.
const { plugin: BUILDER_ID, skill: SKILL_STUDIO_ID, connector: MCP_STUDIO_ID } = require('../../core/creator-registry');
// App Developer shares the package gate, not the exclusive-selection rules
// of the plugin, skill and connector creators.
const APP_DEVELOPER_ID = 'local:app-developer';
function packageAuthor(ids) {
  if (ids.includes(BUILDER_ID)) return 'plugin';
  if (ids.includes(APP_DEVELOPER_ID)) return 'app';
}
const creators = new Set([BUILDER_ID, SKILL_STUDIO_ID, MCP_STUDIO_ID]);
const secretWarning = '创建材料中可能含有凭据。请移除密码、密钥或令牌，改用占位符，授权时再安全填写。';

function selected(ids) {
  return Array.isArray(ids) && ids.some(id => creators.has(id));
}

function failure(reason) {
  return { ok: false, failureKind: 'plugin-grant', retrySafe: true, reason };
}

function containsTemplate(text, turn, open) {
  return [text, turn?.inputPreparation?.userText, open?.sessionTitle].some(secretFile.marked) ||
    (Array.isArray(open?.contextPrompts) && open.contextPrompts.some(secretFile.marked)) ||
    (Array.isArray(turn?.plugins) && turn.plugins.some(row => Object.values(row?.inputValues || {}).some(secretFile.marked)));
}

// Validate the original fields first. Redacting ahead of this check could
// transform a rejected automation or package submission into a valid one.
function rejectPrivateInput(text, turn, open, { effectiveIds, restricted } = {}) {
  const plugins = Array.isArray(turn?.plugins) ? turn.plugins : [];
  const ids = effectiveIds || plugins.map(row => String(row?.pluginId || row).trim());
  const values = new Set([open?.sessionTitle]);
  const userText = turn?.inputPreparation?.userText;
  // Only unmodified composer text qualifies. Annotations, task payloads and
  // other generated material still use the full credential checks.
  const mismatched = typeof userText === 'string' && userText !== text;
  const protectedTurn = restricted || mismatched || turn?.source === 'automation' || turn?.taskId || turn?.taskExecution ||
    turn?.controlled || turn?.nativeRelayGuard || selected(ids) || ids.includes(APP_DEVELOPER_ID);
  if (protectedTurn) {
    values.add(text);
    values.add(userText);
  }
  const privateInput = value => credentials.sensitiveSubmission(value) || credentials.configuration(value);
  // Public plugin inputs can contain either a pasted connection string or
  // a secret split across the field name and value.
  for (const plugin of plugins) {
    if (!plugin?.inputValues || typeof plugin.inputValues !== 'object') continue;
    for (const [key, value] of Object.entries(plugin.inputValues)) {
      if (typeof value !== 'string' && typeof value !== 'number' || value === '') continue;
      values.add(value);
      values.add(key + '=' + value);
    }
  }
  const id = plugins.length === 1 && (plugins[0]?.pluginId || plugins[0]);
  const privateContext = id === BUILDER_ID || id === SKILL_STUDIO_ID ? credentials.sensitiveReference : privateInput;
  if ((!protectedTurn && (credentials.configuration(text) || credentials.connectionCredential(text))) ||
      [...values].some(privateInput) ||
      (Array.isArray(open?.contextPrompts) && open.contextPrompts.some(privateContext)))
    return { ok: false, accepted: false, notSent: true, reason: '请先移除凭据或连接配置，授权时再安全填写。' };
}

// The first-send journal and the live session must use the same public copy.
// A renderer projection alone cannot protect older or direct IPC callers.
function messageForDelivery(text, turn, open, context) {
  const refusal = rejectPrivateInput(text, turn, open, context);
  if (refusal) return { refusal };
  const visible = credentials.publicText(text);
  if (visible === text) return { text, turn };
  // Only matching, unannotated user text can be redacted here. Do not carry
  // a second copy in preparation metadata or rehydrate it on retry.
  const prepared = turn?.inputPreparation;
  if (!prepared) return { text: visible, turn };
  const inputPreparation = { userText: visible };
  if (prepared.fallback === true) inputPreparation.fallback = true;
  return { text: visible, turn: { ...turn, inputPreparation } };
}

function check(ids, turn, text, open) {
  if (!selected(ids)) return;
  if (ids.length !== 1 || turn.skills?.length)
    return failure('创建时一次只能使用一个创建助手，请取消其他插件和技能后重试。');
  if (turn.source === 'automation' || turn.controlled || turn.taskExecution?.acceptanceOnly)
    return failure('请另开普通对话进行创建。');
  if (ids[0] === MCP_STUDIO_ID && [text, turn.inputPreparation?.userText, turn.promptText, open?.sessionTitle,
    ...(Array.isArray(open?.contextPrompts) ? open.contextPrompts : []),
    ...(turn.pluginInputs || []).flatMap(row => Object.values(row.inputValues || {}))].some(value => credentials.configuration(value, true)))
    return failure('请只发送连接名称和标签，在卡片中填写连接配置。');
  if ([text, turn.inputPreparation?.userText, turn.promptText, open?.sessionTitle].some(credentials.contains) ||
      (Array.isArray(open?.contextPrompts) && open.contextPrompts.some(credentials.contains)) ||
      turn.pluginInputs?.some(row => Object.entries(row.inputValues || {}).some(([key, value]) =>
        credentials.contains(value) || credentials.contains(key + '=' + value))))
    return failure(secretWarning);
}

function checkResolution(ids, plugins, servers) {
  if (!selected(ids) && !selected(plugins.map(item => item.pluginId))) return;
  if (ids.length !== 1 || plugins.length !== 1 || plugins[0].pluginId !== ids[0] ||
      plugins[0].capabilities?.mcpServers?.length || servers?.length)
    return failure('创建助手或连接器授权与本轮选择不符，请重新选择。');
}

module.exports = { BUILDER_ID, APP_DEVELOPER_ID, packageAuthor, SKILL_STUDIO_ID, MCP_STUDIO_ID, selected, check, checkResolution, secretWarning,
  containsTemplate, rejectPrivateInput, messageForDelivery, templateWarning: secretFile.warning };
