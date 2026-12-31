/* One local review flow for Studio, Hub, built-in and file declarations. */
(function (global) {
  'use strict';

  const t = text => global.SoduWorkI18n?.translateText?.(text) || text;
  const enabled = () => global.soduWorkAPI?.connectorImportEnabled === true;
  const bindingsEnabled = () => global.soduWorkAPI?.connectorBindingsEnabled === true;
  const labels = {
    target: '服务地址', personalKey: '个人密钥', managedPolicy: '管理员发布的策略',
    userOAuth: '个人登录授权', localAccount: '已有本机只读连接', organizationHeader: '组织凭据（由管理员维护）',
  };
  const changeLabels = {
    VERSION_CHANGED: '版本号',
    CAPABILITIES_CHANGED: '能力清单变更',
    TOOL_ORDER_CHANGED: '工具顺序变更',
    CAPABILITY_REMAPPED: '工具所属能力变更',
    TOOL_ADDED: '新增工具',
    TOOL_REMOVED: '移除工具',
    INPUTS_CHANGED: '输入参数变更',
    HTTP_CHANGED: '请求路径或参数映射变更',
    OUTPUT_CHANGED: '结果结构变更',
    EXPOSURE_ADDED: '新增可见字段',
    EXPOSURE_REMOVED: '移除可见字段',
    EXPOSURE_REORDERED: '可见字段顺序变更',
    CONSTRAINTS_CHANGED: '结果校验规则变更',
    LINKS_CHANGED: '工具关联变更',
    DESCRIPTION_CHANGED: '用途或检索词变更',
  };
  const failures = {
    VERSION_NOT_INCREASED: '请使用更高版本号的声明。恢复旧版能力也需要发布新版本。',
    UPGRADE_INCOMPATIBLE: '新声明与当前版本不兼容，请核对驱动和认证要求。',
    UPGRADE_DISABLED: '当前未开放连接器声明升级。',
    IMPORT_DISABLED: '当前未开放声明导入。',
    DUPLICATE_ID: '本机已有相同标识的声明，原有声明保持不变。',
    DRIVER_MISSING: '本机尚不支持此声明所需的驱动。',
    LIMIT_EXCEEDED: '声明内容或安装数量超出本机限制。',
    INVALID_JSON: '无法读取 JSON，请检查声明格式。',
    UNSAFE_CONTENT: '声明包含不安全内容，已拒绝导入。',
    PRIVATE_DATA: '声明包含私密配置，请移除后再检查。',
    SCHEMA_UNSUPPORTED: '声明格式或工具关系不受支持，请核对后重试。',
    STORAGE_UNAVAILABLE: '本机安全存储不可用，请检查系统密钥库和存储空间。',
    STALE_REVIEW: '声明或账号已变化，请重新检查。',
    AUTH_POLICY_REQUIRED: '此声明缺少授权策略。请联系管理员发布只读权限。',
    AUTH_REQUIRED: '请先在「连接器目录」中登录由企业提供的个人账号，再返回此处授权。',
    LOCAL_AUTH_REQUIRED: '请先在「连接器目录」中通过浏览器登录并启用本机连接，再返回此处授权。',
    LOCAL_READ_REQUIRED: '请先启用对应的本机只读连接并允许所列工具。数据库须明确选择列表工具。',
    UNSUPPORTED: '当前版本暂不支持此声明的读取要求。',
    INVALID_ARGUMENT: '请检查所选连接和个人凭据。',
    DISABLED: '当前未开放连接器读取授权。',
    SCOPE_DENIED: '账号或权限已变化，请刷新后重新授权。',
    UNAVAILABLE: '暂时无法核对授权，请稍后重试。',
  };
  const failure = code => t(Object.hasOwn(failures, code) ? failures[code] : '操作未完成，请重新检查声明。');
  function upgradeFailure(code) {
    let reason = failure(code);
    if (code === 'AUTH_REQUIRED') reason = t('请先在「连接器目录」中登录企业服务。');
    if (code === 'LOCAL_AUTH_REQUIRED') reason = t('请先在「连接器目录」中登录并启用本机连接。');
    return [reason, t('请核对当前版本后重新导入声明。')].join(' ');
  }
  const upgradeSuccess = requiresBinding => t(requiresBinding ?
    '已切换并重新授权普通对话。插件、技能和即用需分别授权。' : '已切换，保持停用。可在我的连接器中查看配置要求。');
  const requirements = keys => keys.map(key => t(Object.hasOwn(labels, key) ? labels[key] : '其他配置')).join('、');
  function node(tag, value, cls) {
    const el = document.createElement(tag);
    if (value) el.textContent = value;
    if (cls) el.className = cls;
    return el;
  }
  const token = value => typeof value === 'string' && value.length > 0;
  const tokens = values => Array.isArray(values) && [...values].every(token);
  const valid = row => row?.enabled === false && [row.id, row.version, row.driver].every(token) &&
    tokens(row.authNeeds) && tokens(row.configuration) && tokens(row.tools) && row.tools.length > 0 &&
    token(row.definition) && /^[a-f0-9]{64}$/.test(row.definition);

  const unique = items => tokens(items) && items.length <= 64 && new Set(items).size === items.length;
  const names = items => unique(items) && items.every(name => /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name));
  // A malformed upgrade must not fall back to a normal installation.
  function validUpgrade(summary, upgrade) {
    const keys = ['previousVersion', 'previousDefinition', 'requiresBinding', 'rollback', 'addedTools', 'removedTools', 'changes'];
    if (!upgrade || typeof upgrade !== 'object' || Array.isArray(upgrade) ||
        Object.keys(upgrade).length !== keys.length || !keys.every(key => Object.hasOwn(upgrade, key)) ||
        summary.binding !== undefined || summary.installationId !== undefined ||
        ['builtin.oauth/1', 'builtin.local/1'].includes(summary.driver)) return false;
    const { previousVersion, previousDefinition, requiresBinding, rollback, addedTools, removedTools, changes } = upgrade;
    const version = value => token(value) && value.length <= 48 && /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(value);
    if (!version(previousVersion) || !version(summary.version) || !token(previousDefinition) ||
        !/^[a-f0-9]{64}$/.test(previousDefinition) || previousDefinition === summary.definition ||
        typeof rollback !== 'boolean' || typeof requiresBinding !== 'boolean' ||
        (requiresBinding && !bindingMode(summary))) return false;
    const before = previousVersion.split('.'), after = summary.version.split('.');
    const part = before.findIndex((v, i) => v !== after[i]);
    if (part < 0 || BigInt(before[part]) >= BigInt(after[part])) return false;
    if (!names(summary.tools) || !names(addedTools) || !names(removedTools)) return false;
    const priorCount = summary.tools.length + removedTools.length - addedTools.length;
    return priorCount > 0 && priorCount <= 64 && addedTools.every(name => summary.tools.includes(name)) &&
      removedTools.every(name => !summary.tools.includes(name)) &&
      unique(changes) && changes.includes('VERSION_CHANGED') && changes.every(code => Object.hasOwn(changeLabels, code)) &&
      changes.includes('TOOL_ADDED') === !!addedTools.length && changes.includes('TOOL_REMOVED') === !!removedTools.length;
  }

  function note(button, message) {
    const status = button.closest('[data-connector-draft-card]')?.querySelector('[role="status"]');
    if (status) status.textContent = message;
  }

  let intent = 0, refreshDirectory;
  async function request(ctx, action, input) {
    try { return await ctx.api.connectorDefinitions(action, input); }
    catch { return { ok: false }; }
  }

  function releaseTicket(ctx, action, ticket) {
    return () => { if (token(ticket)) void request(ctx, action, { ticket }); };
  }

  function fact(facts, label, value) {
    const field = node('div'), data = node('dd', value);
    data.dataset.userContent = '';
    field.append(node('dt', t(label)), data);
    facts.append(field);
  }
  function updateStatus(summary) {
    // A version number or a working grant alone says nothing about currency.
    return t(bindingMode(summary) === 'account' && summary.bundledDefinition === summary.definition ?
      '已是最新（当前客户端内置版本）' : '暂时无法检查（无可用更新源）');
  }
  function scopeChange(facts, upgrade) {
    if (upgrade.changes.includes('TOOL_ADDED') || upgrade.changes.includes('EXPOSURE_ADDED'))
      fact(facts, '授权范围', t('新增工具或可见字段，请核对读取范围后再授权。'));
  }
  function bindingMode(summary) {
    if (summary.driver === 'builtin.local/1')
      return summary.authNeeds.length === 1 && summary.authNeeds[0] === 'localAccount' ? 'account' : undefined;
    if (summary.driver === 'builtin.oauth/1')
      return summary.authNeeds.length === 1 && summary.authNeeds[0] === 'userOAuth' ? 'account' : undefined;
    if (summary.authNeeds.includes('organizationHeader')) return 'managed';
    if (summary.authNeeds.length === 1 && summary.authNeeds[0] === 'personalKey' &&
        ['rest.http/1', 'mcp.http/1'].includes(summary.driver)) return 'local';
  }
  const managed = summary => bindingMode(summary) === 'managed';
  const validFields = fields => names(fields) && fields.length > 0 && fields.length <= 32;
  // Display only the disclosure issued by the host. A missing mirror list
  // cannot be interpreted as a promise that no parameters enter headers.
  function validMcpDisclosure({ target, mcp }) {
    if (!mcp || Array.isArray(mcp) || Object.keys(mcp).length !== 2 || !Object.hasOwn(mcp, 'protocolVersion') ||
        !Object.hasOwn(mcp, 'mirrors') || mcp.protocolVersion !== '2026-07-28' ||
        !Array.isArray(mcp.mirrors) || mcp.mirrors.length > 16) return false;
    try {
      const url = new URL(target);
      if (url.protocol !== 'https:' || url.port || url.origin + url.pathname !== target) return false;
    } catch { return false; }
    const fields = new Set(), headers = new Set();
    for (const row of mcp.mirrors) {
      if (!row || Array.isArray(row) || Object.keys(row).length !== 3 || !['path', 'type', 'suffix'].every(key => Object.hasOwn(row, key)) ||
          !validFields(row.path) || row.path.length !== 1 || fields.has(row.path[0]) ||
          !['integer', 'boolean', 'string'].includes(row.type) || !token(row.suffix) || row.suffix.length > 128 ||
          /[^!#$%&'*+.^_`|~0-9A-Za-z-]/.test(row.suffix) || headers.has(row.suffix.toLowerCase())) return false;
      fields.add(row.path[0]);
      headers.add(row.suffix.toLowerCase());
    }
    return true;
  }
  function validScope(summary, choice) {
    if (!token(choice?.slot) || !token(choice.target) || !summary.tools.includes(choice.tool) ||
        !validFields(choice.fields)) return false;
    const mode = bindingMode(summary);
    if (!mode || (choice.mode !== undefined && choice.mode !== mode) ||
        (mode === 'account' && (!token(choice.label) || !choice.label.trim()))) return false;
    if (mode === 'local' && summary.driver === 'mcp.http/1') {
      if (!validMcpDisclosure(choice)) return false;
    } else if (choice.mcp !== undefined) return false;
    const { related } = choice;
    // Only a local key policy can select a subset of the declared tools.
    if (mode === 'local' || summary.tools.length === 1) return related === undefined;
    return related && typeof related === 'object' && !Array.isArray(related) &&
      Object.keys(related).length === summary.tools.length - 1 &&
      new Set(summary.tools).size === summary.tools.length && summary.tools.every(name =>
        name === choice.tool || Object.hasOwn(related, name) && validFields(related[name]));
  }
  const titleFor = choice => [choice.label, choice.target, '#' + choice.slot].filter(Boolean).join(' · ');
  function status(summary) {
    const binding = summary.binding;
    if (!binding) return t('已停用');
    if (!validScope(summary, binding)) return t('授权范围待核对');
    if (binding.expiresAt <= Date.now()) return t('授权已过期');
    if (!bindingsEnabled() || binding.active !== true) return t('授权已暂停');
    return t(Array.isArray(binding.recipients) && binding.recipients.some(item => item?.approved && item.available) ?
      '已授权 · 多入口只读' : '已授权 · 普通对话只读');
  }
  function scopeFacts(facts, summary, choice) {
    if (token(choice.label)) fact(facts, '连接名称', choice.label);
    fact(facts, '服务目标', choice.target);
    if (choice.mcp) {
      fact(facts, 'MCP 协议版本', choice.mcp.protocolVersion);
      const mirrors = choice.mcp.mirrors.map(row => row.path[0] + ' → Mcp-Param-' + row.suffix);
      fact(facts, '写入请求头的参数', mirrors.join('、') || t('无参数写入请求头'));
    }
    fact(facts, '对话标识', '#' + choice.slot);
    fact(facts, choice.related ? '首个只读工具' : '只读工具', choice.tool);
    fact(facts, '允许返回的字段', choice.fields.join('、'));
    if (!choice.related) return;
    for (const name of summary.tools) {
      if (name === choice.tool) continue;
      fact(facts, '关联只读工具', name);
      fact(facts, '允许返回的字段', choice.related[name].join('、'));
    }
  }

  const subtitles = {
    local: '在本机执行。个人密钥仅加密保存在此设备上。',
    account: '使用本机已登录的连接。请在普通对话中明确指定下方的对话标识。',
    managed: '由 Hub 处理授权和业务响应。组织凭据由管理员维护。',
  };
  // The host pins every reviewed target, field and credential requirement to
  // the ticket. The renderer returns a choice ID, never a target or policy.
  function grant(ctx, summary, review, current, release, transition) {
    const { choices, ticket } = review;
    const local = review.mode === 'local', multiple = choices.length > 1;
    const layer = ctx.openModal('核对只读授权', summary.driver === 'builtin.local/1' ?
      '复用已有本机连接。仅限普通对话，请核对连接名称和允许读取的字段。' : subtitles[review.mode],
      '<div class="cap-mcp-flow">' +
      (multiple ? '<label class="cap-field"><span>选择连接</span><select class="cap-input" data-definition-choice></select></label>' : '') +
      '<dl class="cap-mcp-facts" data-definition-facts></dl>' +
      (local ? '<label class="cap-field"><span>个人密钥</span><input class="cap-input" type="password" autocomplete="new-password" spellcheck="false" data-definition-key></label>' : '') +
      '<p>仅允许 Agent 在普通对话中读取所列字段。授权最长 30 天，受策略期限限制，可随时撤销。</p>' +
      '<p class="cap-mcp-feedback bad" role="alert" data-definition-error hidden></p></div>',
      '<button type="button" class="sw-btn" data-definition-cancel>取消</button>' +
      '<button type="button" class="sw-btn sw-btn-primary" data-definition-grant>继续授权</button>');
    const revision = ctx.viewRevision();
    const facts = layer.querySelector('[data-definition-facts]');
    const key = local && layer.querySelector('[data-definition-key]');
    const picker = multiple && layer.querySelector('[data-definition-choice]');
    const cancel = layer.querySelector('[data-definition-cancel]');
    const submit = layer.querySelector('[data-definition-grant]');
    const active = () => !layer.hidden && layer.isConnected && layer.querySelector('[data-definition-facts]') === facts;
    let consumed = false, selected;
    function ready() {
      submit.disabled = consumed || !selected || (local && !key.value.trim());
    }
    function choose(choice) {
      selected = choice;
      facts.replaceChildren();
      fact(facts, '声明标识', summary.id);
      if (transition) {
        fact(facts, '新版本', summary.version);
        fact(facts, '切换说明', t('切换后原授权失效，其他入口需分别重新授权。'));
        scopeChange(facts, transition.upgrade);
      }
      if (choice) scopeFacts(facts, summary, choice);
      if (local) {
        key.value = '';
        key.disabled = !choice;
      }
      ready();
    }
    if (multiple) {
      const placeholder = node('option', t('请选择连接'));
      placeholder.value = '';
      picker.append(placeholder);
      choices.forEach((choice, index) => {
        const option = node('option', titleFor(choice));
        option.value = String(index);
        option.dataset.userContent = '';
        picker.append(option);
      });
      picker.onchange = () => choose(choices.find((_, i) => String(i) === picker.value));
    }
    if (local) key.oninput = ready;
    choose(multiple ? null : choices[0]);
    layer.connectorDirectoryCleanup = () => {
      if (local) key.value = '';
      if (!consumed) release();
    };
    cancel.onclick = () => { if (active()) ctx.closeModal(); };
    submit.onclick = async () => {
      if (!active() || consumed || submit.disabled) return;
      if (!current() || !bindingsEnabled() || (transition && !enabled()) || !selected || revision !== ctx.viewRevision() ||
          (multiple && String(choices.indexOf(selected)) !== picker.value)) return ctx.closeModal();
      consumed = true;
      submit.disabled = cancel.disabled = true;
      submit.textContent = t('正在确认…');
      if (multiple) picker.disabled = true;
      const input = { ticket, id: selected.id };
      if (local) {
        input.personalKey = key.value;
        key.value = '';
        key.disabled = true;
      }
      let result = await request(ctx, 'bindingConfirm', input);
      if (transition) result = transition.finish(result, active() && revision === ctx.viewRevision());
      if (!current()) return;
      if (result?.ok) refreshDirectory?.();
      if (!active() || revision !== ctx.viewRevision()) return;
      if (result?.ok || result?.code === 'CANCELLED') {
        ctx.closeModal();
        if (result.ok) ctx.say(transition ? upgradeSuccess(true) : t('已授权 Agent 在普通对话中只读访问。'));
        return;
      }
      const error = layer.querySelector('[data-definition-error]');
      error.textContent = transition ? upgradeFailure(result?.code) : failure(result?.code);
      error.hidden = false;
      submit.textContent = t('继续授权');
      cancel.disabled = false;
    };
  }

  function validReview(summary, review) {
    if (review?.ok !== true || !token(review.ticket) || !Array.isArray(review.choices) || !review.choices.length ||
        !token(review.mode) || review.mode !== bindingMode(summary)) return false;
    const { choices } = review;
    return [...choices].every(choice => validScope(summary, choice) && token(choice.id) &&
        (choice.label === undefined || token(choice.label))) &&
      new Set(choices.map(item => item.id)).size === choices.length &&
      new Set(choices.map(titleFor)).size === choices.length;
  }
  // Receipt labels and purpose are plain text. Only an opaque pin and
  // the requested decision may cross the IPC boundary for a recipient.
  function recipientRows(facts, binding, change) {
    if (binding.mode !== 'local' || !Array.isArray(binding.recipients)) return;
    const labels = { plugin: '插件', skill: '技能', page: '即用页面' };
    for (const item of binding.recipients) {
      if (!Object.hasOwn(labels, item?.kind) || !token(item.label) || !token(item.purpose) || !validFields(item.fields) ||
          !item.fields.every(field => binding.fields.includes(field)) || !token(item.pin) ||
          !/^[a-f0-9]{64}$/.test(item.pin) || (item.kind === 'page' && !token(item.origin))) continue;
      const group = node('div');
      const name = node('dt', t(labels[item.kind]));
      const data = node('dd', [item.label, item.origin, item.purpose, item.fields.join('、')].filter(Boolean).join(' · '));
      data.dataset.userContent = '';
      const action = item.available ? '允许此接收方读取' : '接收方已暂停';
      const button = node('button', t(item.approved ? '撤销此接收方授权' : action), 'sw-btn');
      button.type = 'button';
      button.dataset.definitionRecipient = item.kind;
      button.disabled = !item.approved && !item.available;
      button.onclick = () => { if (!button.disabled) change(item, button); };
      data.append(node('br'), button);
      group.append(name, data);
      facts.append(group);
    }
  }

  const dialogs = {
    upgrade: ['升级连接器声明', '<button type="button" class="sw-btn sw-btn-primary" data-definition-confirm>继续切换</button>'],
    install: ['安装连接器声明', '<button type="button" class="sw-btn sw-btn-primary" data-definition-confirm>确认安装</button>'],
    remove: ['卸载连接器声明', '<button type="button" class="sw-btn" data-definition-confirm>确认卸载</button>'],
    revoke: ['撤销只读授权', '<button type="button" class="sw-btn" data-definition-confirm>确认撤销</button>'],
    details: ['已安装的连接器声明', '<button type="button" class="sw-btn" data-definition-remove>卸载声明</button>'],
  };
  function dialogSubtitle(mode, binding, upgrade) {
    if (upgrade) return '完成切换前保留当前版本。切换后原授权失效，插件、技能和即用须分别重新授权。';
    if (mode === 'revoke') return '此声明将停止读取。其他连接和已有聊天记录保留。';
    if (mode === 'remove') return binding ? '卸载将同时撤销此声明的只读授权。' : '仅移除此声明，已有连接保持不变。';
    if (binding?.recipients?.length) return '其他入口须单独授权。撤销整个连接授权会同时停止这些入口。';
    return binding ? '只读授权仅适用于普通对话，随时可以撤销。' : '仅保存到本机。审核、配置和授权完成前，Agent 无法调用。';
  }
  function show(ctx, summary, current, mode, apply, dismiss, transition) {
    const upgrade = transition?.upgrade;
    const installing = mode === 'install', removing = mode === 'remove', details = mode === 'details';
    const { binding, installationId } = summary;
    const canGrant = details && bindingsEnabled() && (!binding || !binding.active || binding.expiresAt <= Date.now());
    const canRevoke = details && binding;
    const [title, submit] = dialogs[upgrade ? 'upgrade' : mode];
    const subtitle = dialogSubtitle(mode, binding, upgrade);
    const layer = ctx.openModal(upgrade?.rollback ? '恢复上一版能力' : title, subtitle,
      '<div class="cap-mcp-flow"><dl class="cap-mcp-facts" data-definition-facts></dl>' +
      '<p class="cap-mcp-feedback bad" role="alert" data-definition-error hidden></p>' +
      (canGrant && managed(summary) ? '<button type="button" class="sw-btn" data-definition-login hidden>登录企业服务</button>' : '') + '</div>',
      '<button type="button" class="sw-btn" data-definition-cancel>取消</button>' + submit +
      (canRevoke ? '<button type="button" class="sw-btn" data-definition-revoke>撤销授权</button>' : '') +
      (canGrant ? '<button type="button" class="sw-btn sw-btn-primary" data-definition-bind>核对授权</button>' : ''));
    const facts = layer.querySelector('[data-definition-facts]');
    const revision = ctx.viewRevision();
    const active = () => layer.isConnected && !layer.hidden && layer.querySelector('[data-definition-facts]') === facts;
    const live = () => active() && current() && revision === ctx.viewRevision();
    const row = (label, value) => fact(facts, label, value);
    row('声明标识', summary.id);
    if (upgrade) {
      row('当前版本', upgrade.previousVersion);
      row('当前定义摘要', upgrade.previousDefinition);
      row('新版本', summary.version);
      row('更新状态', t('有更新（本次导入）'));
      row('变更内容', upgrade.changes.map(code => t(changeLabels[code])).join('、'));
      if (upgrade.addedTools.length) row('新增工具', upgrade.addedTools.join('、'));
      if (upgrade.removedTools.length) row('移除工具', upgrade.removedTools.join('、'));
      scopeChange(facts, upgrade);
      row('状态', t(upgrade.requiresBinding ? '切换前需重新授权' : '切换后保持停用'));
    } else {
      row(details ? '当前版本' : '版本', summary.version);
      if (details) row('更新状态', updateStatus(summary));
      row('状态', installing ? t('安装后保持停用') : status(summary));
    }
    row('驱动', summary.driver);
    if (validScope(summary, binding)) {
      row('执行位置', t(managed(summary) ? '企业 Hub' : '本机'));
      scopeFacts(facts, summary, binding);
      if (Number.isSafeInteger(binding.expiresAt)) row('授权截止时间', new Date(binding.expiresAt).toLocaleString());
    } else {
      row('申请的只读工具', summary.tools.join('、'));
      row('授权要求', requirements(summary.authNeeds));
      row('后续配置', requirements(summary.configuration));
    }
    row(upgrade ? '新定义摘要' : '定义摘要', summary.definition);
    const cancel = layer.querySelector('[data-definition-cancel]');
    const action = layer.querySelector(details ? '[data-definition-remove]' : '[data-definition-confirm]');
    if (upgrade?.requiresBinding) {
      action.textContent = t('核对新授权');
      if (!bindingsEnabled()) {
        action.disabled = true;
        const error = layer.querySelector('[data-definition-error]');
        error.textContent = upgradeFailure('DISABLED');
        error.hidden = false;
      }
    }
    layer.connectorDirectoryCleanup = dismiss;
    cancel.onclick = () => { if (active()) ctx.closeModal(); };
    const revoke = canRevoke && layer.querySelector('[data-definition-revoke]');
    if (details && validScope(summary, binding)) {
      let deciding = false;
      recipientRows(facts, binding, async (recipient, button) => {
        if (!live() || deciding) return;
        deciding = button.disabled = true;
        const allow = !recipient.approved;
        const result = await request(ctx, 'bindingRecipient', { installationId, pin: recipient.pin, allow });
        if (!current()) return;
        if (result?.ok) refreshDirectory?.();
        if (!live()) return;
        if (result?.ok) {
          ctx.closeModal();
          ctx.say(t(allow ? '已授权此接收方只读访问。' : '已撤销此接收方授权。'));
          return;
        }
        deciding = button.disabled = false;
        if (result?.code === 'CANCELLED') return;
        const error = layer.querySelector('[data-definition-error]');
        error.textContent = failure(result?.code);
        error.hidden = false;
      });
    }
    if (revoke) revoke.onclick = () => {
      if (live() && !revoke.disabled)
        show(ctx, summary, current, 'revoke', () => request(ctx, 'bindingRevoke', { installationId }));
    };
    if (canGrant) {
      const bind = layer.querySelector('[data-definition-bind]');
      const login = managed(summary) && layer.querySelector('[data-definition-login]');
      const error = layer.querySelector('[data-definition-error]');
      bind.onclick = async () => {
        if (!live() || bind.disabled || !bindingsEnabled()) return;
        bind.disabled = action.disabled = true;
        bind.textContent = t('正在核对授权…');
        if (revoke) revoke.disabled = true;
        if (login) login.hidden = true;
        error.hidden = true;
        const result = await request(ctx, 'bindingReview', { installationId });
        const release = releaseTicket(ctx, 'bindingCancel', result?.ticket);
        if (!live() || !bindingsEnabled()) return release();
        if (validReview(summary, result)) return grant(ctx, summary, result, current, release);
        release();
        bind.disabled = action.disabled = false;
        bind.textContent = t('核对授权');
        if (revoke) revoke.disabled = false;
        error.hidden = false;
        error.textContent = failure(result?.ok ? 'STALE_REVIEW' : result?.code);
        // Use only the exact managed provider published for this account.
        // Never infer a sign-in endpoint from the installed declaration.
        if (login && result?.code === 'AUTH_REQUIRED' && global.SoduWorkConnectorTags?.isManaged?.(result.provider)) {
          const providers = ctx.mcp?.managedBindings?.filter(item => item.id === result.provider && item.actor === 'user');
          if (providers?.length !== 1 || global.SoduWorkCreation?.enabled('connector') !== true) return;
          const provider = providers[0];
          error.textContent = t('请先登录企业服务，再返回此处授权。');
          login.hidden = false;
          login.dataset.userContent = '';
          login.textContent = [t('登录企业服务'), provider.label, provider.environment].join(' · ');
          login.onclick = async () => {
            if (!live() || login.hidden || !bindingsEnabled() || global.SoduWorkCreation?.enabled('connector') !== true) return;
            try { await ctx.createConnection({ key: provider.id, name: provider.label }); }
            catch { if (current()) ctx.say(failure('UNAVAILABLE')); }
          };
        }
      };
    }
    action.onclick = async () => {
      if (action.disabled || !active()) return;
      if (!live() || (installing && !enabled()) || (upgrade?.requiresBinding && !bindingsEnabled())) {
        ctx.closeModal();
        return;
      }
      if (mode === 'details') return show(ctx, summary, current, 'remove', apply);
      // A confirmation consumes the review even when the write fails.
      action.disabled = true;
      cancel.disabled = true;
      layer.connectorDirectoryCleanup = null;
      let result = await apply();
      if (upgrade && (upgrade.requiresBinding || result?.ticket !== undefined)) {
        const release = releaseTicket(ctx, 'bindingCancel', result?.ticket);
        if (!live() || !enabled() || (upgrade.requiresBinding && !bindingsEnabled())) {
          release();
          if (active()) ctx.closeModal();
          return;
        }
        if (upgrade.requiresBinding && validReview(summary, result)) {
          return grant(ctx, summary, result, current, release, transition);
        }
        release();
        if (result?.ok) result = { ok: false, code: 'STALE_REVIEW' };
      } else if (installing) result = transition.finish(result, live());
      // The close icon can dismiss the modal while a confirmed write finishes.
      if (!current()) return;
      if (result?.ok) refreshDirectory?.();
      if (!active() || revision !== ctx.viewRevision()) return;
      if (!result?.ok) {
        if (upgrade && result?.code === 'CANCELLED') return ctx.closeModal();
        const error = layer.querySelector('[data-definition-error]');
        error.textContent = upgrade ? upgradeFailure(result?.code) : failure(result?.code);
        error.hidden = false;
        cancel.disabled = false;
        return;
      }
      ctx.closeModal();
      if (upgrade) return ctx.say(upgradeSuccess(false));
      if (installing) return ctx.say(t('已安装，保持停用。可在我的连接器中查看配置要求。'));
      ctx.say(t(removing ? '已卸载连接器声明。' : '已撤销只读授权。'));
    };
  }

  async function start(button, ctx, source, current, { builtin, published } = {}) {
    if (!button?.isConnected || button.disabled || !enabled() || !current()) return;
    const revision = ctx.viewRevision(), sequence = ++intent;
    button.disabled = true;
    let result;
    if (builtin) result = await request(ctx, 'builtinReview', { provider: builtin.provider });
    else if (published) {
      const { definition, revision } = published;
      result = await request(ctx, 'hubReview', { definition, revision });
    } else result = await request(ctx, source ? 'review' : 'choose', source || {});
    if (button.isConnected) button.disabled = false;
    const live = () => current() && sequence === intent;
    const { ticket, summary, upgrade } = result || {};
    const release = releaseTicket(ctx, 'cancel', ticket);
    if (!live() || revision !== ctx.viewRevision() || !enabled()) return release();
    if (result?.ok !== true || !token(ticket) || !valid(summary) || Object.hasOwn(summary, 'upgrade') ||
        (published && (!bindingsEnabled() || !managed(summary) || published.id !== summary.id ||
          published.version !== summary.version || published.definition !== summary.definition)) ||
        (builtin && (summary.id !== builtin.id || summary.definition !== builtin.definition ||
          bindingMode(summary) !== 'account' || upgrade !== undefined)) ||
        (Object.hasOwn(result, 'upgrade') && !validUpgrade(summary, upgrade))) {
      release();
      if (result?.code !== 'CANCELLED') {
        const message = failure(result?.code);
        if (source) note(button, message);
        ctx.say(message);
      }
      return;
    }
    // Only a matching final receipt can mark a Studio card as installed.
    function finish(result, visible) {
      if (!result?.ok) return result;
      const saved = result.summary;
      if (result.ok !== true || !valid(saved) || !token(saved.installationId) || saved.binding !== undefined ||
          ['id', 'version', 'driver', 'definition'].some(key => saved[key] !== summary[key]) ||
          ['tools', 'configuration', 'authNeeds'].some(key => saved[key].length !== summary[key].length ||
            saved[key].some((name, index) => name !== summary[key][index]))) {
        return { ok: false, code: 'STALE_REVIEW' };
      }
      if (source && visible && live()) {
        button.disabled = true;
        button.textContent = t(upgrade ? '已切换' : '已安装');
        note(button, upgrade ? upgradeSuccess(upgrade.requiresBinding) : t('已停用，可在我的连接器中查看配置要求。'));
      }
      return result;
    }
    show(ctx, summary, live, 'install', () => request(ctx, upgrade ? 'upgrade' : 'install', { ticket }),
      release, { upgrade, finish });
  }

  function review(button, ctx) {
    const { connectorDraftRef: ref, checkConnectorDefinition: target, connectorDraftRevision: revision } = button.dataset;
    const owner = ctx.api.taskStorageKey('ops');
    if (!owner || !ref || !target || !revision) return;
    const current = () => button.isConnected && owner === ctx.api.taskStorageKey('ops') &&
      button.dataset.connectorDraftRef === ref && button.dataset.checkConnectorDefinition === target &&
      button.dataset.connectorDraftRevision === revision && (!global.NativeChat?.sessionInfo || global.NativeChat.sessionInfo()?.ref === ref);
    return start(button, ctx, { ref, target, revision }, current);
  }

  async function browse(button, ctx, current) {
    if (button.disabled || !enabled() || !bindingsEnabled() || !current()) return;
    const revision = ctx.viewRevision(), sequence = ++intent;
    button.disabled = true;
    const result = await request(ctx, 'hubCatalog', {});
    if (button.isConnected) button.disabled = false;
    if (!current() || sequence !== intent || revision !== ctx.viewRevision() || !enabled() || !bindingsEnabled()) return;
    const items = result?.items;
    if (result?.ok !== true || !Array.isArray(items) || items.length > 200 || items.some(row =>
      !token(row?.id) || !token(row.version) || !token(row.definition) || !token(row.revision))) {
      ctx.say(t('无法读取 Hub 发布目录，请检查登录状态和 Hub 版本。'));
      return;
    }
    if (!items.length) return ctx.say(t('当前账号暂无可导入的 Hub 声明。'));
    const layer = ctx.openModal('从 Hub 导入', '选择已发布的声明，核对工具和配置要求后再安装。',
      '<label class="cap-field"><span>连接器声明</span><select class="cap-input" data-definition-published></select></label>',
      '<button type="button" class="sw-btn" data-definition-cancel>取消</button>' +
      '<button type="button" class="sw-btn sw-btn-primary" data-definition-inspect>检查声明</button>');
    const picker = layer.querySelector('[data-definition-published]');
    const inspect = layer.querySelector('[data-definition-inspect]');
    items.forEach((item, i) => {
      const option = node('option', item.id + ' · ' + item.version);
      option.value = String(i);
      picker.append(option);
    });
    layer.querySelector('[data-definition-cancel]').onclick = () => ctx.closeModal();
    inspect.onclick = async () => {
      const selected = items.find((_, i) => String(i) === picker.value);
      if (!selected || picker.disabled || layer.hidden || !layer.isConnected || !bindingsEnabled() ||
          layer.querySelector('[data-definition-published]') !== picker) return;
      picker.disabled = true;
      try { await start(inspect, ctx, null, current, { published: selected }); }
      finally { picker.disabled = false; }
    };
  }

  function mount(content, directory) {
    const ctx = directory.editorContext();
    if (!ctx.api?.connectorDefinitions) return;
    const owner = ctx.api.taskStorageKey('ops');
    if (!owner) return;
    const section = node('section');
    section.hidden = true;
    content.querySelector('.connector-common-section').before(section);
    let disposed = false, serial = 0;
    const current = () => !disposed && section.isConnected && directory.isCurrent() && ctx.api.taskStorageKey('ops') === owner;
    if (enabled()) {
      const add = node('button', t('导入连接器声明'), 'sw-btn');
      add.type = 'button';
      add.dataset.connectorDefinitionImport = '';
      add.onclick = () => start(add, ctx, null, current);
      const menu = content.querySelector('.connector-toolbar-menu .connector-menu-body');
      menu.append(add);
      if (bindingsEnabled()) {
        const hub = node('button', t('从 Hub 导入'), 'sw-btn');
        hub.type = 'button';
        hub.dataset.connectorHubImport = '';
        hub.onclick = () => browse(hub, ctx, current);
        menu.append(hub);
      }
    }
    // Declaration grants stay separate from the legacy connection list.
    async function refresh() {
      const id = ++serial;
      const result = await request(ctx, 'list', {});
      if (!current() || id !== serial) return;
      const header = node('header', null, 'connector-section-heading');
      header.append(node('b', t('已安装的连接器声明')));
      section.replaceChildren(header);
      const rows = result?.ok && Array.isArray(result.items) ? result.items.filter(valid) : [];
      const needle = String(directory.query || '').trim().toLowerCase();
      for (const row of rows) {
        if (!token(row.installationId) || !row.id.toLowerCase().includes(needle)) continue;
        const action = bindingsEnabled() ? '查看并授权' : '查看配置要求';
        const item = node('button', [row.id, row.version, status(row),
          t(row.binding ? '管理授权' : action)].join(' · '), 'sw-btn connector-account-choice');
        item.type = 'button';
        item.dataset.userContent = '';
        item.dataset.installedDefinition = '';
        item.onclick = () => {
          if (current()) show(ctx, row, current, 'details', () => request(ctx, 'remove', { installationId: row.installationId }));
        };
        section.append(item);
      }
      if (result?.ok && enabled() && bindingsEnabled() && Array.isArray(result.builtins)) {
        const candidates = result.builtins.filter(item => token(item?.provider) && token(item.name) &&
          token(item.id) && token(item.definition) && !rows.some(row => row.id === item.id) &&
          [item.name, item.id, item.provider].some(label => label.toLowerCase().includes(needle)));
        if (candidates.length) {
          if (section.children.length === 1) section.replaceChildren();
          const heading = node('header', null, 'connector-section-heading');
          heading.append(node('b', t('可复用的本机连接')), node('span', t('试验中')));
          section.append(heading);
          for (const item of candidates) {
            const add = node('button', item.name + ' · ' + t('添加只读声明'), 'sw-btn connector-account-choice');
            add.type = 'button';
            add.dataset.builtinDefinition = item.provider;
            add.onclick = () => start(add, ctx, null, current, { builtin: item });
            section.append(add);
          }
        }
      }
      if (!result?.ok && (enabled() || bindingsEnabled())) {
        section.append(node('p', result?.code === 'STORAGE_UNAVAILABLE' ? failure(result.code) : t('无法读取已安装的声明，请刷新后重试。')));
      }
      section.hidden = section.children.length === 1;
    }
    refreshDirectory = refresh;
    void refresh();
    return () => {
      disposed = true;
      if (refreshDirectory === refresh) refreshDirectory = undefined;
    };
  }

  global.SoduWorkConnectorDefinitions = { review, mount };
})(window);
