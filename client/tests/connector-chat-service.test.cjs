'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const studio = require('../main/conversation/connector-draft.cjs');
const products = require('../../skills/mcp-studio/references/connectors.json');

const catalog = products.map(row => ({
  key: 'connector-' + row.id, name: row.name, configurable: true, setup: row.setup, connectionFields: row.fields, tools: row.tools,
  template: { type: 'stdio', command: 'soduwork-connector', args: [row.id] }, officialDocs: row.officialDocs,
}));
function buildDraft(row) {
  const checked = studio.prepare(Buffer.from(JSON.stringify({ mcpServers: { Orders: { enabled: false, ...row } } })));
  return { ok: true, name: checked.summary.name, text: checked.text, authHint: checked.summary.authHint };
}
function fixture(observer) {
  const calls = [], connections = { personal: [], company: [], enabledCompany: [] };
  const state = { owner: 'alice', current: true, valid: true };
  const window = { crypto: webcrypto, soduWorkAPI: { openExternal: async url => { calls.push(['open', url]); } } };
  const sandbox = { window, URL, URLSearchParams, TextEncoder, setTimeout };
  for (const name of ['../../core/creation-credentials.js', '../../core/connector-brand.js', '../../core/connector-tags.js',
    '../../core/connector-database-input.js', '../../core/connector-setup.js', 'connector-config.js', 'plugin-mcp-gate.js', 'connector-chat-service.js']) {
    if (observer && name === 'connector-chat-service.js') {
      const config = window.SoduWorkConnectorConfig;
      const scopes = config.databaseScopes;
      const hooks = ['grants', 'omitEmpty', 'queryTarget', 'acceptsQueryTables'];
      config.databaseScopes = { ...scopes, ...Object.fromEntries(hooks.map(method => [method, (...args) => {
        observer(method, args);
        return scopes[method](...args);
      }])) };
    }
    vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../components/panels', name), 'utf8'), sandbox);
  }
  const api = {
    taskStorageKey: () => state.owner,
    hubBase: () => 'https://hub.example.com',
    capabilityCatalog: async () => ({ mcpTemplates: catalog }),
    myMcpServers: async () => connections,
    preflightMyMcpServer: async spec => {
      calls.push(['preflight', spec]);
      return { ok: true, target: spec.approvedTarget };
    },
    probeMyMcpServer: async spec => {
      calls.push(['probe', spec]);
      return { ok: true, connectionState: 'verified', authenticationTested: true, target: spec.approvedTarget };
    },
    saveMyMcpServer: async (spec, original) => {
      calls.push(['save', spec, original]);
      return { ok: true, personal: [{ id: spec.id, name: spec.name, enabled: spec.enabled }] };
    },
    connectorOAuthProviders: async () => ({ providers: [
      { id: 'google-drive', tokenField: 'GOOGLE_ACCESS_TOKEN', available: true, label: 'Google Drive',
        scopes: ['https://www.googleapis.com/auth/drive.readonly'] },
      { id: 'api', available: true, redirectUri: 'https://hub.invalid/callback' },
    ] }),
    startConnectorOAuth: async (provider, id, spec) => {
      calls.push(['start', provider, id, spec]);
      return { attemptId: 'attempt', authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=fixture&redirect_uri=https://hub.example.com/api/v1/mcp-servers/oauth/callback&response_type=code&state=attempt.nonce&code_challenge=ccccccccccccccccccccccccccccccccccccccccccc&code_challenge_method=S256&scope=https://www.googleapis.com/auth/drive.readonly' };
    },
    connectorOAuthStatus: async () => ({ state: 'connected', oauth: { provider: 'google-drive', connectionId: 'binding' } }),
    cancelConnectorOAuth: async id => { calls.push(['cancel', id]); },
  };
  return { window, state, calls, api, connections, errorMessage: window.SoduWorkConnectorChatService.errorMessage, prepare: (templateKey, extras = {}) => window.SoduWorkConnectorChatService.prepare({
    api, templateKey, isCurrent: () => state.current, verifyDraft: async () => state.valid ? extras.draft : null, ...extras,
  }) };
}

test('every bundled template offers a distinct second connection without editing or enabling the first one', async () => {
  for (const product of products) {
    const f = fixture(), key = 'connector-' + product.id;
    const first = await f.prepare(key);
    f.connections.personal.push({ name: first.name, id: 'original', enabled: false, templateKey: key, tags: ['公司'] });
    const second = await f.prepare(key);
    assert.notEqual(second.name.toLowerCase(), first.name.toLowerCase(), key);
    assert.equal(f.calls.length, 0, key);
    assert.equal(f.connections.personal[0].enabled, false);
    assert.deepEqual(f.connections.personal[0].tags, ['公司']);
  }
});

test('catalog evidence is scoped to declared read tools, independent of account health and template trust', () => {
  const { quality } = fixture().window.SoduWorkConnectorConfig;
  const base = catalog.find(item => item.key === 'connector-gmail');
  const verified = { status: 'verified', listed: true, verifiedTools: ['list_messages'], pilotTools: ['list_messages', 'get_message'] };
  const inspect = qualityInfo => quality({ ...base, quality: qualityInfo, trust: 'reviewed', connectionState: 'verified' });
  assert.deepEqual(JSON.parse(JSON.stringify(inspect(verified))), verified);
  assert.equal(inspect({ ...verified, status: 'pilot', verifiedTools: [] }).status, 'pilot');
  for (const malformed of [undefined, null, {}, { status: 'verified' }, { ...verified, verifiedTools: [] },
    { ...verified, listed: 'true' }, { ...verified, verifiedTools: ['send_message'] },
    { ...verified, verifiedTools: ['missing'] }, { ...verified, pilotTools: ['send_message'] },
    { ...verified, verifiedTools: ['list_messages', 'list_messages'] }]) {
    const result = inspect(malformed);
    assert.equal(result.status, 'pending');
    assert.equal(result.verifiedTools.length + result.pilotTools.length, 0);
  }
  assert.equal(quality({ key: 'managed:service', quality: verified }), undefined);
  assert.equal(quality({ key: 'system', quality: verified }), undefined);
  assert.equal(quality({ ...base, tools: [{name:'ping',readOnly:true}],
    quality: { ...verified, verifiedTools: ['ping'], pilotTools: [] } }).status, 'pending');
  assert.equal(inspect({ ...verified, listed: false }).listed, false);
  for (const id of ['kling', 'runway', 'volcengine-ark', 'elevenlabs']) {
    const row = quality({ key: 'connector-' + id });
    assert.equal(row.status, 'pending');
    assert.equal(row.listed, false);
  }
});

test('disabled catalog providers block new chat connections and drafts while existing OAuth renewal remains available', async () => {
  const f = linearFixture();
  f.api.capabilityCatalog = async () => ({ mcpTemplates: catalog.map(item => ({ ...item, quality: { status: 'disabled' } })) });
  await assert.rejects(f.prepare('connector-linear'), { code: 'disabled' });
  const draft = buildDraft({ command: 'soduwork-connector', args: ['gmail'], enabledTools: ['list_messages'] });
  await assert.rejects(f.prepare(undefined, { draft }), { code: 'disabled' });
  assert.equal(f.calls.length, 0);
  const existing = await f.prepare('connector-linear', { reconnectId: f.prior.id });
  assert.equal(existing.name, f.prior.name);
  assert.match(existing.qualityNote, /暂停新增/);
  assert.equal(f.calls.length, 0);
});

test('explicit chat setup discloses business verification before collecting credentials', async () => {
  for (const [info, phrase] of [[undefined, /业务能力待验证/],
    [{ status: 'pilot', listed: true, pilotTools: ['list_messages'], verifiedTools: [] }, /离线验证.*list_messages/],
    [{ status: 'verified', listed: true, verifiedTools: ['get_message'], pilotTools: [] }, /已验证的只读工具.*get_message/]]) {
    const f = guideFixture();
    f.api.capabilityCatalog = async () => ({ mcpTemplates: catalog.map(item => ({ ...item, quality: info })) });
    await f.start('连接 Gmail');
    assert.match(f.prompt.detail, phrase);
    assert.equal(f.prompt.fields, undefined);
    assert.equal(f.calls.length, 0);
  }
});

test('the six fixed Hub tools support another tagged instance without supplying a local command', async () => {
  const builtins = ['filesystem', 'git', 'fetch', 'time', 'memory', 'sequential-thinking'];
  for (const item of builtins) {
    const f = fixture(), key = 'mcp-' + item;
    f.api.capabilityCatalog = async () => ({mcpTemplates:[{
      key, name:item, template:{type:'stdio',command:'configured-by-hub',args:['fixture']}, permissions:['read'],
    }]});
    f.connections.personal.push({name:item, id:'old', templateKey:key, type:'stdio', enabled:true, tags:['first']});
    const plan = await f.prepare(key);
    assert.equal(plan.name,item+' (2)');
    assert.equal(plan.system,true);
    assert.equal(plan.existing.length,1);
    assert.deepEqual(Array.from(plan.permissions),['read']);
    await plan.probe();
    await plan.save({},['second']);
    const spec = f.calls.at(-1)[1];
    assert.equal(spec.command,'');
    assert.equal(spec.approvedTarget,key);
    assert.deepEqual(Array.from(spec.tags),['second']);
    assert.notEqual(spec.id,'old');
    assert.equal(f.window.SoduWorkConnectorTags.match(key+' #first', f.connections.personal).rows[0].id,'old');
  }
  const f = fixture();
  f.api.capabilityCatalog = async () => ({mcpTemplates:[{key:'mcp-untrusted',template:{type:'stdio',command:'ignored'}}]});
  await assert.rejects(f.prepare('mcp-untrusted'), {code:'invalid'});
});

function guideFixture({ questions } = {}) {
  const f = fixture();
  let choices, dispose, reply, prompt, submit;
  const views = [];
  const record = (title, detail, actions = [], fields) =>
    views.push(JSON.stringify([title, detail, actions.map(option => option.label), fields]));
  f.window.SoduWorkAPI = f.api;
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../components/panels/connector-database-questions.js'), 'utf8'), { window:f.window });
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../components/panels/connector-login.js'), 'utf8'), { window:f.window, URL });
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../components/panels/connector-chat-guide.js'), 'utf8'), { window:f.window, URL });
  const flow = {
    questions,
    current:() => true, busy(title) { record(title); }, onDispose(fn) { dispose = fn; },
    form(title, detail, card, actions = []) {
      record(title, detail, actions, card.fields);
      prompt = { title, detail, fields: card.fields, field: card.fields[0].key, ids: actions.map(option => option.id) };
      choices = actions;
      reply = undefined;
      submit = data => {
        const values = Object.fromEntries(card.fields.map(field => [field.key, data[field.key] || card.prefill?.(field.key) || field.default || '']));
        const problem = card.check(values);
        if (problem) throw Error(problem.message);
        return card.submit(values);
      };
    },
    ask(title, detail, actions, onText, field) {
      record(title, detail, actions, field);
      submit = undefined;
      prompt = { title, detail, field: field?.key, ids: actions.map(option => option.id) };
      choices = actions;
      reply = value => {
        const problem = field?.validate?.(value);
        if (problem) throw Error(problem);
        return onText(value);
      };
    },
    finish(title, detail) { record(title, detail); dispose?.(); },
  };
  const chat = f.window.SoduWorkConnectorChat;
  const start = (text, state) => chat.start(flow, chat.request(text, state));
  const startPaste = text => chat.start(flow, { input: f.window.SoduWorkDatabaseInput.privatePaste(text) });
  return { ...f, views, start, startPaste, custom: () => chat.start(flow, { custom: true }), submit: values => submit(values), get prompt() { return prompt; },
    choose: id => choices.find(choice => choice.id === id).run(), reply: value => reply(value) };
}

test('the MCP card validates a local endpoint before collecting credential values', async () => {
  const f = guideFixture();
  await f.custom();
  assert.equal(f.prompt.field, 'endpoint');
  const endpoint = 'https://custom.invalid/mcp';
  for (const value of ['http://custom.invalid/mcp', 'https://reader@custom.invalid', endpoint + '?foo=one', endpoint + '#frag'])
    assert.throws(() => f.submit({ endpoint: value }), /HTTPS/);
  for (const headers of ['X-Key: fixture', 'X-Key, x-key', 'Host', 'Proxy-Authorization', 'X-Access-Key=fixture'])
    assert.throws(() => f.submit({ endpoint, headers }), /请求头/);
  assert.deepEqual(f.calls, []);
  await f.submit({ endpoint, headers: 'X-API-Key, X-MCP-Key' });
  await f.choose('read');
  assert.deepEqual(Array.from(f.prompt.fields, field => [field.key, field.secret]), [['X-API-Key', true], ['X-MCP-Key', true]]);
  const values = { 'X-API-Key': 'fixture-one', 'X-MCP-Key': 'fixture-two' };
  await f.submit(values);
  assert.deepEqual(f.calls, []);
  await f.choose('probe');
  assert.equal(f.calls.at(-1)[0], 'probe');
  assert.equal(f.calls.at(-1)[1].url, endpoint);
  assert.deepEqual({ ...f.calls.at(-1)[1].headers }, values);
  assert.doesNotMatch(JSON.stringify(f.prompt), /fixture-one|fixture-two/);
});

test('localized Google Drive examples select the same service without turning prose into account tags', () => {
  const { window } = guideFixture();
  const sample = '连接 Google Drive，查找共享给我的文档';
  const messages = [require('../core/locales/en-US-capability-pages'), require('../core/locales/ja-JP-gap-pages'),
    require('../core/locales/ko-KR-gap-pages')];
  for (const text of [sample, ...messages.map(locale => locale[sample]), 'Find documents shared with me on Google Drive',
    'Connect to my Google Drive', 'Connect to our Google Drive']) {
    const request = window.SoduWorkConnectorChat.request(text);
    assert.equal(request?.name, 'google-drive', text);
    assert.equal(request.tags, undefined, text);
  }
});

test('adding an account from a saved HTTP endpoint never copies credentials, tags, or identity', async () => {
  const f = guideFixture();
  const previous = { name:'Orders', id:'previous', type:'http', url:'https://orders.invalid/mcp',
    headers:{ Authorization:'old-sensitive-value' }, tags:['旧账号'], enabled:true, enabledTools:['list_orders'] };
  f.connections.personal.push(previous);
  await f.start('为当前连接添加另一个账号 #华东 #库存', {assetId:'previous',operation:'create'});
  await f.choose('read');
  await f.submit({ Authorization: 'new-value' });
  for (const id of ['probe', 'save']) await f.choose(id);
  const requests = f.calls.map(([op,spec])=>[op,spec.name]);
  assert.deepEqual(requests,[['preflight','Orders (2)'],['probe','Orders (2)'],['save','Orders (2)']]);
  const saved = f.calls.at(-1)[1];
  assert.notEqual(saved.id,'previous');
  assert.deepEqual(Array.from(saved.tags),['华东','库存']);
  assert.deepEqual(Array.from(saved.enabledTools),['list_orders']);
  assert.equal(saved.headers.Authorization,'new-value');
  assert.doesNotMatch(JSON.stringify(f.calls), /old-sensitive-value|旧账号/);
  assert.equal(f.calls[0][1].tags,undefined);
});

test('new native accounts and edits in chat select only the returned account ID for each platform', async () => {
  for (const [service,provider] of [['飞书','feishu'],['企业微信','wecom'],['钉钉','dingtalk']]) {
    const f = guideFixture(), opened = [], created = [];
    const existing = {provider,added:true,connectionId:'default',tags:['个人'],draft:true,draftToken:'earlier'};
    f.window.soduWorkAPI.platformConnections = {
      list: async () => ({ok:true,items:[existing]}),
      create: async (key,options) => {
        created.push([key,...options.tags]);
        return {ok:true,provider,connectionId:'second',tags:options.tags,draft:true,draftToken:'new'};
      },
    };
    f.window.SoduWorkCapabilities = {openPlatform:(key,row)=>
      opened.push([key,row.connectionId,row.createdHere === true,row.draftToken])};
    f.window.SoduWorkPlatformChat = {start:(flow,key,id,createdHere,token)=>opened.push([key,id,createdHere,token])};
    await f.start('再连接一个工作'+service+'账号');
    await f.choose('tags');
    await f.reply('华东、财务');
    await f.choose('new');
    assert.deepEqual(created,[[provider,'华东','财务']]);
    assert.deepEqual(opened,[[provider,'second',true,'new']]);
    assert.deepEqual(existing.tags,['个人']);
    await f.start('连接'+service);
    await f.choose('reuse-0');
    assert.deepEqual(opened.at(-1),[provider,'default',false,'earlier']);
    assert.equal(created.length,1);
    await f.start('连接个人'+service);
    await f.choose('new');
    assert.equal(created.length,1);
    await f.reply('个人, 项目 A');
    assert.deepEqual(created.at(-1),[provider,'个人','项目 A']);
  }
});

function gmailLogin() {
  const f = fixture();
  const profile = f.window.SoduWorkConnectorConfig.accountLogin('gmail');
  const meta = { id: 'gmail', label: 'Gmail', available: true, readOnly: true,
    redirectUri: 'https://hub.example.com/api/v1/mcp-servers/oauth/callback', ...profile };
  const providers = [meta];
  f.api.connectorOAuthProviders = async () => ({ providers });
  const start = f.api.startConnectorOAuth;
  f.api.startConnectorOAuth = async (...args) => {
    const result = await start(...args);
    const url = new URL(result.authorizationUrl);
    url.searchParams.set('scope', profile.scopes.join(' '));
    return { ...result, authorizationUrl: url.href };
  };
  f.api.connectorOAuthStatus = async () => ({ state: 'connected', oauth: { provider: 'gmail', connectionId: 'fixture-grant' } });
  f.api.saveMyMcpServer = async spec => ({ ok: true, personal: [spec] });
  return { ...f, providers, meta };
}

test('Gmail uses the bundled read-only account profile and keeps manual write setup separate', async () => {
  const f = gmailLogin();
  const plan = await f.prepare('connector-gmail');
  assert.equal(plan.oauth.pinned, true);
  assert.deepEqual(Array.from(plan.oauth.scopes), ['openid', 'https://www.googleapis.com/auth/gmail.readonly']);
  await plan.authorize();
  await plan.probe();
  const spec = f.calls.at(-1)[1];
  assert.equal(spec.env.GOOGLE_ACCESS_TOKEN, '');
  assert.equal(spec.env.ALLOW_WRITES, 'false');
  assert.equal(spec.enabledTools.includes('send_message'), false);
  assert.equal((await plan.save()).id, spec.id);
  const writable = await f.prepare('connector-gmail', { allowWrites: true });
  assert.equal(writable.oauth, null);
  assert.equal(writable.allowWrites, true);
  const unverified = await f.prepare('connector-gmail');
  await unverified.authorize();
  f.api.probeMyMcpServer = async () => ({ ok: true, connectionState: 'configured', authenticationTested: false });
  await assert.rejects(unverified.probe(), { code: 'probe' });
  await unverified.cancel();
});

test('desktop OAuth already opened in the main process requires a local reference without a browser URL', async () => {
  const f = gmailLogin();
  delete f.meta.redirectUri;
  f.meta.source = 'local';
  const start = { source: 'local', openedExternally: true, attemptId: 'local-test' };
  f.api.startConnectorOAuth = async () => start;
  f.api.connectorOAuthStatus = async () => ({ state: 'connected', oauth: { provider: 'gmail', connectionId: 'local-grant' } });
  const plan = await f.prepare('connector-gmail');
  await plan.authorize();
  await plan.probe();
  const spec = f.calls.at(-1)[1];
  assert.equal(spec.oauth.connectionId, 'local-grant');
  assert.equal(spec.env.GOOGLE_ACCESS_TOKEN, '');
  assert.equal((await plan.save()).id, spec.id);
  for (const change of [{ source: 'remote' }, { attemptId: 'remote' }, { authorizationUrl: 'https://example.invalid' }]) {
    f.api.startConnectorOAuth = async () => ({ ...start, ...change });
    await assert.rejects((await f.prepare('connector-gmail')).authorize(), { code: 'oauth' });
  }
  assert.equal(f.calls.some(([op]) => op === 'open'), false);
});

test('an unreviewed account profile or altered authorization request never opens a browser', async () => {
  for (const edit of [meta => { meta.scopes = [...meta.scopes, 'https://www.googleapis.com/auth/gmail.send']; },
    meta => { meta.tokenField = 'OTHER'; }, meta => { meta.readOnly = false; }, (meta, rows) => rows.push(meta)]) {
    const f = gmailLogin();
    edit(f.meta, f.providers);
    assert.equal((await f.prepare('connector-gmail')).oauth, null);
  }
  const older = gmailLogin();
  delete older.meta.redirectUri;
  assert.equal((await older.prepare('connector-gmail')).oauth.redirectUri, 'https://hub.example.com/api/v1/mcp-servers/oauth/callback');
  delete older.api.hubBase;
  assert.equal((await older.prepare('connector-gmail')).oauth, null);
  for (const [key, value] of [['redirect_uri', 'https://other.example/api/v1/mcp-servers/oauth/callback'],
    ['state', 'wrong.nonce'], ['code_challenge_method', 'plain'], ['scope', 'openid'],
    ['include_granted_scopes', 'true'], ['client_secret', 'unexpected']]) {
    const f = gmailLogin(), start = f.api.startConnectorOAuth;
    f.api.startConnectorOAuth = async (...args) => {
      const result = await start(...args), url = new URL(result.authorizationUrl);
      url.searchParams.set(key, value);
      return { ...result, authorizationUrl: url.href };
    };
    await assert.rejects((await f.prepare('connector-gmail')).authorize(), { code: 'oauth' });
    assert.deepEqual(f.calls.map(call => call[0]), ['start', 'cancel']);
  }
});

test('Gmail asks for a secure token, validates read scope and requires a separate confirmed save of the same values', async () => {
  const f = fixture(), session = await f.prepare('connector-gmail');
  assert.equal(session.oauth, null);
  assert.equal(session.canAllowWrites, true);
  assert.match(session.officialDocs[0], /^https:\/\/developers\.google\.com\//);
  assert.equal(session.fields.length, 1);
  assert.equal(session.fields[0].key, 'GOOGLE_ACCESS_TOKEN');
  assert.equal(session.fields[0].secret, true);
  assert.equal(session.fields[0].required, true);
  assert.deepEqual(Array.from(session.tools, row => row.name), ['list_labels', 'list_messages', 'get_message']);
  assert.deepEqual(Array.from(session.writeTools, row => row.name), ['send_message']);
  const values = { GOOGLE_ACCESS_TOKEN: 'isolated-fixture' };
  await assert.rejects(session.save(values), { code: 'changed' });
  await assert.rejects(session.probe({}), { code: 'credentials', field: 'GOOGLE_ACCESS_TOKEN' });
  await assert.rejects(session.probe({ ...values, ALLOW_WRITES: 'true' }), { code: 'fields' });
  await assert.rejects(session.probe({ ...values, PATH: 'untrusted' }), { code: 'fields' });
  assert.equal(f.calls.length, 0);
  const report = await session.probe(values);
  assert.equal(report.authenticationTested, true);
  assert.deepEqual(f.calls.map(call => call[0]), ['preflight', 'probe']);
  const spec = f.calls[0][1];
  assert.equal(spec.templateKey, 'connector-gmail');
  assert.equal(spec.approvedTarget, 'connector-gmail');
  assert.equal(spec.env.ALLOW_WRITES, 'false');
  assert.equal(spec.enabledTools.includes('send_message'), false);
  await assert.rejects(session.save({ GOOGLE_ACCESS_TOKEN: 'other-value' }), { code: 'changed' });
  const saved = await session.save(values);
  assert.equal(saved.enabled, true);
  assert.equal(saved.id, spec.id);
  assert.equal(f.calls[2][2], null);
  assert.equal(f.calls[2][1].id, spec.id);
  assert.doesNotMatch(JSON.stringify([report, saved, session]), /isolated-fixture/);
  await assert.rejects(session.save(values), { code: 'stale' });
});

test('only explicit write consent grants a write tool and it cannot widen the authored tool list', async () => {
  const f = fixture();
  const writable = await f.prepare('connector-gmail', { allowWrites: true });
  await writable.probe({ GOOGLE_ACCESS_TOKEN: 'temporary' });
  assert.ok(f.calls.at(-1)[1].enabledTools.includes('send_message'));
  assert.equal(f.calls.at(-1)[1].env.ALLOW_WRITES, 'true');
  const draft = buildDraft({ command: 'soduwork-connector', args: ['gmail'], enabledTools: ['list_labels'] });
  const restricted = await f.prepare(undefined, { draft, allowWrites: true });
  assert.equal(restricted.allowWrites, false);
  assert.equal(restricted.canAllowWrites, false);
  assert.deepEqual(Array.from(restricted.tools, row => row.name), ['list_labels']);
  await assert.rejects(f.prepare('connector-google-drive', { draft }), { code: 'invalid' });
  const mysql = await f.prepare('connector-mysql', { allowWrites: true });
  for (const key of ['MYSQL_INSERT_TABLES', 'DATA_WRITE_SCOPE', 'SCHEMA_WRITE_SCOPE'])
    assert.equal(mysql.fields.find(field => field.key === key).required, false);
  const config = { MYSQL_HOST: 'localhost', MYSQL_DATABASE: 'shop', MYSQL_USER: 'tester', MYSQL_PASSWORD: 'private' };
  await assert.rejects(mysql.probe(config), { code: 'fields' });
  await mysql.probe({ ...config, DATA_WRITE_SCOPE: 'orders' });
  assert.ok(f.calls.at(-1)[1].enabledTools.includes('database_change'));
  assert.equal(f.calls.at(-1)[1].enabledTools.includes('insert_row'), false);
  assert.equal(mysql.fields.find(field => field.key === 'MYSQL_PORT').default, '3306');
  await assert.rejects(mysql.probe({ MYSQL_HOST: 'localhost', MYSQL_PORT: '99999' }), { field: 'MYSQL_PORT' });
});

test('all database drivers keep credentials outside grant and SQL selection until transport', async () => {
  const secret = 'private-fixture';
  const settings = {
    clickhouse: { CH_URL: 'https://db.invalid', CH_DATABASE: 'store', CH_USER: 'writer', CH_PASSWORD: secret },
    elasticsearch: { ES_URL: 'https://db.invalid', ES_API_KEY: secret },
    mongodb: { MONGO_HOST: 'db.invalid', MONGO_DATABASE: 'store', MONGO_USER: 'writer', MONGO_PASSWORD: secret },
    mysql: { MYSQL_HOST: 'db.invalid', MYSQL_DATABASE: 'store', MYSQL_USER: 'writer', MYSQL_PASSWORD: secret },
    postgres: { PG_HOST: 'db.invalid', PG_DATABASE: 'store', PG_USER: 'writer', PG_PASSWORD: secret },
    redis: { REDIS_HOST: 'db.invalid', REDIS_PASSWORD: secret },
    sqlite: { SQLITE_PATH: '/private-fixture.db' },
  };
  const drivers = require('../../tools/connector-runtime/drivers.json');
  assert.deepEqual(Object.keys(settings).sort(), Object.keys(drivers).sort());
  for (const [id, connection] of Object.entries(settings)) {
    const seen = new Set();
    const f = fixture((method, args) => {
      seen.add(method);
      assert.doesNotMatch(JSON.stringify(args), /private-fixture/);
      if (method === 'queryTarget') assert.deepEqual(args, [id, id === 'mysql' ? 'store' : undefined]);
      if (method === 'grants' || method === 'omitEmpty') {
        const policy = args.at(-1);
        assert.equal(drivers[id].fields.some(key => Object.hasOwn(policy, key)), false, id);
        if (method === 'grants') assert.equal(policy.ALLOW_WRITES, 'true');
      }
    });
    const key = 'connector-' + id;
    const plan = await f.prepare(key, { allowWrites: true });
    await plan.probe({ ...connection, DATA_UPDATE_SCOPE: 'orders' });
    const spec = f.calls.at(-1)[1];
    assert.ok(seen.has('grants') && seen.has('omitEmpty'), id);
    assert.ok(spec.enabledTools.includes('database_change'), id);
    assert.equal(spec.env.DATA_UPDATE_SCOPE, 'orders');
    assert.equal(spec.env.ALLOW_WRITES, 'true');
    for (const [name, value] of Object.entries(connection)) assert.equal(spec.env[name], value, name);
    if (drivers[id].querySql) {
      const sql = await f.prepare(key);
      await sql.probe({ ...connection, READ_TABLES: 'orders', SQL_QUERY_TABLES: 'orders' });
      assert.ok(seen.has('queryTarget') && seen.has('acceptsQueryTables'), id);
      assert.ok(f.calls.at(-1)[1].enabledTools.includes('query_sql'));
    }
  }
});

test('split database scopes stay out of read-only setup and never enable legacy inserts', async () => {
  const keys = ['DATA_INSERT_SCOPE', 'DATA_UPDATE_SCOPE', 'DATA_DELETE_SCOPE'];
  for (const product of products.filter(item => item.setup?.kind === 'database')) {
    const f = fixture(), key = 'connector-' + product.id;
    const read = await f.prepare(key);
    assert.equal(read.splitDataScopes, true, key);
    assert.equal(read.fields.some(field => keys.includes(field.key)), false, key);
    const write = await f.prepare(key, { allowWrites: true });
    assert.equal(write.splitDataScopes, true, key);
    for (const name of keys) assert.equal(write.fields.find(field => field.key === name)?.required, false, key);
  }
  const f = fixture();
  const key = 'connector-sqlite', file = { SQLITE_PATH: '/tmp/example.db' };
  f.connections.personal.push({ id: 'legacy', templateKey: key, name: 'Existing', enabled: true,
    env: { ALLOW_WRITES: 'true', DATA_WRITE_SCOPE: '*' } });
  f.connections.personal.push({ ...f.connections.personal[0], id: 'limited', name: 'Limited',
    enabledTools: ['list_tables', 'describe_table', 'read_rows'] });
  const read = await f.prepare(key);
  assert.equal(read.existing.length, 0);
  await assert.rejects(read.probe({ ...file, DATA_UPDATE_SCOPE: 'orders' }), { code: 'fields' });
  const write = await f.prepare(key, { allowWrites: true });
  assert.equal(write.existing.length, 0);
  const values = { ...file, DATA_INSERT_SCOPE: 'orders', DATA_UPDATE_SCOPE: 'orders' };
  for (const scope of ['DATA_WRITE_SCOPE', 'SQLITE_INSERT_TABLES'])
    await assert.rejects(write.probe({ ...values, [scope]: '*' }), { code: 'fields' });
  assert.equal(f.calls.length, 0);
  await write.probe(Object.assign(Object.create({ DATA_DELETE_SCOPE: '*' }), values));
  const spec = f.calls.at(-1)[1];
  assert.equal(spec.env.DATA_INSERT_SCOPE, 'orders');
  assert.equal(spec.env.DATA_UPDATE_SCOPE, 'orders');
  assert.equal(Object.hasOwn(spec.env, 'DATA_DELETE_SCOPE'), false);
  assert.equal(spec.enabledTools.includes('insert_row'), false);
  assert.ok(spec.enabledTools.includes('database_change'));
  await assert.rejects(write.save({ ...values, DATA_DELETE_SCOPE: 'orders' }), { code: 'changed' });
  const legacy = await f.prepare(key, { allowWrites: true });
  await legacy.probe({ ...file, DATA_WRITE_SCOPE: 'orders' });
  assert.equal(keys.some(name => Object.hasOwn(f.calls.at(-1)[1].env, name)), false);
});

test('split grants require the database change tool even when a draft permits insert_row', async () => {
  const f = fixture();
  const draft = buildDraft({ command: 'soduwork-connector', args: ['sqlite'], enabledTools: ['read_rows', 'insert_row'] });
  const plan = await f.prepare(undefined, { draft, allowWrites: true });
  assert.equal(plan.splitDataScopes, false);
  await assert.rejects(plan.probe({ SQLITE_PATH: '/tmp/example.db', DATA_INSERT_SCOPE: 'orders' }), { code: 'fields' });
  assert.equal(f.calls.length, 0);
});

function questionGuide() {
  const turns = [];
  const f = guideFixture({ questions(options, answer) { turns.push({ ...options, answer }); } });
  return { f, turns, current: () => turns.at(-1), answer: values => turns.at(-1).answer(values) };
}

test('SQLite custom SQL is explicitly scoped through native questions independently of write access', async () => {
  for (const access of ['read', 'write']) {
    const { f, turns, answer, current } = questionGuide();
    await f.start('连接 SQLite');
    await answer({ access });
    assert.deepEqual(Array.from(f.prompt.fields, field => field.key), ['SQLITE_PATH']);
    await f.submit({ SQLITE_PATH: '/private.db', SQL_QUERY_TABLES: 'unexpected' });
    if (access === 'write') await answer({ targets: 'other' });
    assert.ok(current().questions[0].options.some(option => option.value === 'custom-sql'));
    await answer({ step: 'limit' });
    await f.submit({ READ_TABLES: 'private_items, private_orders' });
    await answer({ step: 'custom-sql' });
    const question = current().questions[0];
    assert.equal(question.key, 'SQL_QUERY_TABLES');
    assert.equal(question.allowCustom, true);
    assert.deepEqual(Array.from(question.options, o => o.value), ['@none']);
    for (const invalid of ['*', '@none', '@all', 'SELECT * FROM private_items', 'denied', 'private_items,denied'])
      assert.ok(current().validateReply(invalid), invalid);
    assert.equal(current().validateReply('private_orders'), undefined);
    await answer({ SQL_QUERY_TABLES: 'private_orders', DATA_DELETE_SCOPE: '@all' });
    await answer({ step: 'limit' });
    assert.throws(() => f.submit({ READ_TABLES: 'private_items' }), /自定义 SQL/);
    await f.submit({ READ_TABLES: 'private_orders' });
    for (const step of ['probe', 'save']) {
      assert.match(current().questions[0].description, /自定义 SQL 已开启/);
      await answer({ step });
    }
    assert.deepEqual(f.calls.map(([op]) => op), ['preflight', 'probe', 'save']);
    for (const [, spec] of f.calls) {
      assert.equal(spec.env.SQL_QUERY_TABLES, 'private_orders');
      assert.equal(spec.env.ALLOW_WRITES, String(access === 'write'));
      assert.ok(spec.enabledTools.includes('query_sql'));
      assert.equal(spec.enabledTools.includes('database_change'), access === 'write');
      assert.ok(!spec.env.DATA_DELETE_SCOPE);
    }
    assert.doesNotMatch(JSON.stringify(turns) + f.views.join(' '), /private_orders|private_items|private\.db/);
  }
});

test('SQLite leaves SQL off by default and clears it on opt-out, restart or a different file', async () => {
  for (const action of ['default', 'off', 'edit', 'change-details']) {
    const { f, answer, current } = questionGuide();
    const start = async file => {
      await answer({ access: 'read' });
      await f.submit({ SQLITE_PATH: file, SQL_QUERY_TABLES: 'unexpected' });
    };
    await f.start('连接 SQLite');
    await start('/original.db');
    if (action !== 'default') {
      await answer({ step: 'custom-sql' });
      await answer({ SQL_QUERY_TABLES: 'items' });
    }
    if (action === 'off') {
      await answer({ step: 'custom-sql' });
      await answer({ SQL_QUERY_TABLES: '@none' });
    } else if (action === 'edit') {
      await answer({ step: 'edit' });
      await start('/another.db');
    } else if (action === 'change-details') {
      const probe = f.api.probeMyMcpServer;
      f.api.probeMyMcpServer = async () => ({ ok: false, connectionState: 'error' });
      await answer({ step: 'probe' });
      await answer({ step: 'change-details' });
      await f.submit({ SQLITE_PATH: '/another.db' });
      f.api.probeMyMcpServer = probe;
    }
    assert.doesNotMatch(current().questions[0].description, /自定义 SQL 已开启/);
    for (const step of ['probe', 'save']) await answer({ step });
    for (const [, spec] of f.calls.slice(-3)) {
      assert.equal(Object.hasOwn(spec.env, 'SQL_QUERY_TABLES'), false);
      assert.ok(!spec.enabledTools.includes('query_sql'));
    }
  }
});

test('SQLite SQL cannot expand drafts, old catalogs, reuse choices or the last tested grant', async () => {
  const f = fixture(), key = 'connector-sqlite';
  const fields = { SQLITE_PATH: '/items.db', SQL_QUERY_TABLES: 'items' };
  const ordinary = ['list_tables', 'describe_table', 'read_rows'];
  const existing = { templateKey: key, name: 'Plain', id: 'plain', enabled: true, enabledTools: ordinary };
  f.connections.personal.push(existing, { ...existing, name: 'Extended', id: 'sql',
    enabledTools: [...ordinary, 'query_sql'], env: { SQL_QUERY_TABLES: 'items' } });
  const plan = await f.prepare(key);
  assert.deepEqual(Array.from(plan.existing, item => item.id), ['plain']);
  for (const invalid of [{ SQL_QUERY_TABLES: '*' }, { SQL_QUERY_TABLES: 'sQliTe_schema' }, { READ_TABLES: 'other' }])
    await assert.rejects(plan.probe({ ...fields, ...invalid }), { code: 'fields' });
  for (const tools of [{ enabledTools: ['read_rows'] }, { disabledTools: ['query_sql'] }]) {
    const draft = buildDraft({ command: 'soduwork-connector', args: ['sqlite'], ...tools });
    const limited = await f.prepare(undefined, { draft });
    assert.equal(limited.querySql, false);
    await assert.rejects(limited.probe(fields), { code: 'fields' });
  }
  assert.equal(f.calls.length, 0);
  await plan.probe(fields);
  await assert.rejects(plan.save({ ...fields, SQL_QUERY_TABLES: 'other' }), { code: 'changed' });
  f.api.capabilityCatalog = async () => ({ mcpTemplates: catalog.map(template => ({ ...template,
    connectionFields: template.connectionFields.filter(field => field.key !== 'SQL_QUERY_TABLES'),
    tools: template.tools.filter(tool => tool.name !== 'query_sql') })) });
  const old = await f.prepare(key);
  assert.equal(old.querySql, false);
  await assert.rejects(old.probe(fields), { code: 'fields' });
});

const networkDatabases = [
  ['mysql', 'MYSQL', '连接 MySQL mysql://reader@db.invalid:3306/'],
  ['postgres', 'PG', '连接 PostgreSQL postgres://reader@db.invalid:5432/'],
];
async function networkGuide([, prefix, connection], access = 'read', database = 'store') {
  const guide = questionGuide(), { f, answer } = guide;
  await f.start(connection + database);
  await answer({ access });
  if (access === 'write') await answer({ targets: 'orders' });
  await answer({ step: 'tls-off' });
  await f.submit({ [prefix + '_PASSWORD']: 'private-pass', SQL_QUERY_TABLES: 'unexpected' });
  return guide;
}

test('network SQL is optional in native read-only questions and absent for writes and MySQL system databases', async () => {
  for (const db of networkDatabases) {
    const postgres = db[0] === 'postgres';
    for (const mode of ['default', 'write', 'sql', 'revoke', 'restart', ...(!postgres ? ['system'] : [])]) {
      const { f, turns, answer, current } = await networkGuide(db, mode === 'write' ? 'write' : 'read',
        mode === 'system' ? 'information_schema' : 'store');
      const hasSql = current().questions[0].options.some(o => o.value === 'custom-sql');
      assert.equal(hasSql, !['write', 'system'].includes(mode));
      if (['sql', 'revoke', 'restart'].includes(mode)) {
        await answer({ step: 'limit' });
        await f.submit({ READ_TABLES: postgres ? 'public.private_items,finance.orders' : 'private_items,orders' });
        await answer({ step: 'custom-sql' });
        assert.match(current().questions[0].description, /独立的只读数据库账号/);
        if (postgres) assert.match(current().questions[0].description, /public/);
        for (const name of ['*', 'secret', postgres ? 'orders' : 'public.private_items'])
          assert.ok(current().validateReply(name));
        assert.equal(current().validateReply('private_items'), undefined);
        await answer({ SQL_QUERY_TABLES: 'private_items' });
        if (mode === 'revoke') {
          await answer({ step: 'custom-sql' });
          await answer({ SQL_QUERY_TABLES: '@none' });
        } else if (mode === 'restart') {
          const prefix = db[1];
          await answer({ step: 'edit' });
          await answer({ access: 'read' });
          await f.submit({ [prefix + '_HOST']: 'db.invalid', [prefix + '_DATABASE']: 'store', [prefix + '_USER']: 'reader' });
          await answer({ step: 'tls-off' });
          await f.submit({ [prefix + '_PASSWORD']: 'private-pass' });
        }
      }
      for (const step of ['probe', 'save']) await answer({ step });
      assert.deepEqual(f.calls.map(call => call[0]), ['preflight', 'probe', 'save']);
      for (const [, { env, enabledTools }] of f.calls) {
        assert.equal(env.ALLOW_WRITES, String(mode === 'write'));
        assert.equal(env.SQL_QUERY_TABLES, mode === 'sql' ? 'private_items' : undefined);
        assert.equal(enabledTools.includes('query_sql'), mode === 'sql');
        assert.equal(enabledTools.includes('database_change'), mode === 'write');
      }
      assert.doesNotMatch(JSON.stringify(turns) + f.views.join(' '), /private_items|private-pass/);
    }
  }
});

test('native database setup can edit before probing and after success without reusing credentials, tables or results', async () => {
  for (const db of networkDatabases) for (const afterProbe of [false, true]) {
    const prefix = db[1];
    const { f, turns, answer, current } = await networkGuide(db);
    await answer({ step: 'table' });
    await f.submit({ VERIFY_TABLE: 'private_items' });
    await answer({ step: 'limit' });
    await f.submit({ READ_TABLES: 'private_items' });
    await answer({ step: 'custom-sql' });
    await answer({ SQL_QUERY_TABLES: 'private_items' });
    if (afterProbe) {
      const probe = f.api.probeMyMcpServer;
      f.api.probeMyMcpServer = async spec => ({ ...await probe(spec), connectivityTested: true, verificationScope: 'table_read' });
      await answer({ step: 'probe' });
      f.api.probeMyMcpServer = probe;
      assert.ok(current().questions[0].options.some(o => o.value === 'save'));
    }
    const previous = current();
    assert.equal(previous.questions[0].options.find(o => o.value === 'change-details').label, '修改连接信息');
    await answer({ step: 'change-details' });
    assert.deepEqual(Array.from(f.prompt.fields, field => field.key),
      ['HOST', 'PORT', 'DATABASE', 'USER'].map(key => prefix + '_' + key));
    await f.submit({ [prefix + '_DATABASE']: 'fresh' });
    assert.equal(f.prompt.field, prefix + '_PASSWORD');
    assert.throws(() => f.submit({}), /请先填写/);
    await f.submit({ [prefix + '_PASSWORD']: 'replacement' });
    assert.ok(current().questions[0].options.some(o => o.value === 'probe'));
    assert.ok(!current().questions[0].options.some(o => o.value === 'save'));
    await previous.answer({ step: afterProbe ? 'save' : 'probe' });
    assert.deepEqual(f.calls.map(call => call[0]), afterProbe ? ['preflight', 'probe'] : []);
    for (const step of ['probe', 'save']) await answer({ step });
    assert.deepEqual(f.calls.slice(-3).map(call => call[0]), ['preflight', 'probe', 'save']);
    for (const [, { env }] of f.calls.slice(-3)) {
      assert.equal(env[prefix + '_HOST'], 'db.invalid');
      assert.equal(env[prefix + '_USER'], 'reader');
      assert.equal(env[prefix + '_DATABASE'], 'fresh');
      assert.equal(env[prefix + '_PASSWORD'], 'replacement');
      for (const key of ['VERIFY_TABLE', 'READ_TABLES', 'SQL_QUERY_TABLES']) assert.equal(env[key] ?? '', '');
    }
    assert.doesNotMatch(JSON.stringify(turns) + f.views.join(' '), /private-pass|replacement|private_items|db\.invalid/);
  }
});

test('correcting a network address, account or database requires a fresh custom SQL grant', async () => {
  for (const db of networkDatabases) {
    const prefix = db[1];
    for (const [key, value] of Object.entries({ HOST: 'new.invalid', PORT: '4567', USER: 'other', DATABASE: 'other' })) {
      const { f, answer, current } = await networkGuide(db);
      await answer({ step: 'custom-sql' });
      await answer({ SQL_QUERY_TABLES: 'items' });
      const probe = f.api.probeMyMcpServer;
      f.api.probeMyMcpServer = async () => ({ ok: false, connectionState: 'error' });
      await answer({ step: 'probe' });
      await answer({ step: 'change-details' });
      await f.submit({ [prefix + '_' + key]: value });
      await f.submit({ [prefix + '_PASSWORD']: 'new-pass' });
      f.api.probeMyMcpServer = probe;
      assert.doesNotMatch(current().questions[0].description, /自定义 SQL 已开启/);
      for (const step of ['probe', 'save']) await answer({ step });
      assert.equal(f.calls.at(-1)[0], 'save');
      for (const [, { env, enabledTools }] of f.calls.slice(-3)) {
        assert.equal(env[prefix + '_' + key], value);
        assert.equal(env.SQL_QUERY_TABLES, undefined);
        assert.ok(!enabledTools.includes('query_sql'));
      }
    }
  }
});

test('network SQL cannot expand drafts, existing connections, old catalogs or writable connections', async () => {
  for (const [id, prefix] of networkDatabases) {
    const f = fixture(), key = 'connector-' + id;
    const fields = { [prefix + '_HOST']: 'db.invalid', [prefix + '_DATABASE']: 'store',
      [prefix + '_USER']: 'reader', [prefix + '_PASSWORD']: 'private-pass', SQL_QUERY_TABLES: 'items' };
    f.connections.personal.push({ templateKey: key, name: 'Existing', id: 'sql', enabled: true, env: { SQL_QUERY_TABLES: 'items' } });
    const plan = await f.prepare(key);
    assert.equal(plan.existing.length, 0);
    const forbidden = id === 'mysql' ? { MYSQL_DATABASE: 'sys' } : { SQL_QUERY_TABLES: 'pg_catalog.pg_class' };
    await assert.rejects(plan.probe({ ...fields, ...forbidden }), { code: 'fields', field: 'SQL_QUERY_TABLES' });
    const write = await f.prepare(key, { allowWrites: true });
    assert.equal(write.querySql, false);
    await assert.rejects(write.probe({ ...fields, DATA_UPDATE_SCOPE: 'items' }), { code: 'fields' });
    for (const tools of [{ enabledTools: ['read_rows'] }, { disabledTools: ['query_sql'] }]) {
      const draft = buildDraft({ command: 'soduwork-connector', args: [id], ...tools });
      const limited = await f.prepare(undefined, { draft });
      assert.equal(limited.querySql, false);
      await assert.rejects(limited.probe(fields), { code: 'fields' });
    }
    assert.equal(f.calls.length, 0);
    await plan.probe(fields);
    await assert.rejects(plan.save({ ...fields, SQL_QUERY_TABLES: 'other' }), { code: 'changed' });
    f.api.capabilityCatalog = async () => ({ mcpTemplates: catalog.map(template => ({ ...template,
      connectionFields: template.connectionFields.filter(field => field.key !== 'SQL_QUERY_TABLES'),
      tools: template.tools.filter(tool => tool.name !== 'query_sql') })) });
    const old = await f.prepare(key);
    assert.equal(old.querySql, false);
    await assert.rejects(old.probe(fields), { code: 'fields' });
  }
});

test('an SQL-only draft cannot turn into an unrestricted empty tool filter', async () => {
  for (const [id, prefix] of [['sqlite'], ...networkDatabases]) {
    const f = fixture();
    const draft = buildDraft({ command: 'soduwork-connector', args: [id], enabledTools: ['query_sql'] });
    const session = await f.prepare(undefined, { draft });
    const target = prefix ? { [prefix + '_HOST']: 'db.invalid', [prefix + '_DATABASE']: 'store',
      [prefix + '_USER']: 'reader', [prefix + '_PASSWORD']: 'private-pass' } : { SQLITE_PATH: '/items.db' };
    await assert.rejects(session.probe(target), { code: 'fields', field: 'SQL_QUERY_TABLES' });
    assert.equal(f.calls.length, 0);
    await session.probe({ ...target, SQL_QUERY_TABLES: 'items' });
    assert.deepEqual(Array.from(f.calls.at(-1)[1].enabledTools), ['query_sql']);
  }
});

test('database access questions keep ordinary writes separate from deletion and schema changes', async () => {
  const { f, turns, current, answer } = questionGuide();
  await f.start('连接 PostgreSQL postgres://reader@db.invalid:5432/orders');
  assert.deepEqual(Array.from(current().questions[0].options, item => item.value), ['read', 'write', 'custom']);
  assert.equal(current().questions[0].allowCustom, undefined);
  await answer({ access: 'write' });
  assert.deepEqual(Array.from(current().questions, item => item.key), ['targets']);
  for (const bad of ['*', 'private,*', '@all', '@none', 'select * from orders', 'password=x'])
    assert.ok(current().validateReply(bad), bad);
  assert.equal(current().validateReply('all,none'), undefined);
  await answer({ targets: 'private.orders,all', DATA_DELETE_SCOPE: '@all' });
  assert.deepEqual(Array.from(current().questions[0].options, o => o.value), ['tls-on', 'tls-off']);
  await answer({ step: 'tls-off' });
  await f.submit({ PG_PASSWORD: 'private-pass' });
  assert.match(current().questions[0].description, /新增记录.*修改记录/);
  assert.doesNotMatch(current().questions[0].description, /删除记录|结构变更|private.orders/);
  for (const action of ['probe', 'save']) {
    assert.match(current().questions[0].description, action === 'probe' ? /本机.*只读测试/ : /本机加密保存/);
    assert.doesNotMatch(current().questions[0].description, /当前 Hub/);
    await answer({ step: action });
  }
  assert.deepEqual(f.calls.map(call => call[0]), ['preflight', 'probe', 'save']);
  for (const [, { env, enabledTools }] of f.calls) {
    assert.equal(env.DATA_INSERT_SCOPE, 'private.orders,all');
    assert.equal(env.DATA_UPDATE_SCOPE, 'private.orders,all');
    assert.equal(env.DATA_DELETE_SCOPE, undefined);
    assert.ok(!env.PG_INSERT_TABLES && !env.DATA_WRITE_SCOPE && !env.SCHEMA_WRITE_SCOPE);
    assert.ok(enabledTools.includes('database_change') && !enabledTools.includes('insert_row'));
  }
  assert.doesNotMatch(JSON.stringify(turns) + f.views.join(' '), /private-pass|private.orders/);
});

test('custom database scopes select only supported actions and allow returning to read-only', async () => {
  for (const target of ['mysql', 'redis']) {
    const { f, current, answer } = questionGuide();
    await f.start('连接 ' + target + ' ' + target + '://reader@db.invalid:' +
      (target === 'mysql' ? '3306/orders' : '6379/2'));
    await answer({ access: 'custom' });
    const keys = ['DATA_INSERT_SCOPE', 'DATA_UPDATE_SCOPE', 'DATA_DELETE_SCOPE'];
    if (target === 'mysql') keys.push('SCHEMA_WRITE_SCOPE');
    assert.deepEqual(Array.from(current().questions, item => item.key), keys);
    for (const q of current().questions) {
      assert.equal(q.allowCustom, true);
      assert.equal(q.placeholder, undefined);
      assert.deepEqual(Array.from(q.options, item => item.value), ['@none', '@all']);
    }
    await answer(Object.fromEntries(keys.map(key => [key, '@none'])));
    assert.equal(current().questions[0].key, 'access');
    assert.deepEqual(f.calls, []);
    await answer({ access: 'read' });
    await answer({ step: 'tls-off' });
    await f.submit({ [target.toUpperCase() + '_PASSWORD']: 'private-pass' });
    for (const action of ['probe', 'save']) await answer({ step: action });
    const saved = f.calls.at(-1)[1];
    assert.equal(saved.env.ALLOW_WRITES, 'false');
    assert.ok(!saved.enabledTools.includes('database_change'));
    assert.ok(keys.every(key => !saved.env[key]));
  }
});

test('custom database access grants all resources only for the chosen operation', async () => {
  const { f, answer, current } = questionGuide();
  await f.start('连接 MySQL');
  await answer({ access: 'custom' });
  assert.deepEqual(Array.from(f.prompt.fields, field => field.key),
    ['MYSQL_HOST', 'MYSQL_PORT', 'MYSQL_DATABASE', 'MYSQL_USER']);
  await f.submit({ MYSQL_HOST: 'db.invalid', MYSQL_DATABASE: 'orders', MYSQL_USER: 'writer', DATA_WRITE_SCOPE: '*' });
  await answer({ DATA_INSERT_SCOPE: '@none', DATA_UPDATE_SCOPE: 'orders', DATA_DELETE_SCOPE: '@all', SCHEMA_WRITE_SCOPE: '@none' });
  await answer({ step: 'tls-off' });
  await f.submit({ MYSQL_PASSWORD: 'private-pass' });
  assert.match(current().questions[0].description, /删除记录.*全部资源/);
  for (const action of ['probe', 'save']) await answer({ step: action });
  const { env } = f.calls.at(-1)[1];
  assert.equal(env.DATA_UPDATE_SCOPE, 'orders');
  assert.equal(env.DATA_DELETE_SCOPE, '*');
  assert.ok(!env.DATA_INSERT_SCOPE && !env.DATA_WRITE_SCOPE && !env.MYSQL_INSERT_TABLES && !env.SCHEMA_WRITE_SCOPE);
});

test('a SQLite scope can be replaced with read-only before the probe without carrying any grants', async () => {
  const { f, answer, current } = questionGuide();
  await f.start('连接 SQLite');
  await answer({ access: 'write' });
  assert.deepEqual(Array.from(f.prompt.fields, field => field.key), ['SQLITE_PATH']);
  await f.submit({ SQLITE_PATH: '/fixture.db' });
  await answer({ targets: '@all' });
  assert.match(current().questions[0].description, /新增记录.*全部资源.*修改记录.*全部资源/);
  await answer({ step: 'edit' });
  assert.equal(current().questions[0].key, 'access');
  await answer({ access: 'read' });
  await f.submit({ SQLITE_PATH: '/other.db' });
  assert.deepEqual(f.calls, []);
  for (const action of ['probe', 'save']) await answer({ step: action });
  for (const [, grant] of f.calls) {
    assert.equal(grant.env.ALLOW_WRITES, 'false');
    assert.equal(grant.env.SQLITE_PATH, '/other.db');
    assert.ok(!Object.keys(grant.env).some(key => key.endsWith('_SCOPE')));
    assert.ok(!grant.enabledTools.includes('database_change'));
  }
});

test('changing a failed SQLite file cannot transfer delete or schema permissions', async () => {
  const { f, answer, current } = questionGuide();
  const probe = f.api.probeMyMcpServer;
  f.api.probeMyMcpServer = async () => ({ ok: false, connectionState: 'error' });
  await f.start('连接 SQLite');
  await answer({ access: 'custom' });
  await f.submit({ SQLITE_PATH: '/old.db' });
  await answer({ DATA_INSERT_SCOPE: '@none', DATA_UPDATE_SCOPE: '@none', DATA_DELETE_SCOPE: '@all', SCHEMA_WRITE_SCOPE: '@all' });
  await answer({ step: 'probe' });
  await answer({ step: 'change-details' });
  await f.submit({ SQLITE_PATH: '/new.db' });
  assert.equal(current().questions[0].key, 'DATA_INSERT_SCOPE');
  assert.deepEqual(f.calls.map(([op]) => op), ['preflight']);
  await answer({ DATA_INSERT_SCOPE: 'products', DATA_UPDATE_SCOPE: '@none', DATA_DELETE_SCOPE: '@none', SCHEMA_WRITE_SCOPE: '@none' });
  f.api.probeMyMcpServer = probe;
  for (const step of ['probe', 'save']) await answer({ step });
  for (const [, { env }] of f.calls.slice(1)) {
    assert.equal(env.SQLITE_PATH, '/new.db');
    assert.equal(env.DATA_INSERT_SCOPE, 'products');
    assert.ok(!env.DATA_DELETE_SCOPE && !env.SCHEMA_WRITE_SCOPE);
  }
  assert.equal(f.calls.at(-1)[0], 'save');
});

test('changing the MongoDB authentication database or user requires a new write scope', async () => {
  for (const account of [true, false]) {
    const { f, answer, current } = questionGuide();
    const probe = f.api.probeMyMcpServer;
    f.api.probeMyMcpServer = async () => ({ ok: false, connectionState: 'needs_auth' });
    await f.start('连接 MongoDB mongodb://writer@db.invalid:27017/store');
    await answer({ access: 'write' });
    await answer({ targets: '@all' });
    await answer({ step: 'tls-off' });
    await f.submit({ MONGO_PASSWORD: 'first' });
    await answer({ step: 'probe' });
    await answer({ step: account ? 'change-details' : 'change-auth-db' });
    await f.submit(account ? { MONGO_USER: 'other' } : { MONGO_AUTH_DB: 'admin' });
    assert.equal(current().questions[0].key, 'targets');
    await answer({ targets: 'items' });
    await f.submit({ MONGO_PASSWORD: 'second' });
    f.api.probeMyMcpServer = probe;
    for (const step of ['probe', 'save']) await answer({ step });
    const { env } = f.calls.at(-1)[1];
    assert.equal(env.DATA_UPDATE_SCOPE, 'items');
    assert.equal(env.DATA_INSERT_SCOPE, 'items');
    assert.equal(env.MONGO_PASSWORD, 'second');
    assert.equal(env[account ? 'MONGO_USER' : 'MONGO_AUTH_DB'], account ? 'other' : 'admin');
  }
});

test('a pre-split Hub keeps the old setup and a disappearing capability cannot change a chosen grant', async () => {
  const old = catalog.map(item => ({ ...item, connectionFields: item.connectionFields.filter(field =>
    !/^DATA_(INSERT|UPDATE|DELETE)_SCOPE$/.test(field.key)) }));
  const { f, answer, current } = questionGuide();
  await f.start('连接 MySQL');
  f.api.capabilityCatalog = async () => ({ mcpTemplates: old });
  await answer({ access: 'write' });
  assert.deepEqual([...f.prompt.ids], ['edit']);
  assert.deepEqual(f.calls, []);
  await f.choose('edit');
  assert.deepEqual(Array.from(current().questions[0].options, o => o.value), ['read', 'write']);
});

test('database write setup hides resource lists and offers an explicit all-resource grant', async () => {
  const f = databaseGuide();
  await f.start('连接 MySQL');
  await f.choose('write');
  const scopeKeys = ['MYSQL_INSERT_TABLES', 'DATA_WRITE_SCOPE', 'SCHEMA_WRITE_SCOPE'];
  assert.deepEqual(Array.from(f.prompt.fields, field => field.key),
    ['MYSQL_HOST', 'MYSQL_PORT', 'MYSQL_DATABASE', 'MYSQL_USER']);
  assert.equal(scopeKeys.some(key => f.prompt.fields.some(field => field.key === key)), false);
  await f.submit({ MYSQL_HOST: 'db.example.invalid', MYSQL_DATABASE: 'orders', MYSQL_USER: 'writer' });
  assert.deepEqual([...f.prompt.ids], ['all-resources', 'limited-resources']);
  await f.choose('all-resources');
  await f.choose('tls-off');
  const saved = await f.save();
  assert.equal(saved.env.ALLOW_WRITES, 'true');
  assert.equal(saved.env.MYSQL_INSERT_TABLES, '*');
  assert.equal(saved.env.DATA_WRITE_SCOPE, '*');
  assert.equal(saved.env.SCHEMA_WRITE_SCOPE, '*');
  assert.ok(saved.enabledTools.includes('database_change'));
  assert.ok(saved.enabledTools.includes('insert_row'));
});

test('complete database input skips the empty form and still requires an explicit write scope', async () => {
  const f = databaseGuide();
  await f.start('连接 PostgreSQL postgres://reader@db.invalid:5432/orders');
  await f.choose('write');
  assert.deepEqual([...f.prompt.ids], ['all-resources', 'limited-resources']);
  await f.choose('limited-resources');
  assert.deepEqual(Array.from(f.prompt.fields, field => field.key),
    ['PG_INSERT_TABLES', 'DATA_WRITE_SCOPE', 'SCHEMA_WRITE_SCOPE']);
  assert.throws(() => f.submit({}), /至少一个授权范围/);
  await f.submit({ DATA_WRITE_SCOPE: 'orders' });
  await f.choose('tls-off');
  const saved = await f.save();
  assert.equal(saved.env.DATA_WRITE_SCOPE, 'orders');
  assert.ok(!saved.env.SCHEMA_WRITE_SCOPE);
  assert.ok(!saved.env.PG_INSERT_TABLES);
});

test('existing connections are selected by target and scope, never overwritten or silently enabled', async () => {
  const f = fixture();
  const row = { name: 'Gmail', templateKey: 'connector-gmail', enabled: true, id: 'personal', env: { ALLOW_WRITES: 'false' } };
  f.connections.personal.push(row, { ...row, id: 'other', name: 'Other account', env: { ALLOW_WRITES: 'true' } });
  f.connections.company.push({ ...row, name: 'Gmail (2)', id: 'company' });
  const session = await f.prepare('connector-gmail');
  assert.equal(session.name, 'Gmail (3)');
  assert.deepEqual(Array.from(session.existing, item => item.id), ['personal']);
  row.enabled = false;
  await assert.rejects(session.reuse('personal'), { code: 'stale' });
  f.connections.enabledCompany.push('Gmail (2)');
  const next = await f.prepare('connector-gmail');
  assert.equal((await next.reuse('company')).company, true);
  assert.equal(f.calls.length, 0);
  const values = { GOOGLE_ACCESS_TOKEN: 'temporary' };
  await session.probe(values);
  f.connections.personal.push({ ...row, name: 'gmail (3)', id: 'newer' });
  await assert.rejects(session.save(values), { code: 'duplicate' });
  assert.equal(f.calls.some(call => call[0] === 'save'), false);
});

test('stale receipts, cancelled prompts and auth failures cannot save or expose credentials', async () => {
  for (const failure of ['cancel', 'draft', 'owner', 'current', 'offline', 'secret']) {
    const f = fixture();
    const draft = buildDraft({ url: 'https://orders.invalid/mcp', headers: { Authorization: '' } });
    const session = await f.prepare(undefined, { draft });
    assert.equal(session.fields[0].secret, true);
    assert.equal(session.unknownScope, true);
    const values = { Authorization: 'isolated-fixture' };
    f.api.probeMyMcpServer = async () => {
      if (failure === 'cancel') await session.cancel();
      if (failure === 'owner') f.state.owner = 'changed';
      if (failure === 'current') f.state.current = false;
      if (failure === 'draft') f.state.valid = false;
      if (failure === 'offline') return { ok: false, connectionState: 'offline' };
      if (failure === 'secret') throw Error(values.Authorization);
      return { ok: true };
    };
    await assert.rejects(session.probe(values), error => !error.message.includes(values.Authorization));
    await assert.rejects(session.save(values));
    assert.equal(f.calls.some(call => call[0] === 'save'), false);
  }
});

test('OAuth starts only on demand, binds the correct provider to the tested ID and cancels abandoned attempts', async () => {
  const f = fixture(), session = await f.prepare('connector-google-drive');
  assert.equal(session.oauth.tokenField, 'GOOGLE_ACCESS_TOKEN');
  assert.equal(f.calls.length, 0);
  await session.authorize();
  assert.equal(f.calls[0][0], 'start');
  assert.equal(f.calls[1][0], 'open');
  await session.probe();
  const spec = f.calls.at(-1)[1];
  assert.equal(spec.id, f.calls[0][2]);
  assert.equal(spec.oauth.connectionId, 'binding');
  assert.equal(spec.env.GOOGLE_ACCESS_TOKEN, '');
  await session.cancel();
  assert.equal(f.calls.at(-1)[0], 'cancel');
  await assert.rejects(session.save(), { code: 'stale' });
  for (const bad of ['host', 'provider', 'scope', 'redirect']) {
    const other = fixture();
    if (bad === 'host') other.api.startConnectorOAuth = async () => ({ attemptId: 'bad', authorizationUrl: 'https://wrong.invalid' });
    else if (bad === 'provider')
      other.api.connectorOAuthStatus = async () => ({ state: 'connected', oauth: { provider: 'outlook', connectionId: 'bad' } });
    else other.api.startConnectorOAuth = async () => ({ attemptId: 'bad', authorizationUrl: 'https://accounts.google.com/' +
      (bad === 'scope' ? 'o/oauth2/v2/auth?scope=unexpected' : 'other?scope=https://www.googleapis.com/auth/drive.readonly') });
    const invalid = await other.prepare('connector-google-drive');
    await assert.rejects(invalid.authorize(), { code: 'oauth' });
    if (bad !== 'provider') assert.equal(other.calls.length, 1);
    assert.equal(other.calls.at(-1)[0], 'cancel');
  }
});

function driveConnection(extra = {}) {
  return {
    id: 'drive-one', name: 'Team documents', tags: ['work'], enabled: true, type: 'stdio',
    templateKey: 'connector-google-drive', command: 'soduwork-connector', args: ['google-drive'],
    env: { ALLOW_WRITES: 'false', GOOGLE_ACCESS_TOKEN: '' }, toolTimeoutSeconds: 47,
    oauth: { provider: 'google-drive', connectionId: 'previous-grant' }, approved: true,
    approvedTarget: 'connector-google-drive', ...extra,
  };
}

function linearFixture(changes = {}) {
  const f = guideFixture();
  const redirectUri = 'https://hub.invalid/api/v1/mcp-servers/oauth/callback';
  const prior = driveConnection({
    id: 'linear-one', name: 'Linear Studio', templateKey: 'connector-linear', args: ['linear'],
    env: { LINEAR_API_KEY: '' }, approvedTarget: 'connector-linear', enabledTools: ['list_teams'],
    oauth: { provider: 'linear', connectionId: 'previous-grant' },
  });
  f.connections.personal.push(prior);
  f.api.connectorOAuthProviders = async () => ({ providers: [
    { id: 'linear', label: 'Linear MCP', scopes: ['read'], tokenField: 'LINEAR_API_KEY', available: true, redirectUri },
  ] });
  f.api.startConnectorOAuth = async (provider, id) => {
    f.calls.push(['start', provider, id]);
    const query = new URLSearchParams({ client_id: new URL('linear-client.json', redirectUri).href,
      redirect_uri: redirectUri, scope: 'read', resource: 'https://mcp.linear.app/mcp/readonly',
      code_challenge: 'x'.repeat(43), code_challenge_method: 'S256', state: 'attempt.nonce', response_type: 'code',
      ...changes });
    return { attemptId: 'attempt', authorizationUrl: 'https://mcp.linear.app/authorize?' + query };
  };
  f.api.connectorOAuthStatus = async () => ({ state: 'connected', previousConnectionId: prior.oauth.connectionId,
    oauth: { provider: 'linear', connectionId: 'new-grant' } });
  f.api.saveMyMcpServer = async (spec, original) => {
    f.calls.push(['save', spec, original]);
    return { ok: true, personal: [spec] };
  };
  return { ...f, prior };
}

test('ordinary Linear reauthorization resumes the original ID with its scope, tags and settings intact', async () => {
  const { window, calls, prior } = linearFixture();
  let actions, finished;
  const flow = {
    current: () => true, busy() {}, onDispose() {},
    ask(_title, _detail, choices) { actions = choices; },
    finish(...args) { finished = args; },
  };
  await window.SoduWorkConnectorChat.start(flow, {
    runtime: true, title: 'Linear', provider: 'linear', reconnectId: prior.id, tags: ['new'],
  });
  assert.deepEqual(Array.from(actions, choice => choice.id), ['oauth']);
  await actions[0].run();
  assert.deepEqual(calls.map(([name]) => name), ['start', 'open', 'preflight', 'probe', 'save']);
  assert.deepEqual(calls[0], ['start', 'linear', prior.id]);
  const [, saved, previous] = JSON.parse(JSON.stringify(calls.at(-1)));
  assert.deepEqual(previous, prior);
  assert.deepEqual(saved, { ...prior, oauth: { provider: 'linear', connectionId: 'new-grant' } });
  assert.equal(finished[2], true);
  assert.equal(finished[3], prior.id);
});

test('Linear login rejects endpoint drift, broad scopes, stale state and unverified probes', async () => {
  for (const changes of [{ scope: 'read write' }, { resource: 'https://mcp.linear.app/mcp' },
    { redirect_uri: 'https://other.invalid' }, { client_id: 'https://other.invalid/linear-client.json' },
    { code_challenge_method: 'plain' }, { state: 'previous.nonce' }, { code_challenge: '' }]) {
    const f = linearFixture(changes);
    const plan = await f.prepare('connector-linear');
    await assert.rejects(plan.authorize(), { code: 'oauth' });
    assert.deepEqual(f.calls.map(([op]) => op), ['start', 'cancel']);
  }
  const f = linearFixture();
  const plan = await f.prepare('connector-linear', { reconnectId: f.prior.id });
  await plan.authorize();
  f.api.probeMyMcpServer = async spec => ({ ok: true, target: spec.approvedTarget, authenticationTested: false });
  await assert.rejects(plan.probe(), { code: 'probe' });
  await assert.rejects(plan.save(), { code: 'changed' });
  assert.equal(f.calls.some(([op]) => op === 'save'), false);
  f.api.connectorOAuthProviders = async () => ({ providers: [] });
  assert.equal((await f.prepare('connector-linear')).oauth, null);
  await assert.rejects(f.prepare('connector-linear', { reconnectId: f.prior.id }), { code: 'oauth' });
});

test('Drive reconnect verifies the original grant and preserves the connection and restricted tools', async () => {
  const f = fixture(), prior = driveConnection({ enabledTools: ['list_files'], disabledTools: ['upload_file'] });
  f.connections.personal.push(prior);
  const plan = await f.prepare(prior.templateKey, { reconnectId: prior.id });
  assert.deepEqual(Array.from(plan.tools, tool => tool.name), ['list_files']);
  await assert.rejects(plan.probe(), { code: 'oauth' });
  f.api.connectorOAuthStatus = async () => ({ state: 'connected', previousConnectionId: prior.oauth.connectionId,
    oauth: { provider: 'google-drive', connectionId: 'new-grant' }, accountHint: 'a***@example.invalid' });
  const result = await plan.authorize();
  assert.equal(result.accountHint, 'a***@example.invalid');
  assert.equal(f.calls[0][2], prior.id);
  await plan.probe();
  f.api.saveMyMcpServer = async (updated, original) => {
    assert.deepEqual(JSON.parse(JSON.stringify(original)), prior);
    assert.deepEqual(JSON.parse(JSON.stringify(updated)), { ...prior, oauth: { ...prior.oauth, connectionId: 'new-grant' } });
    return { ok: true, personal: [updated] };
  };
  const saved = await plan.save({}, ['unrelated']);
  assert.equal(saved.id, prior.id);
  assert.equal(saved.authenticationTested, true);
  assert.doesNotMatch(JSON.stringify([result, saved, plan]), /previous-grant|new-grant/);
  await assert.rejects(plan.save(), { code: 'stale' });
});

test('Drive reconnect refuses a changed, missing, disabled or ambiguous grant and an outdated Hub', async () => {
  const f = fixture(), prior = driveConnection();
  const prepare = () => f.prepare(prior.templateKey, { reconnectId: prior.id });
  for (const rows of [[], [prior, prior], [driveConnection({ enabled: false })], [driveConnection({ oauth: null })],
    [driveConnection({ env: { ALLOW_WRITES: 'true' } })]]) {
    f.connections.personal = rows;
    await assert.rejects(prepare(), { code: 'stale' });
  }
  f.connections.personal = [prior];
  for (const status of [{ state: 'account_changed' }, { state: 'connected', oauth: prior.oauth },
    { state: 'connected', previousConnectionId: 'other', oauth: prior.oauth }]) {
    const plan = await prepare();
    f.api.connectorOAuthStatus = async () => status;
    await assert.rejects(plan.authorize(), { code: 'account_changed' });
    assert.equal(f.calls.at(-1)[0], 'cancel');
  }
  const plan = await prepare();
  f.api.connectorOAuthStatus = async () => ({ state: 'connected', previousConnectionId: prior.oauth.connectionId,
    oauth: { provider: 'google-drive', connectionId: 'new-grant' } });
  await plan.authorize();
  await plan.probe();
  f.connections.personal[0] = driveConnection({ tags: ['other'] });
  await assert.rejects(plan.save(), { code: 'stale' });
  assert.equal(f.calls.some(([op]) => op === 'save'), false);
});

test('Drive authorizations ignore late callbacks and never expose unmasked provider hints', async () => {
  const f = fixture(), plan = await f.prepare('connector-google-drive');
  let resume;
  f.api.connectorOAuthStatus = () => new Promise(resolve => { resume = resolve; });
  const pending = plan.authorize();
  while (!resume) await new Promise(resolve => setImmediate(resolve));
  await plan.cancel();
  const status = { state: 'connected', oauth: { provider: 'google-drive', connectionId: 'new-grant' },
    accountHint: 'user@example.invalid', matchingConnectorIds: ['unknown'] };
  resume(status);
  await assert.rejects(pending, { code: 'stale' });
  assert.equal(f.calls.filter(([op]) => op === 'cancel').length, 1);
  f.api.connectorOAuthStatus = async () => status;
  const fresh = await f.prepare('connector-google-drive');
  const info = await fresh.authorize();
  assert.equal(info.accountHint, '');
  assert.equal(info.matchingConnectorIds.length, 0);
});

test('Drive needs verified identity for new and reused connections and offers duplicate reuse after login', async () => {
  const f = guideFixture(), prior = driveConnection();
  f.connections.personal.push(prior);
  const probe = f.api.probeMyMcpServer;
  const plan = await f.prepare(prior.templateKey);
  await plan.authorize();
  for (const result of [{ ok: true, connectionState: 'configured', authenticationTested: true },
    { ok: true, connectionState: 'verified', authenticationTested: false }, { ok: true }]) {
    f.api.probeMyMcpServer = async () => result;
    await assert.rejects(plan.probe(), { code: 'driveProbe' });
    await assert.rejects(plan.reuse(prior.id), { code: 'driveProbe' });
    await assert.rejects(plan.save(), { code: 'changed' });
  }
  await plan.cancel();
  f.api.probeMyMcpServer = probe;
  f.api.connectorOAuthStatus = async () => ({ state: 'connected', matchingConnectorIds: [prior.id],
    oauth: { provider: 'google-drive', connectionId: 'new-grant' } });
  await f.start('连接 Google Drive #other');
  for (const id of ['read', 'new', 'oauth', 'reuse-0']) await f.choose(id);
  assert.equal(f.calls.at(-2)[0], 'probe');
  assert.equal(f.calls.at(-2)[1].oauth.connectionId, prior.oauth.connectionId);
  assert.equal(f.calls.at(-1)[0], 'cancel');
  assert.equal(f.calls.some(([op]) => op === 'save'), false);
});

test('the reviewed catalog, custom HTTP and API configurations pass actual Hub personal preflight', async () => {
  const f = fixture(), specs = [];
  const draft = buildDraft({ command: 'soduwork-api', args: [], apiDefinition: {
    name: 'Orders', baseUrl: 'https://orders.invalid', endpoints: [{ method: 'GET', path: '/orders', operationId: 'list_orders' }],
    securitySchemes: { account: { type: 'http', scheme: 'bearer' } }, security: [{ account: [] }],
  } });
  const custom = [draft, buildDraft({ url: 'https://orders.invalid/mcp', headers: { Authorization: '' } })];
  const samples = ['fixturevalue', '0'.repeat(36), 'a'.repeat(32), 'A'.repeat(16), 'us-east-1', 'us1',
    'https://example.invalid', 'www.zohoapis.com', 'sample@example.invalid', 'sample@example.gserviceaccount.com',
    '/fixture.db', 'xoxb-' + 'x'.repeat(10), '10000:' + 'x'.repeat(32), '0'.repeat(10)];
  for (const item of [...catalog, ...custom]) {
    const session = item.key ? await f.prepare(item.key) : await f.prepare(null, { draft: item });
    const values = {};
    for (const field of session.fields.filter(field => field.required)) {
      const value = samples.find(sample => !field.pattern || new RegExp(field.pattern).test(sample));
      assert.ok(value, field.key);
      values[field.key] = value;
    }
    await session.probe(values);
    const spec = f.calls.at(-1)[1];
    assert.notEqual(spec.env.ALLOW_WRITES, 'true');
    specs.push(spec);
  }
  const backend = path.resolve(__dirname, '../../hub-backend');
  const python = process.env.SODUWORK_TEST_PYTHON || path.join(backend, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const result = spawnSync(python, ['-c', [
    'import json,sys',
    'from app.services import mcp_servers',
    'for spec in json.load(sys.stdin.buffer):',
    ' item=mcp_servers.personal_spec(spec)',
    ' assert item["approvedTarget"]==spec["approvedTarget"] and item["enabled"]',
    ' assert set(item["enabledTools"])==set(spec["enabledTools"])',
  ].join('\n')], { cwd: backend, encoding: 'utf8', input: JSON.stringify(specs), windowsHide: true, timeout: 30000,
    env: { ...process.env, DATABASE_URL: 'sqlite+aiosqlite:///:memory:',
      AUTH_SECRET: 'connector-chat-isolated-fixture-key', ADMIN_PASS: 'connector-chat-isolated-fixture-password' } });
  assert.equal(result.status, 0, result.error?.message || result.stderr);
});

test('only service-created errors expose a stable public message and never the source exception', async () => {
  const f = fixture(), session = await f.prepare('connector-gmail');
  const external = Object.assign(Error('provider reply contains private details'), { code: 'credentials' });
  assert.equal(f.errorMessage(external), '');
  assert.equal(f.errorMessage(undefined), '');
  f.api.preflightMyMcpServer = async () => { throw external; };
  await assert.rejects(session.probe({ GOOGLE_ACCESS_TOKEN: 'temporary' }), error => {
    assert.equal(error.code, 'preflight');
    const message = f.errorMessage(error);
    assert.equal(message, error.message);
    error.message = external.message;
    assert.equal(f.errorMessage(error), message);
    assert.doesNotMatch(message, /private/);
    return true;
  });
});

test('a send-only draft cannot fall through to an unrestricted empty Hub tool list', async () => {
  const draft = buildDraft({ command: 'soduwork-connector', args: ['gmail'], enabledTools: ['send_message'] });
  const f = fixture(), values = { GOOGLE_ACCESS_TOKEN: 'temporary' };
  const pending = await f.prepare(undefined, { draft });
  assert.equal(pending.tools.length, 0);
  assert.equal(pending.canAllowWrites, true);
  await assert.rejects(pending.probe(values), { code: 'invalid' });
  assert.equal(f.calls.length, 0);
  const authorized = await f.prepare(undefined, { draft, allowWrites: true });
  await authorized.probe(values);
  assert.deepEqual(Array.from(f.calls.at(-1)[1].enabledTools), ['send_message']);
});

test('cancelled, superseded and simultaneous operations cannot replay a confirmation', async () => {
  const f = fixture(), values = { GOOGLE_ACCESS_TOKEN: 'temporary' };
  const session = await f.prepare('connector-gmail');
  let resume;
  f.api.preflightMyMcpServer = () => new Promise(resolve => { resume = resolve; });
  const pending = session.probe(values);
  await assert.rejects(session.probe(values), { code: 'busy' });
  while (!resume) await new Promise(resolve => setImmediate(resolve));
  await session.cancel();
  resume({ ok: true });
  await assert.rejects(pending, { code: 'stale' });
  assert.equal(f.calls.length, 0);
});

test('custom API authorization checks origin, callback, client and least-privilege scopes before opening the browser', async () => {
  const draft = buildDraft({ command: 'soduwork-api', args: [], apiDefinition: {
    name: 'Orders', baseUrl: 'https://orders.invalid',
    securitySchemes: { account: { type: 'oauth2', flows: { authorizationCode: {
      authorizationUrl: 'https://login.example.org/authorize', tokenUrl: 'https://login.example.org/token',
      scopes: { read: '', write: '' },
    } } }, privileged: { type: 'http', scheme: 'bearer' } },
    endpoints: [
      { method: 'GET', path: '/orders', operationId: 'list_orders', security: [{ account: ['read'] }] },
      { method: 'POST', path: '/orders', operationId: 'create_order', security: [{ account: ['write'] }] },
      { method: 'POST', path: '/orders/archive', operationId: 'archive_orders', security: [{ privileged: [] }] },
    ],
  } });
  const values = { AUTH_ACCOUNT_CLIENT_ID: 'my-app', AUTH_ACCOUNT_CLIENT_SECRET: 'temporary-secret' };
  for (const change of [null, { client_id: 'another-app' }, { scope: 'read write' },
    { redirect_uri: 'https://other.invalid/callback' }, { origin: 'https://other.invalid' }]) {
    const f = fixture();
    f.api.startConnectorOAuth = async (provider, id, spec) => {
      assert.equal(provider, 'api');
      assert.deepEqual(Array.from(spec.enabledTools), ['list_orders']);
      assert.equal(spec.env.AUTH_PRIVILEGED_TOKEN, undefined);
      const query = new URLSearchParams({ client_id: 'my-app', scope: 'read', redirect_uri: 'https://hub.invalid/callback', ...change });
      return { attemptId: 'attempt', authorizationUrl: (change?.origin || 'https://login.example.org') + '/authorize?' + query };
    };
    f.api.connectorOAuthStatus = async () => ({ state: 'connected', oauth: { provider: 'api', connectionId: 'opaque-reference' } });
    const session = await f.prepare(null, { draft });
    assert.deepEqual(Array.from(session.oauth.scopes), ['read']);
    assert.equal(session.fields.some(field => field.key === 'AUTH_PRIVILEGED_TOKEN'), false);
    if (change) {
      await assert.rejects(session.authorize(values), { code: 'oauth' });
      assert.equal(f.calls.some(([kind]) => kind === 'open'), false);
      continue;
    }
    await session.authorize(values);
    await assert.rejects(session.probe({ ...values, AUTH_ACCOUNT_CLIENT_ID: 'different-app' }), { code: 'oauth' });
    await session.probe(values);
    assert.equal(f.calls.at(-1)[1].oauth.provider, 'api');
    const saved = await session.save(values);
    assert.equal(saved.enabled, true);
    assert.doesNotMatch(JSON.stringify([session, saved]), /temporary-secret|opaque-reference/);
  }
});

test('an API containing only write operations requires explicit write consent before requesting credentials', async () => {
  const draft = buildDraft({ command: 'soduwork-api', args: [], apiDefinition: {
    name: 'Orders', baseUrl: 'https://orders.invalid', securitySchemes: { manage: { type: 'http', scheme: 'bearer' } },
    endpoints: [{ method: 'POST', path: '/orders', operationId: 'create_order', security: [{ manage: [] }] }],
  } });
  const f = fixture(), session = await f.prepare(null, { draft });
  assert.equal(session.fields.length, 0);
  assert.equal(session.tools.length, 0);
  assert.equal(session.canAllowWrites, true);
  await assert.rejects(session.probe(), { code: 'invalid' });
  const enabled = await f.prepare(null, { draft, allowWrites: true });
  assert.equal(enabled.fields[0].key, 'AUTH_MANAGE_TOKEN');
  await enabled.probe({ AUTH_MANAGE_TOKEN: 'temporary' });
  assert.equal(f.calls.at(-1)[1].env.ALLOW_WRITES, 'true');
});

test('Gmail credentials stay in a private card until explicit test and save', async () => {
  const f = guideFixture();
  await f.start('连接 Gmail');
  await f.choose('read');
  assert.deepEqual(Array.from(f.prompt.fields, field => [field.key, field.secret]), [['GOOGLE_ACCESS_TOKEN', true]]);
  assert.throws(() => f.submit({}));
  assert.throws(() => f.submit({ GOOGLE_ACCESS_TOKEN: 'broken\nheader' }));
  await f.submit({ GOOGLE_ACCESS_TOKEN: 'fixture-sensitive' });
  assert.equal(f.calls.length, 0);
  assert.doesNotMatch(JSON.stringify(f.prompt), /fixture-sensitive/);
  await f.choose('probe');
  assert.deepEqual(f.calls.map(([kind]) => kind), ['preflight', 'probe']);
  assert.doesNotMatch(JSON.stringify(f.prompt), /fixture-sensitive/);
  await f.choose('save');
  assert.equal(f.calls[2][0], 'save');
  assert.equal(f.calls[2][1].env.ALLOW_WRITES, 'false');
  assert.equal(f.calls[2][1].env.GOOGLE_ACCESS_TOKEN, 'fixture-sensitive');
  assert.match(f.views.at(-1), /已保存并启用/);
  assert.doesNotMatch(f.views.join('\n'), /fixture-sensitive/);
});

test('an installed plugin can set up its exact declared connection in chat without substituting another account', async () => {
  for (const collision of [false, true]) {
    const f = fixture(), hooks = [], draft = buildDraft({ url: 'https://orders.invalid/mcp' });
    const plugin = { pluginId: 'local:report', checksum: 'revision', dependencyReadiness: { requiredMcp: ['Orders'] },
      capabilities: { resources: [{ path: 'references/connections/Orders.mcp.json', kind: 'reference' }] } };
    f.connections.personal.push({ id: 'another', name: 'Another', type: 'http', url: 'https://orders.invalid/mcp', enabled: true });
    if (collision) f.connections.personal.push({ name: 'orders', enabled: false });
    f.window.SoduWorkAPI = f.api;
    f.window.soduWorkAPI.personalPlugins = {
      connectionDraft: async (id, checksum, name) => {
        assert.deepEqual([id, checksum, name], ['local:report', 'revision', 'Orders']);
        return draft;
      },
    };
    let choices, finished;
    const flow = {
      current: () => !finished, onDispose: hook => hooks.push(hook), busy() {},
      ask(title, detail, actions) { choices = actions; },
      finish(title) { finished = title; for (const hook of hooks.splice(0)) hook(); },
    };
    const choose = id => choices.find(item => item.id === id).run();
    vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../components/panels/connector-login.js'), 'utf8'), { window:f.window, URL });
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../components/panels/connector-chat-guide.js'), 'utf8'), { window: f.window });
    await f.window.SoduWorkConnectorChat.dependencies(flow, plugin, 'Installed', '');
    assert.equal(f.calls.length, 0);
    await choose('connect');
    if (collision) {
      assert.match(finished, /同名/);
      assert.equal(f.calls.length, 0);
    } else {
      await choose('read');
      await choose('probe');
      await choose('save');
      assert.match(finished, /已保存并启用/);
      assert.equal(f.calls.at(-1)[1].name, 'Orders');
    }
  }
});

function databaseGuide() {
  const f = guideFixture();
  f.save = async () => {
    const password = f.prompt.fields.find(field => field.key.endsWith('_PASSWORD'));
    assert.equal(password.secret, true);
    await f.submit({ [password.key]: 'from-card' });
    for (const action of ['probe', 'save']) await f.choose(action);
    assert.deepEqual(f.calls.map(call => call[0]), ['preflight', 'probe', 'save']);
    return f.calls.at(-1)[1];
  };
  return f;
}

// This provider exists only in the test Hub. None of its keys, schemes or
// permission names are registered in the client or a bundled catalog.
function demoTemplate() {
  const field = (key, extra) => ({ key, label: key, secret: false, required: true, ...extra });
  return {
    key: 'connector-demo', name: 'Demo', configurable: true, trust: 'reviewed',
    template: { type: 'stdio', command: 'soduwork-connector', args: ['demo'] },
    tools: [{ name: 'inspect_data', readOnly: true }, { name: 'write_data', readOnly: false }],
    connectionFields: [
      field('DEMO_NODE', { pattern: '^[a-zA-Z0-9.-]+$' }),
      field('DEMO_SOCKET', { default: '4201' }),
      field('DEMO_SPACE'), field('DEMO_LOGIN'),
      field('DEMO_AUTH', { secret: true }), field('DEMO_TLS', { type: 'boolean' }),
      field('DEMO_CA', { required: false }), field('ALLOW_WRITES', { type: 'boolean' }),
    ],
    setup: {
      kind: 'database', parser: 'uri', schemes: ['demo'], host: 'DEMO_NODE', port: 'DEMO_SOCKET',
      database: 'DEMO_SPACE', user: 'DEMO_LOGIN', auth: { mode: 'required', password: 'DEMO_AUTH' },
      tls: { mode: 'enable', key: 'DEMO_TLS', ca: 'DEMO_CA' },
    },
  };
}

test('a new catalog template drives the conversation, private card, probe and save with no provider registration', async () => {
  for (const input of ['Demo demo://db.invalid:4202/team?user=alex&ALLOW_WRITES=true&DEMO_TLS=false',
    'demo://db.invalid:4202/team?user=alex',
    'Demo DEMO_NODE=db.invalid DEMO_SOCKET=4202 DEMO_SPACE=team DEMO_LOGIN=alex']) {
    const f = guideFixture();
    f.api.capabilityCatalog = async () => ({ mcpTemplates: [...catalog, demoTemplate()] });
    await f.start('连接 ' + input + ' #财务');
    assert.match(f.prompt.title, /Demo/);
    await f.choose('read');
    assert.deepEqual([...f.prompt.ids], ['tls-on', 'tls-off']);
    assert.equal(f.calls.length, 0);
    await f.choose('tls-on');
    assert.ok(!f.prompt.ids.includes('skip'));
    assert.deepEqual(Array.from(f.prompt.fields, field => [field.key, field.required]), [['DEMO_AUTH', true], ['DEMO_CA', false]]);
    await f.submit({ DEMO_AUTH: 'local-only', DEMO_NODE: 'bogus', ALLOW_WRITES: 'true' });
    assert.doesNotMatch(JSON.stringify(f.prompt), /local-only|db\.invalid|alex/);
    await f.choose('probe');
    assert.deepEqual(f.calls.map(call => call[0]), ['preflight', 'probe']);
    await f.choose('save');
    const [op, spec] = f.calls.at(-1);
    assert.equal(op, 'save');
    assert.equal(spec.templateKey, 'connector-demo');
    assert.deepEqual([...spec.enabledTools], ['inspect_data']);
    assert.deepEqual([...spec.tags], ['财务']);
    assert.deepEqual({ ...spec.env }, { DEMO_NODE: 'db.invalid', DEMO_SOCKET: '4202', DEMO_SPACE: 'team',
      DEMO_LOGIN: 'alex', DEMO_AUTH: 'local-only', DEMO_TLS: 'true', DEMO_CA: '', ALLOW_WRITES: 'false' });
  }
});

test('a non-database service can require a verified credential and local-only HTTP in its template', async () => {
  const f = guideFixture();
  const template = {
    ...demoTemplate(),
    setup: { kind: 'service', auth: { mode: 'required', password: 'DEMO_AUTH' },
      tls: { mode: 'scheme', key: 'DEMO_ENDPOINT', localOnly: true } },
    connectionFields: [
      { key: 'DEMO_ENDPOINT', secret: false, required: true },
      { key: 'DEMO_AUTH', secret: true, required: false },
    ],
  };
  f.api.capabilityCatalog = async () => ({ mcpTemplates: [template] });
  const verified = f.api.probeMyMcpServer;
  f.api.probeMyMcpServer = async () => ({ ok: true, connectionState: 'configured', authenticationTested: false });
  await f.start('连接 Demo');
  await f.choose('read');
  for (const invalid of ['http://service.invalid', 'https://localhost:65536', 'https://localhost/path'])
    assert.throws(() => f.submit({ DEMO_ENDPOINT: invalid }));
  await f.submit({ DEMO_ENDPOINT: 'https://localhost:9001' });
  await f.choose('tls-off');
  assert.ok(!f.prompt.ids.includes('skip'));
  await f.submit({ DEMO_AUTH: 'fixture' });
  await f.choose('probe');
  assert.ok(!f.prompt.ids.includes('save'));
  f.api.probeMyMcpServer = verified;
  for (const id of ['retry', 'save']) await f.choose(id);
  const [op, spec] = f.calls.at(-1);
  assert.equal(op, 'save');
  assert.deepEqual({ ...spec.env }, { DEMO_ENDPOINT: 'http://localhost:9001', DEMO_AUTH: 'fixture' });
  f.connections.personal.push({ ...spec });
  const plan = await f.prepare('connector-demo');
  f.api.probeMyMcpServer = async () => ({ ok: true, authenticationTested: false });
  await assert.rejects(plan.reuse(spec.id), { code: 'probe' });
});

test('a custom database name and a built-in address require an explicit choice in either direction', async () => {
  for (const text of ['连接 Demo postgres://reader@localhost/team', '连接 PostgreSQL demo://reader@localhost/team']) {
    const f = guideFixture();
    f.api.capabilityCatalog = async () => ({ mcpTemplates: [...catalog, demoTemplate()] });
    await f.start(text);
    assert.deepEqual([...f.prompt.ids], ['use-address', 'use-requested']);
    await f.choose('use-address');
    await f.choose('read');
    assert.deepEqual([...f.prompt.ids], ['tls-on', 'tls-off']);
    assert.equal(f.calls.length, 0);
  }
});

test('a custom parser validates the declared port, rejects inline secrets and requires live authentication', async () => {
  const f = guideFixture();
  f.api.capabilityCatalog = async () => ({ mcpTemplates: [demoTemplate()] });
  const plan = await f.prepare('connector-demo');
  const chat = f.window.SoduWorkConnectorChat;
  for (const secret of ['demo://reader:fake@db.invalid/team', 'demo://db.invalid/team?%70wd=x']) {
    assert.equal(chat.request('连接 Demo ' + secret), undefined);
    assert.equal(plan.databaseInput.read(secret, 'demo'), undefined);
  }
  const values = { DEMO_NODE: 'db.invalid', DEMO_LOGIN: 'alex', DEMO_SPACE: 'team', DEMO_AUTH: 'fixture', DEMO_TLS: 'false' };
  await assert.rejects(plan.probe({ ...values, DEMO_SOCKET: '65536' }), { code: 'fields', field: 'DEMO_SOCKET' });
  await assert.rejects(plan.probe({ ...values, DEMO_CA: 'fixture' }), { code: 'fields' });
  assert.equal(f.calls.length, 0);
  f.api.probeMyMcpServer = async () => ({ ok: true, connectionState: 'configured', connectivityTested: true });
  await assert.rejects(plan.probe(values), { code: 'untested' });
  await assert.rejects(plan.save(values), { code: 'changed' });
  await f.start('连接 Demo');
  await f.choose('read');
  assert.equal(f.prompt.field, 'DEMO_NODE');
  assert.throws(() => f.submit({ DEMO_NODE: 'demo://db.invalid:65536/team?user=alex' }), /65535/);
  await f.submit({ DEMO_NODE: 'demo://db.invalid:4202/team?user=alex' });
  assert.deepEqual([...f.prompt.ids], ['tls-on', 'tls-off']);
});

test('custom setup is scoped to one catalog and rejects unsafe or ambiguous field and scheme mappings', async () => {
  const f = fixture();
  const template = demoTemplate();
  f.api.capabilityCatalog = async () => ({ mcpTemplates: [template] });
  const plan = await f.prepare(template.key);
  const address = 'demo://db.invalid/team?user=alex';
  assert.equal(plan.databaseInput.read(address).values.DEMO_NODE, 'db.invalid');
  assert.equal(f.window.SoduWorkDatabaseInput.read(address), undefined);
  const another = { ...template, key: 'connector-conflict', template: { command: 'soduwork-connector', args: ['conflict'] } };
  f.api.capabilityCatalog = async () => ({ mcpTemplates: [template, another] });
  assert.equal((await f.prepare(template.key)).databaseInput.read(address), undefined);
  for (const host of ['DEMO_AUTH', 'ALLOW_WRITES', 'DEMO_LOGIN', 'UNDECLARED']) {
    template.setup.host = host;
    await assert.rejects(f.prepare(template.key), { code: 'invalid' });
  }
  assert.equal(f.calls.length, 0);
});

test('a legacy Hub without setup metadata or a loopback TLS switch still requires a local CA', async () => {
  const f = databaseGuide();
  const legacy = { ...catalog.find(item => item.key === 'connector-postgres') };
  delete legacy.setup;
  legacy.connectionFields = legacy.connectionFields.filter(field => field.key !== 'LOCAL_TLS');
  f.api.capabilityCatalog = async () => ({ mcpTemplates: [legacy] });
  await f.start('连接 PostgreSQL postgres://reader@localhost/books');
  for (const action of ['read', 'tls-on']) await f.choose(action);
  assert.equal(f.prompt.fields.find(item => item.key === 'TLS_CA_PEM').required, true);
  assert.throws(() => f.submit({ PG_PASSWORD: 'fixture' }));
  await f.submit({ PG_PASSWORD: 'fixture', TLS_CA_PEM: 'fixture-ca' });
  for (const action of ['probe', 'save']) await f.choose(action);
  assert.equal(f.calls.at(-1)[1].env.TLS_CA_PEM, 'fixture-ca');
  assert.equal(f.calls.at(-1)[1].env.LOCAL_TLS, undefined);

  legacy.connectionFields = legacy.connectionFields.filter(field => field.key !== 'TLS_CA_PEM');
  await f.start('连接 PostgreSQL postgres://reader@localhost/books');
  await f.choose('read');
  await f.choose('tls-on');
  assert.match(f.prompt.title, /CA/);
  await f.choose('change-tls');
  await f.choose('tls-off');
  assert.equal(f.prompt.field, 'PG_PASSWORD');
  assert.ok(!f.prompt.ids.includes('probe'));
});

test('a conflicting JDBC address requires an explicit database choice before permissions or credentials', async () => {
  const text = '连接「MySQL」 jdbc:postgresql://ledger.example.invalid:55432/reporting_sample?currentSchema=public 用户名：report_reader';
  for (const useAddress of [true, false]) {
    const f = databaseGuide();
    await f.start(text, { templateKey: 'connector-mysql' });
    assert.deepEqual([...f.prompt.ids], ['use-address', 'use-requested']);
    assert.equal(f.calls.length, 0);
    await f.choose(useAddress ? 'use-address' : 'use-requested');
    assert.match(f.prompt.title, useAddress ? /PostgreSQL/ : /MySQL/);
    await f.choose('read');
    if (!useAddress) {
      assert.equal(f.prompt.field, 'MYSQL_HOST');
      assert.deepEqual(Array.from(f.prompt.fields, field => field.key), ['MYSQL_HOST', 'MYSQL_PORT', 'MYSQL_DATABASE', 'MYSQL_USER']);
      assert.throws(() => f.submit({ MYSQL_HOST: 'mysql.example.invalid', MYSQL_DATABASE: 'newdb' }));
      continue;
    }
    assert.deepEqual([...f.prompt.ids], ['tls-on', 'tls-off']);
    await f.choose('tls-on');
    assert.equal(f.prompt.field, 'PG_PASSWORD');
    assert.doesNotMatch(f.prompt.detail, /ledger|report_reader|reporting_sample|未应用/);
    const spec = await f.save();
    assert.equal(spec.templateKey, 'connector-postgres');
    const {PG_HOST, PG_PORT, PG_DATABASE, PG_USER, PG_PASSWORD, DISABLE_TLS, ALLOW_WRITES} = spec.env;
    assert.deepEqual([PG_HOST, PG_PORT, PG_DATABASE, PG_USER, PG_PASSWORD, DISABLE_TLS, ALLOW_WRITES],
      ['ledger.example.invalid', '55432', 'reporting_sample', 'report_reader', 'from-card', 'false', 'false']);
    assert.equal(spec.enabledTools.includes('insert_row'), false);
  }
});

test('the guide reuses only valid fields and asks once for an invalid or conflicting port', async () => {
  for (const text of ['连接 MySQL，IP：db.example.invalid，端口 65536，库名 dev，用户名 prod',
    '连接 MySQL，jdbc:mysql://db.example.invalid:3306/dev?user=prod，端口 3307']) {
    const f = databaseGuide();
    await f.start(text);
    await f.choose('read');
    assert.equal(f.prompt.field, 'MYSQL_PORT');
    await f.submit({ MYSQL_PORT: '3308' });
    await f.choose('tls-on');
    const spec = await f.save();
    assert.equal(spec.env.MYSQL_PORT, '3308');
    assert.equal(spec.env.MYSQL_DATABASE, 'dev');
    assert.equal(spec.env.MYSQL_USER, 'prod');
    assert.deepEqual([...(spec.tags || [])], []);
  }
});

test('database type names, multiple hosts and user-provided labels are distinct from connection values', async () => {
  const f = databaseGuide();
  const parse = f.window.SoduWorkDatabaseInput.read;
  assert.equal(parse('连接数据库 PostgreSQL jdbc:postgresql://db.example.invalid:5432/orders 用户名 reader').values.PG_DATABASE, 'orders');
  assert.equal(parse('连接数据库 MySQL，host=db.invalid user=reader').values.MYSQL_DATABASE, undefined);
  assert.equal(parse('连接 MySQL，jdbc:mysql://first.invalid:3306,second.invalid:3306/orders?user=reader'), undefined);
  assert.equal(parse('连接 MySQL mysql://a.invalid/db mysql://b.invalid/db'), undefined);
  assert.deepEqual([...parse('host=db.prod.example.invalid 用户名 admin 数据库 production','connector-postgres').tags], []);
  assert.deepEqual([...parse('连接 PostgreSQL #账务\njdbc:postgresql://db.prod.example.invalid/orders?user=reader').tags], ['账务']);
  await f.start('连接 PostgreSQL，数据库=orders，用户名=alice，端口=5432');
  await f.choose('read');
  assert.equal(f.prompt.field, 'PG_HOST');
  assert.throws(() => f.submit({ PG_HOST: 'jdbc:postgresql://db.example.invalid:65536/orders?user=reader' }), /65535/);
  await f.submit({ PG_HOST: 'jdbc:postgresql://db.example.invalid:5434/orders?user=reader' });
  await f.choose('tls-on');
  const spec = await f.save();
  assert.equal(spec.env.PG_PORT, '5434');
  assert.equal(spec.env.PG_USER, 'reader');
});

test('a partial public request asks only for missing fields and permits manual replacement', async () => {
  const f = databaseGuide();
  await f.start('连接 PostgreSQL，host=sql.example.invalid port=5434 dbname=reports');
  await f.choose('read');
  assert.equal(f.prompt.field, 'PG_USER');
  await f.submit({ PG_USER: 'reader' });
  await f.choose('tls-off');
  assert.equal(f.prompt.field, 'PG_PASSWORD');
  await f.choose('edit');
  await f.choose('read');
  assert.equal(f.prompt.field, 'PG_HOST');
  assert.equal(f.calls.length, 0);
});

test('pasting a JDBC address into the host card preserves the other answers and never enables unsafe options', async () => {
  const f = databaseGuide();
  await f.start('连接 PostgreSQL');
  await f.choose('read');
  assert.equal(f.prompt.field, 'PG_HOST');
  await f.submit({ PG_HOST: 'jdbc:postgresql://sql.example.invalid:5438/orders?user=reader&sslmode=disable&ALLOW_WRITES=true&currentSchema=sales' });
  assert.deepEqual([...f.prompt.ids], ['tls-on', 'tls-off']);
  await f.choose('tls-on');
  assert.match(f.prompt.detail, /未应用/);
  const {env} = await f.save();
  assert.equal(env.PG_USER, 'reader');
  assert.equal(env.PG_PORT, '5438');
  assert.equal(env.DISABLE_TLS, 'false');
  assert.equal(env.ALLOW_WRITES, 'false');
  assert.equal(Object.hasOwn(env, 'currentSchema'), false);
});

test('TLS is a per-connection decision even for complete URIs and local database addresses', async () => {
  for (const [service, url] of [
    ['PostgreSQL', 'jdbc:postgresql://localhost:5432/orders?user=reader&sslmode=disable'],
    ['MySQL', 'mysql://reader@127.0.0.1:3306/orders'],
    ['MongoDB', 'mongodb://reader@localhost:27017/orders?authSource=admin'],
    ['Redis', 'rediss://reader@localhost:6379/2'],
  ]) for (const enabled of [true, false]) {
    const f = databaseGuide();
    await f.start('连接 ' + service + ' ' + url);
    await f.choose('read');
    assert.deepEqual([...f.prompt.ids], ['tls-on', 'tls-off'], service);
    assert.match(f.prompt.detail, /明文/);
    assert.equal(f.calls.length, 0);
    await f.choose(enabled ? 'tls-on' : 'tls-off');
    const {env} = await f.save();
    if (service === 'Redis') assert.equal(env.REDIS_TLS, String(enabled));
    else {
      assert.equal(env.DISABLE_TLS, String(!enabled));
      assert.equal(env.LOCAL_TLS, enabled ? 'true' : undefined);
    }
  }
});

test('a private database correction keeps unedited fields but requires a fresh legacy scope and probe', async () => {
  const f = guideFixture(), attempts = [];
  f.api.probeMyMcpServer = async spec => {
    attempts.push(spec);
    return attempts.length === 1 ? { ok: false, connectionState: 'error' } :
      { ok: true, connectionState: 'verified', authenticationTested: true };
  };
  await f.startPaste('连接「PostgreSQL」\npostgresql://reader:fixture-pass@192.0.2.17:5433/store');
  for (const id of ['write', 'limited-resources']) await f.choose(id);
  await f.submit({ DATA_WRITE_SCOPE: 'orders' });
  await f.choose('tls-on');
  await f.submit({ TLS_CA_PEM: 'fixture-ca' });
  await f.choose('probe');
  assert.ok(f.prompt.ids.includes('change-details'));
  await f.choose('change-details');
  assert.deepEqual(Array.from(f.prompt.fields, field => field.key), ['PG_HOST', 'PG_PORT', 'PG_DATABASE', 'PG_USER']);
  assert.throws(() => f.submit({ PG_PORT: '65536' }), /端口/);
  assert.throws(() => f.submit({ PG_HOST: 'postgres://other:pw@somewhere.invalid' }));
  await f.submit({ PG_DATABASE: 'otherdb', ALLOW_WRITES: 'false', DATA_WRITE_SCOPE: '*' });
  assert.equal(attempts.length, 1);
  assert.deepEqual([...f.prompt.ids], ['all-resources', 'limited-resources']);
  await f.choose('limited-resources');
  await f.submit({ DATA_WRITE_SCOPE: 'products' });
  await f.submit({ PG_PASSWORD: 'replacement' });
  for (const id of ['probe', 'save']) await f.choose(id);
  assert.equal(attempts[0].env.PG_PASSWORD, 'fixture-pass');
  assert.equal(attempts[0].env.DATA_WRITE_SCOPE, 'orders');
  assert.deepEqual({ ...attempts[1].env }, { ...attempts[0].env, PG_DATABASE: 'otherdb', DATA_WRITE_SCOPE: 'products',
    PG_PASSWORD: 'replacement', TLS_CA_PEM: '' });
  assert.deepEqual(f.calls.at(-1)[1].env, attempts[1].env);
  assert.doesNotMatch(f.views.join(' '), /192\.0\.2\.17|fixture-pass|fixture-ca|reader|otherdb/);
});

test('a new host, port or user cannot inherit credentials from a failed private connection', async () => {
  for (const change of [{ PG_HOST: 'localhost' }, { PG_PORT: '5544' }, { PG_USER: 'other' }]) {
    const f = guideFixture(), probe = f.api.probeMyMcpServer;
    f.api.probeMyMcpServer = async () => ({ ok: false, connectionState: 'needs_auth' });
    await f.startPaste('连接「PostgreSQL」\npostgresql://reader:fixture-pass@192.0.2.17:5433/store');
    for (const id of ['read', 'tls-on']) await f.choose(id);
    await f.submit({ TLS_CA_PEM: 'fixture-ca' });
    for (const id of ['probe', 'change-details']) await f.choose(id);
    await f.submit(change);
    assert.equal(f.prompt.field, 'PG_PASSWORD');
    assert.throws(() => f.submit({}), /请先填写/);
    assert.deepEqual(f.calls.map(([op]) => op), ['preflight']);
    await f.submit({ PG_PASSWORD: 'replacement' });
    f.api.probeMyMcpServer = probe;
    for (const id of ['probe', 'save']) await f.choose(id);
    const { env } = f.calls.at(-1)[1];
    assert.equal(env.PG_PASSWORD, 'replacement');
    assert.equal(env.TLS_CA_PEM, '');
    assert.equal(env.LOCAL_TLS, change.PG_HOST ? 'true' : undefined);
    assert.equal(env.DISABLE_TLS, 'false');
    assert.equal(env[Object.keys(change)[0]], Object.values(change)[0]);
    assert.doesNotMatch(f.views.join(' '), /192\.0\.2\.17|fixture-pass|fixture-ca|reader|5544|replacement/);
  }
});

test('an HTTP database correction cannot change TLS or reuse a key at a different endpoint', async () => {
  const f = guideFixture(), probe = f.api.probeMyMcpServer;
  f.api.probeMyMcpServer = async () => ({ ok: false, connectionState: 'error' });
  await f.start('连接 Elasticsearch');
  await f.choose('read');
  await f.submit({ ES_URL: 'https://search.invalid:9200' });
  await f.choose('tls-on');
  await f.submit({ ES_API_KEY: 'fixture-key' });
  for (const id of ['probe', 'change-details']) await f.choose(id);
  assert.throws(() => f.submit({ ES_URL: 'http://search.invalid:9200' }), /TLS/);
  await f.submit({ ES_URL: 'https://search2.invalid:9200' });
  assert.equal(f.prompt.field, 'ES_API_KEY');
  await f.submit({});
  f.api.probeMyMcpServer = probe;
  await f.choose('probe');
  assert.equal(f.calls.at(-1)[1].env.ES_API_KEY, '');
  assert.doesNotMatch(f.views.join(' '), /search2?\.invalid|fixture-key/);
});

test('static MCP credential retries preserve the other header and keep both values out of prompts', async () => {
  const f = guideFixture(), probe = f.api.probeMyMcpServer;
  f.api.probeMyMcpServer = async () => ({ ok: false, connectionState: 'needs_auth' });
  await f.custom();
  await f.submit({ endpoint: 'https://custom.invalid/mcp', headers: 'X-API-Key, X-MCP-Key' });
  await f.choose('read');
  await f.submit({ 'X-API-Key': 'fixture-one', 'X-MCP-Key': 'fixture-two' });
  await f.choose('probe');
  assert.ok(!f.prompt.ids.includes('change-details'));
  await f.choose('credentials');
  await f.submit({ 'X-API-Key': 'fixture-new' });
  f.api.probeMyMcpServer = probe;
  await f.choose('probe');
  assert.deepEqual({ ...f.calls.at(-1)[1].headers }, { 'X-API-Key': 'fixture-new', 'X-MCP-Key': 'fixture-two' });
  assert.doesNotMatch(f.views.join(' '), /fixture-one|fixture-two|fixture-new/);
});

test('a failed TLS probe can change transport without re-reading secrets or sending a CA in plaintext mode', async () => {
  const f = databaseGuide();
  const probe = f.api.probeMyMcpServer;
  const certificates = [];
  f.api.probeMyMcpServer = async spec => {
    certificates.push(spec.env.TLS_CA_PEM);
    if (spec.env.DISABLE_TLS === 'true') return probe(spec);
    return { ok:false, connectionState:'error' };
  };
  await f.start('连接 PostgreSQL jdbc:postgresql://db.example.invalid:5555/orders?user=reader');
  for (const id of ['read','tls-on']) await f.choose(id);
  await f.submit({ PG_PASSWORD: 'from-card', TLS_CA_PEM: 'fixture-ca' });
  await f.choose('probe');
  assert.deepEqual(certificates, ['fixture-ca']);
  assert.ok(f.prompt.ids.includes('change-tls'));
  assert.ok(!f.prompt.ids.includes('save'));
  for (const id of ['change-tls','tls-off']) await f.choose(id);
  assert.match(f.prompt.detail, /明文/);
  assert.equal(f.calls.length, 1);
  assert.ok(!f.prompt.ids.includes('save'));
  for (const id of ['probe','save']) await f.choose(id);
  assert.deepEqual(certificates, ['fixture-ca', '']);
  const env = f.calls.at(-1)[1].env;
  assert.equal(env.TLS_CA_PEM, '');
  assert.equal(env.PG_PASSWORD, 'from-card');
  assert.equal(env.PG_PORT, '5555');
  assert.equal(env.DISABLE_TLS, 'true');
});

test('HTTP database transport changes preserve the chosen host and port, and S3 is HTTPS-only remotely', async () => {
  for (const [name, key, url, fields] of [
    ['ClickHouse', 'CH_URL', 'https://db.example.invalid:8123', ['default', 'orders']],
    ['Elasticsearch', 'ES_URL', 'http://search.example.invalid:9200', ['reader']],
    ['S3', 'S3_ENDPOINT', 'https://localhost:9000', ['us-west-1']],
    ['S3', 'S3_ENDPOINT', 'https://objects.example.invalid', ['us-west-1']],
  ]) {
    const f = guideFixture();
    await f.start('连接 ' + name);
    await f.choose('read');
    assert.equal(f.prompt.field, key);
    const details = Object.fromEntries(fields.map((value, index) =>
      [f.prompt.fields[index + 1].key, value === 'default' ? '' : value]));
    await f.submit({ [key]: url, ...details });
    const remoteS3 = url.includes('objects.');
    if (remoteS3) assert.ok(!f.prompt.ids.includes('tls-off'));
    else await f.choose(name === 'Elasticsearch' ? 'tls-on' : 'tls-off');
    await f.submit({ CH_PASSWORD:'fixture', ES_PASSWORD:'fixture', S3_ACCESS_KEY_ID:'test-user', S3_SECRET_ACCESS_KEY:'fixture' });
    for (const id of ['probe','save']) await f.choose(id);
    const saved = f.calls.at(-1)[1];
    assert.equal(saved.env[key], remoteS3 ? url : url.replace(/^https?:/, name === 'Elasticsearch' ? 'https:' : 'http:'));
  }
});

test('a database template still verifies its artifact before using public user fields', async () => {
  const f = databaseGuide();
  const draft = buildDraft({ type: 'stdio', command: 'soduwork-connector', args: ['postgres'], env: {} });
  const input = f.window.SoduWorkDatabaseInput.read('连接 PostgreSQL，PG_HOST=db.example.invalid PG_PORT=5544 PG_DATABASE=test PG_USER=guest');
  const plan = await f.prepare(undefined, { draft });
  assert.equal(plan.database, 'postgres');
  assert.equal(input.values.PG_PORT, '5544');
  assert.equal(input.values.PG_USER, 'guest');
  f.state.valid = false;
  await assert.rejects(plan.probe({ ...input.values, PG_PASSWORD: 'local-only' }), {code:'stale'});
  assert.equal(f.calls.length, 0);
});

test('SQL setup consumes inline private fields locally and waits for an explicit probe', async () => {
  for (const [source, provider, prefix, port] of [
    ['配置 MySQL，主机=db.invalid 端口=3306 用户名=viewer 库名=orders 密码=fixture#local', 'mysql', 'MYSQL', '3306'],
    ['帮我添加 PostgreSQL host=db.invalid:5432 dbname=orders user=viewer password=fixture#local', 'postgres', 'PG', '5432'],
    ['设置 PostgreSQL，jdbc:postgresql://viewer:fixture%23local@db.invalid/orders', 'postgres', 'PG', '5432'],
    ['配置 mysql://viewer:fixture%23local@db.invalid/orders', 'mysql', 'MYSQL', '3306'],
    ['新增 MySQL连接器，MYSQL_HOST=db.invalid;MYSQL_DATABASE=orders;MYSQL_PORT=3306;MYSQL_USER=viewer;MYSQL_PASSWORD=fixture#local',
      'mysql', 'MYSQL', '3306'],
  ]) {
    const f = guideFixture();
    await f.startPaste(source);
    await f.choose('read');
    await f.choose('tls-on');
    const password = prefix + '_PASSWORD';
    assert.equal(f.prompt.field, password);
    await f.submit({});
    assert.deepEqual(f.calls, []);
    assert.doesNotMatch(f.views.join(' '), /fixture#local|fixture%23local/);
    await f.choose('probe');
    assert.deepEqual(f.calls.map(call => call[0]), ['preflight', 'probe']);
    const spec = f.calls.at(-1)[1];
    assert.equal(spec.templateKey, 'connector-' + provider);
    assert.equal(spec.env[password], 'fixture#local');
    assert.equal(spec.env[prefix + '_USER'], 'viewer');
    assert.equal(spec.env[prefix + '_PORT'], port);
    assert.equal(spec.env[prefix + '_DATABASE'], 'orders');
    assert.equal(spec.env[prefix + '_HOST'], 'db.invalid');
    assert.doesNotMatch(f.views.join(' '), /fixture#local|fixture%23local/);
  }
});

test('private SQL pastes do not cross a changed driver, login, host or default port', () => {
  const f = guideFixture();
  const parser = f.window.SoduWorkDatabaseInput;
  const paste = '配置 MySQL host=db.invalid user=viewer database=orders password=fixture#local';
  for (const source of [paste + ' 主机=another.invalid', paste + ' 用户=other', paste + ' 密码=another',
    paste + ' PG_HOST=other.invalid', paste + ' token=another', paste + ' port=3306 port=3307',
    '配置 MySQL viewer:fixture@db.invalid:3306,other:fixture@another.invalid:3306',
    '设置 MySQL postgres://viewer:fixture@db.invalid/orders', '设置 MySQL host=db.invalid password=fixture',
    '配置 jdbc:postgresql://db.invalid/orders?password=fixture']) {
    assert.equal(parser.privatePaste(source), undefined);
  }
  assert.equal(parser.privatePaste(paste, 'connector-postgres'), undefined);
  const input = parser.privatePaste(paste, 'connector-mysql');
  assert.doesNotMatch(JSON.stringify(input), /fixture|#local/);
  const setup = f.window.SoduWorkConnectorConfig.setup({ key:'connector-mysql' });
  const plan = { database:'mysql', setup, fields:[{ key:'MYSQL_PORT', default:'3306' }] };
  const values = { ...input.values, MYSQL_PORT:'3306' };
  const changed = { ...plan, setup:{ ...setup, user:'MYSQL_OTHER' } };
  assert.equal(input.takePassword(changed, values, 'MYSQL_PASSWORD'), undefined);
  for (const key of ['MYSQL_HOST','MYSQL_USER','MYSQL_DATABASE','MYSQL_PORT'])
    assert.equal(input.takePassword(plan, { ...values, [key]:'other' }, 'MYSQL_PASSWORD'), undefined);
  assert.equal(input.takePassword(plan, values, 'MYSQL_PASSWORD'), 'fixture#local');
  assert.equal(input.takePassword(plan, values, 'MYSQL_PASSWORD'), undefined);
});

test('MongoDB requests new credentials after changing the authentication database of a private paste', async () => {
  const f = guideFixture();
  const attempts = [];
  f.api.probeMyMcpServer = async spec => {
    attempts.push({ ...spec.env });
    return attempts.length === 1 ? { ok: false, connectionState: 'needs_auth' } :
      { ok: true, connectionState: 'verified', authenticationTested: true, connectivityTested: true };
  };
  await f.startPaste('连接「MongoDB」\nmongodb://reader:fixture-pass@192.0.2.17:27017/store');
  await f.choose('read');
  await f.choose('tls-off');
  await f.submit({});
  await f.choose('probe');
  assert.equal(attempts[0].MONGO_DATABASE, 'store');
  assert.equal(attempts[0].MONGO_AUTH_DB, 'store');
  assert.equal(attempts[0].MONGO_PASSWORD, 'fixture-pass');
  assert.equal(attempts[0].DISABLE_TLS, 'true');
  await f.choose('change-auth-db');
  await f.submit({ MONGO_AUTH_DB: 'admin' });
  assert.equal(attempts.length, 1);
  assert.throws(() => f.submit({}), /请先填写/);
  await f.submit({ MONGO_PASSWORD: 'replacement' });
  await f.choose('probe');
  assert.deepEqual(attempts[1], { ...attempts[0], MONGO_AUTH_DB: 'admin', MONGO_PASSWORD: 'replacement' });
  assert.ok(f.prompt.ids.includes('save'));
  assert.doesNotMatch(f.views.join(' '), /fixture-pass/);
});

test('MongoDB direct settings skip the authentication database and keep the chosen write scope', async () => {
  for (const text of ['reader:fixture-pass@192.0.2.17:27017/store',
    '库名：store，密码：fixture-pass，IP：192.0.2.17，用户：reader，端口：27017']) {
    const f = guideFixture();
    f.api.probeMyMcpServer = async spec => ({ ok: true, connectionState: 'verified', authenticationTested: true,
      connectivityTested: true, target: spec.approvedTarget });
    await f.startPaste('连接「MongoDB」\n' + text);
    await f.choose('write');
    await f.choose('all-resources');
    await f.choose('tls-off');
    await f.submit({});
    assert.ok(!f.prompt.ids.includes('change-auth-db'));
    await f.choose('probe');
    await f.choose('save');
    const [op, { env, enabledTools }] = f.calls.at(-1);
    assert.equal(op, 'save');
    assert.equal(env.MONGO_DATABASE, 'store');
    assert.equal(env.MONGO_AUTH_DB, 'admin');
    assert.equal(env.MONGO_PASSWORD, 'fixture-pass');
    assert.equal(env.ALLOW_WRITES, 'true');
    assert.equal(env.DATA_WRITE_SCOPE, '*');
    assert.ok(enabledTools.includes('database_change'));
    assert.doesNotMatch(f.views.join(' '), /fixture-pass|MONGO_AUTH_DB/);
  }
});

test('MongoDB validates public inputs before advancing and skips irrelevant anonymous steps', async () => {
  const f = guideFixture();
  const plan = await f.prepare('connector-mongodb');
  const field = key => plan.fields.find(item => item.key === key);
  assert.equal(field('MONGO_SRV').type, 'boolean');
  assert.equal(plan.accepts(field('MONGO_HOST'), 'localhost'), true);
  assert.equal(plan.accepts(field('MONGO_HOST'), 'mongodb://localhost'), false);
  assert.equal(plan.accepts(field('MONGO_PORT'), '65536'), false);
  assert.equal(plan.accepts(field('MONGO_PASSWORD'), 'fixture'), false);
  f.api.probeMyMcpServer = async () => ({ ok: true, connectionState: 'configured', connectivityTested: true });
  await f.start('连接 MongoDB');
  await f.choose('read');
  assert.ok(!f.prompt.fields.some(field => field.key === 'MONGO_AUTH_DB'));
  await f.submit({ MONGO_HOST: 'localhost', MONGO_DATABASE: 'orders' });
  await f.choose('tls-off');
  await f.choose('probe');
  await f.choose('save');
  const [op, { env }] = f.calls.at(-1);
  assert.equal(op, 'save');
  assert.equal(env.MONGO_PORT, '27017');
  assert.equal(env.MONGO_SRV, 'false');
  assert.equal(env.DISABLE_TLS, 'true');
  assert.ok(!env.MONGO_USER && !env.MONGO_PASSWORD);
});

function databaseFixtures() {
  return {
    mysql: { MYSQL_HOST: 'localhost', MYSQL_DATABASE: 'orders', MYSQL_USER: 'reader', MYSQL_PASSWORD: 'fixture' },
    postgres: { PG_HOST: 'localhost', PG_DATABASE: 'orders', PG_USER: 'reader', PG_PASSWORD: 'fixture' },
    sqlite: { SQLITE_PATH: '/fixture.db' },
    mongodb: { MONGO_HOST: 'localhost', MONGO_DATABASE: 'orders', MONGO_USER: 'reader', MONGO_PASSWORD: 'fixture' },
    redis: { REDIS_HOST: 'localhost', REDIS_PASSWORD: 'fixture' },
    clickhouse: { CH_URL: 'https://example.invalid', CH_DATABASE: 'orders', CH_PASSWORD: 'fixture' },
    elasticsearch: { ES_URL: 'https://example.invalid', ES_API_KEY: 'fixture' },
  };
}

test('setup snapshots mask inputs and bind retries to the same action, revision and immutable payload', async () => {
  const f = fixture(), plan = await f.prepare('connector-mysql');
  const task = plan.task, start = task.inspect();
  assert.equal(start.state, 'ready');
  assert.equal(start.revision, 0);
  assert.equal(f.calls.length, 0);
  const values = databaseFixtures().mysql;
  const probe = { setupId: start.setupId, requestId: 'a', expectedRevision: 0, action: 'probe', values: { ...values } };
  const pending = task.apply(probe);
  probe.values.MYSQL_HOST = 'later.invalid';
  assert.equal(task.status().state, 'verifying');
  const repeated = task.apply({ ...probe, values });
  const first = await pending;
  assert.equal(first.state, 'verified');
  assert.equal(first.revision, 1);
  assert.equal(first.authenticationTested, true);
  assert.deepEqual(await repeated, first);
  assert.equal(f.calls.at(-1)[1].env.MYSQL_HOST, values.MYSQL_HOST);
  assert.equal((await task.apply(probe)).code, 'changed');
  assert.equal((await task.apply({ ...probe, action: 'save', values })).code, 'changed');
  const save = { requestId: 'b', expectedRevision: first.revision, action: 'save', values, tags: ['internal'] };
  assert.equal((await task.apply({ ...save, setupId: 'wrong' })).code, 'invalid');
  assert.equal((await task.apply({ ...save, expectedRevision: 0 })).code, 'changed');
  const [result, second] = await Promise.all([task.apply(save), task.apply(save)]);
  assert.equal(result.state, 'completed');
  assert.equal(result.revision, 2);
  assert.equal(result.id, f.calls.at(-1)[1].id);
  assert.equal(result.available, true);
  assert.deepEqual(second, result);
  assert.deepEqual(await task.apply(save), result);
  assert.deepEqual(task.cancel(), result);
  assert.deepEqual(task.status(), result);
  assert.equal((await task.apply({ ...save, requestId: 'again' })).code, 'stale');
  assert.doesNotMatch(JSON.stringify([start, first, task.status()]), /reader|fixture|orders|internal|localhost|MYSQL/);
  f.state.owner = 'another';
  assert.equal(task.status().id, undefined);
  assert.equal((await task.apply(save)).id, undefined);
  assert.deepEqual(f.calls.map(([op]) => op), ['preflight', 'probe', 'save']);
});

test('setup requires a fresh verification after changing the tested target or credentials', async () => {
  const f = fixture(), plan = await f.prepare('connector-mysql'), task = plan.task;
  const values = databaseFixtures().mysql;
  const run = (requestId, action, patch) => task.apply({ requestId, action, expectedRevision: task.status().revision,
    values: { ...values, ...patch } });
  assert.equal((await run('one', 'probe')).state, 'verified');
  const changed = await run('two', 'save', { MYSQL_PORT: '3307' });
  assert.equal(changed.code, 'changed');
  assert.equal(f.errorMessage(changed), '连接配置已变化，请重新测试后再保存');
  assert.equal((await run('three', 'save')).code, 'changed');
  assert.equal((await run('four', 'probe')).state, 'verified');
  const problem = await run('five', 'probe', { MYSQL_PASSWORD: '' });
  assert.equal(problem.code, 'credentials');
  assert.equal((await run('six', 'save')).code, 'changed');
  assert.equal(f.calls.some(([op]) => op === 'save'), false);
  assert.equal((await run('seven', 'probe', { MYSQL_PORT: '3307' })).state, 'verified');
  assert.equal((await run('eight', 'save', { MYSQL_PORT: '3307' })).state, 'completed');
  assert.equal(f.calls.at(-1)[1].env.MYSQL_PORT, '3307');
});

test('cancel, account change and expiry stop in-flight setup before dispatch and reject late receipts', async () => {
  for (const stop of ['cancel', 'expire', 'owner', 'view']) {
    const f = fixture();
    let expire;
    f.window.setTimeout = fn => { expire = fn; };
    const plan = await f.prepare('connector-mysql'), task = plan.task;
    const values = databaseFixtures().mysql;
    await task.apply({ requestId: 'a', action: 'probe', values, expectedRevision: 0 });
    const started = Promise.withResolvers(), release = Promise.withResolvers();
    f.api.myMcpServers = () => { started.resolve(); return release.promise; };
    const pending = task.apply({ requestId: 'b', action: 'save', values, expectedRevision: 1 });
    await started.promise;
    assert.equal(task.status().state, 'saving');
    if (stop === 'owner') f.state.owner = 'other-account';
    if (stop === 'view') f.state.current = false;
    if (stop === 'expire') expire();
    if (stop === 'cancel') await plan.cancel();
    const expected = task.status();
    assert.equal(expected.state, stop === 'cancel' ? 'cancelled' : 'expired');
    assert.deepEqual(await pending, expected);
    release.resolve(f.connections);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(task.status(), expected);
    assert.equal(f.calls.some(([op]) => op === 'save'), false);
  }
});

test('a save already dispatched cannot be cancelled, guessed successful or replayed after losing its receipt', async () => {
  for (const outcome of ['accepted', 'lost', 'expired', 'incomplete']) {
    const f = fixture();
    let expire;
    f.window.setTimeout = fn => { expire = fn; };
    const plan = await f.prepare('connector-mysql'), task = plan.task;
    const values = databaseFixtures().mysql;
    const request = { requestId: 'save', action: 'save', expectedRevision: 1, values };
    let saves = 0;
    const submitted = Promise.withResolvers(), answer = Promise.withResolvers();
    f.api.saveMyMcpServer = spec => { saves++; submitted.resolve(spec); return answer.promise; };
    await task.apply({ requestId: 'verify', action: 'probe', values, expectedRevision: 0 });
    const pending = task.apply(request);
    const spec = await submitted.promise;
    assert.equal(task.cancel().state, 'saving');
    assert.equal((await task.apply({ ...request, requestId: 'retry' })).code, 'busy');
    if (outcome === 'expired') expire();
    if (outcome === 'lost') answer.reject(Error('private-error-secret'));
    else answer.resolve({ ok: true, personal: outcome === 'incomplete' ? [] : [spec] });
    const result = await pending;
    assert.equal(result.state, outcome === 'accepted' ? 'completed' : 'unknown');
    assert.equal(result.ok, outcome === 'accepted');
    assert.deepEqual(await task.apply(request), result);
    assert.deepEqual(task.status(), result);
    if (!result.ok) {
      assert.match(f.errorMessage(result), /核对状态/);
      assert.doesNotMatch(JSON.stringify([result, f.errorMessage(result)]), /private-error|secret|reader|fixture|orders/);
      assert.equal((await task.apply({ ...request, requestId: 'other' })).state, 'unknown');
      await assert.rejects(plan.save(values), { code: 'stale' });
    }
    assert.equal(saves, 1);
  }
});

test('each database can prepare exactly one operation without enabling a legacy writer', async () => {
  const keys = ['DATA_INSERT_SCOPE', 'DATA_UPDATE_SCOPE', 'DATA_DELETE_SCOPE'];
  for (const [kind, values] of Object.entries(databaseFixtures())) {
    const f = fixture(), write = await f.prepare('connector-' + kind, { allowWrites: true });
    const target = { redis: 'orders:', postgres: 'sales.orders' }[kind] || 'orders';
    for (const key of keys) {
      await write.probe({ ...values, [key]: target });
      const { enabledTools, env } = f.calls.at(-1)[1];
      assert.deepEqual(keys.filter(name => Object.hasOwn(env, name)), [key], kind);
      assert.equal(env[key], target);
      assert.equal(env.ALLOW_WRITES, 'true');
      assert.deepEqual(Array.from(write.writeTools, tool => tool.name).filter(name => enabledTools.includes(name)),
        ['database_change'], kind);
    }
  }
});

test('database setup requires a live read-only receipt and never converts static validation into a save', async () => {
  for (const [kind, values] of Object.entries(databaseFixtures())) {
    const f = fixture(), plan = await f.prepare('connector-' + kind);
    assert.equal(plan.database, kind);
    for (const [result, code] of [
      [{ ok: true }, 'untested'],
      [{ ok: true, connectionState: 'configured', authenticationTested: false }, 'untested'],
      [{ ok: true, connectionState: 'verified', authenticationTested: false }, 'untested'],
      [{ ok: false, connectionState: 'needs_auth' }, 'dbAuth'],
      [{ ok: false, connectionState: 'offline' }, 'offline'],
      [{ ok: false, connectionState: 'error' }, kind === 'sqlite' ? 'sqlite' : 'dbProbe'],
    ]) {
      f.api.probeMyMcpServer = async () => result;
      await assert.rejects(plan.probe(values), { code });
      await assert.rejects(plan.save(values), { code: 'changed' });
    }
    assert.equal(f.calls.some(([op]) => op === 'save'), false);
    f.api.probeMyMcpServer = async () => ({ ok: true, connectionState: 'verified', authenticationTested: true });
    const report = await plan.probe(values);
    assert.equal(report.connectivityTested, true);
    assert.equal(report.authenticationTested, kind !== 'sqlite');
    assert.equal((await plan.save(values)).enabled, true);
  }
});

test('table probes require a fresh target-specific receipt before enabling a database', async () => {
  for (const [kind, fields] of Object.entries({
    postgres: { PG_HOST: 'localhost', PG_DATABASE: 'orders', PG_USER: 'reader', PG_PASSWORD: 'fixture' },
    mysql: { MYSQL_HOST: 'localhost', MYSQL_DATABASE: 'orders', MYSQL_USER: 'reader', MYSQL_PASSWORD: 'fixture' },
    clickhouse: { CH_URL: 'https://example.invalid', CH_DATABASE: 'orders', CH_PASSWORD: 'fixture' },
    sqlite: { SQLITE_PATH: '/fixture.db' },
  })) {
    const f = fixture(), plan = await f.prepare('connector-' + kind);
    const target = { ...fields, VERIFY_TABLE: kind === 'postgres' ? 'sales.orders' : 'orders' };
    const receipt = { ok: true, connectionState: kind === 'sqlite' ? 'configured' : 'verified',
      authenticationTested: kind !== 'sqlite', connectivityTested: true };
    for (const verificationScope of ['identity', 'database', 'file', undefined]) {
      f.api.probeMyMcpServer = async () => ({ ...receipt, verificationScope });
      await assert.rejects(plan.probe(target), { code: 'untested' });
      await assert.rejects(plan.save(target), { code: 'changed' });
    }
    f.api.probeMyMcpServer = async () => ({ ...receipt, verificationScope: 'table_read' });
    await assert.rejects(plan.probe({ ...fields, VERIFY_TABLE: 'orders; UPDATE orders' }), { code: 'fields' });
    assert.equal((await plan.probe(target)).verificationScope, 'table_read');
    await assert.rejects(plan.save({ ...fields, VERIFY_TABLE: 'other' }), { code: 'changed' });
    assert.equal((await plan.save(target)).verificationScope, 'table_read');
  }
});

test('chat can correct a rejected table without restarting database setup', async () => {
  const f = guideFixture();
  const probed = [];
  f.api.probeMyMcpServer = async ({ env }) => {
    probed.push(env.VERIFY_TABLE);
    return env.VERIFY_TABLE === 'orders'
      ? { ok: true, connectionState: 'configured', connectivityTested: true, verificationScope: 'table_read' }
      : { ok: false, connectionState: 'error' };
  };
  await f.start('连接 SQLite');
  await f.choose('read');
  await f.submit({ SQLITE_PATH: '/fixture.db' });
  await f.choose('limit');
  await f.submit({ READ_TABLES: 'orders, summary' });
  await f.choose('table');
  await f.submit({ VERIFY_TABLE: 'missing' });
  await f.choose('probe');
  await f.choose('table');
  await f.submit({ VERIFY_TABLE: 'orders' });
  await f.choose('probe');
  await f.choose('save');
  assert.deepEqual(probed, ['missing', 'orders']);
  const saved = f.calls.at(-1)[1].env;
  assert.equal(saved.VERIFY_TABLE, 'orders');
  assert.equal(saved.READ_TABLES, 'orders, summary');
  assert.equal(saved.SQLITE_PATH, '/fixture.db');
  assert.equal(saved.ALLOW_WRITES, 'false');
});

test('anonymous database connectivity requires a real ping, and reusing a saved account tests it again', async () => {
  const f = fixture(), ping = { ok: true, connectionState: 'configured', connectivityTested: true, authenticationTested: false };
  f.api.probeMyMcpServer = async () => ping;
  const session = await f.prepare('connector-redis');
  const values = { REDIS_HOST: 'localhost' };
  assert.equal((await session.probe(values)).authenticationTested, false);
  await assert.rejects(session.probe({ ...values, REDIS_PASSWORD: 'fixture' }), { code: 'untested' });
  await assert.rejects(session.save(values), { code: 'changed' });
  for (const company of [false, true]) {
    const saved = fixture(), name = 'Redis test';
    const target = { id: 'test-id', name, templateKey: 'connector-redis', enabled: true, env: values };
    saved.connections[company ? 'company' : 'personal'].push(target);
    if (company) saved.connections.enabledCompany.push(name);
    const planned = await saved.prepare('connector-redis');
    const api = company ? 'probeCompanyMcp' : 'probeMyMcpServer';
    saved.api[api] = async () => ({ ok: false, connectionState: 'needs_auth' });
    await assert.rejects(planned.reuse(target.id), { code: 'dbAuth' });
    saved.api[api] = async input => {
      assert.equal(company ? input : input.id, target.id);
      return ping;
    };
    assert.equal((await planned.reuse(target.id)).connectivityTested, true);
    assert.deepEqual(saved.calls, []);
  }
});

test('SQLite uses the real Hub and Runner probe, rejects empty and invalid files and leaves database bytes intact', async t => {
  const backend = path.resolve(__dirname, '../../hub-backend');
  const python = process.env.SODUWORK_TEST_PYTHON || path.join(backend, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const directory = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'connector-chat-database-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const f = fixture(), plan = await f.prepare('connector-sqlite');
  const script = [
    'from app.services import mcp_servers',
    'import json,sys,sqlite3,os',
    'item=mcp_servers.personal_spec(json.load(sys.stdin))',
    'filename=item["env"]["SQLITE_PATH"]',
    'if os.path.basename(filename)=="valid.sqlite":',
    ' db=sqlite3.connect(filename)',
    ' db.execute("CREATE TABLE private_table(label TEXT)")',
    ' db.execute("INSERT INTO private_table VALUES (?)",("private-row",))',
    ' db.commit()',
    ' db.close()',
    'before=open(filename,"rb").read() if os.path.isfile(filename) else None',
    'result=mcp_servers.probe_sync(item, 5)',
    'assert (open(filename,"rb").read() if os.path.isfile(filename) else None)==before',
    'print(json.dumps(result))',
  ].join('\n');
  f.api.probeMyMcpServer = async spec => {
    const run = spawnSync(python, ['-c', script], { cwd: backend, encoding: 'utf8', input: JSON.stringify(spec),
      env: { ...process.env, DATABASE_URL: 'sqlite+aiosqlite:///:memory:', SODUWORK_DATA_ROOT: directory,
        AUTH_SECRET: 'connector-chat-isolated-fixture-key', ADMIN_PASS: 'connector-chat-isolated-fixture-password' },
      timeout: 30000 });
    if (run.status !== 0 || /private-row|private_table/.test(run.stdout)) {
      t.diagnostic(run.stderr || 'Unexpected database probe result');
      return { ok: false, connectionState: 'offline' };
    }
    return JSON.parse(run.stdout);
  };
  fs.writeFileSync(path.join(directory, 'empty'), '');
  fs.writeFileSync(path.join(directory, 'bad'), 'invalid database');
  for (const filename of ['empty', 'bad', 'missing']) {
    const values = { SQLITE_PATH: path.join(directory, filename) };
    await assert.rejects(plan.probe(values), { code: 'sqlite' });
    await assert.rejects(plan.save(values), { code: 'changed' });
  }
  assert.equal(fs.existsSync(path.join(directory, 'missing')), false);
  const valid = { SQLITE_PATH: path.join(directory, 'valid.sqlite') };
  const report = await plan.probe(valid);
  assert.equal(report.connectivityTested, true);
  assert.equal(report.authenticationTested, false);
  assert.equal((await plan.save(valid)).enabled, true);
});

function managedFixture(flow, change = () => {}) {
  const f = guideFixture();
  const provider = {
    id: 'managed:inventory', managed: true, label: '库存服务', available: true, environment: 'test',
    url: 'https://inventory.example.invalid/mcp', revision: 'b'.repeat(64), flow, scopes: ['inventory.read'],
    tools: ['list_items'], actor: ['organizationKey', 'clientCredentials'].includes(flow) ? 'service' : 'user',
    transport: 'mcpHttp', authorizationUrl: 'https://login.example.invalid/authorize',
    redirectUri: 'https://hub.example.invalid/callback', clientId: 'my-client', resource: 'https://inventory.example.invalid/mcp',
  };
  f.connections.managedBindings = [provider];
  f.api.connectorOAuthProviders = async () => ({ providers: [provider] });
  f.api.startConnectorOAuth = async (id, connector, spec) => {
    f.calls.push(['start', id, connector, spec]);
    if (flow !== 'authorizationCodePkce') return { attemptId: 'attempt', state: 'connected' };
    const url = new URL(provider.authorizationUrl);
    for (const [key, value] of Object.entries({ state: 'attempt.fixture', code_challenge_method: 'S256',
      code_challenge: 'a'.repeat(43), client_id: provider.clientId, response_type: 'code', scope: 'inventory.read',
      resource: provider.resource, redirect_uri: provider.redirectUri })) url.searchParams.set(key, value);
    change(url);
    return { attemptId: 'attempt', authorizationUrl: url.href };
  };
  f.api.connectorOAuthStatus = async () => ({ state: 'connected',
    oauth: { provider: provider.id, connectionId: 'new-grant' }, previousConnectionId: f.state.previous });
  f.api.saveMyMcpServer = async (spec, original) => {
    f.calls.push(['save', spec, original]);
    return { ok: true, personal: [spec] };
  };
  return Object.assign(f, { provider });
}

function loginDraft(f, extra = {}) {
  f.provider.credentialHeaders = ['Authorization', 'X-Gateway'];
  return buildDraft({ url: f.provider.url, headers: { authorization: '', 'x-GATEWAY': '' },
    authHint: 'login', ...extra });
}

test('Studio matches legacy dual-header drafts and only a verified policy can open the browser', async () => {
  const f = managedFixture('authorizationCodePkce');
  const draft = loginDraft(f, { authHint: undefined, description: 'Keycloak JWT and a gateway key' });
  const plan = await f.prepare(undefined, { studio: true, draft });
  assert.equal(plan.oauth.provider, f.provider.id);
  assert.equal(plan.fields.length, 0);
  assert.equal(plan.unknownScope, false);
  assert.deepEqual(f.calls, []);
  await plan.authorize();
  await plan.probe();
  await plan.save({}, ['test']);
  assert.deepEqual(f.calls.map(([op]) => op), ['start', 'open', 'preflight', 'probe', 'save']);
  const [, saved] = f.calls.at(-1);
  assert.equal(saved.templateKey, f.provider.id);
  assert.deepEqual(Object.keys(saved.headers), []);
  assert.deepEqual([...saved.enabledTools], f.provider.tools);
  assert.equal(saved.oauth.connectionId, 'new-grant');
  assert.deepEqual(Object.keys(saved.keycloak), []);
  assert.doesNotMatch(JSON.stringify(f.calls), /x-gateway|keycloak jwt|authHint/i);
});

test('a canonical endpoint match preserves the exact resource URL approved by the Hub', async () => {
  for (const url of ['https://inventory.example.invalid', 'https://INVENTORY.example.invalid:443/mcp']) {
    const f = managedFixture('authorizationCodePkce');
    f.provider.resource = f.provider.url = url;
    const plan = await f.prepare(undefined, { draft: loginDraft(f) });
    assert.equal(plan.target, url);
    await plan.authorize();
    assert.equal(new URL(f.calls.find(([op]) => op === 'open')[1]).searchParams.get('resource'), url);
  }
});

test('Studio requires the exact service, protocol, header coverage, login flow and allowed tools', async () => {
  for (const override of [
    { url: 'https://inventory.example.invalid/mcp-dev' }, { url: 'https://inventory.example.invalid/mcp/' },
    { url: 'https://inventory.example.invalid:4000/mcp' }, { transport: 'httpsApi' },
    { managed: false }, { credentialHeaders: ['Authorization'] },
    { credentialHeaders: undefined }, { tools: ['list_items', 'another_tool'] },
    { flow: 'clientCredentials', actor: 'service' }, { flow: 'personalKey' },
  ]) {
    const f = managedFixture('authorizationCodePkce');
    const draft = loginDraft(f, { enabledTools: ['list_items'] });
    Object.assign(f.provider, override);
    const result = await f.prepare(undefined, { studio: true, draft, selection: { mode: 'static' } });
    assert.equal(result.question.kind, 'login', JSON.stringify(override));
    assert.equal(result.probe, undefined);
    assert.deepEqual(f.calls, []);
  }
  const f = managedFixture('authorizationCodePkce');
  const draft = loginDraft(f, { disabledTools: ['list_items'] });
  assert.equal((await f.prepare(undefined, { draft })).question.kind, 'login');
  f.api.connectorOAuthProviders = async () => { throw Error('unreachable'); };
  await assert.rejects(f.prepare(undefined, { draft }), { code: 'catalog' });
});

test('unavailable exact managed endpoints block static credential prompts until a successful retry', async () => {
  for (const authHint of ['static', 'login', undefined]) {
    const f = managedFixture('authorizationCodePkce');
    const draft = loginDraft(f, { authHint });
    f.provider.available = false;
    const result = await f.prepare(undefined, { studio: true, draft });
    assert.equal(result.question.kind, 'unavailable');
    assert.equal(result.fields, undefined);
    assert.equal(result.authorize, undefined);
    assert.deepEqual(f.calls, []);
  }
  const f = managedFixture('authorizationCodePkce');
  f.provider.available = false;
  f.provider.credentialHeaders = ['Authorization'];
  await f.custom();
  await f.submit({ endpoint: f.provider.url, headers: 'Authorization' });
  assert.equal(f.prompt.title, '暂时无法验证企业授权，请稍后重试。');
  assert.deepEqual([...f.prompt.ids], ['retry']);
  f.provider.available = true;
  await f.choose('retry');
  assert.ok(f.prompt.ids.includes('read'));
  assert.deepEqual(f.calls, []);
  const direct = managedFixture('authorizationCodePkce');
  direct.provider.available = false;
  await direct.start('连接企业服务「库存服务」', { templateKey: direct.provider.id });
  assert.equal(direct.prompt.title, '暂时无法验证企业授权，请稍后重试。');
  direct.provider.available = true;
  await direct.choose('retry');
  assert.ok(direct.prompt.ids.includes('read'));

  const shared = managedFixture('authorizationCodePkce');
  const draft = buildDraft({ url: shared.provider.url, headers: { Authorization: '' } });
  const other = { ...shared.provider, id: 'managed:key', flow: 'personalKey', credentialHeaders: ['Authorization'] };
  shared.provider.available = false;
  shared.api.connectorOAuthProviders = async () => ({ providers: [shared.provider, other] });
  const ambiguous = await shared.prepare(undefined, { draft, studio: true });
  assert.equal(ambiguous.question.kind, 'unavailable');
  assert.deepEqual(shared.calls, []);
});

test('only the active loopback Hub callback may use HTTP during managed browser login', async () => {
  const path = '/api/v1/mcp-servers/oauth/callback';
  for (const host of ['127.0.0.1', '[::1]', 'localhost']) {
    const f = managedFixture('authorizationCodePkce');
    f.api.hubBase = () => 'http://' + host + ':18989';
    f.provider.redirectUri = f.api.hubBase() + path;
    const plan = await f.prepare(undefined, { studio: true, draft: loginDraft(f) });
    await plan.authorize();
    assert.equal(new URL(f.calls.find(([op]) => op === 'open')[1]).searchParams.get('redirect_uri'), f.provider.redirectUri);
  }
  const base = 'http://127.0.0.1:18989';
  for (const [hub, redirect, extra] of [
    [undefined, base + path], [base, 'http://127.0.0.1:19000' + path], [base, base + '/other'],
    [base, base + path + '?query'], [base, base + path + '#fragment'], [base, base + '/x/..' + path],
    ['http://hub.invalid', 'http://hub.invalid' + path], [base, base + path, { authorizationUrl: base + path }],
    [base, base + path, { url: base + path, resource: base + path }],
  ]) {
    const f = managedFixture('authorizationCodePkce');
    if (hub) f.api.hubBase = () => hub;
    Object.assign(f.provider, { redirectUri: redirect }, extra);
    await assert.rejects(f.prepare(f.provider.id), { code: 'managed' });
    assert.deepEqual(f.calls, []);
  }
  const f = managedFixture('authorizationCodePkce', () => { f.api.hubBase = () => 'https://changed.invalid'; });
  f.api.hubBase = () => base;
  f.provider.redirectUri = base + path;
  const plan = await f.prepare(f.provider.id);
  await assert.rejects(plan.authorize());
  assert.deepEqual(f.calls.map(([op]) => op), ['start', 'cancel']);
});

test('Studio asks which matching managed environment to use and pins the selection to its revision', async () => {
  const f = managedFixture('authorizationCodePkce');
  const draft = loginDraft(f);
  const other = { ...f.provider, id: 'managed:second', environment: 'stage', revision: 'a'.repeat(64) };
  f.api.connectorOAuthProviders = async () => ({ providers: [other, f.provider] });
  const { question } = await f.prepare(undefined, { draft });
  assert.equal(question.kind, 'binding');
  assert.deepEqual(Array.from(question.bindings, item => item.environment), ['stage', 'test']);
  const selection = question.bindings[1];
  f.provider.available = false;
  const pending = await f.prepare(undefined, { draft, selection });
  assert.equal(pending.question.kind, 'unavailable');
  f.provider.available = true;
  const plan = await f.prepare(undefined, { draft, selection });
  assert.equal(plan.oauth.provider, f.provider.id);
  draft.authHint = 'static';
  await assert.rejects(plan.authorize(), { code: 'stale' });
  draft.authHint = 'login';
  f.provider.revision = 'd'.repeat(64);
  await assert.rejects(f.prepare(undefined, { draft, selection }), { code: 'stale' });
  assert.deepEqual(f.calls, []);
});

test('Studio keeps public, key-only and explicitly static endpoints on the ordinary route', async () => {
  const f = fixture();
  for (const extra of [{}, { headers: { 'X-Api-Key': '' } }, { headers: { Authorization: '' }, authHint: 'static' }]) {
    const draft = buildDraft({ url: 'https://static.invalid/mcp', ...extra });
    const plan = await f.prepare(undefined, { draft, studio: true });
    assert.equal(plan.unknownScope, true);
    assert.equal(plan.oauth, null);
    assert.deepEqual(Array.from(plan.fields, field => field.key), Object.keys(extra.headers || {}));
  }
  assert.deepEqual(f.calls, []);
});

test('an unspecified Authorization header asks once instead of treating every bearer as OAuth', async () => {
  const f = fixture();
  const draft = buildDraft({ url: 'https://orders.invalid/mcp', headers: { Authorization: '' } });
  const prepare = mode => f.prepare(undefined, { draft, studio: true, selection: { mode } });
  assert.equal((await prepare()).question.kind, 'method');
  assert.equal((await prepare('login')).question.kind, 'login');
  assert.equal((await prepare('static')).fields[0].key, 'Authorization');
  assert.deepEqual(f.calls, []);
});

test('ambiguous legacy text cannot require login or bypass explicit login metadata', async () => {
  const f = fixture();
  for (const description of ['No OAuth, API key only', '不需要单点登录，仅需 API Key', '开发：API Key；生产：OAuth']) {
    const row = { url: 'https://orders.invalid/mcp', description, headers: { 'X-Api-Key': '' } };
    const result = await f.prepare(undefined, { studio: true, draft: buildDraft(row) });
    assert.equal(result.question.kind, 'method');
    const required = await f.prepare(undefined, { studio: true, draft: buildDraft({ ...row, authHint: 'login' }) });
    assert.equal(required.question.kind, 'login');
  }
});

test('managed personal keys travel only from the private card to the Hub authorization attempt', async () => {
  const f = managedFixture('personalKey');
  await f.start('连接 库存服务 #研发');
  await f.choose('read');
  assert.equal(f.prompt.field, 'PERSONAL_API_KEY');
  await f.submit({ PERSONAL_API_KEY: 'private-value' });
  for (const action of ['probe', 'save']) await f.choose(action);
  const [, id, connector, data] = f.calls.find(([name]) => name === 'start');
  const [, saved] = f.calls.find(([name]) => name === 'save');
  assert.equal(id, f.provider.id);
  assert.equal(connector, saved.id);
  assert.equal(data.key, 'private-value');
  assert.equal(data.revision, f.provider.revision);
  assert.equal(saved.oauth.connectionId, 'new-grant');
  assert.deepEqual([...saved.tags], ['研发']);
  assert.deepEqual([...saved.enabledTools], ['list_items']);
  assert.equal(saved.url, f.provider.url);
  assert.doesNotMatch(JSON.stringify(f.calls.filter(([name]) => name !== 'start')), /private-value|PERSONAL_API_KEY/);
});

test('managed browser login pins the issuer, callback, client, resource, scope and PKCE before opening', async () => {
  for (const change of [
    url => { url.host = 'something-else.invalid'; },
    url => url.searchParams.set('redirect_uri', 'https://attacker.invalid'),
    url => url.searchParams.set('client_id', 'other-client'),
    url => url.searchParams.set('resource', 'https://other.invalid/mcp'),
    url => url.searchParams.append('scope', 'inventory.write'),
    url => url.searchParams.set('code_challenge_method', 'plain'),
    url => url.searchParams.set('state', 'other.nonce'),
    url => url.searchParams.set('access_token', 'no'),
  ]) {
    const f = managedFixture('authorizationCodePkce', change);
    const plan = await f.prepare(f.provider.id);
    await assert.rejects(plan.authorize());
    assert.deepEqual(f.calls.map(([name]) => name), ['start', 'cancel']);
  }
  const f = managedFixture('authorizationCodePkce');
  await f.start('连接企业服务「库存服务」', { templateKey: f.provider.id });
  for (const action of ['read', 'oauth', 'probe', 'save']) await f.choose(action);
  assert.equal(f.calls.filter(([name]) => name === 'open').length, 1);
  assert.equal(f.calls.find(([name]) => name === 'save')[1].oauth.provider, f.provider.id);
});

test('managed service identities need explicit approval and do not claim identity without a receipt', async () => {
  for (const flow of ['clientCredentials', 'organizationKey']) {
    const f = managedFixture(flow);
    await f.start('连接 库存服务');
    assert.equal(f.calls.length, 0);
    await f.choose('read');
    assert.equal(f.calls[0][0], 'start');
    assert.deepEqual(Object.keys(f.calls[0][3]), ['revision']);
    assert.equal(f.calls.some(([name]) => name === 'open'), false);
    const plan = await f.prepare(f.provider.id);
    await plan.authorize();
    f.api.probeMyMcpServer = async () => ({ ok: true, connectionState: 'configured', authenticationTested: false });
    assert.equal((await plan.probe()).authenticationTested, false);
    f.api.probeMyMcpServer = async () => ({ ok: true, connectionState: 'verified', authenticationTested: false });
    await assert.rejects(plan.probe());
    await assert.rejects(plan.save());
    await plan.cancel();
  }
});

test('managed account renewal pins the old connection, tools, endpoint, id and tags', async () => {
  const f = managedFixture('authorizationCodePkce');
  f.provider.tools.push('list_labels');
  const first = await f.prepare(f.provider.id);
  await first.authorize();
  await first.probe();
  await first.save({}, ['研发']);
  const prior = f.calls.find(([name]) => name === 'save')[1];
  prior.oauth = { provider: f.provider.id, connectionId: 'old-grant' };
  prior.enabledTools = [...prior.enabledTools].reverse();
  Object.assign(prior, { description: 'Inventory', startupTimeoutSeconds: 11, toolTimeoutSeconds: 75 });
  f.connections.personal.push(prior);
  const fresh = await f.prepare(f.provider.id);
  assert.notEqual(fresh.name, prior.name);
  const renew = () => f.prepare(f.provider.id, { reconnectId: prior.id });
  const stale = await renew();
  await assert.rejects(stale.authorize());
  f.state.previous = prior.oauth.connectionId;
  const renewal = await renew();
  await renewal.authorize();
  await renewal.probe();
  await renewal.save({}, ['other']);
  const [, saved, original] = f.calls.filter(([name]) => name === 'save').at(-1);
  assert.equal(saved.id, prior.id);
  assert.equal(original.oauth.connectionId, prior.oauth.connectionId);
  assert.deepEqual([...saved.tags], ['研发']);
  assert.deepEqual(JSON.parse(JSON.stringify(saved)), JSON.parse(JSON.stringify({
    ...prior, oauth: { ...prior.oauth, connectionId: 'new-grant' },
  })));
  prior.env = { EXTRA: 'unexpected' };
  await assert.rejects(renew(), { code: 'stale' });
  prior.env = {};
  prior.enabledTools = ['other'];
  await assert.rejects(renew());
  prior.enabledTools = [...f.provider.tools];
  prior.url = 'https://other.invalid/mcp';
  await assert.rejects(renew());
  await assert.rejects(f.prepare(f.provider.id, { allowWrites: true }));
  f.provider.tools = ['*'];
  await assert.rejects(f.prepare(f.provider.id));
});

test('directory renewal requires an explicit independent connection when the Hub cannot verify the old account or policy', async () => {
  for (const changed of [false, true]) {
    const f = managedFixture('authorizationCodePkce');
    const url = changed ? 'https://old.inventory.invalid/mcp' : f.provider.url;
    const prior = { id: 'old', name: 'Inventory', tags: ['研发'], templateKey: f.provider.id, type: 'http', url,
      approved: true, approvedTarget: url, enabled: true, enabledTools: f.provider.tools,
      oauth: { provider: f.provider.id, connectionId: 'old-grant' } };
    f.connections.personal.push(prior);
    f.api.probeMyMcpServer = async spec => spec.id === prior.id ?
      { ok: !changed, connectionState: changed ? 'needs_auth' : 'configured', requiresNewConnection: true } :
      { ok: true, connectionState: 'configured', authenticationTested: false, requiresNewConnection: true };
    await f.start('重新授权当前连接', { templateKey: f.provider.id, assetId: prior.id });
    assert.deepEqual(f.calls, []);
    for (const action of ['new', 'oauth', 'probe', 'save']) await f.choose(action);
    const [, saved, original] = f.calls.find(([name]) => name === 'save');
    assert.equal(original, null);
    assert.notEqual(saved.id, prior.id);
    assert.equal(f.calls.find(([name]) => name === 'start')[2], saved.id);
    assert.equal(saved.url, f.provider.url);
    assert.deepEqual([...saved.tags], ['研发']);
    assert.equal(saved.oauth.connectionId, 'new-grant');
    assert.equal(prior.oauth.connectionId, 'old-grant');
    f.api.probeMyMcpServer = async () => ({ ok: false, connectionState: 'offline', requiresNewConnection: true });
    await assert.rejects(f.prepare(f.provider.id, { reconnectId: prior.id }), { code: 'offline' });
    f.api.probeMyMcpServer = async () => ({ ok: false, connectionState: 'error' });
    await assert.rejects(f.prepare(f.provider.id, { reconnectId: prior.id }), { code: 'probe' });
  }
});

test('a password retry keeps connection metadata, preserves spaces and requires a new probe', async () => {
  const f = guideFixture();
  const probe = f.api.probeMyMcpServer;
  f.api.probeMyMcpServer = async () => ({ ok: false, connectionState: 'needs_auth' });
  await f.start('连接 PostgreSQL');
  await f.choose('read');
  await f.submit({ PG_HOST: 'db.invalid', PG_DATABASE: 'orders', PG_USER: 'reader' });
  await f.choose('tls-on');
  await f.submit({ PG_PASSWORD: 'first', TLS_CA_PEM: 'retained-ca' });
  await f.choose('probe');
  await f.choose('credentials');
  assert.equal(f.prompt.field, 'PG_PASSWORD');
  assert.equal(f.prompt.fields.every(item => item.secret && !item.default), true);
  assert.doesNotMatch(JSON.stringify(f.prompt), /first|db[.]invalid/);
  await f.submit({ PG_PASSWORD: ' second ' });
  assert.equal(f.prompt.ids.includes('save'), false);
  f.api.probeMyMcpServer = probe;
  await f.choose('probe');
  await f.choose('save');
  assert.equal(f.calls.at(-1)[1].env.PG_PASSWORD, ' second ');
  assert.equal(f.calls.at(-1)[1].env.TLS_CA_PEM, 'retained-ca');
  assert.equal(f.calls.at(-1)[1].env.PG_HOST, 'db.invalid');
});

test('a private form admits only approved header names, rejects multiline and padded tokens', async () => {
  const f = guideFixture();
  f.connections.personal.push({ name: 'Orders', id: 'previous', type: 'http', url: 'https://orders.invalid/mcp',
    headers: { Authorization: 'masked', 'X-API-Key': 'masked' }, tags: [], enabled: true, enabledTools: ['list_orders'] });
  await f.start('为当前连接添加另一个账号 #仓库', { assetId: 'previous', operation: 'create' });
  await f.choose('read');
  assert.deepEqual(Array.from(f.prompt.fields, field => [field.key, field.secret]),
    [['Authorization', true], ['X-API-Key', true]]);
  for (const value of ['bad\nheader', ' padded ', ''])
    assert.throws(() => f.submit({ Authorization: value, 'X-API-Key': 'key' }));
  await f.submit({ Authorization: 'Bearer sample', 'X-API-Key': 'key', 'X-Unapproved': 'third' });
  assert.equal(f.calls.length, 0);
  await f.choose('probe');
  assert.deepEqual({ ...f.calls.at(-1)[1].headers }, { Authorization: 'Bearer sample', 'X-API-Key': 'key' });
});

function personalLoginFixture(mode = 'metadata') {
  const f = managedFixture('authorizationCodePkce');
  const preview = { ...f.provider, mode, issuer: 'https://login.example.invalid' };
  if (mode === 'register') preview.clientId = '';
  f.api.connectorOAuthProviders = async () => ({ providers: [], selfService: true });
  f.api.discoverConnectorOAuth = async request => { f.calls.push(['discover', request]); return preview; };
  const authorize = f.api.startConnectorOAuth;
  f.api.startConnectorOAuth = async (provider, id, spec) => {
    assert.equal(provider, 'managed:self-' + id.replaceAll('-', ''));
    f.provider.id = provider;
    return { ...await authorize(provider, id, spec), clientId: f.provider.clientId };
  };
  f.api.reviewConnectorOAuth = async ref => {
    assert.equal(ref, 'new-grant');
    return { provider: f.provider.id, tools: ['list_items'] };
  };
  return { ...f, get prompt() { return f.prompt; }, preview };
}

test('choosing a service scope never silently selects the rest or authorizes the browser', async () => {
  const f = personalLoginFixture('registered');
  f.api.discoverConnectorOAuth = async input => {
    f.calls.push(['discover', Array.from(input.scopes)]);
    return input.scopes.length ? f.preview : { mode: 'scope', issuer: f.preview.issuer,
      scopeOptions: ['inventory.read', 'inventory.write', 'admin'] };
  };
  await f.custom();
  await f.submit({ endpoint: f.provider.url });
  assert.ok(f.prompt.ids.includes('scope-0') && f.prompt.ids.includes('settings'));
  assert.ok(!f.prompt.ids.includes('oauth'));
  await f.choose('scope-0');
  assert.deepEqual(f.calls, [['discover', []], ['discover', ['inventory.read']]]);
  assert.ok(f.prompt.ids.includes('oauth'));
  assert.doesNotMatch(f.prompt.detail, /inventory.write|admin/);
});

test('a custom scope selection carries only the explicit set into the second discovery', async () => {
  const f = personalLoginFixture('registered');
  f.api.discoverConnectorOAuth = async input => {
    f.calls.push(Array.from(input.scopes));
    return input.scopes.length ? { ...f.preview, scopes: input.scopes } : {
      mode: 'scope', issuer: f.preview.issuer, scopeOptions: ['openid', 'inventory.read', 'admin'],
    };
  };
  await f.custom();
  await f.submit({ endpoint: f.provider.url });
  await f.choose('settings');
  assert.equal(f.prompt.fields.find(field => field.key === 'scopes').default, '');
  assert.throws(() => f.submit({ scopes: '' }));
  await f.submit({ scopes: 'openid inventory.read' });
  assert.deepEqual(f.calls, [[], ['openid', 'inventory.read']]);
  assert.ok(f.prompt.ids.includes('oauth'));
  assert.doesNotMatch(f.prompt.detail, /admin/);
});

test('a saved issuer is a choice and still requires fresh discovery and consent', async () => {
  const f = personalLoginFixture('registered');
  f.api.discoverConnectorOAuth = async input => {
    f.calls.push(['discover', input.issuer]);
    return input.issuer ? f.preview : { mode: 'issuer', issuerSource: 'saved', issuers: [f.preview.issuer] };
  };
  await f.custom();
  await f.submit({ endpoint: f.provider.url });
  assert.ok(f.prompt.ids.includes('website') && f.prompt.ids.includes('settings'));
  assert.deepEqual(f.calls.map(row => row[1]), ['']);
  await f.choose('issuer-0');
  assert.deepEqual(f.calls.map(row => row[1]), ['', f.preview.issuer]);
  assert.ok(f.prompt.ids.includes('oauth'));
  assert.doesNotMatch(f.prompt.detail, /my-client/);
  await f.choose('oauth');
  assert.deepEqual(f.calls.slice(0, 4).map(row => row[0]), ['discover', 'discover', 'start', 'open']);
  assert.equal(f.calls[2][3].register, false);
  assert.equal(f.calls[2][3].personal.clientId, '');
});

test('saved issuer suggestions cannot display credential-bearing URLs or start login', async () => {
  const f = personalLoginFixture();
  f.api.discoverConnectorOAuth = async () => ({ mode: 'issuer', issuerSource: 'saved',
    issuers: ['https://login.example.invalid/?code=private-fixture'] });
  await f.custom();
  await f.submit({ endpoint: f.provider.url });
  assert.ok(f.prompt.ids.includes('retry'));
  assert.ok(!f.prompt.ids.includes('issuer-0'));
  assert.doesNotMatch(JSON.stringify(f.prompt), /private-fixture/);
  assert.deepEqual(f.calls, []);
});

test('new accounts rediscover the public application without copying the first account grant', async () => {
  const f = personalLoginFixture();
  const info = { ...f.provider, personal: true, id: 'managed:self-' + 'a'.repeat(32),
    credentialHeaders: ['Authorization', 'X-Gateway'], issuer: f.preview.issuer, registeredClient: 'original-app' };
  f.api.connectorOAuthProviders = async () => ({ providers: [info], selfService: true });
  const { question } = await f.prepare(info.id);
  assert.equal(question.kind, 'discover');
  assert.equal(question.request.clientId, '');
  assert.equal(question.request.issuer, info.issuer);
  assert.equal(question.request.header, 'X-Gateway');
  assert.deepEqual(Array.from(question.request.enabledTools), info.tools);
  assert.deepEqual(f.calls, []);
});

test('personal discovery uses the main process browser and keeps the local binding through save', async () => {
  const f = personalLoginFixture('registered');
  Object.assign(f.preview, { source: 'local', redirectUri: 'http://127.0.0.1:43731/' });
  f.api.startConnectorOAuth = async (provider, id, spec) => {
    assert.equal(provider, 'managed:self-' + id.replaceAll('-', ''));
    f.provider.id = provider;
    f.calls.push(['start', provider, id, spec]);
    return { attemptId: 'local-attempt', source: 'local', openedExternally: true };
  };
  f.api.connectorOAuthStatus = async () => ({ state: 'connected',
    oauth: { provider: f.provider.id, connectionId: 'local-grant' } });
  f.api.reviewConnectorOAuth = async ref => {
    assert.equal(ref, 'local-grant');
    return { provider: f.provider.id, tools: ['list_items'] };
  };
  await f.custom();
  await f.submit({ endpoint: f.provider.url });
  await f.choose('oauth');
  assert.match(f.prompt.detail, /list_items/);
  await f.choose('probe');
  await f.choose('save');
  assert.deepEqual(f.calls.map(row => row[0]), ['discover', 'start', 'preflight', 'probe', 'save']);
  assert.equal(f.calls.at(-1)[1].oauth.connectionId, 'local-grant');
});

test('registration requires separate consent and secret input stays out of discovery, probe and save', async () => {
  const f = personalLoginFixture('register');
  await f.custom();
  await f.submit({ endpoint: f.provider.url, headers: 'Authorization, X-API-Key' });
  await f.choose('login');
  assert.deepEqual(f.calls.map(row => row[0]), ['discover']);
  await f.choose('oauth');
  assert.equal(f.prompt.field, 'GATEWAY_KEY');
  await f.submit({ GATEWAY_KEY: 'synthetic-key' });
  assert.match(f.prompt.detail, /list_items/);
  assert.equal(f.calls[1][3].register, true);
  assert.equal(f.calls[1][3].key, 'synthetic-key');
  await f.choose('probe');
  await f.choose('save');
  assert.deepEqual(f.calls.map(row => row[0]), ['discover', 'start', 'open', 'preflight', 'probe', 'save']);
  assert.doesNotMatch(JSON.stringify(f.calls.filter(row => row[0] !== 'start')), /synthetic-key/);
  assert.deepEqual(Array.from(f.calls.at(-1)[1].enabledTools), ['list_items']);
});

test('an untrusted draft cannot trigger network discovery or widen the reviewed tool list', async () => {
  const f = personalLoginFixture();
  const draft = loginDraft(f, { enabledTools: ['only_this'] });
  const request = { draft, studio: true };
  const { question } = await f.prepare(undefined, request);
  assert.equal(question.kind, 'discover');
  assert.equal(question.loginOnly, true);
  assert.deepEqual(f.calls, []);
  const selection = { mode: 'login', discovery: { request: question.request, preview: f.preview } };
  const plan = await f.prepare(undefined, { ...request, selection });
  await assert.rejects(plan.authorize({ GATEWAY_KEY: 'synthetic-key' }), { code: 'review' });
  assert.equal(f.calls.at(-1)[0], 'cancel');
  f.preview.resource = 'https://other.invalid/mcp';
  await assert.rejects(f.prepare(undefined, { ...request, selection }), { code: 'stale' });
  assert.equal(f.calls.some(row => row[0] === 'save'), false);
});

test('private configuration cannot be submitted to a different Hub after consent', async () => {
  const f = personalLoginFixture();
  await f.custom();
  await f.submit({ endpoint: f.provider.url });
  assert.ok(f.prompt.ids.includes('oauth'));
  f.state.owner = 'different';
  await f.choose('oauth');
  assert.deepEqual(f.calls.map(row => row[0]), ['discover']);
});

test('a login-only policy and a failed discovery never silently downgrade to static credentials', async () => {
  const f = personalLoginFixture();
  f.api.discoverConnectorOAuth = async () => { throw Error('private provider message'); };
  await f.custom();
  await f.submit({ endpoint: f.provider.url, headers: 'Authorization' });
  await f.choose('login');
  assert.deepEqual(Array.from(f.prompt.ids), ['retry', 'settings', 'edit']);
  assert.doesNotMatch(JSON.stringify(f.prompt), /private provider/);
  assert.deepEqual(f.calls, []);
});

test('JavaScript sign-in redirects can suggest an issuer only after explicit confirmation', async () => {
  const f = personalLoginFixture();
  let notify, closed = false;
  f.window.ChatWorkbench = { openConnectorWebsite(url, onIssuer) {
    assert.equal(url, 'https://inventory.example.invalid/login');
    notify = onIssuer;
    return () => { closed = true; };
  } };
  f.api.discoverConnectorOAuth = async data => {
    f.calls.push(['discover', data.issuer]);
    return data.issuer ? f.preview : { mode: 'issuer' };
  };
  await f.custom();
  await f.submit({ endpoint: f.provider.url });
  await f.choose('login');
  assert.throws(() => f.submit({ website: 'https://other.invalid/login' }), /HTTPS/);
  await f.submit({ website: 'https://inventory.example.invalid/login' });
  notify(f.preview.issuer);
  assert.equal(closed, true);
  assert.equal(f.calls.length, 2);
  assert.equal(f.prompt.detail, f.preview.issuer);
  await f.choose('discover');
  assert.equal(f.calls[2][1], f.preview.issuer);
  assert.ok(f.prompt.ids.includes('oauth'));
  assert.equal(f.calls.some(row => row[0] === 'open'), false);
});
