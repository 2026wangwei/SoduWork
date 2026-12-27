'use strict';

// Portable DSH plugins are providers, not Agent runtimes. Their availability
// is independent of which Agent (including DSH itself) owns a conversation.
const fs = require('node:fs');
const path = require('node:path');
const active = new WeakMap();
const ID = 'local:soduwork-dsh-tools';
const NAME = 'soduwork-dsh';
const tools = [
  ['table.read', 'Parse inline CSV into rows. No paths or URLs.', { text: { type: 'string', maxLength: 65536 } }],
  ['skills.list', 'List approved DSH skills.', {}],
  ['skills.get', 'Read the approved DSH badge skill.', { name: { type: 'string', enum: ['dsh-badge'] } }],
].map(([name, description, properties]) => ({
  name, description, inputSchema: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
}));

function installation(app, enabled = tools) {
  // Never look up a module in the current project, a model-supplied path,
  // a renderer request, the user's DSH overlay or desktop plugin preferences.
  const prefixes = process.platform === 'win32'
    ? [path.join(app.getPath('appData'), 'npm')]
    : ['/opt/homebrew/lib', '/usr/local/lib', '/usr/lib', path.join(app.getPath('home'), '.npm-global/lib')];
  for (const prefix of prefixes) {
    const root = path.join(prefix, 'node_modules/@deepseek-ai/dsh');
    if (!path.isAbsolute(root)) continue;
    try {
      if (path.relative(root, fs.realpathSync.native(root)) !== '') continue;
      const files = ['package.json', 'node_modules/@deepseek-ai/cordis/lib/index.js'];
      if (enabled.some(tool => tool.name.startsWith('skills.'))) files.push(
        'node_modules/@deepseek-ai/dsh-skill/lib/index.js',
        'node_modules/@deepseek-ai/dsh-skill-badge/lib/index.js',
        'node_modules/@deepseek-ai/dsh-skill-badge/assets/dsh-badge.md');
      if (files.every(file => fs.statSync(path.join(root, file)).isFile())) return root;
    } catch { /* Optional installation is missing or inaccessible. */ }
  }
}

function register(plugins, { app, locate = installation, createProcess, auth, confirm } = {}) {
  plugins.register(require('./dsh-plugins.plugin.json'), (ctx, config, signal) => {
    const service = ctx.get('soduWorkCapabilities');
    const selected = config.tools ?? tools.map(row => row.name);
    if (!Array.isArray(selected) || selected.some(name => !tools.some(tool => tool.name === name))) {
      throw Error('Unknown DSH tool');
    }
    const enabled = tools.filter(tool => selected.includes(tool.name));
    let worker, root, market, checkedUntil = 0;
    function admission() {
      // The stored device identity has no account token. Obtain the current
      // login and its revocation signal together, without refreshing a token.
      try {
        const device = auth.identity(app);
        return device ? auth.requestAdmission(app, device) : null;
      } catch { return null; }
    }
    const identityOf = () => admission()?.identity;
    let detach, retiring = Promise.resolve();
    const adapter = {
      async resetMarket() {
        const previous = market;
        market = null;
        detach?.();
        detach = undefined;
        if (previous) retiring = Promise.all([retiring, previous.dispose()]).then(() => {});
        await retiring;
      },
      async manage(action, payload) {
        const { owner, createMarket } = require('./dsh-market.cjs');
        const login = admission();
        const account = owner(login?.identity);
        if (!account || signal.aborted) throw Object.assign(Error(), { code: 'DSH_ACCOUNT_CHANGED' });
        if (market && market.account !== account) await adapter.resetMarket();
        await retiring;
        // Index discovery only requires the host. Do not depend on an
        // experimental badge bundle being present in a particular release.
        const found = locate(app, []);
        if (!found) {
          await adapter.resetMarket();
          if (action === 'status') return { available: false, installed: [], tools: [], running: false };
          throw Object.assign(Error(), { code: 'DSH_UNAVAILABLE' });
        }
        signal.throwIfAborted();
        login.signal.throwIfAborted();
        if (!market) {
          market = createMarket({ root: found, app, account, service, identityOf, confirm });
          const revoke = () => { void adapter.resetMarket(); };
          login.signal.addEventListener('abort', revoke, { once: true });
          detach = () => login.signal.removeEventListener('abort', revoke);
        }
        const selectedMarket = market;
        const data = await selectedMarket.request(action, payload);
        if (market !== selectedMarket || signal.aborted || login.signal.aborted || owner(identityOf()) !== account) {
          throw Object.assign(Error(), { code: 'DSH_ACCOUNT_CHANGED' });
        }
        return data;
      },
      available(refresh = false) {
        if (signal.aborted) return false;
        if (enabled.length && (refresh || Date.now() >= checkedUntil)) {
          const found = locate(app, enabled);
          // Do not change installation under a live process. Reload the
          // adapter to adopt a new location after an installation moves.
          if (worker && found !== root) { checkedUntil = 0; return false; }
          root = found;
          checkedUntil = Date.now() + 10000;
        }
        return Boolean(root || market?.grant(identityOf())?.tools.length);
      },
      async lease(options) {
        if (!adapter.available()) throw Error('DSH 插件未就绪');
        const external = market?.grant(options.identity);
        return require('./dsh-turn.cjs').lease({ ...options, service, server: NAME,
          extensionOwner: external?.account,
          enabled: [...(root ? enabled : []), ...(external?.tools || [])],
          signal: external ? AbortSignal.any([signal, external.signal]) : signal });
      },
    };
    for (const { name } of enabled) {
      const id = 'dsh.' + name;
      const remove = service.register({ id, source: 'dsh', permission: id, requires: ['mcp'] },
        (params, _scope, current) => {
          if (!adapter.available()) throw Object.assign(Error('DSH unavailable'), { code: 'CAPABILITY_UNAVAILABLE' });
          worker ||= (createProcess || require('./dsh-process.cjs').createDshProcess)({ root });
          return worker.call(name, params, current);
        });
      ctx.on('dispose', remove);
    }
    ctx.set('soduWorkDshPlugins', adapter);
    active.set(app, adapter);
    ctx.on('dispose', () => active.delete(app));
    return () => Promise.all([worker?.dispose(), adapter.resetMarket()]);
  });
}

function body() {
  return {
    key: 'soduwork-dsh-tools', template: 'method', version: '1.0.0',
    name: 'DSH 工具', description: '使用已运行的 DSH 扩展工具、解析 CSV 文本或读取已授权的技能。',
    instructions: '仅通过本轮授权的 soduwork-dsh 连接查看可用工具。按用户要求解析 CSV 文本或读取技能。' +
      'extension. 开头的工具来自当前用户启动的扩展，每次调用都需要用户确认。' +
      '不要传入文件路径、网址或凭据，不执行单元格内容。工具不可用时说明原因，不切换底座。',
    runtimeCapabilities: ['terminal'], entrypoints: { conversation: true, task: false, automation: false },
  };
}

function unavailableSelection(app, inherited) {
  return inherited.length === 1 && inherited[0] === ID && !active.get(app)?.available(true);
}

module.exports = { register, installation, ID, NAME, body, unavailableSelection, current: app => active.get(app) };
