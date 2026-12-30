/* Renderer-only database setup. Interpret one answer, never serialize a prompt
 * or send a secret to a model. The reviewed template still validates all fields. */
(function (global) {
  'use strict';

  const scopeLabels = {
    WRITE_SCOPE: '写入范围|读写范围',
    DATA_INSERT_SCOPE: '新增范围|插入范围',
    DATA_UPDATE_SCOPE: '修改范围|更新范围',
    DATA_DELETE_SCOPE: '删除范围',
    SCHEMA_WRITE_SCOPE: '结构变更范围|结构范围',
    VERIFY_TABLE: '测试表|验证表',
    READ_TABLES: '读取范围|可读表',
    SQL_QUERY_TABLES: '自定义\\s*SQL\\s*表|SQL\\s*查询表',
  };
  const labels = {
    ...scopeLabels,
    host: '数据库主机|主机地址|主机名|主机|服务器地址|服务器|地址|IP地址|IP|hostname|host|url',
    port: '端口号|端口|port',
    user: '数据库用户|登录账号|用户名|用户|账号|帐号|账户|username|user|login',
    authDb: '鉴权数据库|认证数据库|认证库|authSource',
    database: '默认数据库名|数据库名称|数据库名|数据库|库名|库|文件路径|文件|路径|dbname|database|db',
    password: '数据库密码|密码|口令|password|passwd|pwd',
    name: '连接名称|连接名|名称|命名|名字|name',
  };
  const options = [
    ['access', 'read', /^(?:只读(?:模式)?|仅(?:查询|读取|只读)|只查询|read[ -]?only)/i],
    ['access', 'write', /^(?:读写(?:模式)?|可读写|(?:允许|开启|需要|启用)(?:读写|写入)|read[ -]?write)/i],
    ['access', 'custom', /^自定义(?:权限|范围|读写范围)?/],
    ['tls', true, /^(?:(?:开启|使用|启用|打开)\s*(?:TLS|SSL)|(?:TLS|SSL)\s*(?:[=：:]\s*)?(?:开启|启用|是|true|on))/i],
    ['tls', false, /^(?:(?:关闭|禁用|不用)\s*(?:TLS|SSL)|(?:TLS|SSL)\s*(?:[=：:]\s*)?(?:关闭|禁用|否|false|off))/i],
    ['intent', 'wait', /^(?:(?:等|待|需要|经过)?我(?:的)?确认(?:之后|以后|后)?(?:再|才)?保存(?:连接)?|wait for (?:my )?confirmation(?: before saving)?|ask me before saving)/i],
    ['intent', 'test', /^(?:(?:只|仅|先)?(?:(?:测试|验证)(?:一下)?|测一下|试试|试一下)(?:连接|连通性)?(?:不保存)?|(?:暂时|暂|先)?(?:不要|不用|不需要|不|别)(?:自动)?(?:保存|存储|存)(?:连接)?|test[ -]+only|(?:do not|don['’]t|never) (?:auto[ -]?)?save)/i],
    ['intent', 'retry', /^(?:重试|再试一次|重新测试|retry)/i],
    ['intent', 'save', /^(?:测试(?:通过)?后保存|测试并保存|(?:直接|确认|并)?保存(?:连接)?|save)/i],
    ['intent', 'ask', /^(?:[\u4e00-\u9fff]{0,20}(?:保存|存储|要不要存)[\u4e00-\u9fff]{0,12}|(?:should (?:I|we) |maybe )?save)[?？]?/i],
    ['fresh', true, /^(?:新增|新建|添加|创建)(?:一个)?(?:新)?(?:连接)?/],
    ['WRITE_SCOPE', '*', /^全部资源/],
  ];
  const separator = /^[\s,，。;；、!！]+/;
  const boundary = /^(?:$|[\s,，。;；、!！])/;
  const assignment = /^(?:[ \t]*(?:[:：=]|改成|改为|换成|换为|设置为|设成|设为|是|为|叫|is\b)[ \t]*|[ \t]+)/i;
  const prefix = /^(?:(?:请|麻烦)?(?:帮我|给我|为我|我想|我要)?再?(连接|接入|连上|添加|新增|创建|新建|配置|设置|(?:只|仅|先)?(?:测试|验证|测一下|试试))|connect\b(?: to\b)?)\s*(?:一个|我的)?\s*/i;
  const blocked = '请只指定一个连接目标，并明确要调整的配置。';
  const conflict = '同一项配置出现了不同的选择，请明确保留哪一个。';
  const wildcard = '请明确列出范围。如果确实需要全部，请输入“全部资源”。';
  const fail = invalid => ({ invalid, values: {}, tags: [] });

  function option(text) {
    const head = text.replace(/^(?:(?:权限|访问模式|模式)\s*(?:[:：=]|改成|改为|设置为|是|为)?\s*|改成|改为|换成|设为|请|并且|并)\s*/, '');
    for (const [key, value, pattern] of options) {
      const match = pattern.exec(head);
      if (!match) continue;
      const end = match[0].length + (head[match[0].length] === '.' ? 1 : 0);
      if (boundary.test(head.slice(end))) return { key, value, length: text.length - head.length + end };
    }
  }

  // A request to test first and then wait is one operation. An affirmative
  // save alongside a restriction is a conflict, never implicit consent.
  function mergeIntent(previous, next) {
    if (!previous || previous === next || previous === 'retry') return next;
    if (next === 'retry') return previous;
    if ([previous, next].includes('save')) return;
    return [previous, next].includes('ask') ? 'ask' : 'wait';
  }

  // Legacy parsers can skip words. Only recover restrictions from such input,
  // never permission to persist. Callers must keep opaque replies out of here.
  function restriction(text) {
    const command = prefix.exec(text.trimStart());
    let intent = /(?:测试|验证|测一下|试试)$/.test(command?.[1]) ? 'test' : undefined;
    let consumed = 0;
    for (const match of text.matchAll(/[^\s，,。;；、!！]+/g)) {
      if (match.index < consumed) continue;
      const choice = option(text.slice(match.index));
      if (choice?.key === 'intent' && choice.value !== 'retry') {
        consumed = match.index + choice.length;
        intent = mergeIntent(intent, choice.value);
        if (!intent) return 'ask';
      }
    }
    return intent === 'save' ? undefined : intent;
  }

  // Only a labeled paste can include a trailing instruction. Keep the scan
  // linear even when a paste has many repeated commands and an unknown tail.
  function intentTail(text) {
    let start, end = 0, intent;
    for (const gap of text.matchAll(/[\s,，。;；、]+/g)) {
      if (gap.index < end) continue;
      const offset = gap.index + gap[0].length;
      const choice = option(text.slice(offset));
      if (choice?.key !== 'intent' || choice.value === 'retry') continue;
      if (end !== gap.index || !intent) {
        start = gap.index;
        intent = undefined;
      }
      intent = mergeIntent(intent, choice.value) || 'ask';
      end = offset + choice.length;
    }
    return intent && !text.slice(end).replace(separator, '') ? { text: text.slice(0, start), intent } : { text };
  }

  function fieldLabel(text, keys) {
    const source = text.replace(/^(?:请)?(?:帮我)?把\s*/, '');
    if (/^叫(?:做|作)?/.test(source)) return { role: 'name', rest: source.replace(/^叫(?:做|作)?\s*/, '') };
    for (const [role, pattern] of keys) {
      const key = pattern.exec(source);
      if (!key) continue;
      const tail = source.slice(key[0].length);
      const join = assignment.exec(tail);
      if (join) return { role, rest: tail.slice(join[0].length) };
    }
  }

  function fieldsFor(setup) {
    const roles = { host: setup?.host, port: setup?.port, user: setup?.user, database: setup?.database,
      authDb: setup?.authDb, password: setup?.auth?.password };
    if (setup?.tls?.mode === 'scheme') roles.host = setup.tls.key;
    const keys = Object.entries(labels).map(([role, label]) => {
      const key = Object.hasOwn(scopeLabels, role) ? role : roles[role];
      return [role, new RegExp('^(?:' + (key ? key + '|' : '') + label + ')', 'i')];
    });
    return { roles, keys };
  }

  // In passwords and file paths keep punctuation, spaces and hashes until an
  // explicit next field or option. Never derive names or tags from the tail.
  function token(text, role, keys) {
    const quoted = /^(?:"([^"\r\n]*)"|'([^'\r\n]*)'|“([^”\r\n]*)”|「([^」\r\n]*)」)/.exec(text);
    if (quoted && boundary.test(text.slice(quoted[0].length)))
      return { value: quoted.slice(1).find(value => value !== undefined), rest: text.slice(quoted[0].length) };
    if (/^["'“「]/.test(text)) return { value: '', rest: '' };
    if (Object.hasOwn(scopeLabels, role)) {
      // A comma can separate either table names or the next labeled field.
      let end = /^[^\s,，。;；、]+/.exec(text)?.[0].length || 0;
      while (end) {
        const next = /^[ \t]*[,，、][ \t]*([^\s,，。;；、]+)/.exec(text.slice(end));
        if (!next) break;
        const tail = text.slice(end + next[0].length - next[1].length);
        if (option(tail) || fieldLabel(tail, keys) || /[=：]/.test(next[1])) break;
        end += next[0].length;
      }
      return { value: text.slice(0, end).replace(/[ \t]*[,，、][ \t]*/g, ','), rest: text.slice(end) };
    }
    if (role !== 'password' && role !== 'file') {
      const value = /^[^\s,，。;；、]+/.exec(text)?.[0] || '';
      return { value, rest: text.slice(value.length) };
    }
    for (const gap of text.matchAll(/[\s,，。;；、]+/g)) {
      const rest = text.slice(gap.index + gap[0].length);
      if (/[\r\n]/.test(gap[0]) || gap.index && (option(rest) || fieldLabel(rest, keys) ||
          /^[\w\u4e00-\u9fff]+\s*[:：=]/.test(rest))) return { value: text.slice(0, gap.index), rest };
    }
    return { value: text, rest: '' };
  }

  function parse(text, { templateKey, plan, values = {}, field } = {}) {
    if (typeof text !== 'string' || text.length > 50000 || !text.trim()) return;
    const db = global.SoduWorkDatabaseInput;
    const tagsApi = global.SoduWorkConnectorTags;
    const selected = plan?.database || String(templateKey || '').replace(/^connector-/, '');
    const setupFor = key => plan?.database === key ? plan.setup :
      key && global.SoduWorkConnectorConfig.setup({ key: 'connector-' + key });
    const asked = typeof field === 'string' ? field : field?.key;
    const result = { values: Object.create(null), tags: [], uri: false, ignored: false };
    let rest = text.trim();
    let password;
    if (asked && asked === setupFor(selected)?.auth?.password &&
        !fieldLabel(rest, fieldsFor(setupFor(selected)).keys) &&
        !/(?:^|[\s，,；;、])(?:数据库密码|密码|口令|(?:\w+_)?password|passwd|pwd)[ \t]*(?:[:：=]|改成|改为|是|为|is\b)/i.test(rest)) {
      // An unlabeled password can resemble an access mode, a URI, or a service name.
      // Never reinterpret it as an operation, a new destination or a tag.
      password = text;
      rest = '';
    }
    const command = prefix.exec(rest);
    const head = rest.slice(command?.[0].length || 0);
    const id = /^「?([a-z][\w-]{0,62})」?(?:数据库|连接器)?(?=$|[\s，,；;、：]|:(?!\/\/))/i.exec(head);
    const named = id && tagsApi.service(id[1], { atStart: true, atEnd: true });
    let provider = named || selected;
    if (named && setupFor(named)?.kind !== 'database') return;
    if (named && selected && named !== selected) return fail(blocked);
    if (named) {
      rest = head.slice(id[0].length).replace(/^[：:]/, '').trimStart();
      const hashtags = /^(?:#(?:\[[^\]\r\n]+\]|[\p{L}\p{N}_.-]+)(?:[ \t]+|$|(?=[\r\n,，])))+/u.exec(rest);
      if (hashtags) {
        result.tags = tagsApi.safe(tagsApi.hashtags(hashtags[0]));
        rest = rest.slice(hashtags[0].length);
      }
    }

    // Delegate URI, JDBC and compact credentials to the existing single-target
    // parser. A suffix may specify policy, never a second address or login.
    const body = (named ? rest : head).replace(separator, '');
    const endpoint = setupFor(provider)?.tls?.mode === 'scheme';
    const address = !endpoint && !/^(?:password|passwd|pwd|\w+_password):/i.test(body) &&
      /^(?:(?:url\s*[:：=]\s*)?((?:jdbc:)?[a-z][\w.+-]*:\/\/[^\s，。；、]+)|([\w.-]+:(?!\/\/)[^\s，。；、]+@[^\s，。；、]+))/i.exec(body);
    if (named || address) {
      if (/^(?:新增|新建|添加|创建)$/.test(command?.[1])) result.fresh = true;
      if (/(?:测试|验证|测一下|试试)$/.test(command?.[1])) result.intent = 'test';
    }
    if (address) {
      const raw = address[1] || address[2];
      const reader = plan?.databaseInput || db;
      const input = db.privatePaste(raw, provider) || address[1] && reader.read(raw, provider);
      if (!input || provider && input.provider !== provider) return;
      provider = input.provider;
      Object.assign(result.values, input.values);
      if (input.takePassword) result.takePassword = input.takePassword;
      result.uri = input.uri;
      result.ignored = input.ignored;
      rest = body.slice(address[0].length);
      if (/^(?:rediss|mongodb\+srv):\/\//i.test(raw)) result.tls = true;
    }
    const setup = setupFor(provider);
    if (provider && setup?.kind !== 'database') return;
    const { roles, keys } = fieldsFor(setup);
    const expected = asked && Object.keys(roles).find(role => roles[role] === asked);
    for (let count = 0; (rest = rest.replace(separator, '')); count++) {
      if (count > 40) return fail(blocked);
      if (rest === '*') return fail(wildcard);
      const label = fieldLabel(rest, keys);
      const choice = !label && option(rest);
      if (choice) {
        const { key, value, length } = choice;
        const target = key === 'WRITE_SCOPE' ? (result.scopes ||= Object.create(null)) : result;
        if (key === 'intent') {
          result.intent = mergeIntent(result.intent, value);
          if (!result.intent) return fail(conflict);
        } else {
          if (key in target && target[key] !== value) return fail(conflict);
          target[key] = value;
        }
        rest = rest.slice(length);
        continue;
      }
      let role = label?.role;
      if (!role && !address && !count) {
        if (expected) role = expected;
        else if (endpoint && /^https?:\/\//.test(rest)) role = 'host';
        else if (setup?.auth?.mode === 'file' && /^(?:["“「']?(?:\/|[A-Za-z]:[\\/]))/.test(rest)) role = 'database';
        else if (/^(?:[\w.-]+:\d+|(?:\d{1,3}\.){3}\d{1,3}|localhost|[\w.-]+\.[a-z]{2,})(?:$|[\s，,；;、])/i.test(rest)) role = 'host';
      }
      const scope = Object.hasOwn(scopeLabels, role);
      if (!role || !provider && !scope) return;
      if (address && role !== 'name' && !scope && (result.takePassword || ['host', 'port'].includes(role))) return;
      const kind = role === 'database' && setup.auth?.mode === 'file' ? 'file' : role;
      const answer = !label && expected ? { value: text, rest: '' } : token(label?.rest ?? rest, kind, keys);
      rest = answer.rest;
      let value = answer.value;
      if (!value || /[\x00\r\n]/.test(value)) return fail(blocked);
      if (role === 'password') {
        if (password || !roles.password) return fail(blocked);
        password = value;
        continue;
      }
      if (value.length > 512 || global.CreationCredentials.contains(value) ||
          global.CreationCredentials.sensitiveSubmission(value)) return fail(blocked);
      if (scope) {
        if (value.includes('*')) return fail(wildcard);
        if (value === '全部资源') {
          if (!role.endsWith('_SCOPE')) return fail(wildcard);
          value = '*';
        }
        result.scopes ||= Object.create(null);
        if (role in result.scopes) return fail(conflict);
        result.scopes[role] = value;
        continue;
      }
      if (role === 'name') {
        if (result.name || !tagsApi.safe([value]).length) return fail(blocked);
        result.name = value;
        continue;
      }
      const key = roles[role];
      if (!key || Object.hasOwn(result.values, key)) return fail(blocked);
      if (/^(?:未知|不知道|不清楚|不确定|待补|稍后补充|默认)$/.test(value)) continue;
      if (role === 'host' && endpoint) {
        if (!global.SoduWorkConnectorConfig.endpointAllowed(setup, value)) return fail(blocked);
        const secure = value.startsWith('https://');
        if ('tls' in result && result.tls !== secure) return fail(conflict);
        result.tls = secure;
      }
      if (role === 'host' && setup.port) {
        const pair = /^([\w.-]+|\[::1\]):(\d+)$/.exec(value);
        if (pair) {
          if (Object.hasOwn(result.values, setup.port)) return fail(blocked);
          value = pair[1] === '[::1]' ? '::1' : pair[1];
          result.values[setup.port] = pair[2];
        }
      }
      result.values[key] = value;
    }
    if (!provider && !result.intent && !result.fresh && !result.access && !result.scopes && result.tls === undefined) return;
    if (result.scopes) Object.freeze(result.scopes);
    if (provider) result.provider = result.requested = provider;
    if (result.fresh) result.intent ||= 'add';
    if (setup?.srv && result.values[setup.host] && !address) result.values[setup.srv] = 'false';
    if (password) {
      const target = result.fresh ? result.values : { ...values, ...result.values };
      result.takePassword = db.passwordReader(provider, setup, target, password);
      if (!result.takePassword) result.needsPassword = true;
    }
    Object.freeze(result.values);
    return Object.freeze(result);
  }

  global.SoduWorkConnectorSetupLanguage = Object.freeze({ parse, option, mergeIntent, restriction, intentTail });
})(window);
