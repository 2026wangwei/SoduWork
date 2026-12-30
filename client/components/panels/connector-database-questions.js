/* These answers configure a new connection. Only the normal probe and
   confirmation flow can enable it, and each write needs its own approval. */
(function (global) {
  'use strict';
  const t = text => global.SoduWorkI18n?.translateText?.(text) || text;
  const join = (...items) => items.filter(Boolean).join(' · ');
  const operations = Object.freeze({
    DATA_INSERT_SCOPE: '新增记录',
    DATA_UPDATE_SCOPE: '修改记录',
    DATA_DELETE_SCOPE: '删除记录',
    SCHEMA_WRITE_SCOPE: '结构变更',
  });
  const common = ['DATA_INSERT_SCOPE', 'DATA_UPDATE_SCOPE'];

  function access(flow, plan, tags, done) {
    const options = [
      ...(plan.tools.length ? [{ value: 'read', label: t('只读') }] : []),
      { value: 'write', label: t('常用写入'), description: t('允许新增和修改记录，不含删除和结构变更。') },
      { value: 'custom', label: t('自定义权限'), description: t('逐项选择操作和资源范围。') },
    ];
    return flow.questions({ questions: [{
      key: 'access', type: 'select', required: true, options,
      label: join(plan.name, t('需要哪些权限？')),
      description: join(tags, [plan.qualityNote, t('仅限制 SoduWork 中的 Agent，不改变数据库账号权限。每次写入仍需确认。')].filter(Boolean).join(' ')),
    }] }, answer => {
      if (!options.some(item => item.value === answer.access)) return flow.cancel();
      return done(answer.access);
    });
  }

  function scopes(flow, plan, mode, done) {
    const fields = Object.keys(operations).map(key => plan.fields.find(field => field.key === key))
      .filter(field => field && (mode === 'custom' || common.includes(field.key)));
    if (!plan.splitDataScopes || !plan.allowWrites || fields.length < (mode === 'custom' ? 3 : 2) ||
        fields.some(field => field.secret || field.default || !field.pattern)) return flow.cancel();
    // Reserved option values cannot collide with literal resource names like
    // "all". A free-form answer can only provide a validated list of names.
    function validateReply(value) {
      if (!value || /[*@]/.test(value) || !fields.every(field => plan.accepts(field, value)))
        return '请按示例填写资源名称。授权全部资源时，请点选“全部资源”。';
    }
    function question(key, title, field) {
      return {
        key, type: 'select', required: true, allowCustom: true,
        label: join(plan.name, t(title)),
        description: [t('直接输入名称或键前缀，多个用逗号分隔。'),
          field.example && t('例如') + ' ' + field.example].filter(Boolean).join(' '),
        options: [
          { value: '@none', label: t(mode === 'custom' ? '不允许' : '返回权限选择') },
          { value: '@all', label: t('全部资源') },
        ],
      };
    }
    const questions = mode === 'custom'
      ? fields.map(field => question(field.key, field.label, field))
      : [question('targets', '新增和修改记录的范围', fields[0])];
    return flow.questions({ questions, validateReply }, answers => {
      const selected = Object.create(null);
      for (const field of fields) {
        const value = answers[mode === 'custom' ? field.key : 'targets'];
        if (value === '@none') continue;
        if (value !== '@all' && validateReply(value)) return flow.cancel();
        selected[field.key] = value === '@all' ? '*' : value;
      }
      return done(selected);
    });
  }

  function queryTables(flow, plan, values, done) {
    const field = plan.fields.find(item => item.key === 'SQL_QUERY_TABLES');
    if (!plan.querySql || !field) return flow.cancel();
    function validateReply(value) {
      if (!plan.accepts(field, value) ||
          !global.SoduWorkConnectorConfig.databaseScopes.acceptsQueryTables(value, values.READ_TABLES, plan.database))
        return '请填写读取范围内的普通表名，最多 64 个，不支持 * 或系统表。';
    }
    return flow.questions({ questions: [{
      key: field.key, type: 'select', required: true, allowCustom: true,
      label: join(plan.name, t('允许自定义 SQL 查询哪些表？')),
      description: [plan.database !== 'sqlite' && t('请使用独立的只读数据库账号。'),
        t('输入普通表名，例如 orders,products。自定义 SQL 只能读取这些表。其他读取工具的范围请另行设置。'),
        plan.database === 'postgres' && t('默认使用 public，也可以填写 schema.表名。')].filter(Boolean).join(' '),
      options: [{ value: '@none', label: t('关闭自定义 SQL') }],
    }], validateReply }, answers => {
      const value = answers[field.key];
      if (value === '@none') return done('');
      if (validateReply(value)) return flow.cancel();
      return done(value);
    });
  }

  function summary(values) {
    return Object.keys(operations).filter(key => values[key]).map(key =>
      t(operations[key]) + ' (' + t(values[key] === '*' ? '全部资源' : '指定资源') + ')').join(', ');
  }

  global.SoduWorkDatabaseQuestions = Object.freeze({ access, scopes, queryTables, summary });
})(window);
