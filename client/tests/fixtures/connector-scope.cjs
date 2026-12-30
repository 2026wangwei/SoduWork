'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { identity } = require('../helpers/platform-session-fixture.cjs');
const { enable, desktop } = require('./connector-binding-host.cjs');
const { installPlugin, installSkill } = require('./connector-recipient.cjs');
const { connectionScope } = require('../../main/platform-connections/runtime.cjs');
const { inspect } = require('../../main/connector-platform/installed-recipient.cjs');

const call = { slot: 'orders', tool: 'list_orders', args: { limit: 1 } };
const personalKey = 'synthetic-fixture-key';

function installPage(app, { pageDraft, ownerOf = () => 'fixture/account' } = {}) {
  require('../../main/app-settings-store.cjs').configure({ app, ownerOf });
  const { pluginId } = require('../../main/personal-plugins').create(app, pageDraft || {
    key: 'reader-fixture', template: 'app', name: 'Reader', version: '1.0.0', description: 'Reader', instructions: 'Read',
    ui: { contributions: [{ id: 'main', title: 'Reader', slot: 'workspace.navigation', source: {
      type: 'package', entry: 'ui/index.html', bridge: { version: 1, capabilities: ['connector.read'] } } }] },
    resources: [{ path: 'ui/index.html', kind: 'ui', encoding: 'base64',
      content: Buffer.from('<!doctype html><title>Reader</title>').toString('base64') }],
  }).plugin;
  return require('../../main/work-preview-app-reader.cjs').principal(app, pluginId, 'main');
}

function orders() {
  const spec = structuredClone(require('../../../docs/superpowers/plans/connector-platform/erp.connector.json'));
  const output = spec.tools[0].output;
  output.fields.owner = { type: 'string', required: true };
  output.expose.push('owner');
  return { spec, call, text: '查订单', target: 'https://archive.invalid', fields: ['status', 'owner'], resources: [71, 91],
    scope: () => ({ fields: ['status'], resources: [71], purpose: 'Show order status' }) };
}

async function setup(t, worker, example = orders()) {
  enable(t);
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scoped-reader-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const keys = ['PLUGIN_READS', 'SKILL_READS', 'PAGE_READS', 'LOCAL_POLICY', 'LOCAL_POLICY_SHA256'];
  for (const key of keys.map(name => 'SODUWORK_CONNECTOR_' + name)) {
    const saved = process.env[key];
    process.env[key] = '1';
    t.after(() => { if (saved === undefined) delete process.env[key]; else process.env[key] = saved; });
  }
  const file = path.join(root, 'fixture.connector.json');
  fs.writeFileSync(file, JSON.stringify(example.spec));
  const app = worker?.app || { getPath: () => root };
  const state = { app, file, login: new AbortController(), identity: worker?.identity || identity() };
  const shell = desktop(t, state);
  const { installationId, definition } = await shell.install();
  const { slot, tool } = example.call;
  const dependency = example.reference ?? { version: 1, slot, tool, definition };
  const plugin = installPlugin(app, dependency);
  const skill = installSkill(app, state.identity, dependency);
  const infos = [plugin, skill].map(selection => inspect(app, state.identity, selection));
  const principals = Object.fromEntries(infos.map(({ principal }) => [principal.kind, principal]));
  principals.page = installPage(app, worker);
  const { target, fields, resources, scope } = example;
  const row = { definition, slot, tool, target, reviewer: 'operator', fields, resources, expiresAt: Date.now() + 300000,
    ...(example.mcp ? { mcp: example.mcp } : {}),
    recipients: [...infos.map(({ principal, label }) => ({ ...principal, label, ...scope(principal.kind) })),
      { ...principals.page, contributionId: 'main', label: 'Reader', ...scope('page') }] };
  const policy = path.join(root, 'policy.json');
  function pin(binding = row, version = 2) {
    const text = JSON.stringify({ version, bindings: [binding] });
    fs.writeFileSync(policy, text, { mode: 0o600 });
    process.env.SODUWORK_CONNECTOR_LOCAL_POLICY = policy;
    process.env.SODUWORK_CONNECTOR_LOCAL_POLICY_SHA256 = createHash('sha256').update(text).digest('hex');
  }
  pin();
  const review = await shell.invoke('bindingReview', { installationId });
  assert.ok(review.ok, review.code);
  const result = await shell.invoke('bindingConfirm', { ticket: review.ticket, id: review.choices[0].id, personalKey });
  assert.ok(result.ok, result.code);
  const owner = connectionScope(state.identity);
  const turn = () => ({ owner, sessionId: 'chat', turnId: randomUUID(), current: () => true, signal: state.login.signal });
  const summary = async () => (await shell.invoke('list')).items[0].binding;
  async function change(kind, allow = true, extra = {}) {
    const item = (await summary()).recipients.find(item => item.kind === kind);
    return shell.invoke('bindingRecipient', { installationId, pin: item.pin, allow, ...extra });
  }
  const chat = () => shell.service().open({ ...turn(), caller: 'chat', text: example.text });
  const open = (kind, extra) => shell.service().openAgent({ ...turn(), slot, tool, definition, principal: principals[kind], ...extra });
  const page = (request = example.call, extra) => shell.service().readPage({ ...turn(), identity: state.identity,
    principal: principals.page, request, ...extra });
  return { ...shell, state, pin, row, policy, owner, principals, plugin, skill, change, chat, open, page, summary,
    installationId, dependency };
}

module.exports = { setup, call, personalKey };
