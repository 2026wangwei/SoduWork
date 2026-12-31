'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = name => fs.readFileSync(path.join(__dirname, '../components/panels', name + '.js'), 'utf8');
const summary = {
  id: 'example.records', version: '0.2.0', enabled: false, driver: 'mcp.http/1',
  tools: ['list_records'], authNeeds: ['userOAuth', 'organizationHeader'], configuration: ['managedPolicy'],
  definition: 'c'.repeat(64), privateNote: 'hidden-material',
};
const response = { ok: true, summary, ticket: 'once' };
const upgrade = {
  previousVersion: '0.1.0', previousDefinition: 'b'.repeat(64), requiresBinding: true, rollback: false,
  changes: ['VERSION_CHANGED', 'CAPABILITIES_CHANGED', 'TOOL_ADDED', 'TOOL_REMOVED'],
  addedTools: ['bug_detail'], removedTools: ['todo_list'],
};
function node(tag) {
  const selectors = new Map();
  return {
    tag, dataset: {}, children: [], isConnected: true, textContent: '', hidden: false, disabled: false,
    append(...items) { this.children.push(...items); },
    appendChild(item) { this.append(item); },
    replaceChildren(...items) { this.children = items; },
    setAttribute() {},
    querySelector(selector) {
      if (!selectors.has(selector)) selectors.set(selector, node(selector));
      return selectors.get(selector);
    },
  };
}
const copy = el => el.textContent + el.children.map(copy).join('');
const doubleClick = button => Promise.all([button.onclick(), button.onclick()]);
const settle = () => new Promise(resolve => setImmediate(resolve));
function fixture() {
  let owner = 'alice', ref = 'chat', revision = 1;
  const document = { createElement: node };
  const window = { soduWorkAPI: { connectorImportEnabled: true }, NativeChat: { sessionInfo: () => ({ ref }) } };
  const context = vm.createContext({ window, document, URL });
  vm.runInContext(source('connector-definitions'), context);
  vm.runInContext(source('chat-output-links'), context);
  const calls = [], notices = [];
  const replies = { review: response, choose: response, install: { ok: true, summary: { ...summary, installationId: 'stored' } },
    list: { ok: true, items: [] }, remove: { ok: true } };
  const api = {
    taskStorageKey: () => owner,
    connectorDefinitions: async (action, input) => {
      calls.push([action, { ...input }]);
      return replies[action];
    },
  };
  const ui = window.SoduWorkConnectorDefinitions;
  const ctx = {
    api, say: text => notices.push(text), viewRevision: () => revision,
    openModal(title, sub, body, foot) {
      ctx.closeModal();
      ctx.layer = node('modal');
      ctx.layer.html = [title, sub, body, foot].join('');
      return ctx.layer;
    },
    closeModal() {
      revision++;
      if (!ctx.layer) return;
      ctx.layer.connectorDirectoryCleanup?.();
      ctx.layer.hidden = true;
    },
  };
  const file = { artifactId: 'version:fixture', versionId: 'fixture', versionHash: 'digest', turnId: 'first',
    archivedReadOnly: true, connectorDraft: { type: 'declaration', name: 'hidden-material' } };
  function render(input = file) {
    const message = node('article');
    message.dataset = { deliveryTurn: 'first', deliveryFinal: 'true' };
    const root = { ownerDocument: document, querySelectorAll: s => s === '.nmsg.ai' ? [message] : [] };
    window.ChatOutputLinks.connectorDrafts(root, [input], ref);
    return message.children[0];
  }
  const card = render(), button = card.children[2];
  button.closest = () => card;
  const content = node('div'), menu = content.querySelector('.connector-toolbar-menu .connector-menu-body');
  let section;
  content.querySelector('.connector-common-section').before = n => { section = n; };
  const mount = query => ui.mount(content, { query, editorContext: () => ctx, isCurrent: () => true });
  return { window, calls, notices, replies, ctx, card, button, file, render, mount, menu, get section() { return section; },
    review: () => ui.review(button, ctx), control: key => ctx.layer.querySelector('[data-definition-' + key + ']'),
    changeOwner() { owner = 'bob'; }, leaveChat() { ref = 'other'; } };
}

test('a declaration renders without preflight and does not enter the legacy connector or plugin flow', () => {
  const f = fixture();
  assert.equal(f.button.textContent, '检查并安装');
  assert.equal(f.button.dataset.checkConnectorDefinition, f.file.artifactId);
  assert.equal(f.button.dataset.openConnectorDraft, undefined);
  assert.equal(f.button.dataset.installPluginDraft, undefined);
  assert.doesNotMatch(copy(f.card), /hidden-material|Hub|Runner/);
  for (const patch of [{ failedTurn: true }, { requirementTurn: true }, { archivedReadOnly: false }]) {
    assert.equal(f.render({ ...f.file, ...patch }), undefined);
  }
  f.window.soduWorkAPI.connectorImportEnabled = false;
  assert.equal(f.render(), undefined);
  assert.deepEqual(f.calls, []);
});

test('explicit confirmation consumes only the ticket once, without credentials or raw content', async () => {
  const f = fixture();
  await Promise.all([f.review(), f.review()]);
  assert.deepEqual(f.calls, [['review', { ref: 'chat', target: 'version:fixture', revision: 'digest' }]]);
  const details = copy(f.control('facts'));
  for (const value of [summary.id, summary.driver, 'list_records', '个人登录授权', '组织凭据', '管理员发布的策略', '停用']) {
    assert.ok(details.includes(value), value);
  }
  assert.doesNotMatch(details + f.ctx.layer.html, /hidden-material|once|<input/);
  await doubleClick(f.control('confirm'));
  assert.deepEqual(f.calls.slice(1), [['install', { ticket: 'once' }]]);
  assert.equal(f.button.disabled, true);
  assert.equal(f.button.textContent, '已安装');
  assert.equal(f.ctx.layer.hidden, true);
});

test('cancel and modal replacement discard review tickets and invalidate stale buttons', async () => {
  for (const cancel of [f => f.control('cancel').onclick(), f => f.ctx.openModal('Other')]) {
    const f = fixture();
    await f.review();
    const old = f.control('confirm');
    cancel(f);
    await old.onclick();
    assert.deepEqual(f.calls.slice(1), [['cancel', { ticket: 'once' }]]);
  }
});

