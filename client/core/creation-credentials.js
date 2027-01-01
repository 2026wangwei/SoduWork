/* Shared early warning for creator inputs. Never return a matched credential. */
(function (root) {
  'use strict';
  const credential = /(?:\b(?:sk-[\w-]{16,}|gh[pousr]_[\w]{20,}|github_pat_[\w]{20,}|glpat-[\w-]{16,}|AKIA[A-Z0-9]{16}|eyJ[\w-]{10,}\.[\w-]{8,}\.[\w-]{8,})|-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|\b(?:https?|postgres(?:ql)?|mysql|redis|mongodb(?:\+srv)?):\/\/[^\s/:@]+:[^\s/@]+@)/i;
  // A delimiter can be the first character of an opaque password. Preserve
  // that signal even when the usual token scanner would stop immediately.
  const assignment = /(?:(?<![\w-])(?:[\w-]+[_-])?(?:(?:api|mcp)[ _-]?key|pgpassword|password|passwd|pass|pwd|auth|(?:access|auth|refresh|id|bot)?[_-]?token|(?:client[_-]?)?secret|private[_-]?key|authorization|cookie)\b|密码|口令|密钥|令牌)["']?\s*[:=：]\s*["']?(?:(?:Bearer|Basic)\s+)?([^\s"'<>;,}\]]+|[<>;,}\]])/gi;
  const passwordField = /^(?:(?:[\w-]+[_-])?(?:pgpassword|password|passwd|pass|pwd)\b|密码|口令)/i;
  const setupContext = /连接|接入|连上|授权|配置|插件|技能|\b(?:connect|connector|jdbc|mcp|plugin|skill)\b/i;
  const databaseAddress = /\b(?:jdbc:[a-z][\w.+-]{0,63}:(?:\/\/)?|[a-z][\w.+-]{0,63}:\/\/)([^\s<>`，。！？、]+)/gi;
  // A partial or unsupported address must still stay out of drafts and chat.
  // Do not require a valid port, path or query to recognize private userinfo.
  const compactPrefix = /(?<![\w.-])(?!(?:url:)?jdbc:[\w.+-]+:\/\/|url:[\w.+-]+:\/\/)[\w.-]+:(?!\/\/)/i;
  function hasCompactCredential(value, html = false) {
    if (!value.includes('@')) return false;
    // Never join an inline style and the email address in the next text node.
    const tokens = html ? /[^\s<>]+/g : /\S+/g;
    for (const [token] of value.matchAll(tokens)) {
      if (!token.includes('@')) continue;
      if (html && /^href=["']?mailto:[\w.+-]+@[\w.-]+["']?$/i.test(token)) continue;
      const prefix = compactPrefix.exec(token);
      if (prefix && token.indexOf('@', prefix.index + prefix[0].length + 1) >= 0) return true;
    }
    return false;
  }
  const databaseSecret = /^(?:pass(?:word[123]?|wd)?|pwd|(?:ssl|sslkey|keystore|truststore)password|(?:(?:access|auth|refresh|id)[_-]?)?token|(?:api|private)[_-]?key|(?:client[_-]?)?secret|authorization)=./is;
  // Decode ASCII option names and delimiters even if another escape is malformed.
  const unescapeAscii = text => text.replace(/%([0-7][\da-f])/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  function hasDatabaseCredential(address) {
    // Redis permits an empty username. Handle account-only URLs separately from passwords.
    const authority = unescapeAscii(address.split(/[/?#]/, 1)[0]);
    const at = authority.lastIndexOf('@');
    if (at >= 0 && /:./s.test(authority.slice(0, at))) return true;
    // Split before decoding so an escaped separator can itself be the password.
    for (const option of address.split(/[?&;]/).slice(1)) {
      if (databaseSecret.test(unescapeAscii(option))) return true;
    }
    return false;
  }
  function sensitiveAddress(value) {
    if (typeof value !== 'string' || !value.includes(':')) return false;
    for (const [, address] of value.matchAll(databaseAddress)) {
      if (hasDatabaseCredential(address)) return true;
    }
    return false;
  }
  // Check documents for concrete database and account settings without
  // rejecting public protocol descriptions and ordinary HTTPS references.
  const databaseUri = /\b(?:jdbc:[\w.+-]{1,64}:|(?:postgres(?:ql)?|rediss?|mongodb(?:\+srv)?|mysql|clickhouse):\/\/)\S/i;
  const postgresEnv = /\bPG(?:HOST(?:ADDR)?|PORT|DATABASE|USER|PASSWORD)["']?\s*[:=：]\s*\S/i;
  function privateDocument(value, html = false) {
    return databaseUri.test(value) || postgresEnv.test(value) || hasCompactCredential(value, html) ||
      /(?:用户名|账号|帐号|数据库名|主机地址|\b(?:[a-z0-9]+_)*(?:username|user|login|dbname|host|hostname|client[_ -]?id))["']?\s*[:=：]\s*["']?(?!null\b|true\b|false\b|example\b|placeholder\b)[\p{L}\d_]/iu.test(value);
  }
  // Draft recovery and IPC run before (or without) the renderer's catalog.
  // Recognize concrete input even while the last field is still being typed.
  // Access words in ordinary discussion or in a public header are not a setup.
  const databaseStart = /^\s*(?:(?:(?:请|麻烦)?(?:帮我|给我|为我|我想|我要)?再?(连接|接入|连上|添加|新增|创建|新建|配置|设置|(?:只|仅|先)?(?:测试|验证|测一下|试试))|connect\b(?: to\b)?)\s*(?:(?:一个|我的)\s*)?)?「?(mysql|postgres(?:ql)?|pg|mongo(?:db)?|redis|sqlite|clickhouse|elasticsearch)」?(?:数据库|连接器)?(?=$|[\s，,；;、：]|:(?!\/\/))/i;
  const settingLabel = /(?:^|[\s,，;；、])(?:把)?(?:主机(?:地址|名)?|服务器(?:地址)?|地址|IP地址|端口号?|用户名?|登录账号|账号|帐号|账户|密码|口令|数据库(?:用户|主机|密码|名称|名)?|库名?|认证库|文件路径|文件|路径|host(?:name)?|ip|port|user(?:name)?|login|pwd|password|passwd|db|database|dbname|authSource|url|path)(?:[ \t]*(?:改成|改为|换成|换为|设置为|设为|设成|是|为|\bis\b)[ \t]*|[ \t]+)\S/iu;
  function localDatabaseInput(value, setup) {
    if (/(?:^|[\s,，;；、])(?:SQLITE_PATH|ES_URL|CH_URL)\s*[:=：]\s*\S/i.test(value)) return true;
    const start = databaseStart.exec(value);
    if (!start) return false;
    const body = value.slice(start[0].length).replace(/^[\s，,；;、：:]+/, '');
    if (!body) return /(?:测试|验证|测一下|试试)$/.test(start[1]);
    // A lone password assignment has no destination. The ordinary chat
    // redactor can hide it, while creator, file and draft checks stay strict.
    if (/^(?:密码|口令|password|passwd|pwd)[ \t]*[:=：][ \t]*(?:"[^"\r\n]+"|'[^'\r\n]+'|[^\s,，;；、]+)$/i.test(body)) return false;
    if (/(?:^|[\s,，;；、])[\p{L}\d_]{1,64}[ \t]*[:=：][ \t]*\S/u.test(body) ||
        /^https?:\/\/|^(?:[\w.-]+:\d+|(?:\d{1,3}\.){3}\d{1,3}|localhost|[\w.-]+\.[a-z]{2,})(?:$|[\s，,；;、])/i.test(body) ||
        /^sqlite$/i.test(start[2]) && /^["'“「]?(?:\/|[A-Za-z]:[\\/])/.test(body)) return true;
    // Standalone advice about permissions and TLS must stay ordinary chat.
    if (/[?？]|如何|怎么|什么|哪个|哪里|多少|步骤|教程|区别|是否|失败|报错|了吗/.test(body)) return false;
    if (settingLabel.test(body)) return true;
    if (!start[1] && !setup && !/^\s*connect\b/i.test(value)) return false;
    return /^(?:(?:(?:只读|读写|可读写)(?:模式)?|仅读取|仅查询|自定义权限|(?:启用|使用|打开|开启|关闭|禁用)\s*(?:TLS|SSL)|(?:只|仅|先)?测试|(?:确认|直接)?保存|全部资源)(?:$|[\s,，。;；、])|叫|命名为|权限(?:是|为)|\S{1,8}范围(?:是|为|\s))/i.test(body);
  }
  // The service setup parser can accept native provider keys before a
  // catalog is available. Treat their values as opaque, even placeholders.
  const serviceCommand = /^\s*(?:请|麻烦)?(?:帮我|给我|为我|我想|我要)?(?:(?:只|仅|先)?(?:测试|验证|测一下|试试)|连接|接入|连上|配置|新增|添加|connect\b(?: to\b)?)\s*「?[a-z][\w-]{0,62}」?(?:账号|连接器)?[\s，,]/i;
  const serviceSecret = /(?<![\w-])(?:(?:[a-z][\w-]{0,60}_)?(?:token|api_key)|[a-z][\w-]{0,60}_(?:pat|key|key_id|secret|secret_id|password|pem)|令牌|密钥)\s*[:=：是为]\s*\S/i;
  const nativeSecret = /\b(?:[a-z][\w-]{0,60}_(?:pat|token|access_key(?:_id)?|secret(?:_key|_id)?|private_key|api_key|password|ca_pem)|trello_key|elevenlabs_key)\s*(?:[:=：]|[是为](?!什么|否|如何|怎么|啥|用于|用来))\s*(?![<\s]|\$\{)\S/i;
  function serviceCredential(value) {
    return nativeSecret.test(value) || serviceCommand.test(value) && serviceSecret.test(value);
  }
  function configuration(value, setup = false) {
    if (typeof value !== 'string' || !value) return false;
    if (databaseUri.test(value) || postgresEnv.test(value) || localDatabaseInput(value, setup) || serviceCredential(value)) return true;
    // A pasted endpoint assignment stays local even before a creator is selected.
    // Limit this to literal fields so ordinary documentation links remain usable.
    if (/(?:^|[\s{,，;；、"])["']?(?:(?:[a-z0-9]+_)*(?:host(?:name)?|ip)|主机(?:名|地址)?|服务器地址)["']?[ \t]*[:=：][ \t]*["']?[\p{L}\d_[]/iu.test(value)) return true;
    if (!setup && !/^\s*(?:(?:请|麻烦)?(?:帮我|给我|为我|我想|我要)?再?(?:连接|接入|连上|配置|(?:新增|添加|创建|新建).{0,32}连接器)|connect\b)/i.test(value)) return false;
    return privateDocument(value) || /\b[a-z][\w.+-]{0,63}:\/\/|\b(?:\d{1,3}\.){3}\d{1,3}\b|[\w.-]{1,253}:\d{2,5}\b|[\w.+-]{1,128}@[\w.-]{1,253}\.[a-z]+/i.test(value) ||
      /(?:主机(?:名|地址)?|服务器地址|地址|端口号?|用户名?|账号|帐号|库名|数据库(?:名(?:称)?)?|租户|域名|\b(?:host(?:name)?|ip|port|user(?:name)?|account|login|dbname|database|db|endpoint|client[_ -]?id|url))["']?(?:\s*[：:=]\s*["']?[\p{L}\d_.@/-]|(?:\s*[为是]\s*|[ \t]+)["']?[\w.@/-])/iu.test(value) ||
      /\b[A-Z][A-Z0-9]+_[A-Z0-9_]+\s*[:=：]\s*\S/.test(value);
  }
  // A guide may contain literal or HTML-escaped credential placeholders.
  // Validate the complete label before skipping that one assignment.
  function placeholderLabel(text, match, html) {
    const escaped = html && match[1] === '&lt';
    if (!escaped && match[1] !== '<') return false;
    const start = match.index + match[0].length;
    const pattern = escaped ? /^;([^&<>\r\n]{1,64})&gt;(?=$|[\s"'<>;,}\]，。；、])/ :
      /^([^&<>\r\n]{1,64})>(?=$|[\s"'<>;,}\]，。；、])/;
    const label = pattern.exec(text.slice(start, start + 72))?.[1];
    if (!label) return false;
    return /^(?:YOUR[_-])?(?:(?:API|MCP|CLIENT|ACCESS|REFRESH)[_-])?(?:KEY|TOKEN|SECRET|PASSWORD|JWT)$/.test(label) ||
      /^(?:系统|应用|服务|用户|客户端|访问|登录|授权|最终用户|当前用户){0,3}(?:密钥|令牌|密码)$/.test(label) ||
      /^(?:(?:最终用户|当前用户|用户) )?[A-Za-z]{2,20} (?:JWT|令牌)$/.test(label);
  }
  // Only an unquoted, bare "token:" label can denote a type or a usage
  // counter. Keep scanning the rest of the message for actual assignments.
  function publicTokenExample(text, match) {
    if (!/^token[ \t]*[:：][ \t]*$/i.test(match[0].slice(0, -match[1].length))) return false;
    const before = text.slice(Math.max(0, match.index - 64), match.index);
    const value = match[1];
    if (/^string[。；，、]?$/.test(value))
      return /(?:类型(?:为|是)?|声明|\b(?:public|private|readonly))[ \t]*$/i.test(before);
    return /^\d{1,9}[。；，、]?$/.test(value) &&
      /(?:用量|消耗量|\btoken usage)[，,：: \t]*(?:例如|如|e\.g\.)[ \t]*$/i.test(before);
  }
  function detect(value, { ordinary = false, html = false, reference = false } = {}) {
    if (typeof value !== 'string' || !value) return false;
    if (credential.test(value) || /\b(?:ya29\.[\w.-]{16,}|GOCSPX-[\w-]{16,}|xox[baprs]-[\w-]{12,})/.test(value)) return true;
    if (serviceCredential(value) || setupContext.test(value) && hasCompactCredential(value, html)) return true;
    let blocked = false;
    const prose = value.replace(databaseAddress, (uri, address) => {
      if (hasDatabaseCredential(address)) blocked = true;
      // Skip a following query parameter when the password is empty.
      return uri.replace(/[?&;](?:password|passwd)=(?=[&;]|$)/gi, ' ');
    });
    if (blocked) return true;
    const setup = setupContext.test(value) || privateDocument(value, html);
    if (/(?:密码|口令|令牌|密钥|\b(?:api[_ -]?key|password|passwd|pwd|token|secret)\b)\s*[是为]\s*["']?(?!什么|否|如何|怎么|啥|用于|用来|一种|了|必需|可选)[^\s，,。；;!?？"']+/i.test(prose)) return true;
    // A bearer value can occur in the middle of a message. Keep protocol
    // headings and documentation placeholders usable in ordinary chat.
    for (const [, token] of prose.matchAll(/\bbearer\s+([\w./+=-]{12,})/gi)) {
      if (setup || !ordinary || !/^(?:authentication|authorization|your[_-][\w-]+)\.?$/i.test(token)) return true;
    }
    if (setup || !ordinary) {
      // A field on its own line or an explicit assignment is stronger evidence
      // than a word like "token" in public authorization instructions.
      if (/(?:^|[\s，,])(?:密码|密钥|令牌|口令)\s+["']?[a-z0-9_./+=-]{4,}/i.test(prose) ||
          /(?:^|[\s，,])(?:password|passwd|pwd|api[_ -]?key|token|secret)\s+["']?[\w./+=-]{4,}\s*$/im.test(prose) ||
          /\b(?:password|passwd|pwd|api[_ -]?key|token|secret)\s+is\s+["']?(?!(?:required|needed|optional|valid|invalid|expired)\b)[\w./+=-]{4,}/i.test(prose)) return true;
    }
    let configured;
    for (const match of prose.matchAll(assignment)) {
      const field = /(?:^|[\r\n{,])[ \t]*["']?$/.test(prose.slice(Math.max(0, match.index - 64), match.index));
      // The composer must keep even placeholder-like passwords local. In
      // documents, preserve explicit redaction syntax for public examples.
      const isPasswordField = passwordField.test(match[0]);
      if ((!ordinary || reference || !isPasswordField) && placeholderLabel(prose, match, html)) continue;
      if (ordinary && isPasswordField && (setup || field || (configured ??= configuration(value, true)))) return true;
      if (!setup && !field && publicTokenExample(prose, match)) continue;
      const valueText = match[1];
      if (setup && isPasswordField && !valueText.startsWith('$')) return true;
      if (/^(?:\$\{?[\w.-]+|null|true|false|none|undefined|redacted|x{3,}|\*+|your[_-][\w-]+|placeholder|example|bearer|basic)$/i.test(valueText)) continue;
      // Short passwords and keys are still private. Keep the conventional
      // single-letter placeholder in explanatory prose and public code samples.
      const literal = /["']$/.test(match[0].slice(0, -valueText.length)) || !/^[\w$.]+\(/.test(valueText);
      if (ordinary && !reference && literal && valueText.length < 4 &&
          !(valueText === 'x' && /(?:\b(?:explain(?: how)?|example|sample)|示例|举例)[:：\s]+$/i.test(
            prose.slice(Math.max(0, match.index - 24), match.index)))) return true;
      if ((setup || field || valueText.length >= 4 && (!ordinary || literal)) && !valueText.startsWith('${')) return true;
    }
    return false;
  }
  const contains = value => detect(value);
  const containsHtml = value => detect(value, { html: true });
  // A chat message is also a source for titles, retries and long-paste files.
  // These additional signals apply only to composer text, not package schemas.
  const spokenSecret = /(?:密码|口令|令牌|密钥|验证码|动态码|访问码|\b(?:otp|passcode)\b)[ \t]*(?:是|为|改成|改为|换成|换为|设置为|设为|设成|[:=：]|\bis\b)[ \t]*(?!\s|什么|否|如何|怎么|啥|用于|用来|一种|了|必需|可选)\S/iu;
  const spokenEnglish = /\b(?:password|passwd|pwd|api[_ -]?key|token|secret|passcode|otp)\s+is\s+(?!(?:required|needed|optional|valid|invalid|expired|missing|used|a|an|the)\b)\S/i;
  const shortSecret = /(?:验证码|动态码|访问码|\b(?:otp|passcode)\b)\s*\d{4,10}|(?:密码|令牌|口令|密钥)[ \t]+[a-z0-9_.+/-]{3,}/i;
  const headerSecret = /\bbearer[ \t]+(?!authentication\b|authorization\b|your[_-])[\w.+/=-]{6,}/i;
  const databasePasswordLabel = /(?:^|[\s,，;；、])(?:密码|口令|(?:\w+_)?password|passwd|pwd)[ \t]*[:=：][ \t]*\S/i;
  // A login and secret may be pasted in either order with no assignment
  // sign. Keep the whole pair private if either field is space-delimited.
  const loginField = /(?:(用户名|账号|帐号|\b(?:username|user|login|account)\b)|密码|口令|令牌|密钥|\b(?:password|passwd|pwd|api[_ -]?key|token|secret)\b)([ \t]*[:=：][ \t]*|[ \t]+)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,，;；、:=：]+)/gi;
  function pastedLogin(value) {
    let previous;
    for (const field of value.matchAll(loginField)) {
      if (previous && Boolean(previous[1]) !== Boolean(field[1]) && (!previous[2].trim() || !field[2].trim()) &&
          /^[\s,，;；、]+$/.test(value.slice(previous.index + previous[0].length, field.index))) return true;
      previous = field;
    }
    return false;
  }
  // A standalone label with a token-like value may have no assignment sign.
  // Keep ordinary headings such as "password policy" available to chat.
  const secretLine = /^[ \t]*(?:密码|口令|密钥|令牌|password|passwd|pwd|api[_ -]?key|token|secret)[ \t]+(?=\S*[\d_+/@#$%*!~-])\S+[ \t]*$/im;
  const sensitiveSubmission = value => detect(value, { ordinary: true }) || typeof value === 'string' &&
    (pastedLogin(value) || secretLine.test(value) || hasCompactCredential(value) || headerSecret.test(value) || spokenSecret.test(value) ||
      databaseStart.test(value) && databasePasswordLabel.test(value) ||
      spokenEnglish.test(value) || shortSecret.test(value) ||
      /^[^\S\r\n]*(?:password|passwd|pwd|密码)[^\S\r\n]*[:=：][^\S\r\n]*\S/im.test(value));
  // Keep the user's request around delimited fields. A quoted password can
  // include whitespace and punctuation. Never project a partial match from
  // an opaque block, an address, or a header with multiple cookies.
  const hidden = '[敏感信息已隐藏]';
  const chatField = /(?:(?<![\w-])(?:[\w-]+[_-])?(?:(?:api|mcp)[ _-]?key|pgpassword|password|passwd|pass|pwd|auth|(?:access|auth|refresh|id|bot)?[_-]?token|(?:client[_-]?)?secret|private[_-]?key|otp|passcode|username|user|login|account)\b|密码|口令|密钥|令牌|验证码|动态码|访问码|用户名|账号|帐号)["']?[ \t]*(?:[:=：]|是|为|\bis\b)[ \t]*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s"'，。；]+)/giu;
  function publicText(value, { privateFields = false } = {}) {
    if (privateFields && typeof value === 'string' && (configuration(value) || privateDocument(value))) return hidden;
    if (!sensitiveSubmission(value)) return value;
    if (pastedLogin(value) || configuration(value) || sensitiveAddress(value) || hasCompactCredential(value) ||
        /-----BEGIN |\b(?:cookie|authorization)\s*[:=]|[\r\n]/i.test(value)) return hidden;
    const safe = value.replace(chatField, (field, index) => {
      const rest = value.slice(index + field.length);
      // A spaced, unquoted value has no reliable end. Keep only clearly
      // separated prose, never the second half of a pasted passphrase.
      if (rest && !/^(?:[，。；]|[ \t]+(?:到|给|并|然后|请|to\b|and\b|now\b))/i.test(rest.slice(0, 24)))
        return field;
      return hidden;
    }).replace(/\bbearer[ \t]+\S+/gi, hidden);
    return safe !== value && !sensitiveSubmission(safe) && !privateDocument(safe) && !configuration(safe)
      ? safe : hidden;
  }
  // A connector command or a compact database address must not fall back to
  // a plain message when the local setup assistant is absent or dismissed.
  function connectionCredential(value) {
    if (typeof value !== 'string') return false;
    if (/^\s*(?:(?:请|麻烦)?(?:帮我|给我|为我|我想|我要)?再?(?:连接|接入|连上)|connect\b)/i.test(value))
      return sensitiveSubmission(value);
    const address = value.trim();
    return sensitiveAddress(value) || (!/\s/.test(address) && hasCompactCredential(address) && !address.match(assignment));
  }
  // Package references may contain speaker labels and documented placeholders.
  // Restore JSON line boundaries for the scan only. Never suppress a second
  // endpoint or a credential elsewhere in the same reference.
  function sensitiveReference(value) {
    if (typeof value !== 'string') return false;
    const text = value.replace(/\\[nrt]/g, '\n').replace(/\\"/g, '"');
    if (hasCompactCredential(text) || detect(text, { ordinary: true, reference: true })) return true;
    const endpoints = text.replace(/\bHost(?=[:：][ \t]+[\p{L}]+[ \t]+(?:和|与|and|&)[ \t]+Guest[:：])/gu, 'Speaker');
    return configuration(endpoints);
  }
  function sensitiveFile(name) {
    return /(?:^|[\\/])(?:\.env(?:\..*)?|\.npmrc|\.netrc|\.pgpass|id_(?:rsa|ed25519|ecdsa)|credentials\.json|[^\\/]+\.(?:pem|p12|pfx|key))$/i.test(String(name || ''));
  }
  const api = Object.freeze({ contains, containsHtml, configuration, connectionCredential, privateDocument, publicText, sensitiveFile, sensitiveAddress, sensitiveSubmission, sensitiveReference });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CreationCredentials = api;
})(typeof window === 'object' ? window : globalThis);
