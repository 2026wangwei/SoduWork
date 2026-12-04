const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../core/account-notice-sync.js'), 'utf8');

function setup() {
  const window = {};
  vm.runInNewContext(source, { window });
  let epoch = 0, resolveRead, gate;
  const requests = [], items = new Map(), local = [], meta = { ids: [], readIds: [] };
  const api = {
    async accountNotices() {
      if (gate) await gate;
      return { ok: true, items: [...items.values()], nextCursor: '' };
    },
    async reconcileAccountNotices(page) {
      requests.push(...page);
      return { ok: true, localOnly: page.filter(row => row.id.endsWith('gone')).map(row => row.id) };
    },
    async readAccountNotice(id, phase) {
      const row = items.get(id);
      if (phase && row.status !== phase) return { ok: true, read: false };
      row.read = true;
      return { ok: true, read: true };
    },
  };
  const deps = { api: () => api, local: () => local, metadata: () => meta, capture: () => epoch, current: value => value === epoch, repaint() {} };
  const store = window.SoduWorkAccountNotices.create(deps);
  return { api, store, items, local, meta, requests, refresh: () => store.refresh(epoch),
    changeScope() { epoch++; store.reset(); },
    block() { gate = new Promise(resolve => resolveRead = resolve); },
    unblock() { resolveRead(); },
  };
}
const handoff = { id: 'handoff:valid', createdAt: 9, taskId: 'task-1', text: 'shared work',
  kind: 'handoff.started', read: false };

test('desktop retains unverifiable history and merges verified account events once', async () => {
  const ctx = setup();
  ctx.local.push({ id: 'handoff:gone', text: 'old note', taskId: 'gone', kind: 'handoff.started' },
    { id: 'handoff:valid', text: 'original', taskId: 'task-1', kind: 'handoff.started' },
    { id: 'private-reminder', kind: 'system', text: 'local' });
  ctx.items.set(handoff.id, { ...handoff });
  await ctx.refresh();
  const viewed = ctx.store.rows(ctx.local);
  assert.equal(viewed.length, 3);
  assert.equal(viewed[0].accountLocalOnly, true);
  assert.equal(viewed[0].text, 'old note');
  assert.equal(viewed[0].taskId, null);
  assert.equal(viewed[1].text, 'shared work');
  assert.equal(viewed[1].accountShared, true);
  assert.equal(viewed[2].kind, 'system');
  assert.equal(ctx.requests.length, 2);
  await ctx.refresh();
  assert.equal(ctx.requests.length, 2);
  assert.equal(await ctx.store.read(ctx.store.find(handoff.id)), true);
  assert.equal(ctx.store.rows(ctx.local)[1].read, true);
  ctx.changeScope();
  assert.equal(ctx.store.find(handoff.id), undefined);
});

test('remote receipts keep file identity; an old read does not consume a more recent receipt', async () => {
  const ctx = setup();
  const id = 'mate_receipt_msg';
  ctx.items.set(id, { id, kind: 'mate_receipt', sourceMessageId: 'msg', status: 'delivered', attachments: [{ id: 'file' }],
    createdAt: 1, read: false, text: 'delivered' });
  await ctx.refresh();
  const old = ctx.store.find(id);
  assert.equal(old.serverMessageId, 'msg');
  assert.equal(old.attachments[0].id, 'file');
  ctx.items.get(id).status = 'read';
  assert.equal(await ctx.store.read(old), false);
  assert.equal(ctx.store.find(id).receiptStatus, 'read');
  assert.equal(ctx.store.find(id).read, false);
  ctx.meta.ids.push(id + '@delivered');
  await ctx.refresh();
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.requests)), [{ id, status: 'delivered', dismissed: true }]);
});

test('unsupported Hub and old-account requests cannot replace local notification history', async () => {
  const ctx = setup();
  const localRow = { id: 'handoff:older', kind: 'handoff.done' };
  ctx.local.push(localRow);
  ctx.api.reconcileAccountNotices = async () => { throw Object.assign(Error('old Hub'), { status: 404 }); };
  await ctx.refresh();
  assert.equal(ctx.store.rows(ctx.local)[0], localRow);
  ctx.local.length = 0;
  ctx.items.set(handoff.id, { ...handoff });
  ctx.block();
  const pending = ctx.refresh();
  await new Promise(resolve => setImmediate(resolve));
  ctx.changeScope();
  ctx.unblock();
  await pending;
  assert.equal(ctx.store.rows(ctx.local).length, 0);
});