for (const [name, change] of Object.entries({
  owner: f => f.changeOwner(), session: f => f.leaveChat(), detached: f => { f.button.isConnected = false; },
  revision: f => { f.button.dataset.connectorDraftRevision = 'new'; },
  disabled: f => { f.window.soduWorkAPI.connectorImportEnabled = false; },
})) {
  test('a stale ' + name + ' blocks both late preflight and confirmation', async () => {
    const f = fixture();
    const pending = f.review();
    change(f);
    await pending;
    assert.equal(f.ctx.layer, undefined);
    assert.deepEqual(f.calls.map(([action]) => action), ['review', 'cancel']);
    const g = fixture();
    await g.review();
    change(g);
    await g.control('confirm').onclick();
    assert.deepEqual(g.calls.map(([action]) => action), ['review', 'cancel']);
  });
}

test('invalid reports never create a confirmation or echo raw errors', async () => {
  for (const report of [{ ok: false, code: 'PRIVATE_DATA', path: 'hidden-material' },
    { ...response, summary: { ...summary, upgrade } }, { ...response, ticket: '' },
    { ...response, summary: { ...summary, enabled: true } },
    { ...response, summary: { ...summary, definition: '' } }, { ...response, summary: { ...summary, tools: [] } }]) {
    const f = fixture();
    f.replies.review = report;
    await f.review();
    assert.equal(f.ctx.layer, undefined);
    assert.equal(f.notices.length, 1);
    assert.doesNotMatch(f.notices[0], /hidden-material/);
    assert.equal(f.card.querySelector('[role="status"]').textContent, f.notices[0]);
    assert.equal(f.button.disabled, false);
  }
});

test('storage failures show a recovery hint without exposing local data', async () => {
  const f = fixture();
  f.replies.review = { ok: false, code: 'STORAGE_UNAVAILABLE', path: 'hidden-material' };
  await f.review();
  assert.deepEqual(f.notices, ['本机安全存储不可用，请检查系统密钥库和存储空间。']);
  assert.equal(f.ctx.layer, undefined);
});

test('an installation receipt must identify the same stopped definition', async () => {
  for (const patch of [{ enabled: true }, { definition: 'b'.repeat(64) }, { installationId: '' }]) {
    const f = fixture();
    f.replies.install = { ok: true, summary: { ...summary, installationId: 'stored', ...patch } };
    await f.review();
    await f.control('confirm').onclick();
    assert.match(f.control('error').textContent, /重新检查/);
    assert.equal(f.button.textContent, '检查并安装');
  }
});

test('a failed installation cannot reuse a ticket or claim success', async () => {
  const f = fixture();
  f.replies.install = { ok: false, code: 'STALE_REVIEW' };
  await f.review();
  const confirm = f.control('confirm');
  await confirm.onclick();
  await confirm.onclick();
  assert.equal(f.calls.length, 2);
  assert.equal(f.control('error').hidden, false);
  assert.match(f.control('error').textContent, /重新检查/);
  assert.equal(f.button.textContent, '检查并安装');
});

test('manual import uses the native picker and the same review service', async () => {
  const f = fixture();
  const dispose = f.mount();
  assert.deepEqual(f.calls, [['list', {}]]);
  const add = f.menu.children[0];
  f.replies.choose = { ok: false, code: 'CANCELLED' };
  await add.onclick();
  assert.equal(f.ctx.layer, undefined);
  assert.deepEqual(f.notices, []);
  f.replies.choose = response;
  await add.onclick();
  await f.control('confirm').onclick();
  assert.deepEqual(f.calls.slice(1), [['choose', {}], ['choose', {}], ['install', { ticket: 'once' }], ['list', {}]]);
  dispose();
});

test('Hub import pins the selected publication and reuses the disabled installation review', async () => {
  for (const mismatch of [false, true]) {
    const f = fixture();
    f.window.soduWorkAPI.connectorBindingsEnabled = true;
    const pin = { definition: summary.definition, revision: 'a'.repeat(64) };
    f.replies.hubCatalog = { ok: true, items: [{ ...pin, id: summary.id, version: summary.version }] };
    f.replies.hubReview = mismatch ? { ...response, summary: { ...summary, id: 'example.changed' } } : response;
    f.mount();
    await settle();
    assert.deepEqual(f.calls, [['list', {}]]);
    await doubleClick(f.menu.children[1]);
    const picker = f.control('published');
    assert.equal(picker.children[0].textContent, summary.id + ' · ' + summary.version);
    picker.value = '0';
    await doubleClick(f.control('inspect'));
    assert.deepEqual(f.calls.slice(1, 3), [['hubCatalog', {}], ['hubReview', pin]]);
    if (mismatch) {
      assert.deepEqual(f.calls[3], ['cancel', { ticket: 'once' }]);
    } else {
      assert.match(f.ctx.layer.html, /安装连接器声明/);
      await f.control('confirm').onclick();
      assert.deepEqual(f.calls[3], ['install', { ticket: 'once' }]);
    }
  }
});

test('a pending Hub inspection locks the selection and dismissing the picker releases the ticket', async () => {
  const f = fixture();
  f.window.soduWorkAPI.connectorBindingsEnabled = true;
  f.replies.hubCatalog = { ok: true, items: [{ ...summary, revision: 'e'.repeat(64) }] };
  const deferred = Promise.withResolvers();
  f.replies.hubReview = deferred.promise;
  f.mount();
  await settle();
  await f.menu.children[1].onclick();
  const picker = f.control('published');
  picker.value = '0';
  const pending = f.control('inspect').onclick();
  assert.equal(picker.disabled, true);
  f.control('cancel').onclick();
  deferred.resolve(response);
  await pending;
  assert.equal(f.ctx.layer.hidden, true);
  assert.deepEqual(f.calls.at(-1), ['cancel', { ticket: 'once' }]);
});

test('closing a busy modal still refreshes the same directory after a confirmed install', async () => {
  const f = fixture();
  const dispose = f.mount();
  await f.menu.children[0].onclick();
  const pending = f.control('confirm').onclick();
  f.ctx.closeModal();
  f.replies.list = { ok: true, items: [{ ...summary, installationId: 'stored' }] };
  await pending;
  await settle();
  assert.match(copy(f.section), /example.records/);
  assert.deepEqual(f.notices, []);
  dispose();
});

