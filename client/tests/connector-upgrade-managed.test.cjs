'use strict';

// Exercise the production IPC handler, stores, leases and row projection
// with a simulated Electron host, device keyring and Hub peer.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { identity } = require('./helpers/platform-session-fixture.cjs');
const { enable, desktop } = require('./fixtures/connector-binding-host.cjs');
const { connectionScope } = require('../main/platform-connections/runtime.cjs');
const { preflight } = require('../main/connector-platform/declaration.cjs');

const base = require('../../docs/superpowers/plans/connector-platform/ppm.connector.json');
const next = require('../../docs/superpowers/plans/connector-platform/ppm.extended.connector.json');
const rollback = { ...base, version: '0.4.0' };
const product = { slot: 'ppm', tool: 'product_list', args: {} };
const child = (tool, ref) => ({ slot: 'ppm', tool, args: {}, ref });
const digest = spec => preflight(Buffer.from(JSON.stringify(spec))).report.definition;
function success(result) {
  assert.ok(result?.ok, result?.code);
  return result;
}

function profile(t) {
  enable(t);
  const saved = process.env.SODUWORK_CONNECTOR_UPGRADES;
  process.env.SODUWORK_CONNECTOR_UPGRADES = '1';
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ppm-upgrade-')));
  t.after(() => {
    if (saved === undefined) delete process.env.SODUWORK_CONNECTOR_UPGRADES;
    else process.env.SODUWORK_CONNECTOR_UPGRADES = saved;
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { app: { getPath: () => root }, keys: new Map() };
}

function projection(spec) {
  const related = { bug_list: ['code', 'status'], bug_detail: ['code', 'priority'] };
  if (spec.tools.some(tool => tool.name === 'todo_list')) related.todo_list = ['target', 'status'];
  return { slot: 'ppm', tool: 'product_list', fields: ['name', 'status'], related };
}

function policy(spec) {
  return { ...projection(spec),
    instanceId: randomUUID(), revision: randomUUID(), reviewRevision: randomUUID(), policyRevision: randomUUID(),
    environment: 'fixture', label: 'Matrix', connectionName: 'PPM ' + spec.version, expiresAt: Date.now() + 600000 };
}

async function account(t, device = profile(t), uid = 'one') {
  const actor = { ...identity(uid), secret: randomUUID() };
  const owner = connectionScope(actor);
  const calls = [], dialogs = [], opened = [], faults = [];
  const sessions = new Map();
  const policies = new Map([[digest(base), policy(base)]]);
  const state = { ...device, identity: actor, login: new AbortController(),
    file: path.join(device.app.getPath(), uid + '.json'),
    confirm(options) { dialogs.push(options.detail); return state.answer?.() ?? 1; },
    async request(user, url, options) {
      try {
        assert.equal(connectionScope(user), owner);
        const method = url.split('/').at(-1);
        const body = JSON.parse(options.body);
        if (method === 'resolve') {
          const choice = policies.get(body.definition);
          if (!choice) return new Response('', { status: 404 });
          return Response.json({ ok: true, items: [choice] });
        }
        if (method === 'open') {
          const choice = policies.get(body.definition);
          assert.ok(choice);
          for (const pin of ['instanceId', 'revision', 'policyRevision', 'reviewRevision', 'fields', 'related'])
            assert.deepEqual(body[pin], choice[pin]);
          opened.push(body);
          const ticket = randomUUID();
          sessions.set(ticket, { choice, results: new Map() });
          return Response.json({ ok: true, ticket, expiresAt: Date.now() + 60000 });
        }
        const session = sessions.get(body.ticket);
        assert.ok(session);
        if (method === 'close') {
          sessions.delete(body.ticket);
          return Response.json({ ok: true });
        }
        if (method === 'result') {
          const value = session.results.get(body.resultRef);
          assert.ok(value);
          await state.hold?.(method, options.signal);
          return Response.json({ ok: true, value });
        }
        assert.equal(method, 'call');
        calls.push(body.tool);
        const { tool } = body;
        const data = {
          product_list: { name: 'River', status: 'ACTIVE' },
          bug_list: { code: 'B-17', status: 'OPEN' },
          bug_detail: { code: 'B-17', priority: 'high' },
          todo_list: { target: 'Review export', status: 'OPEN' },
        }[tool];
        assert.ok(data);
        if (tool !== 'product_list') {
          assert.ok(Object.hasOwn(session.choice.related, tool));
          assert.ok(body.ref);
          assert.equal(body.ref, tool === 'bug_detail' ? session.issue : session.product);
        }
        const row = { data };
        if (tool !== 'bug_detail') {
          row.ref = randomUUID();
          row.anchor = { product_list: 'a', bug_list: 'b', todo_list: 'c' }[tool].repeat(64);
          if (tool === 'product_list') session.product = row.ref;
          if (tool === 'bug_list') session.issue = row.ref;
        }
        const value = { rows: [row], resultRef: randomUUID() };
        session.results.set(value.resultRef, value);
        await state.hold?.(method, options.signal);
        return Response.json({ ok: true, value });
      } catch (error) {
        // Transport errors are deliberately sanitized in the production adapter.
        faults.push(error);
        throw error;
      }
    } };
  const shell = desktop(t, state);
  t.after(() => assert.deepEqual(faults, []));
  const write = spec => fs.writeFileSync(state.file, JSON.stringify(spec));
  const choose = spec => { write(spec); return shell.invoke('choose'); };
  const upgrade = ticket => shell.invoke('upgrade', { ticket });
  const consent = review => {
    assert.equal(success(review).mode, 'managed');
    assert.equal(review.choices.length, 1);
    assert.equal(review.choices[0].slot, 'ppm');
    return { ticket: review.ticket, id: review.choices[0].id };
  };
  const confirm = review => shell.invoke('bindingConfirm', consent(review));
  const list = async () => {
    const { items } = success(await shell.invoke('list'));
    assert.equal(items.length, 1);
    return items[0];
  };
  const open = () => {
    const turn = shell.service().open({ owner, caller: 'chat', text: '查询 #ppm 产品', sessionId: 'fixture',
      turnId: randomUUID(), signal: state.login.signal, current: () => true });
    assert.ok(turn?.reader, turn?.code);
    return turn.reader;
  };
  write(base);
  const original = await shell.install();
  success(await confirm(await shell.invoke('bindingReview', { installationId: original.installationId })));
  const publish = (spec, grant = policy(spec)) => policies.set(digest(spec), grant);
  const prepare = async spec => upgrade(success(await choose(spec)).ticket);
  return { invoke: shell.invoke, open, calls, dialogs, opened, sessions, choose, upgrade, prepare,
    state, publish, list, confirm, original };
}

function verifyDisclosure(detail, from, to, changes) {
  assert.ok(detail.includes(from.version + ' → ' + to.version));
  assert.ok(detail.includes(digest(to)));
  assert.ok(detail.includes('example.ppm · #ppm'));
  assert.match(detail, changes);
  const { tool, fields, related } = projection(to);
  for (const [name, columns] of Object.entries({ [tool]: fields, ...related }))
    assert.ok(detail.split('\n').includes(name + ' · ' + columns.join('、')), name);
}

test('PPM rolls out per account and a forward rollback needs its own consent and Hub binding', async t => {
  const device = profile(t);
  const a = await account(t, device, 'one');
  const b = await account(t, device, 'two');
  const before = await b.list();
  const old = a.open(), peer = b.open();
  const first = success(await old.call(product)).value;
  const other = success(await peer.call(product)).value;
  a.publish(next);
  assert.equal((await b.prepare(next)).code, 'AUTH_POLICY_REQUIRED');
  assert.equal((await a.choose(base)).code, 'DUPLICATE_ID');
  const review = success(await a.choose(next));
  assert.equal(review.upgrade.previousVersion, base.version);
  assert.equal(review.upgrade.rollback, false);
  assert.equal(review.upgrade.requiresBinding, true);
  assert.deepEqual(review.upgrade.addedTools, ['todo_list']);
  assert.ok(review.upgrade.changes.includes('TOOL_ADDED'));
  assert.equal(review.upgrade.previousDefinition, a.original.definition);
  assert.equal((await b.upgrade(review.ticket)).code, 'STALE_REVIEW');
  const proposal = success(await a.upgrade(review.ticket));
  assert.equal((await b.confirm(proposal)).code, 'STALE_REVIEW');
  assert.equal((await a.list()).installationId, a.original.installationId);
  const updated = success(await a.confirm(proposal)).summary;
  assert.equal(updated.definition, digest(next));
  assert.notEqual(updated.installationId, a.original.installationId);
  assert.equal((await a.list()).installationId, updated.installationId);
  assert.equal((await a.confirm(proposal)).code, 'STALE_REVIEW');
  verifyDisclosure(a.dialogs.at(-1), base, next, /新增.*todo_list/);
  assert.equal(a.sessions.size, 0);
  assert.equal((await old.result(first.resultRef)).code, 'SCOPE_DENIED');
  assert.equal((await old.call(child('bug_list', first.rows[0].ref))).code, 'SCOPE_DENIED');
  assert.deepEqual(a.calls, ['product_list']);
  assert.deepEqual(await b.list(), before);
  assert.deepEqual(success(await peer.result(other.resultRef)).value, other);
  assert.equal((await peer.describe({ slot: 'ppm', tool: 'todo_list' })).code, 'SCOPE_DENIED');
  assert.deepEqual(b.calls, ['product_list']);

  const current = a.open();
  assert.equal((await current.call(child('todo_list', first.rows[0].ref))).code, 'REF_EXPIRED');
  const page = success(await current.call(product)).value;
  const ref = page.rows[0].ref;
  const bugs = success(await current.call(child('bug_list', ref))).value;
  const details = success(await current.call(child('bug_detail', bugs.rows[0].ref))).value;
  assert.deepEqual(details.rows[0].data, { code: 'B-17', priority: 'high' });
  const todos = success(await current.call(child('todo_list', ref))).value;
  assert.deepEqual(todos.rows[0].data, { target: 'Review export', status: 'OPEN' });
  assert.equal((await a.choose(base)).code, 'VERSION_NOT_INCREASED');
  assert.equal((await a.prepare(rollback)).code, 'AUTH_POLICY_REQUIRED');
  assert.deepEqual(success(await current.result(todos.resultRef)).value, todos);
  a.publish(rollback);
  const back = success(await a.choose(rollback));
  assert.equal(back.upgrade.rollback, true);
  assert.deepEqual(back.upgrade.removedTools, ['todo_list']);
  assert.ok(back.upgrade.changes.includes('TOOL_REMOVED'));
  const replaced = success(await a.confirm(await a.upgrade(back.ticket))).summary;
  assert.equal(replaced.definition, digest(rollback));
  assert.equal((await a.list()).version, '0.4.0');
  assert.equal(a.dialogs.length, 3);
  verifyDisclosure(a.dialogs.at(-1), next, rollback, /移除.*todo_list/);
  assert.doesNotMatch(a.dialogs.at(-1), /todo_list · target/);
  assert.equal((await current.result(todos.resultRef)).code, 'SCOPE_DENIED');
  const restored = a.open();
  assert.equal((await restored.describe({ slot: 'ppm', tool: 'todo_list' })).code, 'SCOPE_DENIED');
  success(await restored.call(product));
  assert.deepEqual(a.opened.map(row => row.installationId),
    [a.original.installationId, updated.installationId, replaced.installationId]);
  for (const key of ['installationId', 'instanceId', 'revision', 'policyRevision', 'reviewRevision'])
    assert.equal(new Set(a.opened.map(row => row[key])).size, 3, key);
  assert.deepEqual(a.calls, ['product_list', 'product_list', 'bug_list', 'bug_detail', 'todo_list', 'product_list']);
  assert.deepEqual(await b.list(), before);
  success(await peer.call(child('bug_list', other.rows[0].ref)));
  assert.deepEqual(b.calls, ['product_list', 'bug_list']);
});

test('a changed slot or reuse of any managed approval blocks the upgrade before native consent', async t => {
  const f = await account(t);
  const before = await f.list();
  const old = f.open();
  const page = success(await old.call(product)).value;
  for (const key of ['slot', 'instanceId', 'policyRevision', 'reviewRevision']) {
    f.publish(next, { ...policy(next), [key]: key === 'slot' ? 'other' : f.opened[0][key] });
    assert.equal((await f.prepare(next)).code, 'AUTH_POLICY_REQUIRED', key);
  }
  f.publish(next, policy(base));
  assert.equal((await f.prepare(next)).code, 'SCOPE_DENIED');
  assert.equal(f.dialogs.length, 1);
  assert.deepEqual(await f.list(), before);
  assert.deepEqual(success(await old.result(page.resultRef)).value, page);
  assert.deepEqual(f.calls, ['product_list']);
});

test('wrong action, cancellation and policy drift preserve the earlier installation and reader', async t => {
  const f = await account(t);
  const before = await f.list();
  const old = f.open();
  const page = success(await old.call(product)).value;
  f.publish(next);
  const wrong = success(await f.choose(next));
  assert.equal((await f.invoke('install', { ticket: wrong.ticket })).code, 'STALE_REVIEW');
  const cancelled = success(await f.prepare(next));
  success(await f.invoke('bindingCancel', { ticket: cancelled.ticket }));
  assert.equal((await f.confirm(cancelled)).code, 'STALE_REVIEW');
  f.state.answer = () => 0;
  assert.equal((await f.confirm(await f.prepare(next))).code, 'CANCELLED');
  f.state.answer = () => { f.publish(next); return 1; };
  assert.equal((await f.confirm(await f.prepare(next))).code, 'STALE_REVIEW');
  assert.deepEqual(await f.list(), before);
  assert.deepEqual(success(await old.result(page.resultRef)).value, page);
  assert.deepEqual(f.calls, ['product_list']);
  success(await old.call(child('bug_list', page.rows[0].ref)));
  assert.deepEqual(f.calls, ['product_list', 'bug_list']);
});

for (const method of ['call', 'result']) {
  test('switch cancels an outstanding Hub ' + method + ' and discards its late response', async t => {
    const f = await account(t);
    f.publish(next);
    const old = f.open();
    const page = success(await old.call(product)).value;
    const draft = success(await f.prepare(next));
    const started = Promise.withResolvers(), release = Promise.withResolvers();
    f.state.hold = async (action, signal) => {
      if (action === method) {
        started.resolve(signal);
        await release.promise;
      }
    };
    const pending = method === 'result' ? old.result(page.resultRef) : old.call(child('bug_list', page.rows[0].ref));
    try {
      const signal = await Promise.race([started.promise, pending.then(() => null)]);
      assert.ok(signal, 'Hub request did not start');
      success(await f.confirm(draft));
      assert.equal(signal.aborted, true);
      assert.equal(f.sessions.size, 0);
    } finally {
      release.resolve();
    }
    const late = await pending;
    assert.equal(late.code, 'SCOPE_DENIED');
    assert.equal(late.value, undefined);
    assert.equal((await old.result(page.resultRef)).ok, false);
    assert.deepEqual(f.calls, method === 'call' ? ['product_list', 'bug_list'] : ['product_list']);
    f.state.hold = undefined;
    success(await f.open().call(product));
    assert.equal(f.calls.at(-1), 'product_list');
  });
}
