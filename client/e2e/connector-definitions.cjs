'use strict';

// Run with node e2e/connector-definitions.cjs. The keyring, file picker,
// accounts, approvals, ERP and MCP policy are synthetic. No Hub or Runner starts.
// Optionally append --author-draft <synthetic.json> <expected definition SHA-256>
// to exercise the native import path with an external author's artifact.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { randomUUID, createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

function isolatedEnv(root) {
  const env = {};
  for (const name of ['PATH', 'SystemRoot', 'LANG', 'DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'XAUTHORITY']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  for (const name of ['HOME', 'USERPROFILE', 'CFFIXED_USER_HOME', 'APPDATA', 'LOCALAPPDATA', 'TMP', 'TEMP', 'TMPDIR',
    'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME']) env[name] = root;
  return env;
}

function launch() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'definition-e2e-')));
  try {
    const env = { ...isolatedEnv(root),
      SODUWORK_CONNECTOR_IMPORT: '1', SODUWORK_CONNECTOR_UPGRADES: '1',
      SODUWORK_BROWSER_READS: '1', SODUWORK_BROWSER_MODEL_POLICY: JSON.stringify([
        { site: 'ppm', model: 'synthetic-private-model', provider: '' },
      ]),
      SODUWORK_CONNECTOR_READS: '1', SODUWORK_CONNECTOR_BINDINGS: '1',
      SODUWORK_CONNECTOR_BUILTIN_READS: '1', SODUWORK_CONNECTOR_PLUGIN_READS: '1', SODUWORK_CONNECTOR_LOCAL_MCP: '1' };
    if (process.argv[2] === '--author-draft') {
      assert.equal(process.argv.length, 5);
      assert.match(process.argv[4], /^[a-f0-9]{64}$/);
      const { read } = require('../main/connector-platform/author-connector.cjs');
      fs.writeFileSync(path.join(root, 'author.json'), read(process.argv[3]), { flag: 'wx' });
      env.SODUWORK_TEST_DRAFT_DIGEST = process.argv[4];
    }
    const result = spawnSync(require('electron'), [__filename, root], { env, cwd: root, stdio: 'inherit', timeout: 60000 });
    if (result.error) throw result.error;
    assert.equal(result.status, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const examples = path.resolve(__dirname, '../../docs/superpowers/plans/connector-platform');

function ppmReleases() {
  const { preflight } = require('../main/connector-platform/declaration.cjs');
  const base = fs.readFileSync(path.join(examples, 'ppm.connector.json'));
  const extended = fs.readFileSync(path.join(examples, 'ppm.extended.connector.json'));
  const restored = Buffer.from(JSON.stringify({ ...JSON.parse(base), version: '0.4.0' }));
  return [base, extended, restored].map(bytes => {
    const { spec, report } = preflight(bytes);
    assert.ok(report.valid, report.code);
    return { bytes, version: spec.version, definition: report.definition };
  });
}

function authorObservations(profile, cwd) {
  // Execute only the packaged Studio resources from the isolated cache.
  const plugin = require('../main/mcp-studio-plugin').body({ isPackaged: false });
  const { directory } = require('../main/plugin-resources').materialize(plugin.resources, profile, plugin.key);
  const script = path.join(directory, 'references/mcp-studio/scripts/connector-platform/author-connector.cjs');
  const source = path.join(examples, 'observations.tool.example.json');
  const plan = path.join(examples, 'observations.author.example.json');
  const result = spawnSync(process.execPath, [script, source, plan], {
    cwd, env: { ...isolatedEnv(profile), ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 10000,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const report = JSON.parse(result.stdout);
  assert.equal(report.ok, true);
  assert.equal(report.enabled, false);
  const folder = path.join(cwd, 'outputs', 'connector-v1');
  assert.deepEqual(fs.readdirSync(folder), ['connector.json']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder, 'connector.json'), 'utf8')),
    JSON.parse(fs.readFileSync(path.join(examples, 'observations.mcp.connector.json'), 'utf8')));
}

function studio(profile, handle) {
  const journal = require('../main/conversation/file-change-journal');
  const history = require('../main/conversation/device-history-artifacts.cjs');
  const storage = require('../main/conversation/device-artifact-archive.cjs');
  const versions = require('../main/conversation/artifact-versions.cjs');
  const runtime = require('../main/conversation/artifact-runtime');
  fs.mkdirSync(handle.cwd);
  let previous, turn = 0;
  runtime.bindTurnArchives(handle, () => versions.readers(profile, handle.id, previous.archive, () => {}));
  return async write => {
    const before = await journal.snapshot(handle.cwd);
    write(handle.cwd);
    const turnId = 'turn-' + (++turn);
    const changes = journal.compare(before, await journal.snapshot(handle.cwd), { turnId });
    const captured = await history.capture({ row: handle, previous, verifiedTurn: true,
      journal: { ...changes, userMessageIndex: turn - 1, mcpStudio: true } });
    previous = await storage.preserve(profile, handle.id, captured, previous, () => {});
    const items = runtime.decorate(handle.id, await runtime.viewSnapshotAsync(handle), handle).filter(row => row.connectorDraft);
    assert.equal(items.length, 1);
    assert.equal(items[0].turnId, turnId);
    assert.equal(items[0].connectorDraft.type, 'declaration');
    return items[0];
  };
}

function bootstrap(ipcMain, actor) {
  ipcMain.on('runtime-form', event => { event.returnValue = 'local-code'; });
  ipcMain.handle('hub-connection-info', () => ({ hub: actor.hub, internalTest: true }));
  ipcMain.handle('device-auth-bootstrap', () => ({ ...actor, ok: true, stored: true, user: { id: 'alice' }, expiresIn: 1800 }));
  ipcMain.handle('device-auth-migrate-legacy', () => ({ ok: true }));
  ipcMain.handle('runner-configure', () => ({ ok: true }));
  ipcMain.handle('conversation-capabilities', () => ({}));
  ipcMain.handle('personal-plugin-list', () => ({ ok: true, plugins: [] }));
  ipcMain.on('work-preview-suppress', event => { event.returnValue = true; });
  ipcMain.handle('app-version', () => '1.0.0');
  ipcMain.handle('sys-info', () => ({ platform: 'test' }));
}

async function exercise(win, handle, file, profile, context, actor, accounts, releases) {
  const js = code => win.webContents.executeJavaScript(code, true);
  async function wait(expr) {
    for (let i = 0; i < 100; i++) {
      if (await js(expr)) return;
      await delay(30);
    }
    throw Error('Timed out waiting for ' + expr + ' ' + await js('JSON.stringify({errors, notices})'));
  }
  const click = selector => js(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el?.getClientRects().length || el.disabled) throw Error('Missing or disabled: ' + ${JSON.stringify(selector)});
    el.focus(); el.click();
  })()`);
  const installed = () => js("SoduWorkAPI.connectorDefinitions('list').then(result => result.items ?? result)");
  await js(`(async () => {
    await SoduWorkAPI.registerClient();
    SoduWorkAPI.capabilityCatalog = async () => ({ skills: [], mcpTemplates: [], summary: { mcpReady: true } });
    SoduWorkAPI.myMcpServers = async () => ({ company: [], personal: [], enabledCompany: [] });
    SoduWorkCapabilityPlugins.load = async () => ({ items: [], submissions: [] });
    for (const src of ['theme/buttons.css', 'theme/box-theme.css', 'core/skin-registry.js',
      'components/panels/connector-definitions.js', 'components/panels/connector-browser.js', 'components/panels/chat-output-links.js']) {
      await new Promise((resolve, reject) => {
        const el = document.createElement(src.endsWith('.js') ? 'script' : 'link');
        if (el.tagName === 'LINK') { el.rel = 'stylesheet'; el.href = src; }
        else el.src = src;
        el.onload = resolve; el.onerror = () => reject(Error(src)); document.head.append(el);
      });
    }
    await openCapabilityPanel();
    document.querySelector('[data-cap-tab="connections"]').click();
  })()`);
  assert.deepEqual(await installed(), []);
  const confirm = '[data-definition-confirm]', cancel = '[data-definition-cancel]', item = '[data-installed-definition]';
  if (process.platform !== 'win32') await webManagement({ win, js, click, wait, context, actor, checkFocus });
  const modal = 'document.querySelector("#capModalLayer:not([hidden])")';
  async function choose() {
    await click('.connector-toolbar-menu summary');
    await click('[data-connector-definition-import]');
  }
  async function review() {
    await choose();
    await wait(`!!${modal}?.querySelector('${confirm}')`);
  }
  // Dismiss the native file picker before returning a file on subsequent attempts.
  await choose();
  await wait("!document.querySelector('[data-connector-definition-import]').disabled");
  assert.equal(await js(`!${modal}`), true);
  assert.deepEqual(await installed(), []);
  await review();
  const facts = await js(`${modal}.innerText`);
  for (const text of ['example.ppm', 'product_list', '个人登录授权', '组织凭据', '管理员', '停用']) assert.ok(facts.includes(text), text);
  assert.doesNotMatch(facts, /List approved products|connector\.json/);
  assert.equal(await js(`${modal}.querySelectorAll('input, textarea, select').length`), 0);
  // Keep the offscreen renderer focused without taking focus from another app.
  async function checkFocus(button, backwards = false, start = cancel, primary = !backwards) {
    win.webContents.debugger.attach('1.3');
    await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    await js(`document.querySelector('${start}').focus()`);
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab', modifiers: backwards ? ['shift'] : [] });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab', modifiers: backwards ? ['shift'] : [] });
    await wait(`document.activeElement === document.querySelector('${button}')`);
    const skins = await js(`SkinRegistry.BUILTIN_SKINS.filter(s => !s.legacy).map(s => {
      Object.assign(document.documentElement.dataset, { theme: s.palette, character: s.character, skin: s.material, flowSkin: s.id });
      const btn = document.querySelector('${button}');
      const css = getComputedStyle(btn);
      return { id: s.id, focused: document.activeElement === btn && btn.matches(':focus-visible') &&
        parseFloat(css.outlineWidth) > 0, gradient: css.backgroundImage.includes('linear-gradient') };
    })`);
    assert.ok(skins.length >= 7 && skins.every(s => s.focused), JSON.stringify(skins));
    if (primary) assert.ok(skins.find(s => s.id === 'box-biz')?.gradient);
    win.webContents.debugger.detach();
    return skins.length;
  }
  const skinCount = await checkFocus(confirm);
  await click(cancel);
  assert.deepEqual(await installed(), []);
  await click('.connector-toolbar-menu summary');
  await click('[data-connector-hub-import]');
  await wait(`!!${modal}?.querySelector('[data-definition-published]')`);
  assert.equal(await js(`${modal}.querySelector('select').selectedOptions[0].textContent`),
    'example.ppm · ' + releases[0].version);
  assert.equal(await checkFocus('[data-definition-inspect]'), skinCount);
  await click('[data-definition-inspect]');
  await wait(`!!${modal}?.querySelector('${confirm}')`);
  assert.match(await js(`${modal}.innerText`), /bug_list/);
  await click(cancel);
  assert.deepEqual(await installed(), []);
  await review();
  fs.appendFileSync(file, ' ');
  await click(confirm);
  await wait(`!!${modal}?.querySelector('[data-definition-error]:not([hidden])')`);
  assert.deepEqual(await installed(), []);
  await click(cancel);
  await review();
  await click(confirm);
  await wait(`!!document.querySelector('${item}')`);
  const [saved] = await installed();
  assert.equal(saved.id, 'example.ppm');
  assert.equal(saved.enabled, false);
  assert.deepEqual(saved.tools, ['product_list']);
  await click(item);
  assert.match(await js(`${modal}.innerText`), /暂时无法检查（无可用更新源）/);
  await click('[data-definition-bind]');
  await wait(`${modal}?.querySelector('[data-definition-error]:not([hidden])')?.textContent.includes('管理员')`);
  assert.equal(await js(`!!${modal}?.querySelector('input,[data-definition-login]:not([hidden])')`), false);
  await click('[data-definition-remove]');
  await click(cancel);
  assert.deepEqual(await installed(), [saved]);
  await click(item);
  await click('[data-definition-remove]');
  await click(confirm);
  await wait(`!document.querySelector('${item}')`);
  assert.deepEqual(await installed(), []);

  const deliver = studio(profile, handle);
  async function installStudio(write, id) {
    const receipt = await deliver(write);
    await js(`(() => {
      const root = document.getElementById('studio-replies') || document.createElement('div');
      root.id = 'studio-replies';
      document.body.prepend(root);
      const reply = document.createElement('div');
      reply.className = 'nmsg ai';
      reply.dataset.deliveryTurn = ${JSON.stringify(receipt.turnId)};
      reply.dataset.deliveryFinal = 'true';
      root.appendChild(reply);
      ChatOutputLinks.connectorDrafts(root, [${JSON.stringify(receipt)}], 'chat-studio');
      const button = reply.querySelector('[data-check-connector-definition]');
      button.onclick = () => openConversationConnectorDefinition(button);
    })()`);
    assert.equal(await js("document.querySelectorAll('[data-check-connector-definition]').length"), 1);
    assert.equal(await js("document.querySelector('[data-open-connector-draft], [data-install-plugin-draft]') === null"), true);
    assert.equal(await js(`!${modal}`), true);
    await click('[data-check-connector-definition]');
    await wait(`!!${modal}?.querySelector('${confirm}')`);
    assert.ok((await js(`${modal}.innerText`)).includes(id));
    assert.deepEqual(await installed(), []);
    await click(confirm);
    await wait(`!!document.querySelector('${item}')`);
    const [saved] = await installed();
    assert.equal(saved.id, id);
    assert.equal(saved.enabled, false);
    assert.equal(saved.binding, undefined);
    return saved;
  }
  await installStudio(cwd => fs.copyFileSync(file, path.join(cwd, 'connector.json')), 'example.ppm');
  const reads = context.get('soduWorkConnectorReads');
  const owner = require('../main/platform-connections/runtime.cjs').connectionScope(actor);
  assert.equal(reads.matches(owner, '查询产品列表'), false);
  const injected = await js("SoduWorkAPI.connectorDefinitions('bind', { approved: true })");
  assert.equal(injected.code, 'UNSUPPORTED');
  await click(item);
  await click('[data-definition-remove]');
  await click(confirm);
  await wait(`!document.querySelector('${item}')`);
  if (process.env.SODUWORK_TEST_DRAFT_DIGEST) {
    fs.copyFileSync(path.join(path.dirname(file), 'author.json'), file);
    await review();
    assert.ok((await js(`${modal}.innerText`)).includes(process.env.SODUWORK_TEST_DRAFT_DIGEST));
    assert.deepEqual(await installed(), []);
    await click(confirm);
    await wait(`!!document.querySelector('${item}')`);
    const [external] = await installed();
    assert.equal(external.definition, process.env.SODUWORK_TEST_DRAFT_DIGEST);
    assert.equal(external.enabled, false);
    assert.equal(external.binding, undefined);
    await click(item);
    await click('[data-definition-remove]');
    await click(confirm);
    await wait(`!document.querySelector('${item}')`);
    assert.deepEqual(await installed(), []);
    console.log('PASS: external author digest, disabled installation and removal without a grant');
  }
  fs.copyFileSync(path.join(examples, 'erp.connector.json'), file);
  await review();
  await click(confirm);
  await wait(`!!document.querySelector('${item}')`);
  const [erp] = await installed();
  assert.equal(erp.id, 'example.erp');
  assert.equal(reads.matches(owner, '查询订单'), false);
  // Publish an independent test review. No credential or target in the package.
  const policy = path.join(profile, 'read-policy.json');
  const app = require('electron').app;
  const selection = require('../tests/fixtures/connector-recipient.cjs').installPlugin(app,
    { version: 1, slot: 'orders', tool: 'list_orders', definition: erp.definition });
  const { principal, label } = require('../main/connector-platform/installed-recipient.cjs').inspect(app, actor, selection);
  function publish(binding) {
    const content = JSON.stringify({ version: 2, bindings: [binding] });
    fs.writeFileSync(policy, content);
    process.env.SODUWORK_CONNECTOR_LOCAL_POLICY = policy;
    process.env.SODUWORK_CONNECTOR_LOCAL_POLICY_SHA256 = createHash('sha256').update(content).digest('hex');
  }
  publish({ definition: erp.definition,
    recipients: [{ ...principal, label, purpose: 'Show order status', fields: ['status'], resources: [91] }],
    slot: 'orders', target: 'https://erp.example.invalid', tool: 'list_orders', fields: ['status'],
    resources: [91], reviewer: 'test', expiresAt: Date.now() + 3600000 });
  async function grant(expected = ['erp.example.invalid', 'list_orders', 'status', '#orders']) {
    await click(item);
    await click('[data-definition-bind]');
    await wait(`!!${modal}?.querySelector('[data-definition-key]')`);
    const details = await js(`${modal}.innerText`);
    for (const text of expected) assert.ok(details.includes(text), text);
    await js(`(() => {
      const key = document.querySelector('[data-definition-key]');
      if (key.type !== 'password') throw Error('Unmasked key');
      key.value = 'fixture-local-credential';
      key.dispatchEvent(new Event('input'));
    })()`);
    await click('[data-definition-grant]');
    await wait(`!${modal} || !!${modal}?.querySelector('[role="alert"]:not([hidden])')`);
  }
  await grant();
  assert.equal((await installed())[0].binding, undefined);
  if (await js(`!!${modal}`)) await click(cancel);
  await grant();
  const [bound] = await installed();
  assert.equal(bound.binding.active, true);
  assert.doesNotMatch(JSON.stringify(bound), /fixture-local-credential/);
  const vault = path.join(profile, 'platform-connections', 'reader-bindings', owner + '.bin');
  assert.doesNotMatch(fs.readFileSync(vault, 'utf8'), /fixture-local-credential|erp.example.invalid|orders/);
  assert.equal(reads.matches(owner, '查询订单'), true);
  assert.equal(bound.binding.recipients[0].approved, false);
  const recipient = '[data-definition-recipient="plugin"]';
  for (const allow of [true, false]) {
    await click(item);
    await wait(`!!${modal}?.querySelector('${recipient}')`);
    assert.match(await js(`${modal}.innerText`), /Read items · Show order status · status/);
    assert.equal(await checkFocus(recipient, true), skinCount);
    await click(recipient);
    await wait(`!${modal}`);
    assert.equal((await installed())[0].binding.recipients[0].approved, allow);
    assert.equal(reads.matches(owner, '查询订单'), true);
  }
  await click(item);
  await click('[data-definition-revoke]');
  await click(confirm);
  await wait(`!${modal}`);
  assert.equal((await installed())[0].binding, undefined);
  assert.equal(reads.matches(owner, '查询订单'), false);
  await grant();
  assert.equal(reads.matches(owner, '查询订单'), true);
  const https = require('node:https'), original = https.request;
  const { EventEmitter } = require('node:events');
  const { Readable } = require('node:stream');
  let calls = 0;
  https.request = (url, options, done) => {
    assert.equal(url.href, 'https://erp.example.invalid/orders?limit=1');
    assert.equal(options.method, 'GET');
    const req = new EventEmitter();
    let authorized = false;
    req.setHeader = (name, value) => {
      authorized = name === 'Authorization' && value === 'Bearer fixture-local-credential';
    };
    req.destroy = () => {};
    req.end = () => {
      assert.ok(authorized);
      calls++;
      const payload = JSON.stringify({ orders: [{ id: 91, status: 'SHIPPED', owner: 'private' }] });
      done(Object.assign(Readable.from([Buffer.from(payload)]), {
        statusCode: 200, headers: { 'content-type': 'application/json' }, complete: true,
      }));
    };
    queueMicrotask(() => {
      const sock = Object.assign(new EventEmitter(), { authorized: true });
      req.emit('socket', sock);
      sock.emit('secureConnect');
    });
    return req;
  };
  const signal = new AbortController().signal;
  // Execute through the same Cordis service consumed by Pi.
  const { reader } = reads.open({ owner, caller: 'chat', sessionId: 'test-chat', turnId: 'turn',
    text: '查询订单', current: () => true, signal });
  const page = await reader.call({ slot: 'orders', tool: 'list_orders', args: { limit: 1 } })
    .finally(() => { https.request = original; });
  assert.equal(page.ok, true, page.code);
  assert.deepEqual(page.value.rows[0].data, { status: 'SHIPPED' });
  assert.equal((await reader.result(page.value.resultRef)).ok, true);
  await click(item);
  await click('[data-definition-remove]');
  await click(confirm);
  await wait(`!document.querySelector('${item}')`);
  assert.equal((await reader.result(page.value.resultRef)).code, 'SCOPE_DENIED');
  assert.equal(reads.matches(owner, '查询订单'), false);
  assert.equal(calls, 1);

  // Approval discloses mirrored parameters without sending a request to the endpoint.
  fs.copyFileSync(path.join(examples, 'observations.mcp.connector.json'), file);
  await review();
  const manual = await js(`${modal}.innerText`);
  await click(cancel);
  const observations = await installStudio(cwd => authorObservations(profile, cwd), 'astronomy.observations');
  assert.ok(manual.includes(observations.definition));
  assert.equal(reads.matches(owner, '查询天文观测'), false);
  const [reviewed] = JSON.parse(fs.readFileSync(path.join(examples, 'observations.policy.example.json'), 'utf8')).bindings;
  assert.equal(observations.definition, reviewed.definition);
  const mcp = { protocolVersion: '2026-07-28', mirrors: [{ path: ['limit'], type: 'integer', suffix: 'Limit' }] };
  const target = 'https://archive.invalid/mcp';
  publish({ definition: observations.definition, slot: 'sky', target, tool: 'list_observations',
    fields: ['status'], resources: [71], reviewer: 'test', expiresAt: Date.now() + 3600000,
    mcp: { ...mcp, toolDigest: reviewed.mcp.toolDigest } });
  const disclosure = [target, '#sky', 'list_observations', 'status', mcp.protocolVersion, 'limit → Mcp-Param-Limit'];
  await grant(disclosure);
  const [savedMcp] = await installed();
  assert.equal(savedMcp.binding.active, true);
  assert.deepEqual(savedMcp.binding.mcp, mcp);
  assert.doesNotMatch(JSON.stringify(savedMcp), /fixture-local-credential|toolDigest/);
  assert.equal(reads.matches(owner, '查询天文观测'), true);
  await click(item);
  await wait(`${modal}?.innerText.includes('Mcp-Param-Limit')`);
  const details = await js(`${modal}.innerText`);
  for (const text of disclosure) assert.ok(details.includes(text), text);
  await click('[data-definition-revoke]');
  await wait(`${modal}?.innerText.includes('Mcp-Param-Limit')`);
  await click(confirm);
  await wait(`!${modal}`);
  assert.equal((await installed())[0].binding, undefined);
  assert.equal(reads.matches(owner, '查询天文观测'), false);
  await click(item);
  await click('[data-definition-remove]');
  await click(confirm);
  await wait(`!document.querySelector('${item}')`);

  // A new installation requires fresh consent for every declared tool.
  const [base, extended, restored] = releases;
  fs.writeFileSync(file, base.bytes);
  await review();
  await click(confirm);
  await wait(`!!document.querySelector('${item}')`);
  await click(item);
  await click('[data-definition-bind]');
  await wait(`!!${modal}?.querySelector('[data-definition-grant]')`);
  const scope = await js(`${modal}.innerText`);
  for (const text of ['首个只读工具', '关联只读工具', 'product_list', 'bug_list', 'bug_detail',
    'name、status', 'code、title、status', 'code、priority']) assert.ok(scope.includes(text), text);
  assert.equal(await js(`!!${modal}?.querySelector('input')`), false);
  assert.doesNotMatch(scope, /subject-private|internal-instance|hidden-approval/);
  await click('[data-definition-grant]');
  await wait(`!${modal}`);
  const [linked] = await installed();
  assert.equal(linked.definition, base.definition);
  assert.equal(linked.binding.slot, 'matrix');
  assert.equal(linked.binding.active, true);
  assert.deepEqual(linked.binding.related.bug_detail, ['code', 'priority']);
  assert.equal(reads.matches(owner, '查看缺陷详情'), true);
  assert.equal(reads.matches(owner, '查看待办事项'), false);

  // Keep a live Agent reader across both cancellation paths and the committed switch.
  async function ppmReader(row) {
    const { reader } = reads.open({ owner, caller: 'chat', sessionId: 'ppm', turnId: row.version,
      text: '查看 #matrix 产品', current: () => true, signal });
    const catalog = await reader.search('matrix');
    assert.ok(catalog.ok, catalog.code);
    assert.deepEqual(catalog.value.map(entry => entry.tool).sort(), [...row.tools].sort());
    return reader;
  }
  const prior = await ppmReader(linked);
  async function switchPpm(previous, release, cancelAt) {
    const rollback = release === restored;
    fs.writeFileSync(file, release.bytes);
    await review();
    const changes = await js(`${modal}.innerText`);
    for (const text of [rollback ? '恢复上一版能力' : '升级连接器声明', previous.version, previous.definition,
      release.version, release.definition, '有更新（本次导入）'])
      assert.ok(changes.includes(text), text);
    assert.match(changes, rollback ? /移除工具\s+todo_list/ : /新增工具\s+todo_list/);
    assert.equal(changes.includes('新增工具或可见字段'), !rollback);
    assert.equal(await checkFocus(confirm), skinCount);
    assert.deepEqual(await installed(), [previous]);
    if (cancelAt === 'preview') {
      await click(cancel);
    } else {
      await click(confirm);
      await wait(`!!${modal}?.querySelector('[data-definition-grant]')`);
      const consent = await js(`${modal}.innerText`);
      for (const text of ['#matrix', 'PPM ' + release.version, 'name、status', 'code、title、status', 'code、priority',
        '其他入口需分别重新授权'])
        assert.ok(consent.includes(text), text);
      assert.equal(consent.includes('target、status'), !rollback);
      assert.equal(consent.includes('新增工具或可见字段'), !rollback);
      assert.doesNotMatch(consent, /subject-private|internal-instance|hidden-approval|rule-version/);
      assert.deepEqual(await installed(), [previous]);
      await click('[data-definition-grant]');
    }
    await wait(`!${modal}`);
    if (cancelAt) {
      assert.deepEqual(await installed(), [previous]);
      assert.equal((await prior.search('产品')).ok, true);
      assert.equal(reads.matches(owner, '查看待办事项'), false);
      return;
    }
    await wait(`document.querySelector('${item}')?.innerText.includes(${JSON.stringify(release.version)})`);
    const rows = await installed();
    assert.equal(rows.length, 1);
    const [next] = rows;
    assert.equal(next.definition, release.definition);
    assert.notEqual(next.installationId, previous.installationId);
    assert.notEqual(next.installationId, linked.installationId);
    assert.equal(next.binding.slot, 'matrix');
    assert.equal(next.binding.target, 'Matrix · Test · PPM ' + release.version);
    assert.equal(next.binding.active, true);
    assert.deepEqual(next.tools, rollback ? linked.tools : [...linked.tools, 'todo_list']);
    assert.deepEqual(next.binding.related, rollback ? linked.binding.related :
      { ...linked.binding.related, todo_list: ['target', 'status'] });
    assert.equal(reads.matches(owner, '查看待办事项'), !rollback);
    assert.equal(reads.matches(owner, '查看缺陷详情'), true);
    return next;
  }
  await switchPpm(linked, extended, 'preview');
  await switchPpm(linked, extended, 'native');
  const upgraded = await switchPpm(linked, extended);
  assert.equal((await prior.search('产品')).code, 'SCOPE_DENIED');
  const active = await ppmReader(upgraded);
  // Replaying the previous file is denied. Restoring its tools needs a new release and consent.
  fs.writeFileSync(file, base.bytes);
  await choose();
  await wait("notices.some(message => message.includes('更高版本号'))");
  assert.deepEqual(await installed(), [upgraded]);
  const rolledBack = await switchPpm(upgraded, restored);
  assert.equal((await active.search('待办')).code, 'SCOPE_DENIED');
  await ppmReader(rolledBack);
  await click(item);
  await click('[data-definition-revoke]');
  await wait(`${modal}?.innerText.includes('bug_detail')`);
  await click(confirm);
  await wait(`!${modal}`);
  assert.equal(reads.matches(owner, '查看缺陷详情'), false);
  await click(item);
  await click('[data-definition-remove]');
  await click(confirm);
  await wait(`!document.querySelector('${item}')`);
  // A built-in read grant reuses a chosen local sign-in. No token or legacy
  // account identifier should cross the renderer boundary.
  fs.copyFileSync(path.resolve(__dirname, '../main/connector-platform/builtins/gmail.connector.json'), file);
  await review();
  await click(confirm);
  await wait(`!!document.querySelector('${item}')`);
  await click(item);
  await click('[data-definition-bind]');
  await wait(`${modal}?.querySelector('[data-definition-error]:not([hidden])')?.textContent.includes('浏览器登录')`);
  assert.equal(await js(`!!${modal}?.querySelector('input,[data-definition-login]')`), false);
  for (const [i, name] of ['Home', 'Work'].entries()) {
    accounts.push({ storage: 'local', id: 'private-' + i, name, type: 'stdio', templateKey: 'connector-gmail',
      command: 'soduwork-connector', args: ['gmail'], oauth: { provider: 'gmail', connectionId: String(i + 1).repeat(64) },
      approved: true, enabled: true, readAvailable: true, readRevision: String(i + 3).repeat(64),
      enabledTools: [], disabledTools: [], writeTool: '' });
  }
  await click('[data-definition-bind]');
  await wait(`!!${modal}?.querySelector('[data-definition-choice]')`);
  assert.equal(await js(`${modal}.querySelector('[data-definition-grant]').disabled`), true);
  await js(`(() => {
    const select = document.querySelector('[data-definition-choice]');
    select.value = [...select.options].find(o => o.textContent.startsWith('Work · ')).value;
    select.dispatchEvent(new Event('change'));
  })()`);
  const inbox = await js(`${modal}.innerText`);
  for (const text of ['本机已登录', 'Work', 'INBOX', '#soduwork-gmail-inbox-read', 'list_messages', 'position', 'get_message', 'subject、date'])
    assert.ok(inbox.includes(text), text);
  assert.doesNotMatch(inbox, /Hub|个人密钥|private-|[1-4]{64}/);
  assert.equal(await js(`!!${modal}.querySelector('input')`), false);
  assert.equal(await checkFocus('[data-definition-grant]'), skinCount);
  await click('[data-definition-grant]');
  await wait(`!${modal}`);
  const [mail] = await installed();
  assert.equal(mail.binding.mode, 'account');
  assert.equal(mail.binding.label, 'Work');
  assert.equal(mail.binding.active, true);
  assert.doesNotMatch(JSON.stringify(mail.binding), /private-|[1-4]{64}/);
  await click(item);
  await click('[data-definition-revoke]');
  await wait(`${modal}?.innerText.includes('get_message')`);
  await click(confirm);
  await wait(`!${modal}`);
  assert.equal((await installed())[0].binding, undefined);
  await click(item);
  await click('[data-definition-remove]');
  await click(confirm);
  await wait(`!document.querySelector('${item}')`);
  await driveSuggestion({ js, click, wait, installed, reads, owner, accounts, checkFocus, skinCount });
  assert.deepEqual(await js('errors'), []);
  return skinCount;
}

// Suggest a provider once, keeping the local account label inside the authorization flow.
async function driveSuggestion({ js, click, wait, installed, reads, owner, accounts, checkFocus, skinCount }) {
  const modal = 'document.querySelector("#capModalLayer:not([hidden])")';
  const confirm = '[data-definition-confirm]', item = '[data-installed-definition]';
  const account = { storage: 'local', id: 'private-drive-id', name: 'Private archive', type: 'stdio',
    templateKey: 'connector-google-drive', command: 'soduwork-connector', args: ['google-drive'],
    oauth: { provider: 'google-drive', connectionId: 'e'.repeat(64) }, approved: true, enabled: true,
    readAvailable: true, readRevision: 'd'.repeat(64), enabledTools: [], disabledTools: [], writeTool: '' };
  accounts.push(account);
  const before = structuredClone(accounts);
  const drive = '[data-builtin-definition="google-drive"]', gmail = '[data-builtin-definition="gmail"]';
  const driveCard = `document.querySelector('${drive}')`, installedCard = `document.querySelector('${item}')`;
  await click('.connector-refresh');
  await wait(`!!${driveCard}?.getClientRects().length`);
  const cards = await js(`Array.from(document.querySelectorAll('[data-builtin-definition]'), el => el.outerHTML)`);
  assert.equal(cards.length, 2);
  assert.doesNotMatch(cards.join(''), /Home|Work|Private archive|private-|[1-4de]{64}/);
  assert.equal(await js(`${driveCard}.innerText`), 'Google Drive · 添加只读声明');
  assert.equal(await checkFocus(drive, false, gmail, false), skinCount);
  await click(drive);
  await wait(`!!${modal}?.querySelector('${confirm}')`);
  const proposal = await js(`${modal}.innerText`);
  for (const text of ['soduwork.google-drive.metadata', 'list_files', 'get_file_metadata', '安装后保持停用'])
    assert.ok(proposal.includes(text), text);
  assert.doesNotMatch(proposal, /Private archive|private-|[de]{64}|upload_file/);
  assert.deepEqual(await installed(), []);
  await click(confirm);
  await wait(`${installedCard}?.innerText.includes('soduwork.google-drive.metadata') && !${driveCard}`);
  assert.equal((await installed())[0].binding, undefined);
  await click(item);
  assert.match(await js(`${modal}.innerText`), /已是最新（当前客户端内置版本）/);
  await click('[data-definition-bind]');
  await wait(`!!${modal}?.querySelector('[data-definition-grant]')`);
  const scope = await js(`${modal}.innerText`);
  for (const text of [account.name, '#soduwork-google-drive-metadata-read', 'list_files', 'position、category',
    'get_file_metadata', 'category、modifiedDate']) assert.ok(scope.includes(text), text);
  assert.doesNotMatch(scope, /private-drive-id|[de]{64}|upload_file/);
  assert.equal(await js(`!!${modal}.querySelector('input, select, textarea')`), false);
  assert.equal(await checkFocus('[data-definition-grant]'), skinCount);
  await click('[data-definition-grant]');
  await wait(`!${modal} && ${installedCard}?.innerText.includes('已授权')`);
  const [savedDrive] = await installed();
  assert.equal(savedDrive.binding.label, account.name);
  assert.equal(savedDrive.binding.active, true);
  assert.doesNotMatch(JSON.stringify(savedDrive.binding), /private-drive-id|[de]{64}/);
  const turn = reads.open({ owner, caller: 'chat', text: '查询 #soduwork-google-drive-metadata-read 的文件列表',
    sessionId: 'drive-session', turnId: 'drive-turn', current: () => true, signal: new AbortController().signal });
  assert.ok(turn?.reader, turn?.code);
  assert.deepEqual((await turn.reader.search('Google Drive')).value.map(row => row.tool).sort(), ['get_file_metadata', 'list_files']);
  await click(item);
  await click('[data-definition-revoke]');
  await wait(`${modal}?.innerText.includes('get_file_metadata')`);
  await click(confirm);
  await wait(`!${modal} && ${installedCard}?.innerText.includes('查看并授权')`);
  assert.equal((await installed())[0].binding, undefined);
  assert.equal((await turn.reader.search('Google Drive')).code, 'SCOPE_DENIED');
  turn.cleanup();
  await click(item);
  await click('[data-definition-remove]');
  await click(confirm);
  await wait(`!${installedCard} && !!${driveCard}?.getClientRects().length`);
  assert.deepEqual(await installed(), []);
  assert.deepEqual(accounts, before);
  assert.doesNotMatch(await js(`${driveCard}.outerHTML`), /Private archive|private-drive-id|[de]{64}/);
  console.log('PASS: Drive suggestion privacy, keyboard focus, local authorization, live revocation and removal');
}

// The pilot itself creates the pin. Forgetting it through real preload and
// IPC must revoke the prior turn, including a previously issued result.
async function webManagement({ win, js, click, wait, context, actor, checkFocus }) {
  const owner = require('../main/platform-connections/runtime.cjs').connectionScope(actor);
  const pilot = context.get('soduWorkBrowserReads');
  const grant = await pilot.open({ site: 'ppm', model: 'synthetic-private-model', owner,
    window: win, current: () => true, sessionId: 'web-management', turnId: randomUUID(),
    signal: new AbortController().signal });
  assert.ok(grant.reader);
  try {
    const page = await grant.reader.call({ slot: 'webppm', tool: 'view_summary', args: {} });
    assert.ok(page.ok);
    const ref = page.value.resultRef;
    await click('[data-connector-browser]');
    const subject = 'document.querySelector("[data-web-subject]")?.textContent';
    const ready = 'document.querySelector("[data-web-refresh]")?.disabled === false';
    await wait(subject + '?.includes("合成账号 A")');
    const text = await js('document.querySelector("#capModalLayer").innerText');
    assert.match(text, /发现日期/);
    assert.doesNotMatch(text, /synthetic-private-model|创建日期|https?:|BUG-/);
    assert.ok(await js('!document.querySelector(".connector-web input,.connector-web textarea")'));
    await checkFocus('[data-web-copy]', false, '[data-web-close]');
    await click('[data-web-site=erp]');
    assert.ok(await js('document.querySelector("[data-web-copy]").disabled'));
    assert.match(await js('document.querySelector("[data-web-question]").textContent'), /#weberp/);
    await click('[data-web-site=ppm]');
    // Isolate the operator clipboard even if the renderer has permission.
    await js('Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async text => { window.webExample = text; } } }); true');
    await click('[data-web-copy]');
    assert.deepEqual(require('../main/connector-platform/browser-pilot.cjs').request(await js('webExample')), { site: 'ppm' });
    await js('delete navigator.clipboard');
    await click('[data-web-refresh]');
    await wait(ready);
    await click('[data-web-forget]');
    await wait(ready);
    assert.match(await js(subject), /账号 A/);
    assert.ok((await grant.reader.result(ref)).ok);
    await click('[data-web-forget]');
    await wait(subject + '?.includes("未记住")');
    assert.ok(await js('document.querySelector("[data-web-forget]").hidden'));
    assert.equal((await grant.reader.result(ref)).code, 'SCOPE_DENIED');
    await click('[data-web-close]');
    assert.ok(await js('document.querySelector("#capModalLayer").hidden'));
    console.log('PASS: pilot policy visibility, example, native cancellation and forget, cached result revoked');
  } finally { grant.cleanup(); }
}

async function main() {
  const { app, BrowserWindow, ipcMain } = require('electron');
  const { Context } = require('@cordisjs/core');
  const root = process.argv[2];
  assert.equal(root, process.env.HOME);
  assert.match(path.basename(root), /^definition-e2e-/);
  const profile = path.join(root, 'profile');
  fs.mkdirSync(profile);
  for (const key of ['appData', 'userData', 'sessionData', 'logs', 'crashDumps']) app.setPath(key, profile);
  app.disableHardwareAcceleration();
  await app.whenReady();
  const file = path.join(root, 'connector.json');
  fs.copyFileSync(path.join(examples, 'ppm.product-only.connector.json'), file);
  const fixture = path.resolve(__dirname, 'fixtures/mcp-management.html');
  const iat = Math.floor(Date.now() / 1000);
  const actor = { clientId: 'device-alice', hub: 'http://127.0.0.1:1',
    session: Buffer.from(JSON.stringify({ typ: 'device', cid: 'device-alice', uid: 'alice', iat, exp: iat + 1800 })).toString('base64url') + '.' + '0'.repeat(64) };
  bootstrap(ipcMain, actor);
  const win = new BrowserWindow({ show: false, width: 1100, height: 800, webPreferences: {
    preload: path.resolve(__dirname, '../preload.js'), contextIsolation: true, sandbox: true,
    nodeIntegration: false, backgroundThrottling: false, offscreen: true,
  } });
  const network = [], keys = new Map(), context = new Context();
  win.webContents.session.webRequest.onBeforeRequest((details, cb) => {
    const block = !/^(file|blob|data):/.test(details.url);
    if (block) network.push(new URL(details.url).protocol);
    cb({ cancel: block });
  });
  const handle = { id: 'chat-studio', cwd: path.join(root, 'studio'), adapterId: 'pi', attachedWindow: win, inFlight: () => false };
  let picks = 0, grants = 0, linkedGrants = 0, accountGrants = 0, pluginGrants = 0, mcpGrants = 0;
  let webRemovals = 0, driveGrants = 0;
  const accounts = [];
  require('../main/personal-connectors/index.cjs').current = () => ({ list: () => structuredClone(accounts) });
  const expiresAt = Date.now() + 3600000;
  const releases = ppmReleases();
  const hubRequests = new Set();
  const native = { ...actor, secret: randomUUID() };
  const plugins = require('../main/desktop-plugins/manager.cjs').createDesktopPlugins(context);
  require('../main/connector-platform/read-host.cjs').install(plugins, {
    app, ipcMain, BrowserWindow, context, identityOf: () => native, session: { get: ref => ref === handle.id ? handle : null },
    browserCollect: async () => ({ site: 'ppm', subject: 'A', result: {
      coverage: 'selection', partial: true, observedRows: 1, counts: { '待验证': 1 },
    } }),
    bindingRequest: async (_, url, options) => {
      hubRequests.add(url);
      const { definition, revision } = JSON.parse(options.body);
      if (url.endsWith('/catalog') || url.endsWith('/declaration')) {
        assert.equal(options.headers['X-Device-Key'], native.secret);
        const current = releases[0];
        const item = { id: 'example.ppm', definition: current.definition, revision: 'a'.repeat(64), version: current.version };
        if (url.endsWith('/catalog')) return Response.json({ ok: true, items: [item] });
        assert.equal(definition, current.definition);
        assert.equal(revision, item.revision);
        return Response.json({ ok: true, declaration: JSON.parse(current.bytes) });
      }
      const release = releases.find(row => row.definition === definition);
      if (!release) return Response.json({ ok: false, code: 'AUTH_POLICY_REQUIRED' });
      const { version } = release;
      const related = { bug_list: ['code', 'title', 'status'], bug_detail: ['code', 'priority'] };
      if (version === '0.3.0') related.todo_list = ['target', 'status'];
      return Response.json({ ok: true, items: [{
        instanceId: 'internal-instance-' + version, revision: 'subject-private-' + version,
        policyRevision: 'rule-version-' + version, reviewRevision: 'hidden-approval-' + version,
        slot: 'matrix', tool: 'product_list', expiresAt, fields: ['name', 'status'], related,
        label: 'Matrix', environment: 'Test', connectionName: 'PPM ' + version,
      }] });
    },
    trusted: event => event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame &&
      event.senderFrame.url === pathToFileURL(fixture).href,
    dialog: {
      async showMessageBox(parent, options) {
        assert.equal(parent, win);
        assert.equal(options.defaultId, 0);
        if (options.buttons[1] === '打开验证页') return { response: 1 };
        if (options.buttons[1] === '仅本轮允许') return { response: 1, checkboxChecked: true };
        if (options.buttons[1] === '忘记绑定') {
          assert.match(options.message, /PPM.*账号 A/);
          return { response: webRemovals++ };
        }
        if (options.detail.includes('#soduwork-gmail-inbox-read')) {
          accountGrants++;
          for (const text of ['Work', 'INBOX', 'list_messages · position', 'get_message · subject、date'])
            assert.ok(options.detail.includes(text), text);
          assert.doesNotMatch(options.detail, /Home|Hub|private-|[1-4]{64}/);
          return { response: 1 };
        }
        if (options.detail.includes('#soduwork-google-drive-metadata-read')) {
          driveGrants++;
          assert.deepEqual(options.buttons, ['取消', '允许只读访问']);
          for (const text of ['本机连接 · Private archive', 'https://www.googleapis.com · Google Drive',
            '沿用已有 Drive 只读权限', '本机可能收到文件名、链接和所有者', 'Agent 仅见序号、类型和日期',
            'list_files · position、category',
            'get_file_metadata · category、modifiedDate']) assert.ok(options.detail.includes(text), text);
          assert.doesNotMatch(options.detail, /Home|Work|private-drive-id|[de]{64}|upload_file/);
          return { response: 1 };
        }
        if (options.detail.includes('astronomy.observations')) {
          mcpGrants++;
          for (const text of ['https://archive.invalid/mcp', '#sky', 'list_observations', 'status',
            '2026-07-28', 'limit → Mcp-Param-Limit']) assert.ok(options.detail.includes(text), text);
          assert.doesNotMatch(options.detail, /station|fixture-local-credential/);
          return { response: 1 };
        }
        if (options.detail.includes('example.ppm')) {
          linkedGrants++;
          for (const text of ['example.ppm · #matrix', 'product_list · name、status',
            'bug_list · code、title、status', 'bug_detail · code、priority']) assert.ok(options.detail.includes(text), text);
          assert.doesNotMatch(options.detail, /subject-private|internal-instance|hidden-approval|rule-version/);
          if (linkedGrants > 1) {
            const rollback = linkedGrants === 4;
            assert.equal(options.message, rollback ? '回退连接器功能并重新授权？' : '切换连接器版本并重新授权？');
            assert.deepEqual(options.buttons, ['取消', '确认切换并授权']);
            for (const text of rollback ? ['0.3.0 → 0.4.0', '移除工具', 'PPM 0.4.0', 'todo_list'] :
              ['0.2.0 → 0.3.0', '新增工具', 'PPM 0.3.0', 'todo_list · target、status'])
              assert.ok(options.detail.includes(text), text);
            assert.equal(options.detail.includes('target、status'), !rollback);
          }
          return { response: linkedGrants === 2 ? 0 : 1 };
        }
        assert.match(options.detail, /erp\.example\.invalid/);
        assert.doesNotMatch(options.detail, /fixture-local-credential/);
        if (options.detail.includes('Read items')) {
          pluginGrants++;
          for (const text of ['Show order status', 'list_orders · status', '#orders', 'local:'])
            assert.ok(options.detail.includes(text), text);
          return { response: 1 };
        }
        return { response: ++grants > 1 ? 1 : 0 };
      },
      async showOpenDialog(parent) {
        assert.equal(parent, win);
        return ++picks === 1 ? { canceled: true, filePaths: [] } : { canceled: false, filePaths: [file] };
      },
    },
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString(value) { const id = randomUUID(); keys.set(id, value); return Buffer.from(id); },
      decryptString: id => keys.get(id.toString()),
    },
  });
  try {
    await plugins.idle();
    assert.equal(plugins.list().find(item => item.id === 'connector-reads')?.status, 'active');
    await win.loadFile(fixture);
    const count = await exercise(win, handle, file, profile, context, actor, accounts, releases);
    assert.equal(picks, process.env.SODUWORK_TEST_DRAFT_DIGEST ? 14 : 13);
    assert.equal(webRemovals, process.platform === 'win32' ? 0 : 2);
    assert.equal(mcpGrants, 1);
    assert.equal(linkedGrants, 4);
    assert.equal(accountGrants, 1);
    assert.equal(driveGrants, 1);
    assert.equal(grants, 3);
    assert.equal(pluginGrants, 1);
    assert.deepEqual(network, []);
    assert.deepEqual([...hubRequests], ['catalog', 'declaration', 'resolve'].map(action =>
      actor.hub + '/api/v1/connector-reads/' + action));
    const definitions = context.get('soduWorkConnectorDefinitions');
    plugins.setEnabled('connector-reads', false);
    assert.ok(!context.get('soduWorkConnectorReads'));
    assert.ok(definitions && context.get('soduWorkConnectorDefinitions') === definitions);
    plugins.setEnabled('connector-reads', true);
    await plugins.idle();
    assert.ok(context.get('soduWorkConnectorReads'));
    console.log('PASS: offline import, cancel, stale source, install, bundled Studio authoring and card, native consent, isolated plugin grant and revoke, local MCP header disclosure, multi-tool field grants, PPM upgrade and rollback, local OAuth selection, revoke, encrypted ERP read, uninstall revocation, reader restart, focus across', count, 'skins');
  } finally {
    await plugins.dispose();
    await context.stop();
    win.destroy();
  }
}

if (!process.versions.electron) launch();
else main().then(() => require('electron').app.exit(0), error => {
  console.error(error);
  require('electron').app.exit(1);
});