test('disabling import still permits inspecting and explicitly removing local declarations', async () => {
  const f = fixture();
  f.window.soduWorkAPI.connectorImportEnabled = false;
  f.replies.list = { ok: true, items: [{ ...summary, installationId: 'stored' }] };
  const dispose = f.mount();
  await settle();
  assert.equal(f.menu.children.length, 0);
  assert.match(copy(f.section), /example.records/);
  f.section.children[1].onclick();
  await f.control('remove').onclick();
  assert.equal(f.calls.length, 1);
  f.control('cancel').onclick();
  f.section.children[1].onclick();
  await f.control('remove').onclick();
  f.replies.list = { ok: true, items: [] };
  await f.control('confirm').onclick();
  await settle();
  assert.deepEqual(f.calls.slice(1), [['remove', { installationId: 'stored' }], ['list', {}]]);
  assert.equal(f.section.hidden, true);
  dispose();
});

test('only a matching bundled source can claim the current build as latest, even with import disabled', async () => {
  const account = { driver: 'builtin.local/1', authNeeds: ['localAccount'] };
  for (const [patch, current] of [
    [{ ...account, bundledDefinition: summary.definition }, true],
    [{ driver: 'builtin.oauth/1', authNeeds: ['userOAuth'], bundledDefinition: summary.definition }, true],
    [{ ...account, bundledDefinition: 'd'.repeat(64) }, false],
    [account, false], [{ bundledDefinition: summary.definition }, false], [{}, false],
  ]) {
    const f = fixture();
    f.window.soduWorkAPI.connectorImportEnabled = false;
    f.replies.list = { ok: true, items: [{ ...summary, installationId: 'stored', ...patch }] };
    f.mount();
    await settle();
    f.section.children[1].onclick();
    const text = copy(f.control('facts'));
    assert.match(text, /当前版本0\.2\.0/);
    assert.match(text, current ? /更新状态已是最新（当前客户端内置版本）/ : /更新状态暂时无法检查（无可用更新源）/);
    assert.doesNotMatch(text, /有更新|hidden-material/);
    assert.deepEqual(f.calls, [['list', {}]]);
  }
});

test('a disposed directory ignores late data from the previous account', async () => {
  const f = fixture();
  f.replies.list = { ok: true, items: [{ ...summary, installationId: 'stored' }] };
  const dispose = f.mount();
  f.changeOwner();
  dispose();
  await settle();
  assert.equal(copy(f.section), '');
  assert.equal(f.section.hidden, true);
});

const choice = { id: 'opaque-choice', slot: 'office', target: 'Fixture · Staging',
  tool: 'list_records', fields: ['name', 'status'] };
const managedReview = { ok: true, mode: 'managed', ticket: 'once', choices: [choice] };
async function details({ local = false, account = false, binding, enabled = true, tools = summary.tools,
    driver = 'rest.http/1', authNeeds = ['personalKey'] } = {}) {
  const f = fixture();
  f.window.soduWorkAPI.connectorBindingsEnabled = enabled;
  const item = { ...summary, tools, installationId: 'stored', binding };
  if (local) Object.assign(item, { driver, authNeeds, configuration: ['target', 'personalKey'] });
  if (account) Object.assign(item, { driver: 'builtin.oauth/1', authNeeds: ['userOAuth'], configuration: ['userOAuth'] });
  f.replies.list = { ok: true, items: [item] };
  f.replies.bindingReview = local ? { ...managedReview, mode: 'local' } : managedReview;
  f.replies.bindingConfirm = f.replies.bindingRevoke = { ok: true };
  f.dispose = f.mount();
  await settle();
  f.section.children[1].onclick();
  return f;
}

test('managed consent shows the reviewed scope and never asks for credentials or forwards a policy', async () => {
  const f = await details();
  await doubleClick(f.control('bind'));
  assert.deepEqual(f.calls.slice(1), [['bindingReview', { installationId: 'stored' }]]);
  const text = f.ctx.layer.html + copy(f.control('facts'));
  for (const expected of ['普通对话', '30 天', 'Hub', '#office', choice.target, choice.tool, 'name', 'status']) {
    assert.ok(text.includes(expected), expected);
  }
  assert.doesNotMatch(text, /个人密钥|<input|once|opaque-choice|hidden-material/);
  await doubleClick(f.control('grant'));
  assert.deepEqual(f.calls.slice(2), [['bindingConfirm', { ticket: 'once', id: choice.id }], ['list', {}]]);
  assert.equal(f.ctx.layer.hidden, true);
  assert.match(f.notices[0], /已授权/);
});

const linkedTools = ['product_list', 'bug_list', 'bug_detail'];
const linkedChoice = { ...choice, tool: 'product_list', fields: ['name'],
  related: { bug_detail: ['title', 'priority'], bug_list: ['code', 'status'] } };
const visibleTools = [
  '首个只读工具product_list', '允许返回的字段name',
  '关联只读工具bug_list', '允许返回的字段code、status',
  '关联只读工具bug_detail', '允许返回的字段title、priority',
];
const toolRows = f => f.control('facts').children.map(copy).filter(row => /只读工具|允许返回的字段/.test(row));

const accountChoice = { ...linkedChoice, label: 'Work' };
const accountReview = { ...managedReview, mode: 'account', choices: [accountChoice] };

test('filtered suggestions open a disabled local reader by provider only and check the returned definition', async () => {
  const item = { ...summary, driver: 'builtin.local/1', authNeeds: ['localAccount'], configuration: ['localAccount'] };
  const suggestion = { provider: 'jira', name: 'Jira Cloud', id: item.id, definition: item.definition };
  for (const mismatch of [false, true]) {
    const f = fixture();
    f.window.soduWorkAPI.connectorBindingsEnabled = true;
    f.replies.list = { ok: true, items: [{ ...summary, id: 'example.other', installationId: 'previous' }],
      builtins: [suggestion] };
    f.replies.builtinReview = { ...response, summary: mismatch ? { ...item, definition: 'a'.repeat(64) } : item };
    f.replies.install = { ok: true, summary: { ...item, installationId: 'stored' } };
    f.mount('JIRA');
    await settle();
    assert.equal(f.section.children.length, 2);
    assert.match(copy(f.section), /可复用的本机连接.*试验中.*Jira Cloud.*添加只读声明/);
    assert.doesNotMatch(copy(f.section), /已安装|hidden-material/);
    await doubleClick(f.section.children[1]);
    assert.deepEqual(f.calls[1], ['builtinReview', { provider: 'jira' }]);
    if (mismatch) {
      assert.deepEqual(f.calls.slice(2), [['cancel', { ticket: 'once' }]]);
      assert.equal(f.ctx.layer, undefined);
    } else {
      assert.match(copy(f.control('facts')), /已有本机只读连接/);
      await f.control('confirm').onclick();
      assert.deepEqual(f.calls[2], ['install', { ticket: 'once' }]);
    }
  }
});

