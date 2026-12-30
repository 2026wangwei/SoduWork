/* Bundled creation hooks for the Connector Quick Setup plugin. */
(function (global) {
  'use strict';
  const registry = global.SoduWorkCreatorRegistry;
  const t = text => global.SoduWorkI18n?.translateText?.(text) || text;

  // A bare endpoint is local configuration, not source material for the model.
  // Accept one explicit destination and let the existing Studio gate and Hub
  // policy validate it again before any connection is attempted.
  function endpoint(text) {
    const target = text.trim().match(/^(?:(?:请|麻烦)?(?:帮我|给我|为我)?(?:连接|接入|连上)\s*(?:这个|自定义)?(?:MCP\s*)?(?:服务|连接器)?|connect (?:to )?)\s*(https:\/\/[^\s?#\\]+?)(?:(?:\s*[,，]\s*|\s+)(#[^\n]+))?$/i);
    if (!target) return;
    try {
      const url = new URL(target[1]);
      if (!url.username && !url.password) return { url: url.href, labels: target[2] || '' };
    } catch { /* An invalid address must never fall back to a model prompt. */ }
  }
  function matches(request) {
    if (endpoint(request)) return true;
    if (global.SoduWorkConnectorSetupConversation?.serviceRequest(request)) return true;
    if (/^(?:(?:请|麻烦)?(?:帮我|给我|为我|我想|我要)?再?(?:(?:只|仅|先)?(?:测试|验证|测一下|试试)|配置|设置|连接|接入|连上|添加|新增|创建|新建)|connect\b)/i.test(request) &&
        global.SoduWorkConnectorSetupLanguage?.parse(request)?.provider) return true;
    const address = request.search(/\b(?:jdbc:)?(?!https?:)[a-z][\w.+-]{0,63}:\/\//i);
    const first = (address < 0 ? request : request.slice(0, address)).split(/[，,。！!\n#]/, 1)[0].trim();
    const fromDocument = request.match(/^(?:请)?(?:参照|参考|根据|按照)(?:这个|这份|该|上传的)?(?:文件|附件|文档|接入说明)[，,\s]*(?:请)?(?:帮我|给我|为我)?(?:创建|新建|制作|配置)([^。！？?\n，,、]{0,32})连接器(?:$|[。，,！：:]|\s*#)/u);
    if (fromDocument && !/不|无需|别|关于|介绍|依赖|比较|讲解|推荐|如何|怎么/.test(fromDocument[1])) return true;
    const action = request.match(/^(?:(?:请|麻烦)?(?:帮我|给我|为我|我想|我要)?(?:再)?(连接|接入|连上|添加|新增|配置)|connect (?:to )?)/i);
    // Adding a calendar event or a Jira issue uses an existing connection.
    const atEnd = ['添加', '新增', '配置'].includes(action?.[1]);
    if (action && !atEnd && /^\s*[a-zA-Z][\w.+-]{0,63}\s+[A-Z][A-Z0-9_]{1,63}\s*=/.test(request.slice(action[0].length))) return true;
    if (action && address >= action[0].length) {
      const target = request.slice(action[0].length, address).trim();
      if (!target || !atEnd && /^[a-z][\w.+-]{0,63}$/i.test(target)) return true;
    }
    if (action &&
        !/[?？]|不要|如何|步骤|教程|插件|技能|查询|怎么|失败|报错|不了|无法/.test(first) &&
        (global.SoduWorkConnectorTags?.service(first, { atEnd }) || /(?:数据库|账号|账户|连接器|连接)$/.test(first) ||
          /^(?:请|帮我)?(?:连接|接入|连上)\s*「[^」]+」$/.test(first))) return true;
    if (/^(?:(?:请)?(?:帮我|给我|为我|我想|我要)?(?:连接|接入|连上)\s*(?:我的)?\s*(?:「[^」\n]{1,64}」|飞书|企业微信|钉钉|[a-z][\w .+-]{0,62})(?:账号|账户|邮箱|数据库)?|connect (?:to )?[“"]?[a-z][\w .+-]{0,62}[”"]?)(?:$|[。，,！])/i.test(request)) return true;
    if (/^(?:请)?(?:帮我|给我|为我)?(?:连接|连上|接入)(?:公司|我们|我的|团队)[^？?\n]{1,30}(?:系统|服务|数据库|平台)(?:$|[。，,！：:])/u.test(request)) return true;
    const match = request.match(/^(?:请|麻烦)?(?:帮我|给我|为我)?(?:创建|新建|制作|做|开发|添加)([^。！？?\n，,、]{0,24}?)连接器(?:$|[。，,！：:])/u);
    return !!match && !/不|无需|别|关于|介绍|依赖|比较|讲解|推荐/.test(match[1]);
  }

  // Project a connection request before resolving plugins or registering a
  // first-send receipt. Keep any catalog-specific parser in this renderer only.
  function project(text, state) {
    const labels = global.SoduWorkConnectorTags;
    const target = endpoint(text) || (state?.kind === 'connector' && /^https:\/\//i.test(text.trim())
      ? endpoint('connect ' + text.trim()) : undefined);
    const url = target?.url;
    const request = url ? { endpoint: url } : global.SoduWorkConnectorChat.request(text, state);
    if (!request || !request.name && !request.platform && !url) return;
    const service = request.input?.requested || labels.service(request.name || '') || request.platform;
    const name = url ? 'MCP' : global.SoduWorkDatabaseInput?.names[service] || service ||
      (request.readInput && /^[a-z][\w+-]{0,62}$/i.test(request.name) && request.name);
    if (!name) return;
    // Never derive new public labels from a private host, database or login.
    const explicit = request.input?.takePassword || request.input?.needsPassword ? [] : labels.setupHashtags(target?.labels ?? text);
    const tags = labels.safe(explicit.length ? explicit : request.input?.tags || []);
    return localRequest(name, tags, request);
  }
  function projectPrivate(text, state) {
    const service = global.SoduWorkConnectorSetupConversation?.serviceRequest(text, state);
    if (service) return localRequest(service.name, [], service);
    const local = global.SoduWorkConnectorSetupLanguage?.parse(text, { templateKey: state?.templateKey });
    if (local?.invalid) return;
    const input = local?.provider ? local : global.SoduWorkDatabaseInput?.privatePaste?.(text, state?.templateKey);
    if (input) {
      const name = global.SoduWorkDatabaseInput.names[input.provider] || input.provider;
      if (input.needsPassword && !Object.keys(input.values).length && (!input.intent || input.intent === 'add') && !input.access &&
          !input.name && !input.scopes && input.tls === undefined) return localRequest(name, [], { name });
      return localRequest(name, input.tags, { name, input });
    }
    // A user may name just the service and a password. Open a blank setup
    // for that service, without binding the secret to a future destination.
    // Never reuse a partial configuration, another template or a pasted URL.
    const names = global.SoduWorkDatabaseInput?.names;
    if (!names || state?.templateKey || state?.assetId || text.length > 50000 ||
        /[\r\n]|:\/\/|(?:host|port|主机|地址|端口)\s*[:=：]/i.test(text)) return;
    const command = text.trim().match(/^(?:请|麻烦)?(?:帮我|给我|为我|我想|我要)?再?(连接|接入|连上|配置|设置|添加|新增|新建|创建|connect\b(?: to\b)?)\s*「?([a-z][a-z0-9_-]{0,31})」?(?:\s*(连接器|数据库))?[\s，,]+(?:密码|口令|令牌|密钥|password|passwd|pwd|token|api[_ -]?key)\s*(?:[:=：]|是|为|\bis\b)\s*\S/i);
    if (!command) return;
    const [, action, target, kind] = command;
    const id = global.SoduWorkConnectorTags.service(target);
    const database = Object.hasOwn(names, id) && names[id];
    if (!database && !kind && /^(?:添加|新增|新建|创建|设置)$/.test(action)) return;
    if (global.CreationCredentials.sensitiveSubmission(target)) return;
    const intent = global.SoduWorkConnectorSetupLanguage?.restriction(text);
    return localRequest(database || '企业服务', [], { name: database || target, ...(intent && { intent }) });
  }
  function localRequest(name, tags, request) {
    const labels = global.SoduWorkConnectorTags;
    request.tags = tags;
    // Only the fixed provider name can leave a credential-bearing paste.
    // Keep even explicit header labels inside the local setup session.
    const message = ['连接「' + name + '」', request.input?.takePassword || request.input?.needsPassword ? '' : labels.format(tags)].filter(Boolean).join(' ');
    const scope = global.SoduWorkAPI.taskStorageKey('ops');
    if (!scope) return;
    const expiry = setTimeout(() => { request = null; }, 15 * 60 * 1000);
    expiry.unref?.();
    return { text: message, take() {
      clearTimeout(expiry);
      const result = request;
      request = null;
      if (result && scope === global.SoduWorkAPI.taskStorageKey('ops')) return result;
    } };
  }

  function setup(flow, request) {
    flow = global.SoduWorkConnectorSetupConversation?.wrap(flow) || flow;
    const retry = () => setup(flow, request);
    const finish = (title, detail, done = true, id, outcome) => {
      if (done && id) return flow.answer('connected', { id });
      if (outcome === 'unknown') return flow.ask(title, detail, [
        { id: 'stop', label: '结束本次请求', run: flow.cancel },
      ]);
      return flow.ask(title, detail, [{ id: 'retry', label: '重试', run: retry }]);
    };
    return global.SoduWorkConnectorChat.start({ ...flow, finish }, {
      runtime: !request.setupOnly || request.provider === 'feishu', title: request.title,
      renewing: request.renewing === true, expectedName: request.label,
      name: request.setupOnly ? request.provider : undefined, provider: request.provider, tags: request.tags,
      requiresNewConnection: request.requiresNewConnection === true,
      reconnectId: request.reconnectId, platform: request.provider === 'feishu' ? 'feishu' : undefined,
    });
  }

  const shortcuts = [
    { id: 'feishu', label: '飞书扫码' },
    { id: 'wecom', label: '企业微信扫码' },
    { id: 'dingtalk', label: '钉钉授权', brief: '连接「钉钉」' },
  ];
  registry.mount({
    apiVersion: 1, kind: 'connector', pluginId: registry.ids.connector, title: '添加连接', parentKind: 'plugin', matches,
    provider: value => shortcuts.some(item => item.id === value) ? value : '',
    shortcuts: () => global.SoduWorkCapabilities?.openPlatform ? shortcuts : [],
    shortcut(item, create) {
      if (item.brief) create('connector', t(item.brief));
      else global.SoduWorkCapabilities.openPlatform(item.id);
    },
    pending: {
      method: 'connector', start: setup,
      cancel: request => request.renewing ? 'cancel' : 'pause',
      status: action => action === 'pause' ? '已暂停连接' : action === 'cancel' ? '已取消这次操作。' : '正在核对连接配置…',
      expired: '连接请求已失效，请在当前会话重试',
    },
    project, projectPrivate,
    setupIntent(text, state) {
      if (state.operation === 'improve' || /^(?:请)?(?:参照|参考|按照|根据)/.test(text)) return;
      const service = global.SoduWorkConnectorSetupConversation?.serviceRequest(text, state);
      if (service) return service;
      if (/^(?:(?:请|帮我)?(?:连接|接入|连上)\s*(?:自定义\s*)?|connect (?:to )?)「?MCP」?(?:\s+#[^\n]+)?$/i.test(text))
        return { custom: true, tags: global.SoduWorkConnectorTags.suggest(text) };
      const target = endpoint(text);
      if (target) return { custom: true, endpoint: target.url };
      const request = global.SoduWorkConnectorChat.request(text, state);
      if (request && (request.input || request.platform || request.copyFrom || request.provider ||
          request.byScheme || state.templateKey || global.SoduWorkConnectorTags.service(request.name) ||
          /^(?:(?:请|麻烦)?(?:帮我|给我|为我|我想|我要)?(?:连接|接入|连上)|connect\b)/i.test(text))) return request;
    },
    plan(text, state, user) {
      if (/^(?:(?:请|帮我)?(?:连接|接入|连上)\s*(?:自定义\s*)?|connect (?:to )?)「?MCP」?(?:\s+#[^\n]+)?$/i.test(text.trim())) {
        return { start: flow => global.SoduWorkConnectorChat.start(flow, {
          custom: true, tags: global.SoduWorkConnectorTags.suggest(text),
          ...global.SoduWorkCreation.takeSubmission?.(state, user),
        }) };
      }
      const request = global.SoduWorkConnectorChat.request(text, state);
      // Native sign-in and explicit account actions take precedence over generated drafts.
      if (request) return { preferArtifact: !!request.name, start: flow =>
        global.SoduWorkConnectorChat.start(flow, global.SoduWorkCreation.takeSubmission?.(state, user) || request) };
    },
    artifact: {
      read(button) {
        const { connectorDraftRef: ref, openConnectorDraft: target, connectorDraftRevision: revision } = button.dataset;
        if (target) return { ref, target, revision };
      },
      start(flow, draft, text, state, user) {
        const local = global.SoduWorkCreation.takeSubmission?.(state, user);
        // A generated artifact must never choose where pasted credentials go.
        if (local?.input?.takePassword || local?.exactTemplate) return global.SoduWorkConnectorChat.start(flow, local);
        const input = local?.input || global.SoduWorkDatabaseInput?.read(text, state?.templateKey);
        const readInput = local?.readInput || global.SoduWorkDatabaseInput?.deferred?.(text);
        const intent = local?.intent || global.SoduWorkConnectorSetupLanguage?.restriction(text);
        return global.SoduWorkConnectorChat.start(flow, { ...draft, input, readInput, ...(intent && { intent }),
          tags: input?.tags || global.SoduWorkConnectorTags?.suggest(text) });
      },
    },
    afterInstall(plugin) {
      if (plugin.dependencyReadiness?.requiredMcp?.length)
        return (flow, title, detail) => global.SoduWorkConnectorChat.dependencies(flow, plugin, title, detail);
    },
  });
})(window);
