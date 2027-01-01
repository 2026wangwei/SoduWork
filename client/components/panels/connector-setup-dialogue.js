/* Local text transport for setup. Host execution approvals never enter this adapter. */
(function (global) {
  'use strict';
  const t = text => global.SoduWorkI18n?.translateText?.(text) || text;
  const clean = value => String(value || '').trim().replace(/[。.!！]$/, '').toLowerCase();
  const assignment = /\s*(?:=|:|：|是|为)\s*/.source;
  const inlineField = new RegExp(/^([a-z][a-z0-9_-]{0,62}|访问令牌|令牌|密钥|账号|邮箱)/.source +
    assignment + /([^\s，,；;。、]+)/.source, 'i');
  const vocabulary = {
    read: ['只读', '仅查询'], write: ['读写', '允许写入'], probe: ['测试', '测试连接'],
    save: ['确认保存', '保存', '启用', '保存并启用', 'save'], retry: ['重试', '重新试一次'],
    new: ['添加新连接', '新增', '新建'], edit: ['重新配置'], oauth: ['登录', '登录授权'],
  };
  function option(options, answer) {
    const text = clean(answer);
    const matches = options.filter((item, index) => item.id !== 'approve' &&
      [String(index + 1), item.label, t(item.label), ...(item.aliases || []), ...(vocabulary[item.id] || [])]
        .some(label => clean(label) === text));
    return matches.length === 1 ? matches[0] : undefined;
  }
  // Inline credentials can target only an exact, bundled service identifier.
  // A catalog label, generated connector or document cannot claim them.
  function serviceRequest(text, state) {
    if (state?.assetId || text.length > 50000) return;
    const command = text.trim().match(/^(?:请|麻烦)?(?:帮我|给我|为我|我想|我要)?((?:只|仅|先)?(?:测试|验证|测一下|试试)|连接|接入|连上|配置|新增|添加|connect\b(?: to\b)?)\s*「?([a-z][a-z0-9_-]{0,62})」?(?:账号|连接器)?(?:[\s，,]+(.+))?$/is);
    if (!command) return;
    const name = global.SoduWorkConnectorTags.service(command[2], { atStart: true, atEnd: true });
    const key = 'connector-' + name;
    if (!name || !Object.hasOwn(global.SoduWorkConnectorBrand?.files || {}, name) ||
        /^(?:dingtalk|wecom|feishu)$/.test(name) || state?.templateKey && state.templateKey !== key ||
        global.SoduWorkConnectorConfig.setup({ key })?.kind === 'database') return;
    const request = { name, exactTemplate: key };
    if (/(?:测试|验证|测一下|试试)$/.test(command[1])) request.intent = 'test';
    if (!command[3] && !request.intent) return;
    if (/^(?:添加|新增)$/.test(command[1])) request.fresh = true;
    const language = global.SoduWorkConnectorSetupLanguage;
    let rest = command[3] || '';
    const fields = new Map();
    for (let count = 0; (rest = rest.replace(/^[\s，,；;。！!、]+/, '')); count++) {
      if (count > 40) return;
      const part = rest.match(inlineField);
      if (part) {
        const id = part[1].toUpperCase();
        if (fields.has(id) || /^(?:ALLOW_WRITES|ENABLED_TOOLS|__PROTO__|PROTOTYPE|CONSTRUCTOR)$/.test(id)) return;
        fields.set(id, part[2]);
        rest = rest.slice(part[0].length);
        continue;
      }
      const choice = language.option(rest);
      if (!choice || !['access', 'intent'].includes(choice.key) || ['custom', 'retry'].includes(choice.value)) return;
      if (choice.key === 'intent') {
        request.intent = language.mergeIntent(request.intent, choice.value);
        if (!request.intent) return;
      } else if (request.access && request.access !== choice.value) return;
      else request.access = choice.value;
      rest = rest.slice(choice.length);
    }
    if (fields.size) request.takeFields = (template, plan) => {
      try {
        if (template !== key || plan.managed || plan.system || plan.database || plan.unknownScope) return;
        const values = Object.create(null);
        const aliases = {
          TOKEN: /(?:^|_)TOKEN$/, '访问令牌': /(?:^|_)TOKEN$/, '令牌': /(?:^|_)TOKEN$/,
          API_KEY: /(?:^|_)API_KEY$/, '密钥': /(?:^|_)API_KEY$/, '邮箱': /(?:^|_)EMAIL$/, '账号': /(?:^|_)(?:EMAIL|USER|USERNAME)$/,
        };
        for (const [id, value] of fields) {
          const matches = plan.fields.filter(field => field.key.toUpperCase() === id ||
            Object.hasOwn(aliases, id) && aliases[id].test(field.key.toUpperCase()));
          const field = matches[0];
          if (matches.length !== 1 || Object.hasOwn(values, field.key) ||
              !(field.secret ? plan.acceptsCredential(field.key, value) : plan.accepts(field, value)) ||
              !field.secret && global.CreationCredentials.sensitiveSubmission(value)) return;
          values[field.key] = value;
        }
        return values;
      } finally { fields.clear(); }
    };
    return request;
  }
  function parts(text, fields, single, onIntent) {
    if (!fields.length) return [];
    if (single && /^https?:\/\//i.test(text)) return [[single, text]];
    const escape = value => value.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
    const keys = new Map();
    for (const field of fields) {
      const aliases = onIntent && /(?:^|_)TOKEN$/.test(field.key) ? ['TOKEN', '令牌', '访问令牌'] :
        field.key === 'ES_API_KEY' ? ['API Key', 'API_KEY', '密钥'] : [];
      for (const name of [field.key, field.label, t(field.label), ...aliases].filter(Boolean)) {
        const key = name.toLowerCase();
        if (keys.has(key) && keys.get(key) !== field) keys.set(key, null);
        else keys.set(key, field);
      }
    }
    const labels = [...keys.keys()].sort((a, b) => b.length - a.length).map(escape);
    const regex = new RegExp('(?:^|[\\s，,；;]+)(' + labels.join('|') + ')(?:' + assignment + '|\\s*(?:改为|改成)\\s*)', 'gi');
    const found = Array.from(text.matchAll(regex));
    if (!found.length) return single ? [[single, text]] : [];
    if (found[0].index !== 0) return [];
    const seen = new Set(), result = [];
    for (const [index, match] of found.entries()) {
      const field = keys.get(match[1].toLowerCase());
      if (!field || seen.has(field.key)) return [];
      let value = text.slice(match.index + match[0].length, found[index + 1]?.index).trim();
      if (onIntent) {
        const tail = global.SoduWorkConnectorSetupLanguage.intentTail(value);
        if (tail.intent) {
          onIntent(tail.intent);
          value = tail.text;
        }
      }
      if (!value) return [];
      seen.add(field.key);
      result.push([field, value]);
    }
    return result;
  }
  function wrap(flow) {
    if (!flow.prompt || flow.natural) return flow;
    const prompt = (text, answer, options) => flow.prompt(text, answer, options);
    function ask(title, detail, options = [], onText, field) {
      const labels = options.map(item => t(item.label)).join('、');
      const say = hint => prompt([hint, t(title), detail, labels && t('可以回复') + ' ' + labels + '。']
        .filter(Boolean).join('\n'), value => {
        const selected = option(options, value);
        if (selected) return selected.run();
        if (!onText) return say(t('请说明你想选择哪一项。'));
        const problem = field?.validate?.(value);
        return problem ? say(t(problem)) : onText(value);
      }, options);
      return say();
    }
    function form(title, detail, { fields, check, submit, prefill, explicitEdit, onIntent }, options = []) {
      const data = Object.create(null);
      for (const field of fields) data[field.key] = prefill?.(field.key) ?? field.default ?? '';
      const clear = () => { for (const key of Object.keys(data)) delete data[key]; };
      flow.onDispose(clear);
      function next(problem, offered = false) {
        const missing = fields.filter(field => field.required && !data[field.key] || field.key === problem?.key);
        if (!problem && !missing.length && (offered || !explicitEdit || !fields.length)) {
          const error = check?.(data);
          if (error) return next(error);
          const values = { ...data };
          clear();
          return submit(values);
        }
        const requested = missing.length ? missing : fields;
        const names = requested.map(field => t(field.label || field.key)).join('、');
        const single = requested.length === 1 ? requested[0] : undefined;
        const notice = t('填写内容不会进入对话。');
        const note = (detail || '').split(' · ').filter(part => part !== notice).join(' ');
        const other = options.filter(item => item.id !== 'edit');
        const action = explicitEdit && !missing.length ? t('请说明要修改的项目') : t('请补充');
        return prompt([problem?.message && t(problem.message), t(title),
          action + (/^[a-z]/i.test(names) ? ' ' : '') + names + '。', note,
          requested.some(item => item.secret) && t('配置回复在本机处理，不进入模型对话。'),
          other.length && t('也可以回复') + '“' + other.map(item => t(item.label)).join('”或“') + '”。']
          .filter(Boolean).join('\n'), text => {
          const updates = parts(text, fields, single, onIntent);
          if (!updates.length) return next({ message: '请在每项前写明名称，例如“账号为 demo”。' });
          for (const [field, value] of updates) {
            if (!field.secret && global.CreationCredentials?.sensitiveSubmission?.(value))
              return next({ key: field.key, message: '这项配置不能包含凭据。' });
            data[field.key] = field.paste?.(value) || value;
          }
          return next(null, true);
        }, options.map(item => ({ ...item, run() { clear(); return item.run(); } })));
      }
      return next();
    }
    return { ...flow, natural: true, questions: undefined, ask, form,
      busy: (title, cancellable = false) => flow.prompt(t(title), null, [], cancellable) };
  }
  global.SoduWorkConnectorSetupConversation = Object.freeze({ wrap, parts, serviceRequest });
})(window);