test('an existing local connection grants by ticket without re-entering a secret', async () => {
  const f = await details({ local: true, driver: 'builtin.local/1', authNeeds: ['localAccount'], tools: linkedTools });
  f.replies.bindingReview = accountReview;
  await f.control('bind').onclick();
  assert.match(f.ctx.layer.html, /复用已有本机连接/);
  assert.doesNotMatch(f.ctx.layer.html, /<input|data-definition-login/);
  assert.deepEqual(toolRows(f), visibleTools);
  await f.control('grant').onclick();
  assert.deepEqual(f.calls[2], ['bindingConfirm', { ticket: 'once', id: accountChoice.id }]);
});

test('a signed-in local account needs explicit selection and grants only by ticket and ID', async () => {
  const f = await details({ account: true, tools: linkedTools });
  f.replies.bindingReview = { ...accountReview, choices: [accountChoice,
    { ...accountChoice, id: 'second', label: 'Travel', readRevision: 'hidden-material' }] };
  await f.control('bind').onclick();
  const picker = f.control('choice'), button = f.control('grant');
  assert.equal(button.disabled, true);
  assert.match(f.ctx.layer.html, /本机已登录.*对话标识/);
  assert.doesNotMatch(f.ctx.layer.html, /Hub|个人密钥|<input|data-definition-login/);
  picker.value = '1';
  picker.onchange();
  assert.equal(button.disabled, false);
  assert.deepEqual(toolRows(f), visibleTools);
  assert.match(copy(f.control('facts')), /Travel.*Fixture.*#office/);
  assert.doesNotMatch(copy(picker) + copy(f.control('facts')), /hidden-material/);
  await button.onclick();
  assert.deepEqual(f.calls.slice(2), [['bindingConfirm', { ticket: 'once', id: 'second' }], ['list', {}]]);
});

test('local accounts reject unlabeled, incomplete or downgraded reviews', async () => {
  for (const review of [
    { ...accountReview, mode: 'managed' }, { ...accountReview, mode: 'local' }, { ...accountReview, choices: Array(1) },
    ...[linkedChoice, { ...accountChoice, label: ' ' }, { ...accountChoice, related: undefined },
      { ...accountChoice, related: { bug_list: ['name'] } }].map(row => ({ ...accountReview, choices: [row] })),
  ]) {
    const f = await details({ account: true, tools: linkedTools });
    f.replies.bindingReview = review;
    await f.control('bind').onclick();
    assert.equal(f.control('error').hidden, false);
    assert.doesNotMatch(f.ctx.layer.html, /data-definition-grant|data-definition-key|data-definition-login/);
    assert.deepEqual(f.calls.slice(2), [['bindingCancel', { ticket: 'once' }]]);
  }
});

test('missing local sign-in gives browser guidance without collecting credentials or starting a login', async () => {
  const f = await details({ account: true, tools: linkedTools });
  f.replies.bindingReview = { ok: false, code: 'LOCAL_AUTH_REQUIRED', detail: 'hidden-material' };
  await f.control('bind').onclick();
  assert.match(copy(f.control('error')), /浏览器登录.*本机连接/);
  assert.doesNotMatch(f.ctx.layer.html + copy(f.control('error')), /<input|hidden-material|data-definition-login/);
  assert.equal(f.calls.length, 2);
});

test('revoking a paused account grant still shows its connection and all reviewed fields', async () => {
  const binding = { ...accountChoice, mode: 'account', active: true, expiresAt: Date.now() + 60000 };
  const f = await details({ account: true, tools: linkedTools, binding, enabled: false });
  assert.match(copy(f.control('facts')), /授权已暂停.*本机.*Work/);
  f.control('revoke').onclick();
  assert.deepEqual(toolRows(f), visibleTools);
  await f.control('confirm').onclick();
  assert.deepEqual(f.calls.slice(1), [['bindingRevoke', { installationId: 'stored' }], ['list', {}]]);
});

test('managed consent lists each operation beside its own visible fields in declaration order', async () => {
  const f = await details({ tools: linkedTools });
  f.replies.bindingReview = { ...managedReview, choices: [{ ...linkedChoice, reviewRevision: 'hidden-material' }] };
  await f.control('bind').onclick();
  assert.deepEqual(toolRows(f), visibleTools);
  assert.doesNotMatch(copy(f.control('facts')) + f.ctx.layer.html, /hidden-material|once|opaque-choice|<input/);
  await f.control('grant').onclick();
  assert.deepEqual(f.calls.slice(2), [['bindingConfirm', { ticket: 'once', id: choice.id }], ['list', {}]]);
});

test('switching managed accounts fully replaces the linked tool projections', async () => {
  const f = await details({ tools: linkedTools });
  f.replies.bindingReview = { ...managedReview, choices: [linkedChoice,
    { ...linkedChoice, id: 'other', label: 'Other', related: { bug_list: ['title'], bug_detail: ['severity'] } }] };
  await f.control('bind').onclick();
  const picker = f.control('choice');
  assert.deepEqual(toolRows(f), []);
  picker.value = '0';
  picker.onchange();
  assert.deepEqual(toolRows(f), visibleTools);
  picker.value = '1';
  picker.onchange();
  assert.match(copy(f.control('facts')), /bug_list.*title.*bug_detail.*severity/);
  assert.doesNotMatch(copy(f.control('facts')), /priority|status|code/);
  await f.control('grant').onclick();
  assert.deepEqual(f.calls[2], ['bindingConfirm', { ticket: 'once', id: 'other' }]);
});

test('a managed review must cover exactly the declared tools with separate nonempty projections', async () => {
  for (const related of [undefined, null, [], {}, { bug_list: ['code'] },
    { bug_list: ['code'], product_list: ['name'] },
    { bug_list: ['code'], extra: ['hidden'] }, { ...linkedChoice.related, extra: ['hidden'] },
    { ...linkedChoice.related, product_list: ['name'] }, { ...linkedChoice.related, bug_list: [] },
    { ...linkedChoice.related, bug_list: Array(1) },
    { ...linkedChoice.related, bug_list: ['status', 'status'] },
    { ...linkedChoice.related, bug_detail: ['status,secret'] }, { ...linkedChoice.related, bug_list: 'code' },
    Object.assign(Object.create({ bug_detail: ['name'] }), { bug_list: ['code'], extra: ['hidden'] })]) {
    const f = await details({ tools: linkedTools });
    f.replies.bindingReview = { ...managedReview, choices: [{ ...linkedChoice, related }] };
    await f.control('bind').onclick();
    assert.equal(f.control('error').hidden, false);
    assert.doesNotMatch(f.ctx.layer.html, /data-definition-grant|data-definition-key/);
    assert.deepEqual(f.calls.slice(2), [['bindingCancel', { ticket: 'once' }]]);
  }
});

test('single-tool and local reviews refuse unexpected additional tools', async () => {
  for (const local of [false, true]) {
    const f = await details({ local });
    f.replies.bindingReview = { ...f.replies.bindingReview, choices: [{ ...choice, related: linkedChoice.related }] };
    await f.control('bind').onclick();
    assert.equal(f.control('error').hidden, false);
    assert.doesNotMatch(f.ctx.layer.html, /data-definition-grant|data-definition-key/);
    assert.deepEqual(f.calls.slice(2), [['bindingCancel', { ticket: 'once' }]]);
  }
});

test('linked permissions remain readable and revoke together, even when the rollout switch is off', async () => {
  const binding = { ...linkedChoice, mode: 'managed', expiresAt: Date.now() + 60000, active: true };
  const f = await details({ tools: linkedTools, binding, enabled: false });
  assert.deepEqual(toolRows(f), visibleTools);
  f.control('revoke').onclick();
  assert.deepEqual(toolRows(f), visibleTools);
  await f.control('confirm').onclick();
  assert.deepEqual(f.calls.slice(1), [['bindingRevoke', { installationId: 'stored' }], ['list', {}]]);
});

test('incomplete saved scopes do not claim active access and can still be revoked', async () => {
  const binding = { ...linkedChoice, mode: 'managed', active: true, related: { bug_detail: ['priority'] } };
  const f = await details({ tools: linkedTools, binding });
  assert.match(copy(f.section), /授权范围待核对/);
  assert.doesNotMatch(copy(f.control('facts')), /已授权|priority/);
  f.control('revoke').onclick();
  await f.control('confirm').onclick();
  assert.deepEqual(f.calls[1], ['bindingRevoke', { installationId: 'stored' }]);
});

test('multiple accounts require an explicit choice with visible field changes', async () => {
  const f = await details();
  f.replies.bindingReview = { ...managedReview, choices: [choice,
    { ...choice, id: 'another', label: 'Another', fields: ['stage'] }] };
  await f.control('bind').onclick();
  const picker = f.control('choice'), grant = f.control('grant');
  assert.ok(grant.disabled);
  assert.doesNotMatch(copy(f.control('facts')), /status/);
  picker.value = '0';
  picker.onchange();
  assert.ok(!grant.disabled);
  assert.match(copy(f.control('facts')), /status/);
  picker.value = '1';
  picker.onchange();
  assert.match(copy(f.control('facts')), /Another.*stage/);
  assert.doesNotMatch(copy(f.control('facts')), /status/);
  await grant.onclick();
  assert.deepEqual(f.calls[2], ['bindingConfirm', { ticket: 'once', id: 'another' }]);
});

test('only local consent accepts a password, clears the field and never echoes an IPC failure', async () => {
  const f = await details({ local: true });
  f.replies.bindingConfirm = { ok: false, code: 'INVALID_ARGUMENT', detail: 'private-fixture-value' };
  await f.control('bind').onclick();
  const key = f.control('key'), grant = f.control('grant');
  assert.match(f.ctx.layer.html, /type="password"/);
  assert.ok(grant.disabled);
  key.value = 'private-fixture-value';
  key.oninput();
  const pending = grant.onclick();
  assert.equal(key.value, '');
  assert.ok(key.disabled);
  await pending;
  await grant.onclick();
  f.ctx.closeModal();
  assert.deepEqual(f.calls.slice(2), [['bindingConfirm', { ticket: 'once', id: choice.id, personalKey: 'private-fixture-value' }]]);
  assert.doesNotMatch(copy(f.control('error')) + f.ctx.layer.html + JSON.stringify(f.notices), /private-fixture-value/);
  assert.equal(f.control('error').hidden, false);
});

const localMcp = { local: true, driver: 'mcp.http/1' };
const mirror = { path: ['limit'], type: 'integer', suffix: 'Limit' };
const protocolVersion = '2026-07-28';
const mcpChoice = { ...choice, target: 'https://archive.invalid/mcp', mcp: { protocolVersion, mirrors: [mirror] } };

test('local MCP shows the endpoint and every approved parameter header before accepting a key', async () => {
  const f = await details(localMcp);
  const mcp = { protocolVersion, mirrors: [mirror, { path: ['region'], type: 'string', suffix: 'Region-ID' }] };
  f.replies.bindingReview.choices = [{ ...mcpChoice, mcp }];
  await f.control('bind').onclick();
  const text = copy(f.control('facts'));
  for (const expected of [mcpChoice.target, protocolVersion, 'limit → Mcp-Param-Limit', 'region → Mcp-Param-Region-ID'])
    assert.ok(text.includes(expected), expected);
  assert.match(f.ctx.layer.html, /type="password"/);
  const key = f.control('key');
  key.value = 'fixture-local-credential';
  key.oninput();
  await f.control('grant').onclick();
  assert.equal(key.value, '');
  assert.deepEqual(f.calls[2], ['bindingConfirm', { ticket: 'once', id: choice.id, personalKey: 'fixture-local-credential' }]);
});

test('an explicit empty MCP parameter list stays visible before grant, in details and when revoking', async () => {
  const selected = { ...mcpChoice, mcp: { protocolVersion, mirrors: [] } };
  const f = await details(localMcp);
  f.replies.bindingReview.choices = [selected];
  await f.control('bind').onclick();
  assert.match(copy(f.control('facts')), /2026-07-28.*无参数写入请求头/);
  const saved = await details({ ...localMcp, enabled: false,
    binding: { ...selected, mode: 'local', active: false, expiresAt: Date.now() + 60000 } });
  assert.match(copy(saved.control('facts')), /2026-07-28.*无参数写入请求头/);
  saved.control('revoke').onclick();
  assert.match(copy(saved.control('facts')), /2026-07-28.*无参数写入请求头/);
  await saved.control('confirm').onclick();
  assert.deepEqual(saved.calls[1], ['bindingRevoke', { installationId: 'stored' }]);
});

test('incomplete or malformed MCP disclosures release the ticket without requesting credentials', async () => {
  const invalidMirrors = [undefined, null, {}, Array(1), [null], [mirror, mirror], [Object.assign([], mirror)],
    [mirror, { ...mirror, path: ['count'], suffix: 'limit' }], [mirror, { ...mirror, suffix: 'Count' }],
    [{ ...mirror, suffix: 'Limit\\r\\nExtra' }], [{ ...mirror, suffix: 'x'.repeat(129) }],
    [{ ...mirror, type: 'number' }], [{ ...mirror, path: ['other', 'limit'] }],
    [{ ...mirror, path: ['<b>limit</b>'] }], [{ ...mirror, value: 'hidden-material' }]];
  for (const patch of [{ mcp: undefined }, { mcp: null }, { mcp: { ...mcpChoice.mcp, protocolVersion: 'unknown' } },
    { mcp: Object.assign([], mcpChoice.mcp) }, { mcp: { ...mcpChoice.mcp, toolDigest: 'hidden-material' } },
    { target: 'http://archive.invalid/mcp' }, { target: 'https://archive.invalid:8443/mcp' },
    { target: 'https://user@archive.invalid/mcp' }, { target: 'https://archive.invalid/mcp?key=hidden-material' },
    { target: 'https://archive.invalid/mcp#' }, { target: 'https://archive.invalid/mcp?' },
    ...invalidMirrors.map(mirrors => ({ mcp: { protocolVersion, mirrors } }))]) {
    const f = await details(localMcp);
    f.replies.bindingReview.choices = [{ ...mcpChoice, ...patch }];
    await f.control('bind').onclick();
    assert.equal(f.control('error').hidden, false);
    assert.doesNotMatch(f.ctx.layer.html + copy(f.control('facts')), /data-definition-grant|data-definition-key|hidden-material/);
    assert.deepEqual(f.calls.slice(2), [['bindingCancel', { ticket: 'once' }]]);
  }
});

test('a saved MCP grant with missing disclosure remains revocable and cannot grant recipients', async () => {
  const binding = { ...mcpChoice, mode: 'local', mcp: { protocolVersion }, active: true,
    recipients: [{ kind: 'plugin', label: 'Private reader', purpose: 'Read records', fields: ['name'],
      approved: true, available: true, pin: 'd'.repeat(64) }] };
  const f = await details({ ...localMcp, binding });
  assert.match(copy(f.section), /授权范围待核对/);
  assert.doesNotMatch(copy(f.control('facts')), /已授权|Private reader|无参数写入请求头/);
  f.control('revoke').onclick();
  await f.control('confirm').onclick();
  assert.deepEqual(f.calls[1], ['bindingRevoke', { installationId: 'stored' }]);
});

test('an MCP key review cannot replace REST, personal OAuth or managed authorization', async () => {
  for (const options of [{ local: true }, { ...localMcp, authNeeds: ['personalKey', 'userOAuth'] },
    { ...localMcp, authNeeds: ['personalKey', 'organizationHeader'] }, { account: true }, {}]) {
    const f = await details(options);
    f.replies.bindingReview = { ...managedReview, mode: 'local', choices: [mcpChoice] };
    await f.control('bind').onclick();
    assert.equal(f.control('error').hidden, false);
    assert.doesNotMatch(f.ctx.layer.html, /data-definition-grant|data-definition-key/);
    assert.deepEqual(f.calls.slice(2), [['bindingCancel', { ticket: 'once' }]]);
  }
});

test('cancelling or replacing a local review clears the key and releases the ticket', async () => {
  for (const cancel of [f => f.control('cancel').onclick(), f => f.ctx.openModal('Other'),
    f => { f.changeOwner(); return f.control('grant').onclick(); },
    f => { f.dispose(); return f.control('grant').onclick(); }]) {
    const f = await details({ local: true });
    await f.control('bind').onclick();
    const key = f.control('key'), grant = f.control('grant');
    key.value = 'private-fixture-value';
    key.oninput();
    await cancel(f);
    assert.equal(key.value, '');
    await grant.onclick();
    assert.deepEqual(f.calls.slice(2), [['bindingCancel', { ticket: 'once' }]]);
  }
});

test('wrong review mode, duplicate or indistinguishable accounts and unknown tools cannot be confirmed', async () => {
  for (const invalid of [
    { mode: 'local' }, { choices: [] }, { choices: [choice, { ...choice, label: 'Other' }] },
    { choices: [choice, { ...choice, id: 'other' }] }, { choices: [{ ...choice, fields: [] }] },
    { choices: [{ ...choice, tool: 'admin' }] },
  ]) {
    const f = await details();
    f.replies.bindingReview = { ...managedReview, ...invalid };
    await f.control('bind').onclick();
    assert.equal(f.control('error').hidden, false);
    assert.doesNotMatch(f.ctx.layer.html, /data-definition-grant|data-definition-key/);
    assert.deepEqual(f.calls.slice(2), [['bindingCancel', { ticket: 'once' }]]);
  }
});

test('a delayed review is discarded after close, account switch, directory disposal or disabling grants', async () => {
  for (const change of [f => f.ctx.closeModal(), f => f.changeOwner(), f => f.dispose(),
    f => { f.window.soduWorkAPI.connectorBindingsEnabled = false; }]) {
    const f = await details();
    const pending = f.control('bind').onclick();
    change(f);
    await pending;
    assert.doesNotMatch(f.ctx.layer.html, /data-definition-grant/);
    assert.deepEqual(f.calls.slice(2), [['bindingCancel', { ticket: 'once' }]]);
  }
});

test('cancelling the native confirmation cannot activate a grant or reuse its ticket', async () => {
  const f = await details();
  f.replies.bindingConfirm = { ok: false, code: 'CANCELLED' };
  await f.control('bind').onclick();
  const grant = f.control('grant');
  await grant.onclick();
  await grant.onclick();
  assert.equal(f.ctx.layer.hidden, true);
  assert.deepEqual(f.notices, []);
  assert.deepEqual(f.calls.map(([action]) => action), ['list', 'bindingReview', 'bindingConfirm']);
});

test('review errors never offer a credential fallback and sign-in requires one explicitly matched personal provider', async () => {
  const provider = { id: 'managed:demo', actor: 'user', label: 'Demo', environment: 'Test' };
  for (const [code, bindings, login] of [
    ['AUTH_POLICY_REQUIRED', [provider], false], ['AUTH_REQUIRED', [], false],
    ['AUTH_REQUIRED', [{ ...provider, actor: 'service' }], false],
    ['AUTH_REQUIRED', [{ ...provider, id: 'managed:other' }], false],
    ['AUTH_REQUIRED', [provider, provider], false], ['AUTH_REQUIRED', [provider], true],
  ]) {
    const f = await details();
    f.ctx.mcp = { managedBindings: bindings };
    f.window.SoduWorkConnectorTags = { isManaged: id => id.startsWith('managed:') };
    f.window.SoduWorkCreation = { enabled: () => true };
    const started = [];
    f.ctx.createConnection = template => started.push({ ...template });
    f.replies.bindingReview = { ok: false, code, provider: provider.id, detail: 'hidden-material' };
    await f.control('bind').onclick();
    assert.equal(f.control('login').hidden, !login);
    assert.deepEqual(started, []);
    assert.doesNotMatch(f.ctx.layer.html + copy(f.control('error')), /<input|hidden-material/);
    if (code === 'AUTH_POLICY_REQUIRED') assert.match(copy(f.control('error')), /管理员/);
    if (login) {
      assert.match(copy(f.control('login')), /Demo.*Test/);
      f.control('login').onclick();
      assert.deepEqual(started, [{ key: provider.id, name: provider.label }]);
      f.changeOwner();
      f.control('login').onclick();
      assert.equal(started.length, 1);
    }
  }
});

test('an active grant stays separate from uninstall, and can be revoked even when grants are disabled', async () => {
  const binding = { ...choice, mode: 'managed', expiresAt: Date.now() + 60000, active: true };
  for (const enabled of [false, true]) {
    const f = await details({ binding, enabled });
    assert.match(copy(f.section), enabled ? /已授权/ : /已暂停/);
    assert.match(copy(f.control('facts')), /status/);
    assert.doesNotMatch(f.ctx.layer.html, /data-definition-bind/);
    f.control('revoke').onclick();
    assert.equal(f.calls.length, 1);
    f.control('cancel').onclick();
    f.section.children[1].onclick();
    f.control('revoke').onclick();
    await doubleClick(f.control('confirm'));
    assert.deepEqual(f.calls.slice(1), [['bindingRevoke', { installationId: 'stored' }], ['list', {}]]);
    assert.match(f.notices[0], /已撤销/);
  }
});

function upgrading(overrides = {}, candidate = { ...summary, tools: linkedTools }) {
  const f = fixture();
  f.window.soduWorkAPI.connectorBindingsEnabled = true;
  f.replies.choose = f.replies.review = { ...response, summary: candidate, upgrade: { ...upgrade, ...overrides } };
  f.replies.bindingConfirm = { ok: true, summary: { ...candidate, installationId: 'replacement' } };
  f.replies.upgrade = overrides.requiresBinding === false ? f.replies.bindingConfirm :
    { ...managedReview, ticket: 'consent', choices: [linkedChoice] };
  return f;
}

test('a disabled definition switches only through upgrade and refreshes the directory after confirmation', async () => {
  const f = upgrading({ requiresBinding: false });
  f.window.soduWorkAPI.connectorBindingsEnabled = false;
  const dispose = f.mount();
  await f.menu.children[0].onclick();
  const text = f.ctx.layer.html + copy(f.control('facts'));
  for (const item of ['升级连接器声明', '当前版本0.1.0', '新版本0.2.0', upgrade.previousDefinition, summary.definition,
    '更新状态有更新（本次导入）', '能力清单变更', '新增工具bug_detail', '移除工具todo_list', '切换后保持停用',
    '新增工具或可见字段，请核对读取范围后再授权。', '完成切换前保留当前版本']) assert.ok(text.includes(item), item);
  assert.doesNotMatch(text, /确认安装|hidden-material|once|<input|TOOL_ADDED/);
  await doubleClick(f.control('confirm'));
  assert.deepEqual(f.calls, [['list', {}], ['choose', {}], ['upgrade', { ticket: 'once' }], ['list', {}]]);
  assert.match(f.notices[0], /已切换，保持停用/);
  dispose();
});

test('a new visible field triggers a scope warning, a version-only change still requires a fresh grant', async () => {
  for (const added of [true, false]) {
    const changes = added ? ['VERSION_CHANGED', 'EXPOSURE_ADDED'] : ['VERSION_CHANGED'];
    const f = upgrading({ changes, addedTools: [], removedTools: [] });
    await f.review();
    const review = copy(f.control('facts'));
    assert.match(review, /切换前需重新授权/);
    assert.equal(review.includes('新增工具或可见字段'), added);
    await f.control('confirm').onclick();
    const grant = copy(f.control('facts'));
    assert.match(grant, /切换后原授权失效/);
    assert.equal(grant.includes('新增工具或可见字段'), added);
    f.control('cancel').onclick();
    assert.equal(f.calls.at(-1)[0], 'bindingCancel');
  }
});

test('restoring previous functionality reviews every related tool before a fresh chat grant', async () => {
  const f = upgrading({ rollback: true });
  await f.review();
  assert.match(f.ctx.layer.html, /恢复上一版能力.*原授权失效.*插件、技能和即用/);
  assert.match(copy(f.control('facts')), /切换前需重新授权/);
  await doubleClick(f.control('confirm'));
  assert.deepEqual([f.button.textContent, f.notices], ['检查并安装', []]);
  assert.deepEqual(toolRows(f), visibleTools);
  assert.match(copy(f.control('facts')), /新版本0.2.0.*其他入口需分别重新授权/);
  assert.doesNotMatch(f.ctx.layer.html + copy(f.control('facts')), /个人密钥|<input|consent|hidden-material/);
  await doubleClick(f.control('grant'));
  assert.deepEqual(f.calls.slice(1), [['upgrade', { ticket: 'once' }], ['bindingConfirm', { ticket: 'consent', id: choice.id }]]);
  assert.deepEqual([f.button.textContent, f.button.disabled], ['已切换', true]);
  assert.match(f.notices[0], /已切换并重新授权普通对话/);
  assert.equal(f.card.querySelector('[role="status"]').textContent, f.notices[0]);
});

test('upgrade metadata is mandatory when present and cannot silently degrade to install', async () => {
  for (const patch of [null, undefined, false, {}, ...[
    { requiresBinding: 1 }, { rollback: 'false' }, { extra: 'hidden-material' },
    { previousDefinition: summary.definition }, { previousDefinition: '<script>' },
    { previousVersion: '0.2.0' }, { previousVersion: '0.10.0' }, { previousVersion: '0.01.0' },
    { changes: ['TOOL_ADDED', 'TOOL_REMOVED'] }, { changes: ['VERSION_CHANGED'] },
    { changes: [...upgrade.changes, 'constructor'] }, { changes: [...upgrade.changes, 'TOOL_ADDED'] },
    { addedTools: ['other'] }, { addedTools: ['bug_detail', 'bug_detail'] },
    { removedTools: ['product_list'] }, { removedTools: ['<img>'] }, { removedTools: Array(1) },
  ].map(change => ({ ...upgrade, ...change }))]) {
    const f = upgrading();
    f.replies.review.upgrade = patch;
    await f.review();
    assert.equal(f.ctx.layer, undefined);
    assert.deepEqual(f.calls.slice(1), [['cancel', { ticket: 'once' }]]);
    assert.doesNotMatch(f.notices[0], /hidden-material|<script>|<img>/);
  }
});

test('cancel, stale views and invalid choices release only the current upgrade ticket', async () => {
  for (const step of ['disabled', 'inflight', 'owner', 'stale', 'scope', 'grant']) {
    const f = upgrading();
    if (step === 'disabled') f.window.soduWorkAPI.connectorBindingsEnabled = false;
    if (step === 'scope') f.replies.upgrade.choices = [choice];
    await f.review();
    if (step === 'disabled') assert.equal(f.control('confirm').disabled, true);
    const pending = f.control('confirm').onclick();
    if (step === 'inflight') f.ctx.openModal('other');
    if (step === 'owner') f.changeOwner();
    await pending;
    if (step === 'stale') f.window.soduWorkAPI.connectorImportEnabled = false;
    if (!['inflight', 'owner'].includes(step)) await f.control(step === 'stale' ? 'grant' : 'cancel').onclick();
    assert.deepEqual(f.calls.slice(1), step === 'disabled' ? [['cancel', { ticket: 'once' }]] :
      [['upgrade', { ticket: 'once' }], ['bindingCancel', { ticket: 'consent' }]], step);
    assert.deepEqual([f.button.textContent, f.notices], ['检查并安装', []]);
  }
});

test('upgrade failures require a new review and never report installation or disclose host diagnostics', async () => {
  for (const [stage, control] of [['upgrade', 'confirm'], ['bindingConfirm', 'grant']]) {
    for (const reply of [{ code: 'AUTH_POLICY_REQUIRED' }, { code: 'AUTH_REQUIRED' }, { code: 'CANCELLED' },
      { code: 'hidden-material' }, { ok: true }, { ok: true, summary }, { ok: true, summary: { ...summary, tools: linkedTools } },
      { ok: true, summary: { ...summary, installationId: 'stored', version: '0.1.0' } }]) {
      const f = upgrading();
      f.replies[stage] = { ok: false, ...reply, detail: 'hidden-material' };
      await f.review();
      await f.control('confirm').onclick();
      if (stage === 'bindingConfirm') await f.control('grant').onclick();
      if (reply.code === 'CANCELLED') assert.equal(f.ctx.layer.hidden, true);
      else {
        const text = f.control('error').textContent;
        assert.match(text, /重新导入声明/);
        assert.doesNotMatch(text, /hidden-material/);
        if (reply.code === 'AUTH_REQUIRED') assert.match(text, /登录企业服务/);
        if (reply.code === 'AUTH_POLICY_REQUIRED') assert.match(text, /管理员/);
        assert.equal(f.control(control).disabled, true);
      }
      assert.deepEqual([f.button.textContent, f.button.disabled, f.notices], ['检查并安装', false, []]);
    }
  }
});

test('upgrades of local bindings request a fresh key and clear it on cancel or native confirmation', async () => {
  for (const cancel of [true, false]) {
    const f = upgrading({ requiresBinding: true, changes: ['VERSION_CHANGED'], addedTools: [], removedTools: [] },
      { ...summary, driver: 'rest.http/1', authNeeds: ['personalKey'], configuration: ['target', 'personalKey'] });
    f.replies.upgrade = { ...managedReview, ticket: 'consent', mode: 'local' };
    await f.review();
    await f.control('confirm').onclick();
    const key = f.control('key');
    assert.deepEqual([key.value, f.control('grant').disabled], ['', true]);
    key.value = 'fixture-key';
    key.oninput();
    await f.control(cancel ? 'cancel' : 'grant').onclick();
    assert.equal(key.value, '');
    assert.deepEqual(f.calls.slice(2), cancel ? [['bindingCancel', { ticket: 'consent' }]] :
      [['bindingConfirm', { ticket: 'consent', id: choice.id, personalKey: 'fixture-key' }]]);
    assert.equal(f.button.textContent, cancel ? '检查并安装' : '已切换');
  }
});

test('upgrade error codes have localized recovery hints without exposing raw data', async () => {
  const en = require('../core/locales/en-US-capability-pages.js');
  for (const [code, hint] of [['VERSION_NOT_INCREASED', /higher version/], ['UPGRADE_INCOMPATIBLE', /incompatible/],
    ['UPGRADE_DISABLED', /upgrades are disabled/]]) {
    const f = fixture();
    f.window.SoduWorkI18n = { translateText: value => en[value] };
    f.replies.review = { ok: false, code, detail: 'hidden-material' };
    await f.review();
    assert.match(f.notices[0], hint);
    assert.doesNotMatch(f.notices[0], /hidden-material/);
  }
});
