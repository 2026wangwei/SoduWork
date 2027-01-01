/* One local setup session. Only a verified snapshot may be saved. */
(function (global) {
  'use strict';
  const t = text => global.SoduWorkI18n?.translateText?.(text) || text;
  const common = ['DATA_INSERT_SCOPE', 'DATA_UPDATE_SCOPE'];
  const changes = [...common, 'DATA_DELETE_SCOPE', 'SCHEMA_WRITE_SCOPE'];
  const readKeys = ['VERIFY_TABLE', 'READ_TABLES', 'SQL_QUERY_TABLES'];
  const retryHint = '可以直接说明要修改的内容，或回复“重试”。';
  const invalid = '请说明要补充或修改的项目，例如“端口改成 3307”。';
  const mismatch = '连接目标已变化，请重新开始配置。';
  const config = () => global.SoduWorkConnectorConfig;
  const revocations = new Map([
    ['取消新增权限', 'DATA_INSERT_SCOPE'], ['取消修改权限', 'DATA_UPDATE_SCOPE'],
    ['取消删除权限', 'DATA_DELETE_SCOPE'], ['取消结构变更', 'SCHEMA_WRITE_SCOPE'],
  ]);

  // Only standalone edits may remove a scope or replace all labels.
  function correction(text) {
    const answer = text.trim().replace(/[。！!]$/, '').trim();
    if (/^关闭自定义\s*SQL$/i.test(answer)) return { revoke: 'SQL_QUERY_TABLES' };
    if (revocations.has(answer)) return { revoke: revocations.get(answer) };
    if (answer === '清空标签') return { clearTags: true };
    const edit = /^(?:修改标签为|标签改成)\s*([\s\S]*)$/.exec(answer);
    if (!edit) return;
    try {
      const tags = global.SoduWorkConnectorTags.parse(edit[1]);
      if (tags.length) return { tags };
    } catch { /* Never echo an invalid label into chat. */ }
    return { invalid: '标签无效，请检查格式和长度。' };
  }

  function start({ flow, plan, values, input, tags, options, transport, testLabel, preparePlan, replace, reuseAction }) {
    const service = global.SoduWorkConnectorChatService;
    const scopes = config().databaseScopes;
    let revision = 0, access, tls, intent = options.intent, preferred = input?.name, missing = [], needScope = false;
    let needsPassword = false, checkExtra = false, awaitingChoice = !options.copyFrom && !options.dependency && plan.existing.length > 0;
    let collecting = true, authChallenge = false, pendingPassword;
    const field = key => plan.fields.find(item => item.key === key);
    const roleKeys = () => {
      const s = plan.setup;
      return [s.host, s.port, s.database, s.user, s.authDb, s.srv, s.tls?.mode === 'scheme' && s.tls.key].filter(Boolean);
    };
    const clearScopes = () => { for (const key of Object.keys(values)) if (scopes.isScope(key)) delete values[key]; };
    const current = turn => flow.current() && revision === turn;
    const stop = hint => flow.finish(hint, '', false);
    const label = item => {
      const value = t(item.label?.split('（')[0] || item.key);
      return value.startsWith(plan.name + ' ') ? value.slice(plan.name.length + 1) : value;
    };
    function prompt(text) {
      const turn = revision;
      return flow.prompt(text, answer => { if (current(turn)) return reply(answer); });
    }
    function ask(hint) {
      const lines = [hint && t(hint)];
      if (missing.some(item => item.key === plan.setup.auth?.apiKey))
        lines.push(t('请补充 API Key，或提供账号和密码。'));
      else if (missing.length) lines.push(t('请补充') + missing.map(label).join('、') + '。');
      if (!access && plan.canAllowWrites && intent !== 'test')
        lines.push(t('这个连接在 SoduWork 中只读，还是允许读写？也可以指定各项操作的范围。'));
      if (needScope) lines.push(t(access === 'write'
        ? '允许新增和修改哪些资源？可直接说资源名称，也可以明确说“全部资源”。'
        : '请说明允许的操作和范围，例如“新增范围=orders 修改范围=items”。未指定的操作保持关闭。'));
      if (checkExtra) lines.push(t('连接串中有未应用的参数。请补充需要的设置，或回复“忽略额外参数”。'));
      if (missing.some(item => item.secret)) lines.push(t('配置回复在本机处理，不进入模型对话。'));
      if (intent === 'ask' || !hint && !missing.length && !needScope && !checkExtra && access)
        lines.push(t('要只测试连接，还是测试后保存？'));
      return prompt(plan.name + '\n' + lines.filter(Boolean).join('\n'));
    }
    function reply(text) {
      if (checkExtra && /^(?:忽略额外参数|忽略其他参数|忽略未应用的参数)$/.test(text)) {
        checkExtra = false;
        return update({});
      }
      const single = missing.length === 1 && intent !== 'ask' && (access || !plan.canAllowWrites || intent === 'test') &&
        !needScope && !checkExtra ? missing[0] : undefined;
      const edit = /^修改配置[\s，,：:]+(\S[\s\S]*)$/.exec(text);
      const context = { plan, values, field: edit ? undefined : single };
      const parse = global.SoduWorkConnectorSetupLanguage.parse;
      const apiKey = plan.setup.auth?.apiKey;
      // Only a labeled key may carry a trailing restriction. A key cannot
      // turn a test into a save, even if it ends in an affirmative command.
      const restrictIntent = apiKey && (choice => {
        if (intent !== 'test' && choice !== 'save') intent = choice;
      });
      if (apiKey && (single?.key === apiKey || pendingPassword) && !edit) {
        if (pendingPassword) {
          const answer = global.SoduWorkConnectorSetupLanguage.intentTail(text);
          if (answer.intent) restrictIntent(answer.intent);
          text = answer.text;
        }
        const basic = parse(text, context);
        if (basic?.values?.[plan.setup.user]) return update(basic);
        if (basic?.needsPassword) {
          if (basic.fresh || Object.keys(basic.values).length) return ask(invalid);
          // Keep the labeled reply local until the one-shot password reader
          // can bind it to both the challenged endpoint and the supplied user.
          pendingPassword = () => parse(text, { plan, values })?.takePassword;
          return update({ intent: basic.intent });
        }
        const parts = global.SoduWorkConnectorSetupConversation.parts(text, [field(apiKey)],
          pendingPassword ? undefined : single, restrictIntent);
        if (pendingPassword && !parts.length) return basic && !basic.invalid ? update(basic) : ask(invalid);
        if (!parts.length || /\s/.test(parts[0][1])) return ask('请核对凭据的格式。');
        pendingPassword = undefined;
        return update({ credentials: { [apiKey]: parts[0][1] } });
      }
      // A lone credential is opaque, even when the password reads like an edit.
      const opaque = single && (single.secret || single.key === plan.setup.auth?.password);
      if (edit) text = edit[1];
      let delta = (opaque && !edit ? undefined : correction(text)) ?? parse(text, context);
      if (!delta && needScope && access === 'write' && !missing.length && !/[*@=\s]/.test(text))
        delta = parse('写入范围=' + text, { plan, values });
      if (!delta) {
        const extra = plan.credentialFields(values, tls).filter(item =>
          item.key === plan.setup.tls?.ca || item.key === plan.setup.auth?.apiKey);
        const parts = global.SoduWorkConnectorSetupConversation.parts(text, extra,
          extra.find(item => item.key === context.field?.key), restrictIntent);
        if (parts.length) delta = { credentials: Object.fromEntries(parts.map(([item, value]) => [item.key, value])) };
      }
      if (!delta || delta.invalid) {
        if (!opaque || edit) {
          const restriction = global.SoduWorkConnectorSetupLanguage.restriction(text);
          if (restriction) intent = restriction;
        }
        revision++;
        return ask(delta?.invalid || invalid);
      }
      return update(delta);
    }
    async function refresh(writes, name, turn) {
      const old = plan;
      flow.busy('正在核对连接配置…', true);
      old.cancel();
      const next = await preparePlan(writes, name);
      if (!current(turn) || next.question || next.managed || next.oauth || next.database !== old.database ||
          next.allowWrites !== writes || next.target !== old.target ||
          JSON.stringify(next.setup) !== JSON.stringify(old.setup) ||
          options.dependency && next.name !== options.dependency.name) {
        next.cancel?.();
        return false;
      }
      plan = next;
      replace(next);
      preferred = name;
      return true;
    }
    function credentials() {
      if (pendingPassword) return [field(plan.setup.user)];
      const fields = plan.credentialFields(values, tls);
      const { auth, tls: transport } = plan.setup;
      const caNeeded = tls && transport?.mode === 'disable' && !config().tlsEnabled(plan.setup, values);
      const requested = authChallenge && (auth.apiKey && !values[plan.setup.user] ? auth.apiKey : auth.password);
      return fields.filter(item => (item.required || item.key === transport?.ca && caNeeded ||
        item.key === requested || needsPassword && item.key === auth?.password) && !values[item.key]);
    }
    function applyScopes(delta) {
      const granted = delta.scopes || {};
      if (delta.access && delta.access !== access) clearScopes();
      access = delta.access || access;
      if (!access && granted.WRITE_SCOPE) access = 'write';
      if (!access && changes.some(key => granted[key])) access = 'custom';
      if (access === 'read') clearScopes();
      if (granted.WRITE_SCOPE && access !== 'write' || changes.some(key => granted[key]) && access !== 'custom')
        return '请明确使用只读、常用读写或自定义权限，并说明相应的范围。';
      const requested = { ...granted };
      if (!plan.querySql && (values.SQL_QUERY_TABLES || granted.SQL_QUERY_TABLES) &&
          ['mysql', 'postgres'].includes(plan.database))
        return '自定义 SQL 需要独立的只读连接。请改为只读，或回复“关闭自定义 SQL”。';
      if (granted.WRITE_SCOPE) {
        delete requested.WRITE_SCOPE;
        for (const key of common) requested[key] = granted.WRITE_SCOPE;
      }
      for (const [key, value] of Object.entries(requested)) {
        if (![...changes, ...readKeys].includes(key) || !field(key) || !plan.accepts(field(key), value) ||
            key === 'SQL_QUERY_TABLES' && !plan.querySql) return '请核对资源范围或表名，当前连接不支持这个设置。';
      }
      Object.assign(values, requested);
      if (values.SQL_QUERY_TABLES && !scopes.acceptsQueryTables(values.SQL_QUERY_TABLES, values.READ_TABLES, plan.database))
        return '读取范围须包含自定义 SQL 指定的表。';
    }
    async function update(delta, initial = false) {
      const turn = ++revision;
      if (!flow.current()) return;
      if (delta.provider && delta.provider !== plan.database || delta.invalid) return ask(delta.invalid || mismatch);
      if (['test', 'wait', 'ask'].includes(delta.intent) || delta.intent === 'save' && intent !== 'wait')
        intent = delta.intent;
      // A connectivity probe does not need a persistent write grant. Keep
      // read selectors so the caller can still test a specific table.
      if (intent === 'test') {
        clearScopes();
        access = (delta.access || access) === 'read' ? 'read' : undefined;
        const selectors = Object.entries(delta.scopes || {}).filter(([key]) => readKeys.includes(key));
        delta = { ...delta, access: undefined, scopes: Object.fromEntries(selectors) };
      }
      checkExtra ||= !!delta.ignored;
      if (delta.tags?.length) tags = delta.tags;
      if (delta.clearTags) tags = [];
      if (delta.revoke) {
        delete values[delta.revoke];
        if (changes.includes(delta.revoke) && (access === 'write' || access === 'custom')) {
          // Do not let the previous combined write mode restore a removed operation.
          access = changes.some(key => values[key]) ? 'custom' : 'read';
        }
      }
      const incoming = delta.values || {};
      const roles = roleKeys();
      const bound = plan.fields.some(item => item.secret && values[item.key]);
      const changed = roles.some(key => Object.hasOwn(incoming, key) &&
        !(pendingPassword && key === plan.setup.user && !values[key]) &&
        (values[key] || bound && (key !== plan.setup.database || field(key)?.default)) &&
        (values[key] || field(key)?.default) !== incoming[key]);
      const newAccount = delta.fresh && !initial;
      const changedTransport = (bound || pendingPassword) && tls !== undefined && delta.tls !== undefined && delta.tls !== tls;
      if (newAccount || changed || changedTransport) {
        authChallenge = false;
        pendingPassword = undefined;
        for (const item of plan.fields) if (newAccount || item.secret || readKeys.includes(item.key)) delete values[item.key];
        clearScopes();
        if (newAccount) access = tls = undefined;
      }
      if (delta.fresh || delta.name || intent === 'test' || Object.keys(incoming).length || delta.takePassword)
        awaitingChoice = false;
      if (awaitingChoice) {
        const options = [...plan.existing.map(reuseAction), { id: 'new', label: '新增连接', run: () => {
          awaitingChoice = false;
          return update(delta);
        } }];
        return flow.ask('要复用已有连接，还是新增一个？', '', options);
      }
      let desiredAccess = delta.access || access;
      if (!desiredAccess && delta.scopes?.WRITE_SCOPE) desiredAccess = 'write';
      if (!desiredAccess && changes.some(key => delta.scopes?.[key])) desiredAccess = 'custom';
      const writes = desiredAccess === 'write' || desiredAccess === 'custom';
      if (writes && !plan.canAllowWrites) return ask('当前连接没有可选的写入操作。');
      const name = options.dependency ? undefined : delta.name || preferred;
      if (writes !== plan.allowWrites || name !== preferred || !collecting) {
        try {
          if (!await refresh(writes, name, turn)) return current(turn) && stop(mismatch);
        } catch { return current(turn) && stop(mismatch); }
        collecting = true;
      }
      if (!current(turn)) return;
      let hint;
      for (const [key, value] of Object.entries(incoming)) {
        if (!roles.includes(key) || !field(key) || !plan.accepts(field(key), value)) {
          delete values[key];
          hint = key === plan.setup.port ? '端口应为 1 到 65535 之间的整数。' : '请核对连接信息的格式。';
        } else values[key] = value;
      }
      const setup = plan.setup;
      if (setup.tls) {
        const apply = transport(plan, values);
        tls = delta.tls ?? tls ?? (setup.tls.mode === 'scheme' ? config().tlsEnabled(setup, values) : true);
        if (apply) apply(tls);
        else if (delta.tls !== undefined && config().tlsEnabled(setup, values) !== tls)
          hint = '当前地址不支持所选的 TLS 设置。';
      }
      const key = setup.auth?.password;
      if (pendingPassword && values[setup.user]) {
        if (!delta.takePassword) delta = { ...delta, needsPassword: true, takePassword: pendingPassword() };
        pendingPassword = undefined;
      }
      if (delta.needsPassword || delta.takePassword) {
        const password = !hint && delta.takePassword?.(plan, values, key);
        if (password && plan.acceptsCredential(key, password)) {
          values[key] = password;
          needsPassword = false;
        } else {
          if (key) delete values[key];
          needsPassword = true;
          hint ||= '请先提供连接目标和账号，再补充对应密码。';
        }
      }
      for (const [key, secret] of Object.entries(delta.credentials || {})) {
        if (!plan.acceptsCredential(key, secret)) hint = '请核对凭据的格式。';
        else values[key] = secret;
      }
      const issue = applyScopes(delta);
      if (!plan.canAllowWrites) access = 'read';
      if (writes && !plan.splitDataScopes && !plan.fields.some(item => scopes.isScope(item.key))) {
        if (desiredAccess === 'custom') return ask('此版本不支持按操作设置资源范围。');
      }
      needScope = writes && plan.fields.some(item => scopes.isScope(item.key)) &&
        !(access === 'write' ? common.every(key => values[key]) : changes.some(key => values[key]));
      missing = [...plan.fields.filter(item => !item.secret && item.required && !item.default && !values[item.key]),
        ...credentials()];
      if (issue || hint || missing.length || needScope || checkExtra || intent === 'ask' || !access && intent !== 'test' ||
          options.localOnly && initial) return ask(issue || hint);
      return execute(turn);
    }
    async function execute(turn) {
      collecting = false;
      const task = plan.task;
      const apply = action => task.apply({ requestId: global.crypto.randomUUID(),
        expectedRevision: task.status().revision, action, values, tags });
      prompt(t('正在测试连接…') + ' ' + t('可直接修改配置或回复“取消”。'));
      const verified = await apply('probe');
      if (!current(turn)) return;
      if (!verified.ok) {
        if (verified.state === 'expired') return stop(service.errorMessage(verified));
        const auth = plan.setup.auth;
        // A needs_auth response may also mean the account cannot run the
        // probe. Never discard an existing credential or ask for it again.
        if (verified.code === 'dbAuth' && ['acl', 'alternative'].includes(auth?.mode) &&
            !values[auth.password] && !values[auth.apiKey]) {
          authChallenge = true;
          missing = credentials();
          if (missing.length) return ask();
        }
        return ask([service.errorMessage(verified) || t('测试未通过，请检查连接信息。'), t(retryHint)].join(' '));
      }
      if (intent === 'test') return flow.finish(testLabel(verified), t('仅测试，未保存连接。'), true);
      if (intent === 'wait') {
        const confirm = () => flow.prompt(testLabel(verified) + '\n' +
          t('尚未保存。回复“确认保存”后保存并启用，或回复“不保存”。也可以修改配置。'), text => {
          if (!current(turn)) return;
          const answer = text.trim().replace(/[。.!！]$/, '');
          const choice = global.SoduWorkConnectorSetupLanguage.option(answer);
          if (choice?.length === answer.length && choice.key === 'access' && choice.value === access) return confirm();
          if (choice?.length === answer.length && choice.key === 'intent') {
            if (choice.value === 'save') return save(++revision, apply, verified);
            if (choice.value === 'test') return flow.finish(testLabel(verified), t('仅测试，未保存连接。'), true);
            return confirm();
          }
          return reply(text);
        });
        return confirm();
      }
      return save(turn, apply, verified);
    }
    async function save(turn, apply, verified) {
      flow.busy('正在保存并启用连接…');
      const result = await apply('save');
      if (!current(turn)) return;
      if (!result.ok) return flow.finish(service.errorMessage(result) || '未能确认保存结果，请重新核对。',
        '', false, undefined, result.state);
      flow.finish('已保存并启用', [plan.name, testLabel(verified),
        values.SQL_QUERY_TABLES && t('自定义 SQL 仅可查询指定表。'),
        plan.allowWrites && t('实际写入权限由数据库账号和调用方决定。'),
        result.tagsSaved === false && t('连接已保存，标签未保存，请更新 Hub 后重试。'),
        !result.available && t('管理员尚未开放 mcp-tools，当前暂不可用。')].filter(Boolean).join(' · '), true, result.id);
    }
    flow.onDispose(() => { revision++; pendingPassword = undefined; });
    return update(input || {}, true);
  }
  global.SoduWorkConnectorDatabaseConversation = Object.freeze({ start });
})(window);
