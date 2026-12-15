/* Creation uses the ordinary composer, plugin catalog and turn queue. */
(function (global) {
  'use strict';
  const types = Object.freeze({
    plugin: { id: 'local:plugin-builder', label: '制作插件', title: '想做一个什么插件？',
      note: '描述输入和期望的结果。生成后可以检查并安装到本机。',
      examples: ['把每周销售表做成一页周报，标出异常区域', '从合同中提取付款日期和金额，生成提醒清单'] },
    skill: { id: 'local:skill-studio', label: '创建技能', title: '希望 AI 学会什么方法？',
      note: '说说何时使用、怎么做。生成技能包后，由你决定是否提交到当前 Hub 预检。',
      examples: ['整理会议纪要时，按负责人列出行动项和截止日期', '审核报销单时，单独列出缺少发票的条目'] },
    connector: { id: 'local:mcp-studio', label: '添加连接', title: '想连接什么服务？',
      note: '说明服务和用途。请勿发送密码、令牌或密钥，授权时再安全填写。',
      examples: ['连接订单系统，只查询发货状态', '连接 Google Drive，查找共享给我的文档'] },
  });
  let views = new WeakMap();
  let restored = new WeakMap();
  const translate = text => global.SoduWorkI18n?.translateText?.(text) || text;
  const notify = text => global.petSay?.(translate(text));
  const valid = kind => Object.hasOwn(types, kind);
  const enabled = kind => valid(kind) && global.SoduWorkCreationFlags?.[kind] !== false;
  const selected = rows => rows?.some(row => Object.values(types).some(type => row.pluginId === type.id));
  const owner = () => global.SoduWorkAPI?.taskStorageKey?.('ops') || '';
  const field = ctx => global.document.getElementById(ctx.creationStarter ? 'cpInput' : 'nchatInput');
  const activeKind = ctx => Object.keys(types).find(key => ctx._snap?.activePlugins?.includes(types[key].id));
  const draftKey = ctx => views.get(ctx)?.key || 'new';
  function restricted(ctx) {
    const options = ctx._sessionOptions || {}, snap = ctx._snap || {};
    return global.__deskPanel === 'chatbar' || Boolean(ctx._activeCollabTaskId || ctx._composerRework?.() ||
      options.taskRef || options.taskId || options.acceptanceSession || options.acceptanceExecutionSession ||
      options.taskSession || options.automationId || options.appRequestId || options.nativeRelay || options.intent === 'goal' ||
      options.pluginLock || options.source === 'automation' || snap.requirementContext?.taskId || snap.workOnly ||
      snap.readOnly || snap.cloudHandoff || snap.openBlocked || snap.pluginLock || snap.execution?.taskId ||
      snap.localReplica && !snap.execution?.canContinueOnDevice || ctx._ref && global.PluginDebugCard?.canContinue?.(ctx._ref));
  }
  function info(kind, options = {}) {
    const key = value => typeof value === 'string' && /^[a-z0-9_.:-]{1,120}$/i.test(value) ? value : '';
    return { kind, operation: options.operation === 'improve' ? 'improve' : 'create',
      provider: ['dingtalk', 'wecom', 'feishu'].includes(options.provider) ? options.provider : '', templateKey: key(options.templateKey),
      assetId: key(options.assetId) };
  }
  // Only persist routing choices. Text, parameters, files and grants have their own owners.
  function sessionState(ctx, state) {
    const id = ctx._sessionId, scope = owner();
    if (!scope || !id || ctx.creationStarter) return;
    const key = 'soduwork.creator.v1:' + scope;
    try {
      const saved = new Map(JSON.parse(global.localStorage.getItem(key) || '[]'));
      if (!state) {
        const row = saved.get(id);
        if (row?.exit) return { exit: true };
        if (valid(row?.kind)) return { ...info(row.kind, row), parent: row.parent === 'plugin' ? 'plugin' : '' };
        return;
      }
      if (state.savedId === id) return;
      saved.delete(id);
      if (!state.cleared) saved.set(id, state.exit ? { exit: true } : { ...info(state.kind, state), parent: state.parent });
      global.localStorage.setItem(key, JSON.stringify([...saved].slice(-60)));
      state.savedId = id;
    } catch (_) { /* A live view still works when browser storage is unavailable. */ }
  }
  function open(kind, options = {}) {
    if (!enabled(kind)) return false;
    const creation = info(kind, options);
    const payload = { newSession: true, tab: 'chat', creation,
      prefill: String(options.brief || '').slice(0, 50000),
      pluginEditId: options.pluginEditId, contextPrompts: options.contextPrompts };
    if (global.WorkspaceHost?.open) return global.WorkspaceHost.open('create', payload);
    return global.openComposePanel?.(payload);
  }
  function fill(input, brief) {
    if (!input || !brief) return;
    const current = input.value || '';
    if (!current.includes(brief)) {
      input.value = current ? current + '\n' + brief : brief;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    input.focus();
  }
  function removeGuide() {
    const panel = global.document.getElementById('composePanel');
    const guide = panel?.querySelector?.('[data-creation-guide]');
    if (!guide) return;
    guide.remove();
    for (const node of panel.querySelectorAll('[data-creation-hidden]')) {
      node.hidden = false;
      delete node.dataset.creationHidden;
    }
  }
  function guide(ctx, state) {
    removeGuide();
    const input = field(ctx), box = input?.closest?.('.cp-box'), mid = box?.closest('.cp-mid');
    if (!mid) return;
    const type = types[state.kind];
    const node = (tag, cls, text) => {
      const el = global.document.createElement(tag);
      el.className = cls;
      if (text) el.textContent = translate(text);
      return el;
    };
    for (const el of mid.querySelectorAll('.cp-hero,.cp-hero-note,#cpRecs')) {
      if (!el.hidden) { el.dataset.creationHidden = 'true'; el.hidden = true; }
    }
    const header = node('div', 'cp-recs');
    header.dataset.creationGuide = state.kind;
    header.append(node('div', 'cp-hero', type.title), node('div', 'cp-hero-note', type.note));
    const actions = node('div', 'cp-recs-head');
    function action(label, fn) {
      const button = node('button', 'btn-mini', label);
      button.type = 'button';
      button.addEventListener('click', () => { if (views.get(ctx) === state) fn(); });
      actions.append(button);
    }
    if (state.kind === 'connector') {
      const caps = global.SoduWorkCapabilities;
      if (!state.provider && !state.templateKey && !state.assetId) {
        action('飞书扫码', () => caps?.openPlatform('feishu'));
        action('企业微信扫码', () => caps?.openPlatform('wecom'));
      }
    }
    if (state.operation !== 'improve' && !state.templateKey && !state.provider && !state.assetId) {
      for (const sample of type.examples) action(sample, () => fill(input, translate(sample)));
    }
    header.append(actions);
    mid.insertBefore(header, mid.querySelector('.cp-requirement-dock') || box);
  }
  function reset(ctx) {
    global.SoduWorkCreationDialogue?.reset(ctx);
    views.delete(ctx);
    restored.delete(ctx);
    ctx._pluginMention?.setCreator?.(null);
    if (ctx.creationStarter) removeGuide();
  }
  function exit(ctx, state) {
    if (views.get(ctx) !== state) return;
    if (state.parent) return start(ctx, state.parent);
    if (ctx.creationStarter && state.key) return global.openComposePanel({ newSession: true });
    reset(ctx);
    const previous = state.previous || {};
    if (!ctx.creationStarter) {
      const cleared = { exit: true };
      views.set(ctx, cleared);
      sessionState(ctx, cleared);
    }
    if (ctx._pluginMention?.selected?.().some(row => row.pluginId === types[state.kind].id)) ctx._pluginMention.clear();
    if (previous.plugins?.length) ctx._pluginMention.restore(previous.plugins);
    if (previous.skills?.length) ctx._skillPicker?.restore?.(previous.skills);
    field(ctx)?.focus();
  }
  function paint(ctx, state) {
    if (state.exit) return;
    const { label, id } = types[state.kind];
    ctx._pluginMention?.setCreator?.({
      pluginId: id, name: translate(label), hint: translate(state.parent ? '返回插件' : '创建中'),
      exit: () => exit(ctx, state),
    });
    if (ctx.creationStarter) guide(ctx, state);
  }
  function start(ctx, kind, options = {}) {
    if (!ctx || !enabled(kind)) return false;
    if (restricted(ctx)) {
      notify('已另开创建对话，未带入原任务的内容和权限');
      return open(kind);
    }
    const prior = views.get(ctx);
    if (prior?.key && prior.kind !== kind) return open(kind, options);
    if (prior?.kind === kind) { fill(field(ctx), options.brief); return true; }
    global.SoduWorkCreationDialogue?.reset(ctx);
    const picker = ctx._pluginMention;
    const previous = prior?.previous || {
      plugins: picker?.draft?.() || [], skills: ctx._skillPicker?.selected?.() || [],
    };
    const state = { ...info(kind, options), previous, key: prior?.key,
      parent: kind === 'connector' && (prior?.kind === 'plugin' || prior?.parent) ? 'plugin' : '' };
    views.set(ctx, state);
    picker?.clear?.();
    ctx._skillPicker?.restore?.([]);
    paint(ctx, state);
    sessionState(ctx, state);
    const input = field(ctx);
    fill(input, options.brief);
    if (!ctx.creationStarter && !input?.value) notify(types[kind].note);
    input?.focus();
    return true;
  }
  function starter(ctx, payload) {
    reset(ctx);
    const data = payload.creation;
    if (!data) {
      if (payload.pluginTrial && payload.pluginId) views.set(ctx, { key: 'trial:' + payload.pluginId });
      return;
    }
    if (!enabled(data.kind)) return false;
    const target = data.assetId || data.templateKey || data.provider || payload.pluginEditId || '';
    const state = { ...info(data.kind, data), key: ['create', data.kind, data.operation, target].join(':') };
    views.set(ctx, state);
    paint(ctx, state);
    return true;
  }
  function resume(ctx, initial) {
    if (!ctx._pluginMention || restricted(ctx)) return;
    let state = views.get(ctx);
    if (state?.exit && state.sent && Array.isArray(ctx._snap?.activePlugins) && !activeKind(ctx) &&
        !ctx._runtimeBusy?.() && !ctx._localQueue?.length) {
      sessionState(ctx, { cleared: true });
      views.delete(ctx);
      return;
    }
    if (!state) {
      // The message renderer may repaint for every token. Read the account's
      // persisted selection only once for each newly mounted session.
      state = initial;
      if (!state && ctx._sessionId && restored.get(ctx) !== ctx._sessionId) {
        restored.set(ctx, ctx._sessionId);
        state = sessionState(ctx);
      }
      const inherited = activeKind(ctx);
      if (!state && inherited) state = { kind: inherited, inherited: true };
      if (!state) return;
      views.set(ctx, state);
      paint(ctx, state);
    }
    if (!state.inherited && state.savedId !== ctx._sessionId) sessionState(ctx, state);
  }
  function sent(ctx, state) {
    if (!state?.exit || views.get(ctx) !== state) return;
    // A queue receipt is not a selection change. Keep clearing on subsequent
    // messages until the runtime snapshot confirms the transition.
    state.sent = true;
  }
  // Match only explicit requests in the user's own input, never a file, quote or assistant reply.
  function intent(text) {
    const request = String(text || '').trim();
    const first = request.split(/[，,。！!\n#]/, 1)[0].trim();
    const action = first.match(/^(?:(?:请|麻烦)?(?:帮我|给我|为我|我想|我要)?(?:再)?(连接|接入|连上|添加|新增|配置)|connect (?:to )?)/i);
    // Adding a calendar event or a Jira issue uses an existing connection.
    const atEnd = ['添加', '新增', '配置'].includes(action?.[1]);
    if (action &&
        !/[?？]|不要|如何|步骤|教程|插件|技能|查询|怎么|失败|报错|不了|无法/.test(first) &&
        (global.SoduWorkConnectorTags?.service(first, { atEnd }) || /(?:数据库|账号|账户|连接器|连接)$/.test(first) ||
          /^(?:请|帮我)?(?:连接|接入|连上)\s*「[^」]+」$/.test(first))) return 'connector';
    if (/^(?:(?:请)?(?:帮我|给我|为我|我想|我要)?(?:连接|接入|连上)\s*(?:我的)?\s*(?:「[^」\n]{1,64}」|飞书|企业微信|钉钉|[a-z][\w .+-]{0,62})(?:账号|账户|邮箱|数据库)?|connect (?:to )?[“"]?[a-z][\w .+-]{0,62}[”"]?)(?:$|[。，,！])/i.test(request)) return 'connector';
    const reuse = request.match(/^(?:请)?(?:帮我|给我|为我)?(?:把|将)(?:刚才|刚刚|上面|这|本次)[^。！？?\n，,、]{0,25}(?:做成|制成|保存为|整理成)(?:一个)?(插件|技能)(?:$|[。，,！：:])/u);
    if (reuse) return reuse[1] === '技能' ? 'skill' : 'plugin';
    if (/^(?:请)?(?:帮我|给我|为我)?(?:连接|连上|接入)(?:公司|我们|我的|团队)[^？?\n]{1,30}(?:系统|服务|数据库|平台)(?:$|[。，,！：:])/u.test(request)) return 'connector';
    const match = request.match(/^(?:请|麻烦)?(?:帮我|给我|为我)?(?:创建|新建|制作|做|开发|添加)([^。！？?\n，,、]{0,24}?)(插件|技能|连接器)(?:$|[。，,！：:])/u);
    if (!match || /不|无需|别|关于|介绍|依赖|比较|讲解|推荐/.test(match[1])) return '';
    return { '插件': 'plugin', '技能': 'skill', '连接器': 'connector' }[match[2]];
  }
  function prepare(ctx, text, files, allowIntent = true) {
    if (global.ConnectorSecretFile?.marked(text) || files?.some(file => global.ConnectorSecretFile?.named(file.name))) {
      notify(global.ConnectorSecretFile.warning);
      return false;
    }
    const picker = ctx._pluginMention;
    let state = views.get(ctx);
    if ((!state || state.sent) && allowIntent && !restricted(ctx) && !picker?.action?.() && !picker?.selected?.().length &&
        !ctx._skillPicker?.selected?.()?.length) {
      const kind = intent(text);
      if (enabled(kind) && start(ctx, kind)) state = views.get(ctx);
    }
    if (!state?.kind || state.exit) return state;
    if (restricted(ctx) || ctx.creationStarter && global.ComposeExecution?.value?.() === 'cloud' ||
        picker?.action?.() || picker?.selected?.().some(row => row.pluginId !== types[state.kind].id) ||
        ctx._skillPicker?.selected?.()?.length) {
      notify('请退出创建后再使用其他能力，或切换到本机普通对话');
      return false;
    }
    if (global.CreationCredentials.contains(text) || files?.some(file => global.CreationCredentials.sensitiveFile(file.name))) {
      notify('请先移除凭据或敏感文件，授权时再安全填写');
      return false;
    }
    return state;
  }
  async function resolve(ctx, state, text, attachmentNames) {
    const type = types[state.kind];
    const inputs = state.inherited ? null : state.kind === 'skill'
      ? { operation: state.operation, target: 'soduwork' } : {};
    let row;
    try {
      row = await ctx._pluginMention?.resolveCreator?.(type.id, inputs, text, attachmentNames);
    } catch (_) { /* The user can retry without displaying raw catalog failures. */ }
    if (state !== views.get(ctx)) return null;
    if (row?.pluginId !== type.id) throw Error(translate('创建助手不可用，内容已保留，请重试'));
    return row;
  }
  global.addEventListener?.('soduwork-data-scope-changed', () => {
    views = new WeakMap(); restored = new WeakMap(); removeGuide();
  });
  global.SoduWorkCreation = {
    enabled, open, start, starter, draftKey, resume, reset, prepare, resolve, intent, exit, sent, selected, restricted,
    current: ctx => views.get(ctx),
    pluginId: kind => types[kind]?.id,
  };
})(window);
