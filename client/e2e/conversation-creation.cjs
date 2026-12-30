'use strict';

// Exercise the full desktop layout and built-in catalog without a model or a real account.
const electron = require('electron');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const assert = require('node:assert/strict');
if (typeof electron === 'string') {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'soduwork-creator-'));
  try {
    const run = require('node:child_process').spawnSync(electron, [__filename, profile, process.argv[2] || ''],
      { env, stdio: 'inherit', timeout: 90000, windowsHide: true });
    process.exitCode = run.status ?? 1;
  } finally { fs.rmSync(profile, { recursive: true, force: true }); }
} else {
  const { app, BrowserWindow, session, net } = electron;
  app.setPath('userData', process.argv[2]);
  app.disableHardwareAcceleration();
  const dir = path.join(__dirname, '..'), out = process.argv[3] || process.argv[2];
  const read = file => fs.readFileSync(path.join(dir, file), 'utf8');
  const desk = path.join(dir, 'desk.html');
  const creators = {
    plugin: { pluginId: 'local:plugin-builder', name: '插件开发助手' },
    skill: { pluginId: 'local:skill-studio', name: 'Skill 创建与优化' },
    connector: { pluginId: 'local:mcp-studio', name: '连接器快速配置' },
  };
  function configure(items, connectors, orders, projects, legacy) {
    const api = window.soduWorkAPI.conversationSession;
    const recommended = { pluginId: 'fixture-weekly', name: '周报工具', enabled: true, template: 'app',
      ui: { contributions: [{ slot: 'workspace.navigation' }] } };
    window.fixtureData.pluginCatalog = { items: [...items, recommended] };
    window.fixtureData.composeRecommendations = { items: [{ targetId: recommended.pluginId, surface: 'compose', kind: 'app' }] };
    window.fixtureData.capabilityCatalog.mcpTemplates = connectors.map(item => ({
      key: 'connector-' + item.id, name: item.name, configurable: true, setup: item.setup, connectionFields: item.fields, tools: item.tools,
      category: item.category, trust: 'reviewed',
      template: { type: 'stdio', command: 'soduwork-connector', args: [item.id] },
    }));
    const account = window.fixtureData.myMcpServers = { personal: [], company: [], enabledCompany: [] };
    if (legacy) {
      // Older Hubs supplied fields but no setup declaration or loopback TLS override.
      const pg = fixtureData.capabilityCatalog.mcpTemplates.find(item => item.key === 'connector-postgres');
      delete pg.setup;
      pg.connectionFields = pg.connectionFields.filter(field =>
        field.key !== 'LOCAL_TLS' && !/^DATA_(INSERT|UPDATE|DELETE)_SCOPE$/.test(field.key));
      account.personal.push(legacy.connection);
      if (legacy.seed) {
        localStorage.setItem('soduwork.creator.v1:' + SoduWorkAPI.taskStorageKey('ops'), JSON.stringify([
          ['thread', { kind: 'skill', operation: 'improve', assetId: 'weekly-summary' }],
          ['other', { kind: 'plugin', operation: 'create' }],
        ]));
        localStorage.setItem('soduwork.conversation-drafts.v1', JSON.stringify([
          { key: 'thread', text: '保留每周的重点事项', updatedAt: Date.now() },
        ]));
      }
    }
    const binding = { id: 'managed:inventory', label: '库存服务', actor: 'user', environment: 'test' };
    const service = { ...binding, managed: true, available: true, transport: 'mcpHttp', url: 'https://inventory.invalid/mcp',
      revision: '4'.repeat(64), flow: 'personalKey', tools: ['list_inventory'], scopes: [] };
    account.managedBindings = [binding];
    const providers = [service];
    const project = { id: 'managed:projects', label: '项目查询', actor: 'user', environment: 'test' };
    const projectLogin = { ...project, managed: true, available: true, transport: 'mcpHttp', url: 'https://projects.invalid/mcp',
      flow: 'authorizationCodePkce', tools: ['list_projects'], scopes: ['projects.read'], revision: '7'.repeat(64),
      authorizationUrl: 'https://login.invalid/authorize', redirectUri: 'https://hub.invalid/callback',
      resource: 'https://projects.invalid/mcp', clientId: 'project-reader', credentialHeaders: ['Authorization', 'X-MCP-Key'] };
    const credential = crypto.randomUUID();
    let requestedKey, personalProvider, databaseAttempts = 0;
    const calls = [];
    window.mailTest = {
      calls,
      remembered: [],
      surveyRequest: () => '设置问卷管理员账号：demo，密码：' + credential + '。',
      unboundPassword: () => '配置 MySQL，密码=' + credential,
      leaked: except => JSON.stringify([submitted, fixtureCalls, document.body.innerText, localStorage, sessionStorage,
        [...document.querySelectorAll('input,textarea')].filter(input => input !== except).map(input => input.value)]).includes(credential),
      queryLeaked: () => /private_items|private_labels/.test(JSON.stringify([submitted, fixtureCalls, localStorage,
        sessionStorage, document.body.innerText, [...document.querySelectorAll('input,textarea')].map(input => input.value)])),
      mysqlPaste() {
        requestedKey = 'MYSQL_PASSWORD';
        return ['连接「MySQL」', '192.0.2.17:3317', 'username: sample_paste_user', 'password: ' + credential].join('\n');
      },
      credential(key) {
        requestedKey = key;
        return credential;
      },
    };
    // Bypass the generic fixture recorder, which otherwise records every API argument.
    const matchesJdbc = env => env.PG_HOST === 'ledger.example.invalid' && env.PG_PORT === '55432' &&
      env.PG_DATABASE === 'reporting_sample' && env.PG_USER === 'report_reader';
    function schemaGrant(scope) {
      if (!scope) return 'none';
      return scope === 'private_drafts' ? 'explicit' : 'unexpected';
    }
    const record = (op, spec) => calls.push({ op, target: spec.approvedTarget, id: spec.id,
      ...(spec.templateKey === 'connector-postgres' && {
        matchesJdbc: matchesJdbc(spec.env),
        scopedSql: spec.env.SQL_QUERY_TABLES === 'private_items,finance.private_labels',
      }),
      ...(spec.templateKey === 'connector-sqlite' && {
        scopedSql: spec.env.SQL_QUERY_TABLES === 'private_items,private_labels' &&
          spec.env.SQLITE_PATH === '/tmp/private_query_fixture.db',
      }),
      ...(spec.templateKey === 'connector-mysql' && {
        scopedSql: spec.env.SQL_QUERY_TABLES === 'private_items,private_labels',
        hasSqlGrant: Object.hasOwn(spec.env, 'SQL_QUERY_TABLES'),
        scoped: spec.env.DATA_INSERT_SCOPE === 'private_orders' && spec.env.DATA_UPDATE_SCOPE === 'private_orders' &&
          !spec.env.DATA_DELETE_SCOPE && !spec.env.DATA_WRITE_SCOPE && !spec.env.MYSQL_INSERT_TABLES,
        schema: schemaGrant(spec.env.SCHEMA_WRITE_SCOPE),
        matchesPaste: spec.env.MYSQL_HOST === '192.0.2.17' && spec.env.MYSQL_PORT === '3317' &&
          spec.env.MYSQL_USER === 'sample_paste_user' && spec.env.MYSQL_DATABASE === 'paste_fixture_db',
      }),
      ...(spec.env?.DISABLE_TLS !== undefined && { disableTls: spec.env.DISABLE_TLS }),
      ...(spec.env?.REDIS_TLS !== undefined && { redisTls: spec.env.REDIS_TLS }),
      correctValue: (spec.env?.[requestedKey] || spec.headers?.[requestedKey]) === credential, writes: spec.env?.ALLOW_WRITES, tools: spec.enabledTools });
    Object.assign(window.SoduWorkAPI, {
      async connectorOAuthProviders() { return { providers: structuredClone(providers), selfService: !!mailTest.personal }; },
      async discoverConnectorOAuth(request) {
        calls.push({ op: 'discover' });
        if (mailTest.privateBlocked) {
          mailTest.privateBlocked = false;
          throw Object.assign(Error('raw-error-fixture'), { code: 'CONNECTOR_PRIVATE_ENDPOINT' });
        }
        if (request.url === 'https://intranet.invalid/api/mcp' && (!request.header || request.header === 'X-MCP-Key')) {
          return { ...projectLogin, clientId: '', mode: 'register', issuer: 'https://login.invalid', resource: request.url };
        }
        if (request.url !== 'https://catalog.invalid/mcp' || JSON.stringify(request).includes(credential)) throw Error();
        if (!request.website) return { mode: 'issuer', redirectUri: projectLogin.redirectUri };
        if (request.website !== 'https://catalog.invalid/login') throw Error();
        if (request.clientId && !request.scopes.length) return {
          mode: 'scope', issuer: 'https://login.invalid', scopeOptions: ['projects.read', 'projects.write'],
        };
        if (request.clientId && request.scopes.join(' ') !== 'projects.read') throw Error();
        return { ...projectLogin, mode: request.clientId ? 'registered' : 'client',
          issuer: 'https://login.invalid', resource: request.url };
      },
      async reviewConnectorOAuth(ref) {
        if (ref !== 'personal-grant') throw Error();
        calls.push({ op: 'review' });
        return { provider: personalProvider, tools: ['list_projects'] };
      },
      async startConnectorOAuth(provider, id, data) {
        if (provider.startsWith('managed:self-')) {
          if (data.key !== credential || data.personal.header !== 'X-MCP-Key') throw Error();
          if (data.register) {
            calls.push({ op: 'registration-denied' });
            throw Error('provider-denied-fixture');
          }
          personalProvider = provider;
          calls.push({ op: 'authorize', id });
          const url = new URL(projectLogin.authorizationUrl);
          url.search = new URLSearchParams({ state: 'self-attempt.fixture', code_challenge_method: 'S256',
            code_challenge: 'a'.repeat(43), client_id: projectLogin.clientId, response_type: 'code',
            scope: projectLogin.scopes.join(' '), resource: data.personal.url, redirect_uri: projectLogin.redirectUri });
          return { attemptId: 'self-attempt', authorizationUrl: url.href };
        }
        if (provider === project.id) {
          if (data.revision !== projectLogin.revision || Object.keys(data).length !== 1) throw Error('Invalid login request');
          calls.push({ op: 'authorize', id });
          const url = new URL(projectLogin.authorizationUrl);
          url.search = new URLSearchParams({ state: 'project-attempt.fixture', code_challenge_method: 'S256',
            code_challenge: 'a'.repeat(43), client_id: projectLogin.clientId, response_type: 'code',
            scope: projectLogin.scopes.join(' '), resource: projectLogin.resource, redirect_uri: projectLogin.redirectUri });
          return { attemptId: 'project-attempt', authorizationUrl: url.href };
        }
        if (provider !== binding.id || data.revision !== service.revision || data.key !== credential) throw Error('Wrong key');
        calls.push({ op: 'authorize', id });
        return { attemptId: 'inventory-attempt', state: 'connected' };
      },
      async connectorOAuthStatus(id) {
        if (id === 'self-attempt') return { state: 'connected', oauth: { provider: personalProvider, connectionId: 'personal-grant' } };
        if (id === 'project-attempt') {
          const previousConnectionId = account.personal.find(row => row.templateKey === project.id)?.oauth.connectionId;
          return { state: 'connected', previousConnectionId, oauth: {
            provider: project.id, connectionId: previousConnectionId ? 'project-renewed' : 'project-grant',
          } };
        }
        if (id !== 'inventory-attempt') throw Error('Wrong attempt');
        return { state: 'connected', oauth: { provider: binding.id, connectionId: 'inventory-reference' } };
      },
      async cancelConnectorOAuth() { return { ok: true }; },
      async preflightMyMcpServer(spec) {
        record('preflight', spec);
        return { ok: true, target: spec.approvedTarget };
      },
      async probeMyMcpServer(spec) {
        record('probe', spec);
        if (legacy && spec.id === legacy.connection.id) {
          if (JSON.stringify(spec) !== JSON.stringify(legacy.connection)) throw Error('Existing connection was altered');
          return { ok: true, connectionState: 'verified', authenticationTested: true, connectivityTested: true,
            target: 'connector-postgres' };
        }
        if (spec.templateKey && spec.templateKey === personalProvider) {
          if (spec.enabledTools.join() !== 'list_projects' || JSON.stringify(spec).includes(credential)) throw Error();
          return { ok: true, connectionState: 'verified', authenticationTested: true, target: spec.url };
        }
        if (spec.templateKey === project.id) {
          if (!['project-grant', 'project-renewed'].includes(spec.oauth?.connectionId) || spec.url !== projectLogin.url ||
              spec.enabledTools.join() !== 'list_projects' || Object.keys(spec.headers).length) throw Error('Unexpected project scope');
          return { ok: true, connectionState: 'verified', authenticationTested: true, target: projectLogin.url };
        }
        if (spec.templateKey === binding.id) {
          if (spec.oauth?.connectionId !== 'inventory-reference' || spec.url !== service.url ||
              spec.enabledTools.join() !== 'list_inventory' || JSON.stringify(spec).includes(credential))
            throw Error('Invalid managed connector');
          return { ok: true, connectionState: 'configured', authenticationTested: false, connectivityTested: true };
        }
        if (spec.templateKey === 'connector-sampledb') {
          const env = spec.env;
          if (env.SAMPLE_ENDPOINT !== 'ledger.invalid' || env.SAMPLE_PORT !== '4700' || env.SAMPLE_DB !== 'reports' ||
              env.SAMPLE_LOGIN !== 'viewer' || env.SAMPLE_PASS !== credential || env.SAMPLE_SECURE !== 'true' ||
              spec.enabledTools.join() !== 'list_entries') throw Error('Unexpected catalog adapter request');
          return { ok: true, connectionState: 'verified', authenticationTested: true, target: spec.approvedTarget };
        }
        if (spec.templateKey === 'connector-sqlite')
          return { ok: true, connectionState: 'configured', authenticationTested: false,
            verificationScope: 'file', connectivityTested: true, target: spec.approvedTarget };
        if (['connector-redis', 'connector-mysql'].includes(spec.templateKey))
          return { ok: true, connectionState: 'verified', authenticationTested: true, target: spec.approvedTarget };
        if (spec.templateKey === 'connector-mongodb') {
          const env = spec.env;
          if (env.MONGO_AUTH_DB === 'admin') return { ok: false, connectionState: 'needs_auth' };
          if (env.MONGO_HOST !== 'mongo.example.invalid' || env.MONGO_PORT !== '27018' || env.MONGO_DATABASE !== 'mydb' ||
              env.MONGO_USER !== 'reader' || env.MONGO_PASSWORD !== credential || env.MONGO_AUTH_DB !== 'mydb' ||
              env.MONGO_SRV !== 'false' || env.DISABLE_TLS !== 'false' || env.ALLOW_WRITES !== 'false' ||
              spec.enabledTools.includes('insert_document')) throw Error('Wrong MongoDB request');
          return { ok: true, connectionState: 'verified', connectivityTested: true, authenticationTested: true,
            target: spec.approvedTarget };
        }
        if (spec.templateKey === 'connector-postgres') {
          if (spec.env.PG_PASSWORD !== credential ||
              spec.env.ALLOW_WRITES !== 'false' || spec.enabledTools.includes('insert_row')) throw Error('Wrong database request');
          if (matchesJdbc(spec.env)) {
            // This endpoint refuses TLS. Only an explicit change and a new probe may succeed.
            if (spec.env.DISABLE_TLS !== 'true') return { ok: false, connectionState: 'error', error: credential };
          } else {
            if (spec.env.PG_PORT !== '5432' || spec.env.DISABLE_TLS !== 'false') throw Error('Wrong database settings');
            databaseAttempts++;
            if (databaseAttempts === 1) return { ok: true, connectionState: 'configured', authenticationTested: false };
            if (databaseAttempts === 2) return { ok: false, connectionState: 'needs_auth', error: credential };
            if (databaseAttempts === 3 && (spec.env.PG_DATABASE !== 'sample_corrected' ||
                spec.env.PG_HOST !== 'db.example.invalid' || spec.env.PG_USER !== 'reader')) throw Error('Wrong corrected fields');
          }
          return { ok: true, connectionState: 'verified', connectivityTested: true, authenticationTested: true,
            target: spec.approvedTarget };
        }
        return { ok: true, authenticationTested: true, target: spec.approvedTarget };
      },
      async saveMyMcpServer(spec, previous) {
        record('save', spec);
        if (spec.templateKey === binding.id && JSON.stringify(spec).includes(credential)) throw Error('Key in connector');
        if (spec.templateKey === project.id || spec.templateKey === binding.id) {
          const at = account.personal.findIndex(row => row.id === spec.id);
          if (at < 0) account.personal.push({ ...structuredClone(spec), description: 'Custom',
            startupTimeoutSeconds: 20, toolTimeoutSeconds: 90 });
          else {
            if (JSON.stringify(account.personal[at]) !== JSON.stringify(previous)) throw Error('Wrong renewal target');
            account.personal[at] = structuredClone(spec);
          }
        } else account.personal.push({ name: spec.name, id: spec.id, enabled: spec.enabled, templateKey: spec.templateKey, tags: spec.tags, oauth: spec.oauth });
        return { ok: true, ...account };
      },
    });
    window.fixtureData.myModels = { usable: [{ name: 'test-model', label: 'Test model' }], defaultModel: 'test-model' };
    const accessControl = { supported: true, modes: ['standard', 'readonly', 'full'], schema: 'soduwork.access-policy/v1' };
    const runtimes = [{ id: 'pi', displayName: 'Pi', modelMode: 'managed', accessControl }];
    api.runtimes = async () => ({ ok: true, runtimes, availableRuntimes: runtimes, missing: [] });
    api.probe = async () => ({ ok: true, accessControl });
    window.submitted = legacy?.history || [];
    const snapshot = () => ({ status: 'idle', activePlugins: submitted.at(-1)?.plugins.map(p => p.pluginId) || [],
      messages: submitted.flatMap(turn => {
        const reply = turn.text.includes('Gmail') ? '请确认希望授予 Gmail 的访问权限。' : 'OK';
        return [{ role: 'user', text: turn.text, plugins: turn.plugins, attachments: turn.fileNames,
          submissionId: turn.submissionId, sentAt: turn.sentAt },
          { role: 'assistant', done: true, text: reply, blocks: [{ kind: 'text', text: reply, done: true }] }];
      }) });
    api.open = async () => ({ ok: true, ref: 'local', sessionId: 'thread', adapterId: 'pi', accessControl,
      model: { name: 'test-model', id: 'test-model' }, snapshot: snapshot() });
    api.snapshot = async () => ({ ok: true, snapshot: snapshot() });
    api.rememberConnector = async (...args) => {
      mailTest.remembered.push(args);
      return { ok: true };
    };
    api.send = async (ref, text, files, turn) => {
      submitted.push({ ref, text, ...turn, fileNames: files.map(file => file.name) });
      return { ok: true, accepted: true, snapshot: snapshot() };
    };
    api.startFirstSend = async request => {
      const serialized = JSON.stringify(request);
      if (serialized.includes(credential) || /first-db[.]invalid|first_reader|first_schema|catalog[.]invalid|192[.]0[.]2[.]17|sample_paste_user/.test(serialized))
        throw Error('First-send metadata contained connection settings');
      submitted.push({ text: request.text, ...request.turn });
      return { ok: true, row: { intentId: request.intentId, title: request.text, status: 'opening' } };
    };
    api.waitFirstSend = async intentId => ({ ok: true, row: { intentId, sessionId: 'thread', status: 'accepted' } });
    api.attachFirstSend = api.open;

    // Publish the same indexed artifact and validation events as a local runner.
    // Keep synthetic package bytes out of the generic API argument recorder.
    const listeners = new Set(), artifacts = [], operations = [];
    const marker = crypto.randomUUID(), bytes = btoa(marker);
    const plugin = { key: 'weekly-report', name: '周报整理', version: '1.0.0', instructions: marker };
    const installed = { pluginId: 'local:weekly-report', key: plugin.key, version: plugin.version,
      enabled: true, personal: true, checksum: '5'.repeat(64), setupConfigured: false,
      setup: { preferences: [{ key: 'region', label: '业务区域', type: 'text', required: true }] },
      dependencyReadiness: { requiredMcp: ['Orders'] },
      capabilities: { resources: [{ kind: 'reference', path: 'references/connections/Orders.mcp.json' }] } };
    const catalog = window.soduWorkAPI.personalPlugins;
    const originalList = catalog.list.bind(catalog);
    catalog.list = async options => options?.versionChecksumsOnly
      ? { ok: true, items: operations.includes('plugin-install') ? [{ checksum: installed.checksum }] : [] }
      : originalList(options);
    window.soduWorkAPI.personalPlugins.connectionDraft = async (id, checksum, name) =>
      id === installed.pluginId && checksum === installed.checksum && name === 'Orders'
        ? { ok: true, name, text: orders.text } : { ok: false };
    const skillFiles = { 'SKILL.md': '# Weekly summary\nSummarize the completed work.', 'scripts/summary.py': '# Example script' };
    const skill = { name: 'weekly-summary', checksum: 'c'.repeat(64),
      fileCount: Object.keys(skillFiles).length, unpackedBytes: Object.values(skillFiles).join('').length };
    api.onEvent = listener => { listeners.add(listener); return () => listeners.delete(listener); };
    window.connectorWait = {
      answers: [],
      fire(pendingUi) {
        for (const listener of listeners) listener({ ref: 'local', kind: 'changed',
          snapshot: { ...snapshot(), pendingUi, status: pendingUi ? 'waiting-user' : 'idle' } });
      },
      listen() {
        api.answerUi = async (ref, value) => {
          if (ref !== 'local') throw Error('wrong session');
          connectorWait.answers.push(value);
          return { ok: true };
        };
      },
      google() {
        this.listen();
        const { probeMyMcpServer, saveMyMcpServer } = window.SoduWorkAPI;
        this.restoreDatabase = () => Object.assign(window.SoduWorkAPI, { probeMyMcpServer, saveMyMcpServer });
        const profiles = { 'google-drive': ['https://www.googleapis.com/auth/drive.readonly'],
          gmail: ['openid', 'https://www.googleapis.com/auth/gmail.readonly'] };
        let provider;
        window.soduWorkAPI.openExternal = async url => new URL(url).hostname === 'accounts.google.com';
        Object.assign(window.SoduWorkAPI, {
          connectorOAuthProviders: async () => ({ providers: Object.entries(profiles).map(([id, scopes]) => ({
            id, tokenField: 'GOOGLE_ACCESS_TOKEN', available: true, label: id, scopes, readOnly: true,
            redirectUri: 'https://hub.example.com/api/v1/mcp-servers/oauth/callback' })) }),
          startConnectorOAuth: async id => {
            provider = id;
            const params = new URLSearchParams({ client_id: 'fixture', response_type: 'code', state: 'attempt.nonce',
              redirect_uri: 'https://hub.example.com/api/v1/mcp-servers/oauth/callback',
              code_challenge: 'c'.repeat(43), code_challenge_method: 'S256', scope: profiles[id].join(' ') });
            return { attemptId: 'attempt', authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth?' + params };
          },
          connectorOAuthStatus: async () => ({ state: 'connected', oauth: { provider, connectionId: 'binding' } }),
          probeMyMcpServer: async spec => ({ ok: spec.oauth?.connectionId === 'binding', authenticationTested: true,
            connectionState: 'verified', target: spec.approvedTarget }),
          saveMyMcpServer: async spec => {
            if (spec.oauth?.provider !== provider || spec.env.ALLOW_WRITES !== 'false' || spec.env.GOOGLE_ACCESS_TOKEN ||
                spec.enabledTools.some(tool => ['upload_file', 'send_message'].includes(tool))) throw Error('invalid read grant');
            const { id, name, templateKey, tags, enabled, oauth } = spec;
            account.personal.push({ id, name, templateKey, tags, enabled, oauth });
            return { ok: true, ...account };
          },
        });
      },
    };
    api.outputs = async () => ({ ok: true, artifacts: structuredClone(artifacts) });
    api.connectorDraft = async (ref, target, revision) => {
      const item = artifacts.find(row => row.artifactId === target);
      if (ref !== 'local' || !item?.connectorDraft || item.versionHash !== revision) return { ok: false };
      operations.push('connector-read');
      const draft = item.turnId === 'turn:projects' ? projects : orders;
      return { ok: true, name: item.connectorDraft.name, text: draft.text, authHint: draft.summary.authHint };
    };
    api.pluginDraft = async (ref, target, revision) => {
      const item = artifacts.find(row => row.artifactId === target);
      if (ref !== 'local' || item?.pluginRevision !== revision || item?.pluginValidation.state !== 'ready')
        return { ok: false };
      operations.push(item.skillPackage ? 'skill-read' : 'plugin-read');
      return item.skillPackage ? { ok: true, kind: 'skill', skillPackage: { name: item.name, base64: bytes } }
        : { ok: true, body: structuredClone(plugin) };
    };
    const assertSkill = async file => {
      if (file.name !== 'weekly-summary.skill' || await file.text() !== marker) throw Error('Wrong skill payload');
    };
    const mySkills = window.SoduWorkAPI.mySkills.bind(window.SoduWorkAPI);
    Object.assign(window.SoduWorkAPI, {
      async mySkills(options) {
        if (options?.deviceOnly && options.verifyName === skill.name)
          return { skills: operations.includes('skill-install') ? [{ ...skill, scope: 'personal', enabled: true }] : [] };
        return mySkills(options);
      },
      async preflightPluginDraft(body) {
        if (body.instructions !== marker) throw Error('Wrong plugin payload');
        operations.push('plugin-preview');
        return { ok: true, manifest: body, capabilities: { runtime: ['files'], network: true } };
      },
      async createPluginDraft(body) {
        if (body.instructions !== marker) throw Error('Wrong plugin payload');
        operations.push('plugin-install');
        if (installed.template) fixtureData.pluginCatalog.items.push(structuredClone(installed));
        window.dispatchEvent(new CustomEvent('soduwork:plugins-changed', { detail: { pluginId: installed.pluginId } }));
        return { ok: true, plugin: structuredClone(installed) };
      },
      async personalPlugin(id) {
        return { ok: id === installed.pluginId, plugin: structuredClone(installed) };
      },
      async configurePersonalPlugin(id, checksum, config) {
        if (id !== installed.pluginId || checksum !== installed.checksum || config.region !== 'sample-region') throw Error();
        installed.setupConfigured = true;
        return { ok: true, plugin: structuredClone(installed) };
      },
      async preflightMySkill(file) {
        operations.push('skill-check');
        await assertSkill(file);
        return { ok: true, skill, checks: [{ key: 'scripts', ok: false, label: '包含脚本' }],
          files: Object.keys(skillFiles).map(path => ({ path, kind: 'text' })) };
      },
      async previewSkillContent(file, path, offset) {
        operations.push('skill-preview');
        await assertSkill(file);
        const text = skillFiles[path];
        if (!text || offset !== 0) throw Error('Wrong skill preview');
        return { kind: 'text', text, totalCharacters: text.length, nextOffset: null };
      },
      async importMySkill(file) {
        await assertSkill(file);
        operations.push('skill-install');
        window.dispatchEvent(new CustomEvent('soduwork:skills-changed'));
        return { ok: true, skill, enabled: true };
      },
    });
    window.packageTest = {
      operations,
      opened: [],
      simplePlugin(template, creator) {
        // The previous connector scenario used this same synthetic thread.
        localStorage.removeItem('soduwork.creator.v1:' + SoduWorkAPI.taskStorageKey('ops'));
        submitted.push({ text: '整理周报', submissionId: 'weekly', sentAt: Date.now() - 1000,
          plugins: template === 'app' ? [] : [creator] });
        plugin.template = template;
        Object.assign(installed, { template, name: plugin.name, setup: {}, dependencyReadiness: {}, capabilities: {} });
        if (template === 'method') installed.inputs = [{ key: 'week', type: 'text', label: '统计周期', required: true }];
        if (template === 'app') installed.ui = { contributions: [
          { id: 'weekly', slot: 'workspace.navigation', source: { type: 'package', entry: 'ui/index.html' } },
        ] };
        window.soduWorkAPI.workPreview.showDetached = async request => {
          this.opened.push(request.package);
          return { ok: true, tabId: request.tabId };
        };
      },
      publishProjectPolicy() {
        providers.push(projectLogin);
        account.managedBindings.push(project);
        window.soduWorkAPI.openExternal = async url => {
          calls.push({ op: 'browser' });
          return url.split('?')[0] === projectLogin.authorizationUrl;
        };
      },
      publishConnection(name = 'orders') {
        // Only the latest Studio turn is actionable in the desktop archive.
        for (const item of artifacts) delete item.connectorDraft;
        const isProject = name === 'projects';
        const versionId = (isProject ? '6' : '3').repeat(64);
        artifacts.push({ artifactId: 'version:' + versionId, versionId, versionHash: (isProject ? '8' : '4').repeat(64),
          primary: !isProject,
          archivedReadOnly: true, name: 'mcp-config.json', relative: 'outputs/connector-v1/mcp-config.json',
          turnId: 'turn:' + name, userMessageIndex: snapshot().messages.length - 2,
          connectorDraft: (isProject ? projects : orders).summary,
          at: submitted.at(-1).sentAt + 1 });
        for (const listener of listeners) listener({ ref: 'local', kind: 'settled', snapshot: snapshot() });
      },
      leaked() {
        const text = JSON.stringify([submitted, fixtureCalls, document.body.innerText, localStorage, sessionStorage,
          [...document.querySelectorAll('input,textarea')].map(input => input.value)]);
        return text.includes(marker) || text.includes(bytes) || text.includes('sample-region');
      },
      publish(kind, ready) {
        const isSkill = kind === 'skill';
        const file = isSkill ? 'weekly-summary.skill' : 'soduwork-plugin-draft.json';
        if (!ready) artifacts.push({ artifactId: 'art_' + kind, relative: 'outputs/' + file, name: file,
          pluginDraft: true, skillPackage: isSkill, pluginName: isSkill ? skill.name : plugin.name,
          pluginIdentity: kind + ':weekly', pluginRevision: (isSkill ? 'd' : 'e').repeat(64),
          at: submitted.at(-1).sentAt + 1 });
        artifacts.at(-1).pluginValidation = { state: ready ? 'ready' : 'pending' };
        if (ready) artifacts.at(-1).pluginValidation.checksum = isSkill ? skill.checksum : installed.checksum;
        for (const listener of listeners) listener({ ref: 'local', kind: ready ? 'plugin-validation' : 'settled',
          snapshot: snapshot() });
      },
    };
  }
  let win, upgrade = null;
  const js = code => win.webContents.executeJavaScript(code, true);
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function until(code) {
    for (let i = 0; i < 180; i++) { if (await js('Boolean(' + code + ')')) return; await delay(40); }
    throw Error('Timed out waiting for ' + code);
  }
  async function click(selector) {
    const node = 'document.querySelector(' + JSON.stringify(selector) + ')';
    await until(node + '?.checkVisibility() && !' + node + '.disabled');
    await js(node + '.click()');
  }
  async function capture(name) {
    await delay(150);
    fs.writeFileSync(path.join(out, name + '.png'), (await win.webContents.capturePage()).toPNG());
  }
  async function type(selector, text) {
    await js('document.querySelector(' + JSON.stringify(selector) + ').focus()');
    await win.webContents.insertText(text);
  }
  async function expectChip(host, kind) {
    const selector = JSON.stringify(host + ' .nplugin-chip > span');
    await until('document.querySelector(' + selector + ')?.textContent === ' + JSON.stringify(creators[kind].name));
    assert.ok(await js('document.querySelector(' + selector + ').checkVisibility()'));
    assert.deepEqual(await js('Array.from(document.querySelectorAll(' + selector + '), el => el.textContent)'),
      [creators[kind].name]);
    assert.equal(await js('!!document.querySelector("[data-ask-user-question]")'), false);
  }
  async function expectSentCreator(kind) {
    // The last bubble can be mounted before Chromium paints its text.
    await until('document.querySelectorAll("#nchatList .nmsg.user").length === submitted.length && ' +
      'Array.from(document.querySelectorAll("#nchatList .nmsg.user")).at(-1)?.innerText.trim()');
    const message = await js('Array.from(document.querySelectorAll("#nchatList .nmsg.user")).at(-1).innerText');
    assert.ok(message.includes(await js('submitted.at(-1).text')), 'sent text remains visible');
    assert.ok(message.includes(creators[kind].name), 'sent creator stays with the message');
    assert.equal(await js('document.querySelectorAll(".nbox .nplugin-chip").length'), 0,
      'accepted ' + kind + ' must not leave a creator chip in the follow-up composer');
  }
  async function longTextFlow() {
    const composers = [['.cp-box', '#cpInput', '#cpGo'], ['.nbox', '#nchatInput', '#nchatSend']];
    for (const [i, [host, input, send]] of composers.entries()) {
      const body = '整理以下第 ' + (i + 1) + ' 段素材。' + '按日期保留每条记录。'.repeat(180) + '末尾要求。';
      await js(`(() => {
        const field = document.querySelector('${input}'), data = new DataTransfer();
        field.focus(); data.setData('text/plain', ${JSON.stringify(body)});
        field.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
      })()`);
      await until('document.querySelector("' + host + ' .catt-text")?.checkVisibility()');
      await click(send);
      await until('submitted.length === ' + (i + 1) + ' && NativeChat.sessionInfo()?.sessionId === "thread"');
      await until('document.querySelectorAll("#nchatList .nmsg.user").length === submitted.length');
      assert.equal(await js('submitted.at(-1).text'), body);
      assert.equal(await js('document.querySelectorAll(".nbox .catt-text").length'), 0, 'accepted long text left in the composer');
      assert.equal(await js('document.querySelector("#nchatInput").value'), '');
    }
    assert.deepEqual(await js('fixtureErrors'), []);
  }
  async function privateMessageFlow() {
    for (const [index, [input, button]] of [['#cpInput', '#cpGo'], ['#nchatInput', '#nchatSend']].entries()) {
      await type(input, await js('mailTest.surveyRequest()'));
      assert.equal(await js('mailTest.leaked(document.querySelector(' + JSON.stringify(input) + '))'), false);
      await click(button);
      await until('submitted.length === ' + (index + 1) + ' && NativeChat.sessionInfo()?.sessionId === "thread"');
      await until('document.querySelectorAll("#nchatList .nmsg.user").length === submitted.length');
      assert.equal(await js('submitted.at(-1).text'), '设置问卷管理员[敏感信息已隐藏]，[敏感信息已隐藏]。');
      assert.equal(await js('mailTest.leaked()'), false);
    }
    // An explicit private paste can also start setup from plain chat.
    await say(await js('mailTest.mysqlPaste()'), /数据库|库名/);
    assert.equal(await js('submitted.length'), 2);
    assert.deepEqual(await js('mailTest.calls'), []);
    assert.deepEqual(await js('fixtureErrors'), []);
  }
  async function unboundPasswordFlow() {
    await say(await js('mailTest.unboundPassword()'), /主机|地址/, '#cpInput');
    assert.equal(await js('submitted.length'), 0);
    assert.deepEqual(await js('mailTest.calls'), []);
    assert.deepEqual(await js('fixtureErrors'), []);
  }
  function starterContent() {
    return js(`Array.from(document.querySelectorAll('#composePanel .cp-hero, #composePanel .cp-hero-note, #cpRecs .appsx-card'))
      .filter(el => el.checkVisibility()).map(el => el.innerText)`);
  }
  async function trySkill(welcome) {
    const before = await js('submitted.length');
    await js(`(() => {
      fixtureData.capabilityCatalog.skills = ['trial-skill', 'disabled-skill'].map(name => ({
        name, scope: 'local', sourceKey: 'pi', localOnly: true, runtimeAvailable: true, enabled: false, available: true,
      }));
      SoduWorkAPI.setMySkills = enabled => new Promise(resolve => {
        window.finishSkillSave = () => {
          for (const row of fixtureData.capabilityCatalog.skills) row.enabled = enabled.includes(row.name);
          resolve({ enabled });
        };
      });
      SoduWorkAPI.refreshMySkills = async () => structuredClone(fixtureData.capabilityCatalog);
      SoduWorkAPI.localSkillPreview = async () => ({ ok: true, text: 'Sample instructions' });
      WorkspaceHost.open('skills', {});
    })()`);
    await click('[data-cap-tab="skills"]');
    await click('[data-skill-details="disabled-skill"]');
    await until('document.querySelector("#capModalBody .cap-source-prose")');
    assert.equal(await js('!!document.querySelector("[data-skill-trial]")'), false);
    await click('#capModalClose');
    await click('[data-skill="trial-skill"]');
    await click('[data-skill-details="trial-skill"]');
    await until('window.finishSkillSave && document.querySelector("#capModalBody .cap-source-prose")');
    assert.equal(await js('!!document.querySelector("[data-skill-trial]")'), false);
    await js('window.finishSkillSave()');
    await click('[data-skill-trial="trial-skill"]');
    await until('document.querySelector(".cp-box .cp-skill-tag")?.checkVisibility()');
    assert.equal(await js('document.querySelector(".cp-box .cp-skill-tag b").textContent'), 'trial-skill');
    assert.equal(await js('!!document.querySelector("[data-ask-user-question]")'), false);
    assert.equal(await js('document.getElementById("cpInput").value'), '');
    assert.equal(await js('document.getElementById("cpAtts").innerText.includes("original.txt")'), false);
    assert.equal(await js('!!document.querySelector(".cp-box .nplugin-chip")'), false);
    assert.deepEqual(await starterContent(), welcome);
    await click('.cp-box .cp-skill-tag [data-remove-skill]');
    await js("WorkspaceHost.open('create', { newSession: true }); void 0");
    await until('document.getElementById("cpInput").value === "普通草稿"');
    assert.ok(await js('document.getElementById("cpAtts").innerText.includes("original.txt")'));
    assert.equal(await js('!!document.querySelector(".cp-box .cp-skill-tag")'), false);
    assert.equal(await js('submitted.length'), before);
    await js("openCapabilitySearchResult('skill', 'trial-skill', 'trial-skill'); void 0");
    await click('[data-skill-trial="trial-skill"]');
    await until('document.querySelector(".cp-box .cp-skill-tag")?.checkVisibility()');
    await type('#cpInput', '整理这份测试记录');
    assert.equal(await js('!!document.querySelector("[data-ask-user-question]")'), false);
    await click('#cpGo');
    await until('submitted.length === ' + (before + 1));
    assert.deepEqual(await js('submitted.at(-1).skills'), ['trial-skill']);
    assert.equal(await js('submitted.at(-1).text'), '整理这份测试记录');
    assert.deepEqual(await js('submitted.at(-1).plugins'), []);
    await until('document.querySelector("#nchatInput")?.checkVisibility()');
    assert.equal(await js('document.querySelectorAll(".nbox [data-remove-skill]").length'), 0);
    await click('.ws-new-chat [data-view="create"]');
    await until('document.getElementById("cpInput").value === "普通草稿"');
    assert.ok(await js('document.getElementById("cpAtts").innerText.includes("original.txt")'));
  }
  const setupRoot = 'document.querySelector("[data-creation-dialogue][data-setup-state]")';
  const setupText = setupRoot + '?.lastElementChild?.querySelector(".ntext")';
  const credential = key => js('mailTest.credential(' + JSON.stringify(key) + ')');
  async function prompt(expected, state = 'waiting') {
    await until(setupRoot + '?.dataset.setupState === "' + state + '" && ' + setupText + '?.checkVisibility()');
    assert.equal(await js('!!document.querySelector("[data-creation-dialogue] .nask-ui, [data-creation-field], dialog.ask-user-question[open]")'), false);
    assert.equal(await js('mailTest.leaked()'), false);
    const text = await js(setupText + '.innerText');
    if (expected) assert.match(text, expected);
    return text;
  }
  async function say(answer, expected, input = '#nchatInput', state = 'waiting', restored = '') {
    const before = await js('submitted.length');
    const box = 'document.querySelector(' + JSON.stringify(input) + ')';
    await until(box + '?.checkVisibility() && !' + box + '.readOnly');
    assert.equal(await js(box + '.value.length'), 0);
    await type(input, answer);
    assert.equal(await js('mailTest.leaked(' + box + ')'), false);
    await click(input === '#cpInput' ? '#cpGo' : '#nchatSend');
    await until(box + '?.value === ' + JSON.stringify(restored));
    assert.equal(await js('submitted.length'), before, 'local setup must not create model turns');
    if (state) return prompt(expected, state);
  }
  const finishSetup = (answer, input) => say(answer, null, input, 'finished');
  const enable = () => finishSetup('确认启用');
  async function pickerConnectorFlow() {
    const before = await js('submitted.length');
    await click('.ws-new-chat [data-view="create"]');
    await until('document.querySelector("#cpInput")?.value === "普通草稿"');
    await click('#cpAtts [data-catt-remove]');
    await click('#cpMore');
    await click('#cpMorePlugins [data-more-plugin="local:mcp-studio"]');
    await expectChip('.cp-box', 'connector');
    await js('document.querySelector("#cpInput").select()');
    await js('document.querySelector("#cpInput").value = ""; void 0');
    await say('连接 https://catalog.invalid/api/mcp，#Projects', /catalog|权限|继续/, '#cpInput');
    assert.doesNotMatch(await js('JSON.stringify([submitted,localStorage,sessionStorage])'), /catalog[.]invalid/);
    await capture('picker-connector');
    await finishSetup('取消', '#cpInput');
    await js('WorkspaceHost.open("create", {chatId:"thread"}); void 0');
    await click('#nchatMore');
    await click('#nchatMorePlugins [data-more-plugin="local:mcp-studio"]');
    await expectChip('.nbox', 'connector');
    await say('https://second.invalid/mcp, #Other', /second|权限|继续/);
    assert.doesNotMatch(await js('JSON.stringify([submitted,localStorage,sessionStorage])'), /second[.]invalid/);
    await finishSetup('取消');
    assert.equal(await js('submitted.length'), before);
  }
  async function pastedMySqlFlow() {
    const count = await js('submitted.length');
    await js('mailTest.calls.length = fixtureData.myMcpServers.personal.length = 0; WorkspaceHost.open("skills", {}); void 0');
    await click('[data-cap-tab="connections"]');
    await click('#capAddButton');
    await expectChip('.cp-box', 'connector');
    for (const input of ['#cpInput', '#nchatInput']) {
      if (input === '#nchatInput') await js('WorkspaceHost.open("create", {chatId:"thread"}); void 0');
      const missing = await say(await js('mailTest.mysqlPaste()'), /库名|数据库/, input);
      assert.doesNotMatch(missing, /用户名|密码|主机地址|sample_paste_user|192[.]0[.]2[.]17/);
      assert.deepEqual(await js('mailTest.calls'), []);
      if (input === '#cpInput') {
        await say('取消', null, input, 'finished', '普通草稿');
        assert.ok(await js('document.getElementById("cpAtts").innerText.includes("original.txt")'));
      }
      else await finishSetup('库名=paste_fixture_db 只读 开启TLS 保存', input);
    }
    const calls = await js('mailTest.calls');
    assert.deepEqual(calls.map(row => row.op), ['preflight', 'probe', 'save']);
    for (const call of calls) {
      assert.equal(call.target, 'connector-mysql');
      assert.ok(call.correctValue && call.matchesPaste && call.disableTls === 'false' && call.writes === 'false');
    }
    await until('!document.querySelector(".nbox .nplugin-chip")');
    assert.equal(await js('submitted.length'), count);
    assert.equal(await js('mailTest.leaked()'), false);
    assert.doesNotMatch(await js('JSON.stringify([submitted, fixtureCalls, localStorage, sessionStorage, document.body.innerText])'),
      /192[.]0[.]2[.]17|sample_paste_user|paste_fixture_db/);
  }
  async function firstConnectorFlow() {
    const count = await js('submitted.length');
    await js('fixtureData.myMcpServers.personal.length = 0; WorkspaceHost.open("skills", {}); void 0');
    await click('[data-cap-tab="connections"]');
    await until('document.querySelector("#capAddButton")');
    assert.equal(await js('document.querySelectorAll("[data-connector-browser]").length'), 0);
    await click('#capAddButton');
    await expectChip('.cp-box', 'connector');
    await say('连接 PostgreSQL #财务 jdbc:postgresql://first-db.invalid:5432/first_schema?user=first_reader 只读 开启TLS',
      /密码/, '#cpInput');
    assert.equal(await js('submitted.length'), count);
    assert.doesNotMatch(await js('JSON.stringify([submitted, fixtureCalls, localStorage, sessionStorage, document.body.innerText])'),
      /first-db[.]invalid|first_reader|first_schema/);
    await say('取消', null, '#cpInput', 'finished', '普通草稿');
    // Native keyboard activation should start only a local setup. A directory
    // click must not test, save, or overwrite the unrelated ordinary draft.
    const before = await js('mailTest.calls.length');
    // Use the workspace bootstrap, without injecting optional renderer scripts.
    await js('soduWorkAPI.connectorBrowserEnabled = true; soduWorkAPI.runtimeForm = () => "local-code"; void 0');
    await js('WorkspaceHost.open("skills", {}); void 0');
    await click('[data-cap-tab="connections"]');
    const selector = '[data-template="connector-mysql"]';
    const card = 'document.querySelector(' + JSON.stringify(selector) + ')';
    await until(card);
    assert.equal(await js('document.querySelectorAll("[data-connector-browser]").length'), 1);
    await js('delete soduWorkAPI.connectorBrowserEnabled; delete soduWorkAPI.runtimeForm; void 0');
    if (!await js(card + '.checkVisibility()')) await click('[data-library-expand][aria-expanded="false"]');
    await until(card + '.checkVisibility() && !' + card + '.disabled');
    await js(card + '.scrollIntoView({block:"center"});' + card + '.focus()');
    win.webContents.debugger.attach();
    try {
      for (const type of ['keyDown', 'keyUp']) {
        await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
          type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
          ...(type === 'keyDown' ? { text: '\r' } : {}),
        });
      }
    } finally { win.webContents.debugger.detach(); }
    await prompt(/MySQL/);
    await until('document.activeElement === document.getElementById("cpInput")');
    assert.equal(await js('submitted.length'), count);
    assert.equal(await js('mailTest.calls.length'), before);
    await capture('template-automatic-setup');
    await say('取消', null, '#cpInput', 'finished', '普通草稿');
    assert.ok(await js('document.getElementById("cpAtts").innerText.includes("original.txt")'));
  }
  async function gmailFlow() {
    const count = await js('submitted.length');
    await click('#nchatMore');
    await click('#nchatMorePop [data-create-kind="connector"]');
    await say('连接「Gmail」', /只读/);
    await say('只读', /凭据|令牌|Token/i);
    await type('#nchatInput', await credential('GOOGLE_ACCESS_TOKEN'));
    assert.equal(await js('mailTest.leaked(document.querySelector("#nchatInput"))'), false);
    await js('document.querySelector("#nchatInput").select()');
    await type('#nchatInput', '取消');
    await click('#nchatSend');
    await prompt(null, 'finished');
    assert.deepEqual(await js('mailTest.calls'), []);
    assert.equal(await js('fixtureData.myMcpServers.personal.length'), 0);
    const token = await credential('GOOGLE_ACCESS_TOKEN');
    await finishSetup('Connect to Gmail read only TOKEN=' + token + ' test only');
    assert.match(await prompt(null, 'finished'), /未保存/);
    assert.deepEqual(await js('mailTest.calls.map(row => row.op)'), ['preflight', 'probe']);
    await js('mailTest.calls.length = 0');
    await say('连接 Gmail 令牌=' + token + ' 等我确认再保存', /只读/);
    await say('只读', /确认启用|确认后会保存/);
    await finishSetup('不保存');
    assert.match(await prompt(null, 'finished'), /未保存/);
    assert.deepEqual(await js('mailTest.calls.map(row => row.op)'), ['preflight', 'probe']);
    assert.equal(await js('mailTest.leaked() || fixtureData.myMcpServers.personal.length > 0'), false);
    assert.equal(await js('submitted.length'), count);
    await js('mailTest.calls.length = 0');
    await say('连接「Gmail」', /只读/);
    await capture('gmail-permissions');
    await say('只读', /凭据|令牌|Token/i);
    assert.deepEqual(await js('mailTest.calls'), []);
    await capture('gmail-credential');
    await finishSetup(await credential('GOOGLE_ACCESS_TOKEN'));
    await capture('gmail-saved');
    const calls = await js('mailTest.calls');
    assert.deepEqual(calls.map(row => row.op), ['preflight', 'probe', 'save']);
    for (const row of calls) {
      assert.equal(row.correctValue, true);
      assert.equal(row.target, 'connector-gmail');
      assert.equal(row.id, calls[0].id);
      assert.equal(row.writes, 'false');
      assert.deepEqual(row.tools, ['list_labels', 'list_messages', 'get_message']);
    }
    assert.equal(await js('mailTest.leaked()'), false);
    assert.equal(await js('submitted.length'), count);
    assert.equal(await js('fixtureData.myMcpServers.personal[0].enabled'), true);
    await js('mailTest.calls.length = 0');
    await finishSetup('只测试 Gmail，只读，令牌=' + await credential('GOOGLE_ACCESS_TOKEN'));
    assert.match(await prompt(null, 'finished'), /未保存/);
    assert.deepEqual(await js('mailTest.calls.map(row => row.op)'), ['preflight', 'probe']);
    assert.equal(await js('fixtureData.myMcpServers.personal.length'), 1);
    assert.equal(await js('mailTest.leaked()'), false);
    assert.equal(await js('submitted.length'), count);
  }
  async function packageFlow(kind) {
    const skill = kind === 'skill', count = await js('submitted.length') + 1;
    const choice = id => '[data-creation-dialogue="' + kind + '"] [data-creation-choice="' + id + '"]';
    const publish = ready => js('packageTest.publish("' + kind + '",' + ready + ')');
    const calls = () => js('packageTest.operations.filter(op => op.startsWith("' + kind + '-"))');
    const dialog = 'document.querySelector("[data-creation-dialogue=' + kind + ']")';
    await click('#nchatMore');
    await click('#nchatMorePop [data-create-kind="' + kind + '"]');
    await type('#nchatInput', skill ? '把周报整理做成技能' : '把周报整理做成插件');
    await click('#nchatSend');
    await until('submitted.length === ' + count);
    assert.equal(await js('submitted.at(-1).plugins[0].pluginId'), skill ? 'local:skill-studio' : 'local:plugin-builder');
    await expectSentCreator(kind);
    await publish(false);
    const card = '.nmsg.ai[data-delivery-current=true][data-delivery-final=true] .nplugin-draft[data-skill-package=' + skill + ']';
    await until('document.querySelector("' + card + '")');
    assert.deepEqual(await calls(), []);
    await publish(true);
    const review = card + ' [data-install-plugin-draft]';
    await until('document.querySelector("' + review + '")?.checkVisibility() && !document.querySelector("' + review + '").disabled');
    assert.equal(await js('document.querySelector("' + review + '").textContent.trim()'), '检查并安装');
    assert.deepEqual(await calls(), [], 'a ready package does not start a review until clicked');
    await capture(kind + '-ready');
    await click(review);
    if (skill) {
      await until('document.querySelector(".cap-package-content pre")?.checkVisibility()');
      assert.equal(await js('document.getElementById("capModalTitle").innerText'), '安装技能');
      assert.equal(await js('!!document.getElementById("capSkillPreflight")'), false);
      await click('#capModalCancel');
      await until('document.getElementById("capModalLayer").hidden && document.querySelector("' + review + '")?.checkVisibility()');
      assert.deepEqual(await calls(), ['skill-read', 'skill-check', 'skill-preview'], 'cancelling does not install');
      await click(review);
      await until('document.querySelector(".cap-skill-detail-modal #capImportDo:enabled")?.checkVisibility()');
      assert.equal(await js('document.getElementById("capModalTitle").innerText'), '安装技能');
      assert.equal(await js('document.getElementById("capImportDo").innerText'), '安装并启用');
      assert.match(await js('document.querySelector("#capModalBody .cap-import-card code").innerText'), /SHA-256 c{20}/);
      assert.match(await js('document.getElementById("capModalBody").innerText'), /包含脚本.*不会在导入时执行/);
      assert.deepEqual(await js('Array.from(document.querySelectorAll(".cap-package-tree [data-package-file]"), el => el.dataset.packageFile)'),
        ['SKILL.md', 'scripts/summary.py']);
      await until('document.querySelector(".cap-package-content pre")?.checkVisibility()');
      assert.equal(await js('document.querySelector(".cap-package-content pre").textContent'), '# Weekly summary\nSummarize the completed work.');
    } else {
      await until('document.querySelector("#capLocalOnly")?.checkVisibility()');
      assert.match(await js('document.getElementById("capModalBody").innerText'), /网络访问/);
    }
    assert.equal(await js('document.querySelector("' + card + '")?.checkVisibility()'), false);
    const preview = skill ? ['skill-read', 'skill-check', 'skill-preview', 'skill-read', 'skill-check', 'skill-preview'] : ['plugin-read', 'plugin-preview'];
    assert.deepEqual(await calls(), preview);
    await capture(kind + '-review');
    if (skill) {
      await click('.cap-package-tree [data-package-file="scripts/summary.py"]');
      await until('document.querySelector(".cap-package-content pre")?.textContent === "# Example script"');
      preview.push('skill-preview');
      assert.deepEqual(await calls(), preview, 'reading a script does not install the package');
      await click('#capImportDo');
      await until('document.querySelector("' + card + ' button:disabled")?.checkVisibility()');
      assert.equal(await js('document.querySelector("' + card + ' button:disabled").textContent'), '已安装');
      assert.equal(await js('!!document.querySelector("' + review + '") || !!' + dialog), false);
    } else {
      await click('#capLocalOnly');
      await until(dialog + '?.querySelector("[data-creation-choice=setup]")?.checkVisibility()');
      assert.equal(await js('document.getElementById("capModalLayer").hidden'), true);
      assert.doesNotMatch(await js(dialog + '.innerText'), /确认安装此插件|仅安装/);
      await until('document.querySelector("' + card + ' button:disabled")?.checkVisibility()');
      assert.equal(await js('document.querySelector("' + card + ' button:disabled").textContent'), '已安装');
      assert.equal(await js('!!document.querySelector("' + review + '")'), false);
      await capture('plugin-setup-installed');
      await click(choice('setup'));
      await type('#nchatInput', 'sample-region');
      await click('#nchatSend');
      await click(choice('save'));
      await until(dialog + '?.innerText.includes("偏好已保存")');
      await say('继续连接', /只读|继续核对/);
      await say('1', /启用|保存/);
      await enable();
      await until(dialog + '?.innerText.includes("已保存并启用")');
      assert.equal(await js('fixtureData.myMcpServers.personal.at(-1).name'), 'Orders');
    }
    assert.deepEqual(await calls(), [...preview, kind + '-read', kind + '-install']);
    assert.equal(await js('submitted.length'), count);
    assert.equal(await js('NativeChat.sessionInfo()?.sessionId'), 'thread');
    assert.equal(await js('document.querySelector("#nchatInput").checkVisibility() && !document.querySelector(".cap-modal")?.checkVisibility()'), true);
    assert.equal(await js('packageTest.leaked() || mailTest.leaked()'), false);
    await capture(kind + '-installed');
  }
  async function customConnectorFlow() {
    const count = await js('mailTest.calls.length = 0; submitted.length');
    await click('#nchatMore');
    await click('#nchatMorePop [data-create-kind="connector"]');
    await say('连接 MCP', /地址|HTTPS/);
    await say('endpoint=https://orders.invalid/mcp headers=X-API-Key', /继续核对|只读/);
    assert.deepEqual(await js('mailTest.calls'), []);
    await say('1', /密钥|凭据|X-API-Key/);
    await say(await credential('X-API-Key'), /启用|保存/);
    await enable();
    for (const call of await js('mailTest.calls')) {
      assert.equal(call.target, 'https://orders.invalid/mcp');
      assert.equal(call.correctValue, true);
    }
    assert.equal(await js('mailTest.leaked()'), false);
    assert.doesNotMatch(await js('JSON.stringify([submitted,localStorage,sessionStorage])'), /orders\.invalid/);
    assert.deepEqual(await js('mailTest.calls.map(call => call.op)'), ['preflight', 'probe', 'save']);
    assert.equal(await js('submitted.length'), count);
    await capture('custom-connection');
  }
  async function databaseFlow() {
    const count = await js('mailTest.calls.length = 0; submitted.length');
    await click('#nchatMore');
    await click('#nchatMorePop [data-create-kind="connector"]');
    const missing = await say('连接 PostgreSQL #华东 #生产 #订单 只读 开启TLS', /主机|地址/);
    assert.match(missing, /库名|数据库/);
    assert.match(missing, /用户|账号/);
    const key = await credential('PG_PASSWORD');
    await say('主机=db.example.invalid 库名=sample_orders 账号=reader 密码=' + key + ' 先测一下，暂时别保存', /没有收到数据库实测结果|未验证/);
    await say('重试', /认证失败/);
    assert.equal(await js('mailTest.leaked() || mailTest.calls.some(row => row.op === "save")'), false);
    await finishSetup('库名改成sample_corrected 密码=' + key + ' 保存');
    assert.equal(await js('mailTest.calls.filter(row => row.op === "probe").length'), 3);
    await capture('database-confirm');
    await until('fixtureData.myMcpServers.personal.at(-1).templateKey === "connector-postgres"');
    assert.deepEqual(await js('fixtureData.myMcpServers.personal.at(-1).tags'), ['华东', '生产', '订单']);
    assert.equal(await js('mailTest.calls.at(-1).disableTls'), 'false');
    assert.equal(await js('mailTest.calls.filter(row => row.op === "save").length'), 1);
    assert.equal(await js('submitted.length'), count);
    assert.equal(await js('mailTest.leaked()'), false);
    assert.doesNotMatch(await js('JSON.stringify([submitted,localStorage,sessionStorage,document.body.innerText])'),
      /sample_orders|sample_corrected|db\.example\.invalid/);
  }
  async function databaseFollowUp(id) {
    // The instance selection belongs to the host, never to the model prompt.
    await until('!document.querySelector(".nbox .nplugin-chip")');
    assert.deepEqual(await js('mailTest.remembered'), [['local', id]]);
    const count = await js('submitted.length');
    const query = '查询sample_plan前10条数据';
    await type('#nchatInput', query);
    await click('#nchatSend');
    await until('submitted.length === ' + (count + 1));
    const followUp = await js('submitted.at(-1)');
    assert.equal(followUp.ref, 'local');
    assert.equal(followUp.text, query);
    assert.equal(followUp.clearPluginSelection, true);
    assert.deepEqual(followUp.plugins, []);
    assert.equal(JSON.stringify(followUp).includes(id), false);
    assert.doesNotMatch(JSON.stringify(followUp), /private_orders|private_drafts|ledger\.example\.invalid|reporting_sample|report_reader|demo\.example\.invalid/);
    assert.equal(await js('mailTest.leaked()'), false);
  }
  async function jdbcFlow() {
    // Isolate first-time setup from the preceding connection's account-reuse prompt.
    const count = await js('mailTest.calls.length = mailTest.remembered.length = 0; fixtureData.myMcpServers.personal.pop(); submitted.length');
    await click('#nchatMore');
    await click('#nchatMorePop [data-create-kind="connector"]');
    const conflict = await say('连接「MySQL」\n' +
      'jdbc:postgresql://ledger.example.invalid:55432/reporting_sample?currentSchema=public\n用户名：report_reader', /PostgreSQL/i);
    assert.match(conflict, /MySQL/i);
    assert.doesNotMatch(await js('JSON.stringify([submitted, fixtureCalls, localStorage, sessionStorage, document.body.innerText])'),
      /ledger[.]example[.]invalid|reporting_sample|report_reader/);
    await capture('jdbc-conflict');
    const extra = await say('PostgreSQL', /密码|TLS|额外参数/);
    if (extra.includes('忽略额外参数')) await say('忽略额外参数', /密码/);
    assert.deepEqual(await js('mailTest.calls'), []);
    await capture('jdbc-credentials');
    const key = await credential('PG_PASSWORD');
    await say('密码=' + key + ' 只读 开启TLS 自定义SQL表=private_items,finance.private_labels 只测试，不保存', /TLS|连接失败|未通过/);
    assert.deepEqual(await js('mailTest.calls.map(call => call.op)'), ['preflight', 'probe']);
    assert.equal(await js('mailTest.leaked() || mailTest.queryLeaked()'), false);
    assert.deepEqual(await js('mailTest.remembered'), []);
    await capture('jdbc-tls-failed');
    await finishSetup('关闭TLS 保存');
    const calls = await js('mailTest.calls');
    assert.deepEqual(calls.map(call => call.op), ['preflight', 'probe', 'preflight', 'probe', 'save']);
    assert.deepEqual(calls.map(call => call.disableTls), ['false', 'false', 'true', 'true', 'true']);
    for (const call of calls) {
      assert.equal(call.target, 'connector-postgres');
      // A corrected draft gets a fresh preparation. Only its own probe can authorize the save.
      assert.equal(call.id, call.disableTls === 'true' ? calls[2].id : calls[0].id);
      assert.ok(call.matchesJdbc && call.correctValue && call.scopedSql);
      assert.equal(call.writes, 'false');
      assert.deepEqual(call.tools, ['list_tables', 'describe_table', 'read_rows', 'query_sql']);
    }
    const saved = await js('fixtureData.myMcpServers.personal.at(-1)');
    assert.equal(saved.templateKey, 'connector-postgres');
    assert.equal(saved.enabled, true);
    assert.equal(saved.id, calls[2].id);
    assert.equal(await js('submitted.length'), count);
    assert.equal(await js('mailTest.leaked()'), false);
    await databaseFollowUp(saved.id);
    assert.equal(await js('mailTest.queryLeaked()'), false);
  }
  async function mongoFlow() {
    const count = await js('submitted.length');
    await js('mailTest.calls.length = 0');
    await say('连接 MongoDB 只读 开启TLS', /主机|地址/);
    await until('document.activeElement === document.getElementById("nchatInput")');
    // The inline prompt must fit the ordinary chat layout at both device scales.
    win.webContents.debugger.attach();
    try {
      for (const deviceScaleFactor of [1, 2]) {
        await win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride',
          { width: 1280 + deviceScaleFactor, height: 840, deviceScaleFactor, mobile: false });
        await until('devicePixelRatio === ' + deviceScaleFactor);
        const skins = await js('SkinRegistry.getSelectableSkins().map(item => item.id)');
        for (const id of [...skins, 'soduwork-logo']) {
          await js('applySkin(' + JSON.stringify(id) + ');void 0');
          assert.ok(await js('(el => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1 && ' +
            'getComputedStyle(el).color !== getComputedStyle(el).backgroundColor)(' + setupText + ')'), id);
        }
      }
      await capture('mongodb-host');
    } finally {
      await win.webContents.debugger.sendCommand('Emulation.clearDeviceMetricsOverride');
      win.webContents.debugger.detach();
    }
    await say('主机=mongo.example.invalid:65536', /65535|端口/);
    assert.deepEqual(await js('mailTest.calls'), []);
    const key = await credential('MONGO_PASSWORD');
    await say('主机=mongo.example.invalid:27018 库名=mydb 账号=reader 认证库=admin 密码=' + key + ' 测试', /认证失败/);
    await say('认证库改成invalid/name', /核对连接信息的格式/);
    assert.deepEqual(await js('mailTest.calls.map(row => row.op)'), ['preflight', 'probe']);
    await finishSetup('认证库改成mydb 密码=' + key + ' 保存');
    await until('fixtureData.myMcpServers.personal.at(-1).templateKey === "connector-mongodb"');
    assert.equal(await js('mailTest.calls.at(-1).disableTls'), 'false');
    assert.equal(await js('mailTest.calls.filter(row => row.op === "save").length'), 1);
    assert.equal(await js('mailTest.leaked()'), false);
    assert.equal(await js('submitted.length'), count);
    assert.doesNotMatch(await js('JSON.stringify([submitted,localStorage,sessionStorage,document.body.innerText])'),
      /mongo\.example\.invalid|mydb/);
  }
  async function databaseTlsFlow() {
    for (const [provider, address, choice, key] of [
      ['mysql', 'jdbc:mysql://db.example.invalid/sample?user=reader&sslMode=DISABLED', 'tls-on', 'disableTls'],
      ['redis', 'redis://reader@cache.example.invalid:6380/2', 'tls-off', 'redisTls'],
    ]) {
      await js('mailTest.calls.length = 0');
      const extra = await say('连接「' + provider + '」\n' + address, /密码|只读/);
      if (extra.includes('忽略额外参数')) await say('忽略额外参数', /密码|只读/);
      const scopes = provider === 'mysql' ? '自定义SQL表=private_items,private_labels ' : '';
      const secret = await credential(provider.toUpperCase() + '_PASSWORD');
      await finishSetup('密码=' + secret + ' 只读 ' + (choice === 'tls-on' ? '开启TLS ' : '关闭TLS ') + scopes + '保存');
      const calls = await js('mailTest.calls');
      assert.deepEqual(calls.map(call => call.op), ['preflight', 'probe', 'save']);
      for (const call of calls) {
        assert.equal(call.target, 'connector-' + provider);
        assert.ok(call.correctValue && call[key] === 'false' && call.writes === 'false');
        if (provider === 'mysql') {
          assert.ok(call.scopedSql);
          assert.deepEqual(call.tools, ['list_tables', 'describe_table', 'read_rows', 'query_sql']);
        }
      }
      assert.equal(await js('mailTest.leaked() || mailTest.queryLeaked()'), false);
    }
  }
  async function databaseQueryFlow() {
    await js('mailTest.calls.length = mailTest.remembered.length = 0');
    await say('连接 SQLite #订单分析 只读', /路径|文件/);
    await say('自定义SQL表=*', /范围|明确|表名/);
    assert.deepEqual(await js('mailTest.calls'), []);
    await capture('sqlite-query-tables');
    await finishSetup('只读 文件路径=/tmp/private_query_fixture.db 自定义SQL表=private_items,private_labels 保存');
    assert.equal(await js('mailTest.queryLeaked()'), false);
    const calls = await js('mailTest.calls');
    assert.deepEqual(calls.map(call => call.op), ['preflight', 'probe', 'save']);
    for (const call of calls) {
      assert.equal(call.target, 'connector-sqlite');
      assert.ok(call.scopedSql && call.writes === 'false');
      assert.ok(call.tools.includes('query_sql') && !call.tools.includes('database_change'));
    }
    assert.doesNotMatch(await js('JSON.stringify(submitted)'), /private_items|private_labels|private_query_fixture/);
    await databaseFollowUp(calls.at(-1).id);

    // Removing a scope while the file path is still missing must affect both the test and save.
    await js('mailTest.calls.length = mailTest.remembered.length = 0');
    await say('新增 SQLite #待办 只读', /路径|文件/);
    await say('自定义SQL表=private_items,private_labels', /路径|文件/);
    await say('关闭自定义 SQL', /路径|文件/);
    await say('修改标签为 华东，生产，财务，华东', /路径|文件/);
    assert.deepEqual(await js('mailTest.calls'), []);
    await finishSetup('文件路径=/tmp/private_query_fixture.db 保存');
    const restricted = await js('mailTest.calls');
    assert.deepEqual(restricted.map(call => call.op), ['preflight', 'probe', 'save']);
    for (const call of restricted) {
      assert.equal(call.target, 'connector-sqlite');
      assert.equal(call.scopedSql, false);
      assert.equal(call.writes, 'false');
      assert.ok(!call.tools.includes('query_sql') && !call.tools.includes('database_change'));
    }
    assert.deepEqual(await js('fixtureData.myMcpServers.personal.at(-1).tags'), ['华东', '生产', '财务']);
    assert.equal(await js('mailTest.queryLeaked()'), false);
    await databaseFollowUp(restricted.at(-1).id);
  }
  async function databaseWriteFlow(mode) {
    const custom = mode === 'custom';
    await js('mailTest.calls.length = mailTest.remembered.length = 0');
    const count = await js('submitted.length');
    await say('新增 MySQL #开发库\njdbc:mysql://demo.example.invalid/store?user=writer', /密码|只读/);
    if (mode === 'cancel') {
      await say('写入范围=private_draft 读写', /密码/);
      await finishSetup('取消');
      assert.equal(await js('submitted.length'), count);
      assert.deepEqual(await js('mailTest.calls'), []);
      return;
    }
    if (!custom) {
      await say('写入范围=* 读写', /范围|明确/);
      await capture('database-write-scope');
      assert.deepEqual(await js('mailTest.calls'), []);
    }
    const access = custom ? '自定义权限 新增范围=private_orders 修改范围=private_orders 结构范围=private_drafts'
      : '读写 写入范围=private_orders';
    await finishSetup('密码=' + await credential('MYSQL_PASSWORD') + ' ' + access + ' 开启TLS 保存');
    const calls = await js('mailTest.calls');
    assert.deepEqual(calls.map(call => call.op), ['preflight', 'probe', 'save']);
    for (const call of calls) {
      assert.equal(call.target, 'connector-mysql');
      assert.ok(call.correctValue && call.writes === 'true' && call.scoped);
      assert.ok(!call.hasSqlGrant && !call.tools.includes('query_sql'));
      assert.equal(call.schema, custom ? 'explicit' : 'none');
      assert.ok(call.tools.includes('database_change') && !call.tools.includes('insert_row'));
    }
    assert.doesNotMatch(await js('JSON.stringify(submitted)'), /private_orders|private_drafts|demo[.]example[.]invalid/);
    assert.equal(await js('mailTest.leaked()'), false);
    await databaseFollowUp(calls.at(-1).id);
  }
  async function catalogDatabaseFlow() {
    const count = await js('submitted.length');
    const request = '连接 SampleDB sampledb://viewer@ledger.invalid:4700/reports #财务';
    await js('mailTest.calls.length = 0');
    await say(request, /SAMPLE_PASS/);
    await type('#nchatInput', await credential('SAMPLE_PASS'));
    // Unloading the creator must wipe unsubmitted input and invalidate the prompt.
    const unloaded = await js("(() => {" +
      "const registry = SoduWorkCreatorRegistry, old = registry.get('connector'), prompt = " + setupRoot + ";" +
      "if (!registry.remove(old) || SoduWorkCreation.intent(" + JSON.stringify(request) + ") || " +
      "SoduWorkCreation.intent('创建技能') !== 'skill' || prompt.isConnected) return false;" +
      "registry.register(old); return !registry.remove(old); })()");
    assert.ok(unloaded);
    assert.equal(await js('mailTest.leaked()'), false);
    assert.deepEqual(await js('mailTest.calls'), []);
    await say(request, /SAMPLE_PASS/);
    await finishSetup('密码=' + await credential('SAMPLE_PASS') + ' 只读 开启TLS 保存');
    await until('fixtureData.myMcpServers.personal.at(-1)?.templateKey === "connector-sampledb"');
    assert.deepEqual(await js('fixtureData.myMcpServers.personal.at(-1).tags'), ['财务']);
    assert.deepEqual(await js('mailTest.calls.map(row => row.op)'), ['preflight', 'probe', 'save']);
    assert.equal(await js('submitted.length'), count);
    assert.equal(await js('mailTest.leaked()'), false);
  }
  async function managedConnectorFlow() {
    const count = await js('mailTest.calls.length = 0; submitted.length');
    await click('#nchatMore');
    await click('#nchatMorePop [data-create-kind="connector"]');
    await say('连接库存服务 #研发', /继续连接|只读/);
    await say('继续连接', /凭据|密钥|PERSONAL_API_KEY/);
    await say(await credential('PERSONAL_API_KEY'), /尚未验证账号身份/);
    await capture('managed-connection');
    await enable();
    await until('fixtureData.myMcpServers.personal.at(-1).oauth?.connectionId === "inventory-reference"');
    assert.deepEqual(await js('fixtureData.myMcpServers.personal.at(-1).tags'), ['研发']);
    assert.equal(await js('submitted.length'), count);
    assert.deepEqual(await js('mailTest.calls.map(item => item.op)'), ['authorize', 'preflight', 'probe', 'save']);
    assert.equal(await js('mailTest.leaked()'), false);
  }
  async function customLoginFlow() {
    const count = await js('submitted.length');
    const guide = setupRoot;
    const html = '<p>https://projects.invalid/mcp requires OAuth login.</p>' +
      '<pre>X-MCP-Key: &lt;系统客户端密钥&gt;\nAuthorization: Bearer &lt;最终用户 Keycloak JWT&gt;</pre>';
    const [checked] = await require('../main/pi-session/creation-inputs.cjs').prepare([
      { name: 'projects.html', data: Buffer.from(html) },
    ], true);
    await js(`(() => {
      const data = new DataTransfer(), picker = document.querySelector('#nchatFile');
      data.items.add(new File([${JSON.stringify(checked.data.toString())}],
        'projects.html', { type: 'text/html' }));
      picker.files = data.files; picker.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await until('document.querySelector("#nchatAtts").innerText.includes("projects.html")');
    await type('#nchatInput', '参照这个文件帮我创建项目连接器 #研发');
    await click('#nchatSend');
    await until('submitted.length === ' + (count + 1));
    assert.deepEqual(await js('submitted.at(-1).fileNames'), ['projects.html']);
    assert.equal(await js('submitted.at(-1).plugins[0].pluginId'), 'local:mcp-studio');
    await js('mailTest.calls.length = 0; packageTest.publishConnection("projects")');
    await until(guide + '?.innerText.includes("此服务需要登录授权")');
    assert.equal(await js(guide + '.querySelector("input[type=password], [data-creation-choice=oauth]")'), null);
    assert.deepEqual(await js('mailTest.calls'), []);
    await capture('custom-login-unavailable');
    await js('packageTest.publishProjectPolicy()');
    await say('重试', /list_projects/);
    await say('继续连接', /projects.read/);
    assert.equal(await js(guide + '.querySelector("input[type=password]")'), null);
    assert.deepEqual(await js('mailTest.calls'), []);
    await capture('custom-login-confirm');
    await finishSetup('登录');
    await until('fixtureData.myMcpServers.personal.at(-1).oauth?.connectionId === "project-grant"');
    assert.deepEqual(await js('mailTest.calls.map(item => item.op)'), ['authorize', 'browser', 'preflight', 'probe', 'save']);
    assert.equal(await js('fixtureData.myMcpServers.personal.at(-1).templateKey'), 'managed:projects');
    assert.deepEqual(await js('fixtureData.myMcpServers.personal.at(-1).tags'), ['研发']);
    assert.equal(await js('submitted.length'), count + 1);
    assert.doesNotMatch(await js('JSON.stringify([submitted, localStorage, sessionStorage, document.body.innerText])'),
      /project-attempt\.fixture|code_challenge|project-grant/);
  }
  async function previewRedirect() {
    const { WebContentsView } = electron;
    const view = new WebContentsView({ webPreferences: { partition: 'preview-fixture', sandbox: true, nodeIntegration: false } });
    const wc = view.webContents;
    const website = 'https://catalog.invalid/login';
    const issuer = 'https://accounts.invalid/realms/staff';
    const visited = [];
    wc.session.protocol.handle('https', request => {
      visited.push(request.url);
      return new Response('<button>Sign in</button><script>document.querySelector("button").onclick = () => {' +
        'location.href="' + issuer + '/protocol/openid-connect/auth?state=private"}</script>',
        { headers: { 'content-type': 'text/html' } });
    });
    let timer;
    try {
      const found = new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(Error('Expected a browser redirect')), 5000);
        require('../main/connector-login-preview.cjs').bind(wc, website, resolve);
      });
      await wc.loadURL(website);
      await wc.executeJavaScript('document.querySelector("button").click()', true);
      assert.equal(await found, issuer);
      assert.ok(visited.length && visited.every(url => new URL(url).origin === new URL(website).origin));
    } finally {
      clearTimeout(timer);
      wc.close();
    }
  }
  async function privateRegistrationFlow() {
    await js('mailTest.personal = true; mailTest.calls.length = 0');
    await click('#nchatMore');
    await click('#nchatMorePop [data-create-kind="connector"]');
    await say('连接 https://intranet.invalid/api/mcp， #研发', /注册公开客户端并登录/);
    assert.deepEqual(await js('mailTest.calls.map(item => item.op)'), ['discover']);
    const login = '.connector-login-actions .sw-btn-primary';
    assert.equal(await js('document.querySelector("' + login + '").textContent'), '注册公开客户端并登录');
    await click('.connector-login-actions .sw-btn:not(.sw-btn-primary)');
    await prompt(/网页|授权|密钥/);
    await say('header=X-MCP-Key', /注册公开客户端并登录/);
    await until('document.querySelector(".connector-login-preview")?.textContent.includes("X-MCP-Key")');
    await js("applySkin('box-biz'); void 0");
    await until('getComputedStyle(document.querySelector("' + login + '")).backgroundImage.includes("linear-gradient")');
    win.webContents.debugger.attach();
    try {
      await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
      await js('document.querySelector("' + login + '").focus()');
      await until('document.activeElement.matches("' + login + ':focus-visible")');
      assert.notEqual(await js('getComputedStyle(document.activeElement).outlineStyle'), 'none');
      await capture('private-registration');
    } finally { win.webContents.debugger.detach(); }
    await js("applySkin('soduwork-logo'); void 0");
    await click(login);
    await prompt(/凭据|密钥|GATEWAY_KEY/);
    await say(await credential('GATEWAY_KEY'), /自动注册未完成/);
    await say('授权设置', /回调地址/);
    assert.ok(await js('document.querySelector("[data-creation-dialogue=connector]").textContent.includes("https://hub.invalid/callback")'));
    assert.deepEqual(await js('mailTest.calls.map(item => item.op)'), ['discover', 'discover', 'registration-denied']);
    assert.equal(await js('mailTest.leaked()'), false);
    assert.doesNotMatch(await js('JSON.stringify([submitted,localStorage,sessionStorage])'), /intranet\.invalid|provider-denied-fixture/);
    await finishSetup('取消');
    await js('mailTest.personal = false');
  }
  async function personalLoginFlow() {
    const before = await js('mailTest.personal = true; mailTest.privateBlocked = true; mailTest.calls.length = 0; submitted.length');
    await click('#nchatMore');
    await click('#nchatMorePop [data-create-kind="connector"]');
    const denial = await say('连接 https://catalog.invalid/mcp， #研发', /内网连接尚未获准/);
    assert.doesNotMatch(denial, /raw-error-fixture|授权设置|不使用网页登录/);
    await say('重试', /网页登录/);
    await say('网页登录', /登录页|HTTPS/);
    await say('https://catalog.invalid/login', /客户端|Client ID/);
    await say('clientId=project-reader header=X-MCP-Key', /projects.read/);
    assert.equal(await js('document.querySelector(".connector-login-preview")'), null);
    await say('projects.read', /登录并继续/);
    await until('document.querySelector(".connector-login-preview")?.textContent.includes("catalog.invalid")');
    assert.doesNotMatch(await js('document.querySelector(".connector-login-preview").textContent'), /projects\.write/);
    const action = '.connector-login-actions .sw-btn-primary';
    assert.equal(await js('document.querySelector("' + action + '").textContent'), '登录并继续');
    assert.doesNotMatch(await js('document.querySelector(".connector-login-preview").textContent'), /预览原网站/);
    await js('window.oldLogin = document.querySelector("' + action + '"); void 0');
    await click('.connector-login-actions .sw-btn:not(.sw-btn-primary)');
    const settings = await prompt(/网页|授权|密钥/);
    assert.doesNotMatch(settings, /原网站登录页/);
    await say('clientId=project-reader header=X-MCP-Key', /登录并继续/);
    await until('document.querySelector("' + action + '")?.checkVisibility()');
    await js('oldLogin.click(); delete window.oldLogin');
    await prompt(/登录并继续/);
    await capture('personal-login-preview');
    await click(action);
    await prompt(/凭据|密钥|GATEWAY_KEY/);
    await finishSetup(await credential('GATEWAY_KEY'));
    await until('fixtureData.myMcpServers.personal.at(-1).oauth?.connectionId === "personal-grant"');
    assert.deepEqual(await js('mailTest.calls.map(item => item.op)'),
      ['discover', 'discover', 'discover', 'discover', 'discover', 'discover', 'authorize', 'browser', 'review', 'preflight', 'probe', 'save']);
    assert.equal(await js('mailTest.leaked() || !!document.querySelector(".connector-login-preview")'), false);
    assert.doesNotMatch(await js('JSON.stringify([submitted,localStorage,sessionStorage])'),
      /catalog\.invalid|self-attempt|personal-grant|project-reader|projects\.write/);
    assert.equal(await js('submitted.length'), before);
    await js('mailTest.personal = false');
  }
  async function managedRenewalFlow() {
    const before = await js('submitted.length');
    const original = await js('fixtureData.myMcpServers.personal.at(-1)');
    const fire = (id, renewing = true, row = original) => js('connectorWait.fire(' + JSON.stringify({ requestId: id, method: 'connector',
      expiresAt: Date.now() + 150000, kind: 'setup', renewing, setup: true, title: '重新登录并继续',
      label: row.name, reconnectId: row.id, tags: row.tags, provider: row.templateKey }) + ')');
    await js('connectorWait.listen(); mailTest.calls.length = 0');
    await fire('personal-key', false, await js('fixtureData.myMcpServers.personal.at(-2)'));
    const first = await prompt(/继续连接|只读/);
    assert.doesNotMatch(first, /登录并继续/);
    await say('取消', null, '#nchatInput', null);
    await until('connectorWait.answers[0]?.action === "pause"');
    await js('connectorWait.answers.length = 0');
    await fire('preflight', false);
    await prompt(/登录并继续/);
    await say('取消', null, '#nchatInput', null);
    await until('connectorWait.answers[0]?.action === "pause"');
    await fire('cancel-renewal');
    await prompt(/登录并继续/);
    await say('取消', null, '#nchatInput', null);
    await until('connectorWait.answers[1]?.action === "cancel"');
    assert.deepEqual(await js('mailTest.calls'), []);
    await fire('renew');
    await prompt(/继续这次只读查询/);
    await capture('managed-renewal');
    await say('登录', null, '#nchatInput', null);
    await until('connectorWait.answers[2]?.action === "connected"');
    assert.equal(await js('connectorWait.answers[2].id'), original.id);
    assert.deepEqual(await js('mailTest.calls.map(item => item.op)'), ['authorize', 'browser', 'preflight', 'probe', 'save']);
    assert.deepEqual(await js('fixtureData.myMcpServers.personal.at(-1)'),
      { ...original, oauth: { ...original.oauth, connectionId: 'project-renewed' } });
    assert.equal(await js('submitted.length'), before);
    assert.doesNotMatch(await js('JSON.stringify([submitted, connectorWait.answers, localStorage, sessionStorage, document.body.innerText])'),
      /project-attempt\.fixture|code_challenge|project-grant|project-renewed/);
    await js('connectorWait.fire(null); connectorWait.answers.length = 0');
    await until('!document.querySelector("[data-creation-dialogue]")');
  }
  async function ordinaryReadFlow() {
    const choice = id => '[data-creation-dialogue="connector"] [data-creation-choice="' + id + '"]';
    const before = await js('submitted.length');
    await js('connectorWait.google(); window.SoduWorkCreationFlags = {connector:false}; void 0');
    const fire = request => js('connectorWait.fire(' + JSON.stringify({ method: 'connector',
      expiresAt: Date.now() + 150000, ...request }) + ')');
    const select = { kind: 'select', title: '这次使用哪个连接？', options: [
      { key: '0', source: 'company', name: 'Orders', tags: ['生产'] },
      { key: '1', source: 'personal', name: 'Orders', tags: ['测试'] },
    ] };
    await type('#nchatInput', '保留这条草稿');
    await fire({ ...select, requestId: 'a' });
    await until('document.querySelector("[data-creation-choice=use-1]")?.innerText.includes("#测试")');
    assert.equal(await js('document.querySelector("[data-creation-choice=use-0]").classList.contains("primary")'), false);
    await capture('connector-selection');
    await click(choice('cancel'));
    await until('connectorWait.answers[0]?.action === "pause"');
    await fire({ ...select, requestId: 'b', paused: true, title: '已暂停连接' });
    await click(choice('resume'));
    await until('connectorWait.answers[1]?.action === "resume"');
    await fire({ ...select, requestId: 'c' });
    await click(choice('use-1'));
    await until('connectorWait.answers[2]?.key === "1"');
    await js('delete window.SoduWorkCreationFlags');
    await fire({ kind: 'setup', requestId: 'd', provider: 'google-drive', setup: true, tags: ['工作'],
      title: '连接 Google Drive 后继续' });
    await prompt(/登录并继续/);
    await type('#nchatInput', '登录');
    await click('#nchatSend');
    await until('connectorWait.answers[3]?.action === "connected"');
    assert.equal(await js('connectorWait.answers[3].id === fixtureData.myMcpServers.personal.at(-1).id'), true);
    await js('window.studioFixture = SoduWorkCreatorRegistry.get("connector"); SoduWorkCreatorRegistry.remove(studioFixture)');
    const confirm = { kind: 'confirm', title: '确认发送邮件？', label: 'Gmail · 工作',
      preview: '收件人　customer@example.test\n主题　报价单\n\n<em>原样文本</em>' };
    await fire({ ...confirm, requestId: 'e' });
    await until('document.querySelector(".connector-preview")?.innerText.includes("customer@example.test")');
    assert.equal(await js('document.querySelector(".connector-preview em")'), null);
    await click(choice('cancel'));
    await until('connectorWait.answers[4]?.action === "cancel"');
    await fire({ ...confirm, requestId: 'f',
      preview: '发件人　sales@example.test\n收件人　customer@example.test\n主题　报价单\n\n您好，请确认本周的报价。' });
    await until('document.querySelector(".connector-preview")?.innerText.includes("sales@example.test")');
    await capture('connector-confirm');
    await click(choice('approve'));
    await until('connectorWait.answers[5]?.action === "approve"');
    const { sqlPreview } = require('../main/conversation/connector-sql-preview.cjs');
    const update = values => sqlPreview('mysql', 'database_change', {
      operation: 'update', table: 'orders', where: { id: 42 }, values,
    });
    const { sqlWrite } = require('../main/conversation/connector-intent.cjs');
    const parsed = sqlWrite('MySQL 执行 UPDATE orders SET del_flag = ? WHERE id = ? 参数 [0,42]');
    const sql = sqlPreview(parsed.provider, 'database_change', parsed.change);
    assert.equal(sql, "UPDATE `orders`\nSET `del_flag` = 0\nWHERE `id` = 42;");
    const change = { kind: 'confirm', title: '确认修改记录？', label: 'MySQL · 测试', previewFormat: 'sql' };
    const warning = '预计直接影响 1 行，执行时将核对行数。请核对目标，注意触发器和外键级联。';
    await fire({ ...change, requestId: 'g', preview: warning + '\n\n' + sql });
    const statement = 'document.querySelector(".connector-sql pre.connector-preview")';
    await until(statement + '?.checkVisibility()');
    assert.equal(await js('!!' + statement + '.closest(".ask-panel.connector-sql-confirm")'), true);
    assert.deepEqual(await js('Array.from(document.querySelectorAll(".connector-sql-confirm .ask-actions .sw-btn"), el => el.dataset.creationChoice)'), ['cancel', 'approve']);
    assert.equal(await js('document.querySelector(".connector-target").textContent'), change.label);
    assert.equal(await js('document.querySelector(".connector-warning").textContent'), warning);
    assert.equal(await js(statement + '.textContent'), sql);
    assert.equal(await js(statement + '.childElementCount'), 0);
    assert.match(await js('getComputedStyle(' + statement + ').fontFamily'), /monospace/);
    assert.equal(await js('getComputedStyle(' + statement + ').whiteSpace'), 'pre-wrap');
    await capture('connector-sql');
    await click(choice('approve'));
    await until('connectorWait.answers[6]?.action === "approve"');
    const long = update({ note: '<em>待核对</em>' + 'x'.repeat(4800) });
    await fire({ ...change, requestId: 'h', preview: long });
    await until(statement + '?.scrollHeight > ' + statement + '?.clientHeight');
    assert.equal(await js(statement + '.textContent'), long);
    assert.equal(await js(statement + '.childElementCount'), 0);
    win.webContents.debugger.attach();
    try {
      await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
      const skins = await js('SkinRegistry.getSelectableSkins().map(item => item.id)');
      for (const id of [...skins, 'soduwork-logo']) {
        await js('applySkin(' + JSON.stringify(id) + ');void 0');
        assert.ok(await js(`(el => {
          el.focus({ focusVisible: true });
          const style = getComputedStyle(el);
          return document.activeElement === el && style.outlineStyle !== 'none' &&
            style.color !== style.backgroundColor && el.scrollWidth <= el.clientWidth + 1;
        })(${statement})`), id);
      }
    } finally { win.webContents.debugger.detach(); }
    await click(choice('cancel'));
    await until('connectorWait.answers[7]?.action === "cancel"');
    await fire({ kind: 'retry', retry: true, requestId: 'r', title: '连接暂不可用', label: 'Orders' });
    await click(choice('retry'));
    await until('connectorWait.answers[8]?.action === "retry"');
    await js('SoduWorkCreatorRegistry.register(studioFixture); delete window.studioFixture; void 0');
    await fire({ kind: 'setup', requestId: 'i', provider: 'gmail', setup: true, tags: ['工作'],
      title: '连接 Gmail 后继续' });
    await prompt(/登录并继续/);
    await type('#nchatInput', '登录');
    await click('#nchatSend');
    await until('connectorWait.answers[9]?.action === "connected"');
    assert.equal(await js('fixtureData.myMcpServers.personal.at(-1).oauth.provider'), 'gmail');
    await js('connectorWait.fire(null)');
    await until('!document.querySelector("[data-creation-dialogue]")');
    assert.equal(await js('submitted.length'), before);
    assert.equal(await js('document.querySelector("#nchatInput").value'), '保留这条草稿');
    assert.deepEqual(await js('connectorWait.answers.map(row => row.requestId)'), ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'r', 'i']);
    await js('connectorWait.restoreDatabase(); void 0');
    assert.doesNotMatch(await js('JSON.stringify([submitted, localStorage, sessionStorage, connectorWait.answers, document.body.innerText])'),
      /"connectionId":"binding"|customer@example|<em>待核对|del_flag/);
  }
  async function qrFlow() {
    await js(`(() => {
      let draft, serial = 0;
      window.qrTest = { discarded: [], status: 'pending' };
      window.soduWorkAPI.platformConnections = {
        async list(provider) { return { ok: true, items: draft?.provider === provider ? [draft] : [] }; },
        async create(provider, { tags }) {
          draft = { provider, tags, ok: true, installed: true, added: true, state: 'needs_auth',
            draft: true, connectionId: 'fixture-' + (++serial), draftToken: crypto.randomUUID() };
          return draft;
        },
        async discard(provider, target) {
          if (provider !== draft?.provider || target.connectionId !== draft.connectionId ||
              target.draftToken !== draft.draftToken) throw Error('Wrong draft');
          qrTest.discarded.push(provider);
          draft = undefined;
          return { ok: true };
        },
        async refresh(provider, target) {
          if (provider !== draft?.provider || target.connectionId !== draft.connectionId) throw Error('Wrong connection');
          if (qrTest.status === 'pending') return draft;
          const result = { ...draft, connected: true, state: 'connected', draft: false };
          if (qrTest.status === 'other') return { ...result, connectionId: 'other' };
          return result;
        },
      };
    })()`);
    for (const [name, provider] of [['飞书', 'feishu'], ['企业微信', 'wecom']]) {
      const count = await js('submitted.length');
      await js('qrTest.status = "pending"');
      await click('#nchatMore');
      await click('#nchatMorePop [data-create-kind="connector"]');
      await say('连接' + name + ' #财务', /扫码/);
      await say(name + '扫码', null, '#nchatInput', null);
      await click('#capPlatformClose');
      await until('qrTest.discarded.at(-1) === ' + JSON.stringify(provider));
      await prompt(/重试/);
      await say('重试', /扫码/);
      await say(name + '扫码', null, '#nchatInput', null);
      await until('document.querySelector("#capPlatformState")?.dataset.state === "needs_auth"');
      await js('qrTest.status = "other"');
      await click('#capPlatformCheck');
      await until('document.querySelector("#capPlatformState").dataset.state === "error"');
      assert.equal(await js('!!document.querySelector(".nbox .nplugin-chip")'), true);
      await js('qrTest.status = "verified"');
      await click('#capPlatformCheck');
      await until('document.querySelector("#capPlatformState").dataset.state === "connected"');
      await click('#capPlatformClose');
      await until('!document.querySelector(".nbox .nplugin-chip")');
      assert.equal(await js('submitted.length'), count);
      await type('#nchatInput', '用' + name + '查看今天的日程');
      await click('#nchatSend');
      await until('submitted.length === ' + (count + 1));
      assert.equal(await js('submitted.at(-1).clearPluginSelection && !submitted.at(-1).plugins.length'), true);
    }
    assert.deepEqual(await js('qrTest.discarded'), ['feishu', 'wecom']);
  }
  async function creatorFailureFlow() {
    async function submit(text, expected) {
      const count = await js('submitted.length');
      await type('#nchatInput', text);
      await click('#nchatSend');
      await until('submitted.length === ' + (count + 1));
      assert.equal(await js('submitted.at(-1).text'), text);
      assert.deepEqual(await js('submitted.at(-1).plugins.map(item => item.pluginId)'), expected);
    }
    await js(`(() => {
      const registry = SoduWorkCreatorRegistry, plugin = registry.get('plugin');
      window.hookTest = { notices: [], matches: 0, plans: 0 };
      window.petSay = text => hookTest.notices.push(text);
      registry.remove(plugin);
      registry.register({ ...plugin, matches() { hookTest.matches++; throw Error('private-hook-diagnostic'); } });
    })()`);
    await submit('整理上一条消息', []);
    assert.ok(await js('hookTest.matches > 0'));
    // The next creator must still match, and the old Hub's connection must remain reusable.
    await say('连接「PostgreSQL」', /周报库/);
    await finishSetup('1');
    await until('document.querySelector("[data-creation-dialogue]")?.innerText.includes("已复用连接")');
    assert.deepEqual(await js('mailTest.calls.map(item => [item.op, item.id])'), [['probe', 'legacy-pg']]);
    await js(`(() => {
      const registry = SoduWorkCreatorRegistry, connector = registry.get('connector');
      registry.remove(connector);
      registry.register({ ...connector, plan() { hookTest.plans++; throw Error('private-hook-diagnostic'); } });
    })()`);
    await submit('参照这个文件帮我创建项目连接器', [creators.connector.pluginId]);
    await until('hookTest.notices.some(text => text.includes("创建助手不可用"))');
    assert.equal(await js('hookTest.plans'), 1);
    assert.equal(await js('!!document.querySelector("[data-creation-choice]")'), false);
    await click('.nbox .nplugin-chip button');
    await submit('接着讨论每周重点', []);
    await submit('创建技能', [creators.skill.pluginId]);
    await expectSentCreator('skill');
    await submit('修改一下介绍', []);
    assert.equal(await js('submitted.at(-1).clearPluginSelection'), true);
    await js('packageTest.publish("skill", false); packageTest.publish("skill", true)');
    await until('document.querySelector(".nplugin-draft[data-skill-package=true] [data-install-plugin-draft]")?.checkVisibility()');
    assert.deepEqual(await js('mailTest.calls.map(item => item.op)'), ['probe']);
    assert.doesNotMatch(await js('JSON.stringify([hookTest.notices, submitted, localStorage, sessionStorage, document.body.innerText])'),
      /private-hook-diagnostic/);
  }
  async function reloadDesk() {
    assert.deepEqual(await js('fixtureErrors'), []);
    await new Promise(resolve => {
      win.webContents.once('did-finish-load', resolve);
      win.webContents.reloadIgnoringCache();
    });
    await until('fixtureReady && document.querySelector("#cpInput")');
    await js('SoduWorkI18n.setLocale("zh-CN"); void 0');
  }
  async function installActionFlow(template, useNow) {
    await reloadDesk();
    const app = template === 'app';
    const reopen = async () => {
      await js('WorkspaceHost.open("create", { chatId: "thread" }); void 0');
      await until('NativeChat.sessionInfo()?.sessionId === "thread" && document.getElementById("nchatList")?.innerText.includes("整理周报")');
    };
    await js(`packageTest.simplePlugin(${JSON.stringify(template)}, ${JSON.stringify(creators.plugin)})`);
    await reopen();
    if (!app) await expectSentCreator('plugin');
    await js('packageTest.publish("plugin", false); packageTest.publish("plugin", true)');
    const review = '#nchatList [data-install-plugin-draft]';
    const preview = ['plugin-read', 'plugin-preview'];
    const keys = win.webContents.debugger;
    const press = async (key, windowsVirtualKeyCode) => {
      const event = { key, code: key, windowsVirtualKeyCode };
      await keys.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', ...event, text: key === 'Enter' ? '\r' : '' });
      await keys.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
    };
    if (!useNow) {
      await click(review);
      await until('document.activeElement.id === "capModalClose"');
      await js('applySkin("box-biz"); void 0');
      await until('getComputedStyle(document.getElementById("capLocalInstall")).backgroundImage.includes("linear-gradient")');
      const colors = await js(`(async () => {
        const button = document.getElementById('capLocalInstall');
        await Promise.all(button.getAnimations().filter(a => a instanceof CSSTransition).map(a => a.finished.catch(() => {})));
        const probe = document.createElement('span');
        probe.style.color = 'var(--action-on-primary)';
        button.after(probe);
        const result = { actual: getComputedStyle(button).color, expected: getComputedStyle(probe).color };
        probe.remove();
        return result;
      })()`);
      assert.equal(colors.actual, colors.expected);
      keys.attach('1.3');
      try {
        for (const id of ['capLocalCancel', 'capLocalOnly', 'capLocalInstall', 'capModalClose']) {
          await press('Tab', 9);
          await until('document.activeElement.matches("#' + id + ':focus-visible")');
          if (id === 'capLocalInstall') await capture('plugin-install-gradient');
        }
        await press('Escape', 27);
      } finally { keys.detach(); }
      await until('document.getElementById("capModalLayer").hidden');
      assert.deepEqual(await js('packageTest.operations'), preview, 'Cancelling does not install the reviewed draft');
      await js('applySkin("soduwork-logo"); void 0');
      preview.push('plugin-read', 'plugin-preview');
    }
    await click(review);
    await until('document.querySelector("#capLocalInstall")?.checkVisibility()');
    assert.equal(await js('document.getElementById("capLocalOnly").innerText'), '仅安装');
    assert.equal(await js('document.getElementById("capLocalInstall").innerText'), app ? '安装并打开' : '安装并试用');
    assert.deepEqual(await js('packageTest.operations'), preview);
    if (useNow) await capture(template + '-install-options');
    await click(useNow ? '#capLocalInstall' : '#capLocalOnly');
    await until('document.getElementById("capModalLayer").hidden');
    const checkInstalled = async () => {
      await until('document.querySelector("#nchatList .nplugin-draft button:disabled")?.checkVisibility()');
      assert.deepEqual(await js('Array.from(document.querySelectorAll("#nchatList .nplugin-draft"), card => card.querySelector("button").innerText)'), ['已安装']);
      assert.equal(await js('!!document.querySelector("#nchatList [data-install-plugin-draft], [data-creation-dialogue=plugin]")'), false);
      assert.equal(await js('!!document.querySelector(".nbox .nplugin-chip")'), false);
      assert.equal(await js('NativeChat.sessionInfo()?.sessionId'), 'thread');
    };
    if (useNow && !app) {
      await until('document.querySelector(".cp-box .nplugin-chip > span")?.checkVisibility()');
      assert.equal(await js('document.querySelector(".cp-box .nplugin-chip > span").innerText'), '周报整理');
      assert.equal(await js('document.getElementById("cpInput").value'), '');
      assert.equal(await js('!!document.querySelector("[data-ask-user-question],.pis-sheet")'), false);
      await capture('plugin-installed-trial');
      await js('applySkin("box-biz"); void 0');
      await click('.cp-box .nplugin-chip.has-form');
      await until('document.activeElement.matches(".pis-sheet #pis-week")');
      assert.equal(await js('!!document.querySelector("[data-ask-user-question]")'), false);
      await until('getComputedStyle(document.querySelector(".pis-primary")).backgroundImage.includes("linear-gradient")');
      keys.attach('1.3');
      try {
        await press('Tab', 9);
        await until('document.activeElement.matches(".pis-foot [data-pis-close]:focus-visible")');
        await capture('plugin-input-editor-gradient');
        await press('Enter', 13);
      } finally { keys.detach(); }
      await until('!document.querySelector(".pis-sheet") && document.activeElement.id === "cpInput"');
      assert.equal(await js('submitted.length'), 1);
      await js('applySkin("soduwork-logo"); void 0');
      await type('#cpInput', '按项目汇总进度');
      assert.equal(await js('!!document.querySelector("[data-ask-user-question]")'), false);
      await click('#cpGo');
      await until('document.querySelector("dialog[open] [data-ask-input=week]")?.checkVisibility()');
      assert.equal(await js('!!document.querySelector(".cp-mid dialog,#nchatScroll dialog,.pis-sheet")'), false);
      const heading = 'getComputedStyle(document.querySelector("#cpTask .cp-hero")).visibility';
      assert.equal(await js(heading), 'hidden', 'a short question never overlaps part of the starter heading');
      await capture('plugin-missing-week');
      await click('[data-ask-action=cancel]');
      await until('!document.querySelector("[data-ask-user-question]") && document.activeElement.id === "cpInput"');
      assert.equal(await js(heading), 'visible');
      assert.equal(await js('document.getElementById("cpInput").value'), '按项目汇总进度');
      assert.equal(await js('submitted.length'), 1);
      await click('#cpGo');
      await until('document.querySelector("[data-ask-input=week]")?.checkVisibility()');
    } else {
      if (useNow) await until('packageTest.opened.length');
      await checkInstalled();
      await click('.ws-new-chat [data-view="create"]');
      await until('document.getElementById("cpInput")?.checkVisibility()');
    }
    assert.deepEqual(await js('packageTest.opened'), app && useNow ? [{ pluginId: 'local:weekly-report', contributionId: 'weekly' }] : []);
    await reopen();
    assert.equal(await js('!!document.querySelector("[data-ask-user-question]")'), false);
    await checkInstalled();
    assert.deepEqual(await js('packageTest.operations'), [...preview, 'plugin-read', 'plugin-install']);
    assert.equal(await js('submitted.length'), 1, 'Installing or trying must never submit a new message');
    assert.equal(await js('packageTest.leaked()'), false);
    await capture((useNow ? template : 'install-only') + '-installed-history');
    if (useNow && !app) {
      const sendTrial = async expectedDraft => {
        await js('WorkspaceHost.open("create", { newSession: true, pluginId: "local:weekly-report", pluginTrial: true }); void 0');
        await until('document.querySelector(".cp-box .nplugin-chip.has-form")?.checkVisibility()');
        assert.equal(await js('!!document.querySelector("[data-ask-user-question],.pis-sheet")'), false);
        assert.equal(await js('document.getElementById("cpInput").value'), expectedDraft);
        await click('#cpGo');
        await until('document.querySelector("[data-ask-input=week]")?.checkVisibility()');
      };
      await sendTrial('按项目汇总进度');
      await type('[data-ask-input=week]', 'fixture-week');
      await click('[data-ask-action=submit]');
      await until('submitted.length === 2 && NativeChat.sessionInfo()?.sessionId === "thread"');
      assert.equal(await js('!!document.querySelector("[data-ask-user-question]")'), false);
      assert.equal(await js('submitted[1].plugins[0].inputValues.week'), 'fixture-week');
      assert.equal(await js('submitted[1].text'), '按项目汇总进度');
      await sendTrial('');
      assert.equal(await js('submitted.length'), 2);
      await click('[data-ask-action=cancel]');
      await until('!document.querySelector("[data-ask-user-question]")');
      await click('.cp-box .nplugin-chip.has-form');
      await until('document.activeElement.matches(".pis-sheet #pis-week")');
      await type('#pis-week', 'manual-week');
      await click('.pis-sheet .pis-primary');
      await until('!document.querySelector(".pis-sheet") && document.activeElement.id === "cpInput"');
      assert.equal(await js('submitted.length'), 2, 'Saving the editor must not dispatch');
      await click('#cpGo');
      await until('submitted.length === 3 && NativeChat.sessionInfo()?.sessionId === "thread"');
      assert.equal(await js('!!document.querySelector("[data-ask-user-question]")'), false);
      assert.equal(await js('submitted[2].plugins[0].inputValues.week'), 'manual-week');
      assert.doesNotMatch(await js('submitted[2].text'), /manual-week/);
    }
  }
  async function upgradeFlow() {
    const connection = { id: 'legacy-pg', name: '周报库', templateKey: 'connector-postgres', enabled: true,
      connectionState: 'verified', type: 'stdio', command: 'soduwork-connector', args: ['postgres'],
      tags: ['财务', '周报'], env: { PG_HOST: '127.0.0.1', PG_PORT: '5433', PG_DATABASE: 'weekly', PG_USER: 'reader' } };
    const history = [{ text: '升级前的一条普通消息', submissionId: 'legacy-message', plugins: [], sentAt: Date.now() - 60000 }];
    const reopen = async (turns, seed = false) => {
      upgrade = { connection, history: turns, seed };
      await reloadDesk();
      await js('WorkspaceHost.open("create", { chatId: "thread" }); void 0');
      await until('NativeChat.sessionInfo()?.sessionId === "thread" && document.querySelector("#nchatList")?.innerText.includes("升级前的一条普通消息")');
      assert.equal(await js('submitted.length'), turns.length);
    };
    const routes = 'new Map(JSON.parse(localStorage.getItem("soduwork.creator.v1:" + SoduWorkAPI.taskStorageKey("ops"))))';
    await reopen(history, true);
    await expectChip('.nbox', 'skill');
    assert.equal(await js('document.getElementById("nchatInput").value'), '保留每周的重点事项');
    await capture('legacy-skill-draft');
    await click('#nchatSend');
    await until('submitted.length === 2');
    assert.equal(await js('submitted[1].text'), '保留每周的重点事项');
    assert.equal(await js('submitted[1].plugins[0]?.pluginId'), creators.skill.pluginId);
    assert.equal(await js('submitted[1].plugins[0]?.inputValues.operation'), 'improve');
    await expectSentCreator('skill');
    assert.equal(await js(routes + '.get("thread")?.exit'), true);
    assert.equal(await js(routes + '.get("other")?.kind'), 'plugin');
    // A new renderer must honor the exit despite the active skill in the last accepted turn.
    await type('#nchatInput', '继续普通对话');
    await reopen(await js('submitted'));
    await until('document.getElementById("nchatInput").value === "继续普通对话"');
    assert.equal(await js('!!document.querySelector(".nbox .nplugin-chip")'), false);
    await click('#nchatSend');
    await until('submitted.length === 3');
    assert.equal(await js('submitted[2].clearPluginSelection && !submitted[2].plugins.length'), true);
    assert.equal(await js('submitted[2].text'), '继续普通对话');
    await capture('legacy-ordinary-chat');
    await creatorFailureFlow();
    assert.ok(await js('SoduWorkCreatorRegistry.remove(SoduWorkCreatorRegistry.get("connector"))'));
    await js('WorkspaceHost.open("skills", {}); void 0');
    await click('[data-cap-tab="connections"]');
    const row = '[data-connection-key="personal:legacy-pg"]';
    // The compact directory shows names only. Expand it to check the saved tags.
    await click('[data-mine-expand][aria-expanded="false"]');
    await until('document.querySelector(' + JSON.stringify(row + ' .connector-row-tags') + ')?.checkVisibility()');
    await click(row + ' [data-connection-manage]');
    assert.match(await js('document.querySelector(' + JSON.stringify(row) + ').innerText'), /财务.*周报/s);
    const field = name => 'document.querySelector("[data-connector-field=' + name + ']")';
    await until(field('PG_HOST') + '?.checkVisibility()');
    assert.equal(await js(field('PG_HOST') + '.value'), '127.0.0.1');
    assert.equal(await js(field('PG_PORT') + '.value'), '5433');
    assert.equal(await js(field('DISABLE_TLS') + '.checked'), false, 'preserve implicit loopback plaintext');
    await capture('legacy-connector-editor');
    await click('#capModalCancel');
    assert.deepEqual(await js('fixtureData.myMcpServers.personal'), [connection]);
    assert.deepEqual(await js('mailTest.calls.map(item => item.op)'), ['probe']);
  }
  app.whenReady().then(async () => {
    fs.mkdirSync(out, { recursive: true });
    const plugins = require('../main/personal-plugins').catalog(app);
    const connectors = require('../../skills/mcp-studio/references/connectors.json').filter(item => ['gmail', 'postgres', 'mysql', 'mongodb', 'redis', 'sqlite', 'google-drive'].includes(item.id));
    // This provider and its field names are absent from the shipped desktop catalog.
    connectors.push({ id: 'sampledb', name: 'SampleDB', category: '数据库',
      setup: { kind: 'database', parser: 'sampledb', schemes: ['sampledb'], host: 'SAMPLE_ENDPOINT',
        port: 'SAMPLE_PORT', database: 'SAMPLE_DB', user: 'SAMPLE_LOGIN',
        auth: { mode: 'required', password: 'SAMPLE_PASS' }, tls: { mode: 'enable', key: 'SAMPLE_SECURE' } },
      fields: ['SAMPLE_ENDPOINT', 'SAMPLE_PORT', 'SAMPLE_DB', 'SAMPLE_LOGIN', 'SAMPLE_PASS', 'SAMPLE_SECURE']
        .map(key => ({ key, required: true, secret: key === 'SAMPLE_PASS', type: key === 'SAMPLE_SECURE' ? 'boolean' : 'text' })),
      tools: [{ name: 'list_entries', readOnly: true }] });
    const orders = require('../main/conversation/connector-draft.cjs').prepare(Buffer.from(JSON.stringify({
      mcpServers: { Orders: { enabled: false, url: 'https://orders.invalid/mcp' } },
    })));
    const projects = require('../main/conversation/connector-draft.cjs').prepare(Buffer.from(JSON.stringify({
      mcpServers: { Projects: { type: 'http', enabled: false, url: 'https://projects.invalid/mcp', authHint: 'login',
        headers: { 'X-MCP-Key': '', Authorization: '' } } },
    })));
    assert.equal(projects.summary.authHint, 'login');
    for (const { pluginId, name } of Object.values(creators)) {
      assert.equal(plugins.find(item => item.builtIn && item.pluginId === pluginId)?.name, name);
    }
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
      (_request, cb) => cb({ cancel: true }));
    session.defaultSession.protocol.handle('file', request => {
      if (path.resolve(require('node:url').fileURLToPath(request.url.split('?')[0])) !== desk)
        return net.fetch(request.url, { bypassCustomProtocolHandlers: true });
      const html = read('desk.html').replace('<head>', '<head><script>' + read('e2e/fixtures/page-audit-api.js') + '</script>')
        .replace('<script src="desk-boot.js"></script>', '<script>fixtureInstallApi();(' + configure.toString() + ')(' +
          [plugins, connectors, orders, projects, upgrade].map(value => JSON.stringify(value).replace(/</g, '\\u003c')).join(',') +
          ');</script><script src="desk-boot.js"></script>');
      return new Response(html, { headers: { 'Content-Type': 'text/html;charset=utf-8' } });
    });
    win = new BrowserWindow({ show: false, width: 1280, height: 840, useContentSize: true,
      webPreferences: { offscreen: true, backgroundThrottling: false, contextIsolation: true, nodeIntegration: false } });
    const openStarter = async () => {
      await win.loadFile(desk, { query: { panel: 'workspace', view: 'create' } });
      await until('fixtureReady && document.querySelector("#cpInput")');
      await js("SoduWorkI18n.setLocale('zh-CN'); void 0");
      await until('document.querySelector("#cpRecs .appsx-card")?.checkVisibility()');
    };
    await openStarter();
    if (process.env.SODUWORK_TEST_STARTER_RECS === '1') {
      const checkFit = async (sizes = [[900,560],[1180,700],[1550,960]]) => {
        for (const [w,h] of sizes) {
          win.setContentSize(w,h);
          await js('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
          const bounds = await js(`(() => {
            const box = document.querySelector('#cpTask .cp-starter-extras');
            const card = box.querySelector('.sw-rec-current,.appsx-card');
            const bar = box.querySelector('.sw-rec-bar') || card;
            const editor = document.querySelector('#cpTask .cp-box').getBoundingClientRect();
            const rec = box.querySelector('.cp-recs').getBoundingClientRect();
            if (Math.abs(editor.left-rec.left)>1 || Math.abs(editor.right-rec.right)>1) throw Error('Misaligned recommendation width');
            if (rec.top < editor.bottom-1 || bar.getBoundingClientRect().bottom > innerHeight+1)
              throw Error('Recommendations must fit below the composer and inside the window');
            const track = box.querySelector('.sw-rec-track')?.getBoundingClientRect();
            if (track) {
              const panel = box.closest('.cp-mid').getBoundingClientRect();
              for (const button of box.querySelectorAll('.sw-rec-arrow')) {
                const r = button.getBoundingClientRect();
                const x = r.left + r.width / 2, y = r.top + r.height / 2;
                if (r.left < panel.left-1 || r.right > panel.right+1 ||
                    (r.right > track.left+1 && r.left < track.right-1) ||
                    Math.abs(y-track.top-track.height/2)>1 || !button.contains(document.elementFromPoint(x,y)))
                  throw Error('Expected centered, clickable arrows outside the card track');
              }
            }
            return [box.clientHeight,box.scrollHeight,bar.getBoundingClientRect().bottom,
              box.getBoundingClientRect().bottom,card.clientHeight,card.scrollHeight];
          })()`);
          const [height,total,end,bottom,card,inside] = bounds;
          assert.ok(total<=height+1 && end<=bottom+1 && card>40 && inside<=card+1, JSON.stringify({w,h,bounds}));
        }
      };
      await checkFit();
      assert.equal(await js('document.querySelectorAll("#cpRecs .sw-rec-arrow").length'), 0);
      await js(`(() => {
        const base = fixtureData.pluginCatalog.items.at(-1);
        const rows = Array.from({length:14}, (_, i) => ({...base, pluginId: 'rec-' + i,
          permissions:{canUse:i!==12}}));
        fixtureData.pluginCatalog.items.push(...rows);
        fixtureData.composeRecommendations.items = rows.map((r,i)=>({
          targetId:r.pluginId, surface:i===13?'sidebar':'compose', kind:'app'
        }));
        window.dispatchEvent(new Event('soduwork-plugin-policy'));
      })()`);
      await until('document.querySelectorAll("#cpRecs .sw-rec-dot").length===12');
      const checkStarterWindow = async () => {
        assert.deepEqual(await js(`[...document.querySelectorAll('#cpRecs .sw-rec-track > .appsx-card')]
          .reduce((counts,card) => {
            if (card.offsetWidth) counts[0]++;
            if (!card.inert && card.offsetWidth) counts[1]++;
            if (!card.inert && card.tabIndex === 0) counts[2]++;
            return counts;
          },[0,0,0])`), [5,3,1]);
      };
      await checkStarterWindow();
      for (const id of await js('SkinRegistry.getSelectableSkins().map(s=>s.id)')) {
        await js('applySkin('+JSON.stringify(id)+');void 0');
        await until('document.querySelector("#cpRecs .sw-rec-current").offsetWidth>200');
        assert.ok(await js('!document.querySelector("#cpRecs .sw-rec-play")'));
      }
      await checkFit();
      await js("applyFontScale('large');void 0");
      const draft = 'line\n'.repeat(18);
      await type('#cpInput', draft);
      await checkFit([[1040,680],[900,560]]);
      assert.equal(await js('document.querySelector("#cpInput").value'), draft);
      await js(`(() => {
        const input = document.querySelector('#cpInput');
        input.value = '';
        input.dispatchEvent(new Event('input', {bubbles:true}));
        applyFontScale('normal');
      })()`);
      await checkFit([[1180,700]]);
      await js('document.querySelector("#cpRecs .sw-rec-next").click()');
      assert.ok(await js('document.querySelector("#cpRecs .sw-rec-dot:nth-child(2)").ariaCurrent==="true"'));
      await js('document.querySelector("#cpRecs .sw-rec-dot:last-child").click()');
      await checkStarterWindow();
      await js('document.querySelector("#cpRecs .sw-rec-next").click()');
      assert.ok(await js('document.querySelector("#cpRecs .sw-rec-dot:first-child").ariaCurrent==="true"'));
      await checkStarterWindow();
      await js('fixtureData.composeRecommendations.items=[];Store.applyServerEvent({type:"plugins.recommendations"});void 0');
      await until('!document.querySelector("#cpRecs")');
      console.log('PASS: starter recommendation eligibility, skins, navigation and removal');
      win.destroy(); app.exit(0); return;
    }
    await longTextFlow();
    await openStarter();
    await privateMessageFlow();
    await openStarter();
    await unboundPasswordFlow();
    await openStarter();
    const welcome = await starterContent();
    assert.equal(welcome.length, 3, 'the ordinary starter shows its title, subtitle and recommendation');
    await capture('new-chat');
    await type('#cpInput', '普通草稿');
    await js(`(() => {
      const data = new DataTransfer(), picker = document.querySelector('#cpFile');
      data.items.add(new File(['sample'], 'original.txt', { type: 'text/plain' }));
      picker.files = data.files; picker.dispatchEvent(new Event('change'));
    })()`);
    await until('document.querySelector("#cpAtts").innerText.includes("original.txt")');
    for (const [tab, kind] of [['plugins', 'plugin'], ['connections', 'connector'], ['skills', 'skill']]) {
      await js("WorkspaceHost.open('skills', {}); void 0");
      await click('[data-cap-tab="' + tab + '"]');
      await click('#capAddButton');
      await expectChip('.cp-box', kind);
      assert.deepEqual(await starterContent(), welcome);
      assert.equal(await js('!!document.querySelector("[data-creation-guide]")'), false);
      assert.equal(await js('document.getElementById("cpInput").value'), '');
      assert.equal(await js('document.getElementById("cpAtts").innerText.includes("original.txt")'), false);
      assert.equal(await js('submitted.length'), 0);
      await capture(kind);
      if (kind === 'skill') break;
      if (kind === 'plugin') await type('#cpInput', '生成销售周报');
      await click('.cp-box .nplugin-chip button');
      assert.equal(await js('document.getElementById("cpInput").value'), '普通草稿');
      assert.ok(await js('document.getElementById("cpAtts").innerText.includes("original.txt")'));
    }
    await type('#cpInput', '整理会议纪要时，按负责人列出行动项和截止日期');
    assert.equal(await js('submitted.length'), 0);
    await click('#cpGo');
    await until('submitted.length === 1 && NativeChat.sessionInfo()?.sessionId === "thread"');
    const plugin = await js('submitted[0].plugins[0]');
    assert.equal(plugin.pluginId, creators.skill.pluginId);
    assert.equal(plugin.inputValues.operation, 'create');
    assert.equal(plugin.inputValues.target, 'soduwork');
    await expectSentCreator('skill');
    await type('#nchatInput', '再单独列出未认领事项');
    await click('#nchatSend');
    await until('submitted.length === 2');
    assert.equal(await js('submitted[1].clearPluginSelection && !submitted[1].plugins.length'), true);
    await capture('follow-up');
    // Explicit dismissal before sending must still exit creation mode.
    await click('#nchatMore');
    await click('#nchatMorePop [data-create-kind="skill"]');
    await expectChip('.nbox', 'skill');
    await click('.nbox .nplugin-chip button');
    await type('#nchatInput', '普通消息');
    await click('#nchatSend');
    await until('submitted.length === 3');
    assert.equal(await js('submitted[2].clearPluginSelection && !submitted[2].plugins.length'), true);
    await click('#nchatMore');
    await click('#nchatMorePop [data-create-kind="connector"]');
    await expectChip('.nbox', 'connector');
    await click('#nchatMore');
    await until('document.querySelectorAll("#nchatMorePop [data-creation-platform]").length === 3');
    await click('#nchatMore');
    await say('连接测试订单服务', null, '#nchatInput', null);
    await until('document.querySelector("[data-creation-dialogue=connector] .ntext")?.innerText.includes("没有找到匹配的连接")');
    assert.equal(await js('submitted.length'), 3);
    await click('#nchatMore');
    await click('#nchatMorePop [data-create-kind="plugin"]');
    await expectChip('.nbox', 'plugin');
    await type('#nchatInput', '生成销售周报');
    await click('#nchatSend');
    await until('submitted.length === 4');
    assert.deepEqual(await js('submitted[3].plugins.map(row => row.pluginId)'), [creators.plugin.pluginId]);
    await expectSentCreator('plugin');
    await gmailFlow();
    await packageFlow('plugin');
    await packageFlow('skill');
    await customConnectorFlow();
    await databaseFlow();
    await jdbcFlow();
    await mongoFlow();
    await databaseTlsFlow();
    await databaseWriteFlow('cancel');
    await databaseWriteFlow('write');
    await databaseWriteFlow('custom');
    await databaseQueryFlow();
    await catalogDatabaseFlow();
    await managedConnectorFlow();
    await customLoginFlow();
    await managedRenewalFlow();
    await previewRedirect();
    await privateRegistrationFlow();
    await personalLoginFlow();
    await qrFlow();
    await ordinaryReadFlow();
    await click('.ws-new-chat [data-view="create"]');
    await until('document.querySelector("#cpInput").value === "普通草稿"');
    assert.ok(await js('document.getElementById("cpAtts").innerText.includes("original.txt")'));
    await trySkill(welcome);
    await pastedMySqlFlow();
    await firstConnectorFlow();
    await pickerConnectorFlow();
    await installActionFlow('method', false);
    await installActionFlow('method', true);
    await installActionFlow('app', true);
    await upgradeFlow();
    assert.deepEqual(await js('fixtureErrors'), []);
    console.log('PASS: creator entries, drafts, continuation, Gmail, custom MCP, managed connectors, policy retry and login, private website preview, self-service login, plugin setup, skill installation and trial, database, JDBC conflict, explicit TLS retry, QR checks, legacy sessions, connection reuse and creator failures');
    win.destroy(); app.exit(0);
  }).catch(async error => {
    console.error(error);
    if (win) {
      console.error(await js('[fixtureErrors, document.body.innerText.slice(-850)]').catch(() => []));
      await capture('failure').catch(() => {});
    }
    app.exit(1);
  });
}
