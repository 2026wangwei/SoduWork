/* Project authenticated account notices into the existing received folder. */
(function (global) {
  'use strict';
  function create({ api, capture, current, metadata, local, repaint }) {
    let snapshot = null;
    let queue = Promise.resolve();
    function reset() { snapshot = null; queue = Promise.resolve(); }
    function active() { return snapshot && current(snapshot.token) ? snapshot : null; }
    function refs() {
      const map = new Map();
      function add(id, status, flag) {
        if (typeof id !== 'string' || (!id.startsWith('handoff:') && !id.startsWith('mate_receipt_'))) return;
        if (id.startsWith('mate_receipt_') && !['accepted', 'delivered', 'read'].includes(status)) return;
        const key = JSON.stringify([id, status]);
        const ref = map.get(key) || { id, ...(status ? { status } : {}) };
        if (flag) ref[flag] = true;
        map.set(key, ref);
      }
      for (const row of local()) {
        if (row.kind !== 'mate_receipt' && !/^handoff\./.test(row.kind || '')) continue;
        add(row.id, row.receiptStatus, row.read ? 'read' : '');
      }
      const meta = metadata();
      for (const [field, flag] of [['ids', 'dismissed'], ['readIds', 'read']]) {
        for (const key of meta[field] || []) {
          const match = /^(mate_receipt_.+)@(accepted|delivered|read)$/.exec(key);
          if (match) add(match[1], match[2], flag);
          else if (String(key).startsWith('mate_receipt_')) {
            const known = local().find(row => row.id === key) || active()?.rows.get(key);
            if (known) add(key, known.receiptStatus, flag);
          } else add(key, undefined, flag);
        }
      }
      return [...map.values()];
    }
    function normalize(item) {
      const receipt = item.kind === 'mate_receipt';
      return { id: item.id, kind: item.kind, accountShared: true, read: item.read === true, folder: 'received', at: item.createdAt,
        text: item.text, bodyText: item.text, taskId: item.taskId, attachments: item.attachments || [],
        ...(receipt ? { serverMessageId: item.sourceMessageId, receiptStatus: item.status,
          senderName: item.recipientName, recipientName: item.recipientName } : {}) };
    }
    async function update(token) {
      if (!current(token) || !api().accountNotices) return;
      const previous = active();
      const verified = new Map(previous?.verified);
      const localOnly = new Set(previous?.localOnly);
      const batch = refs().filter(ref => verified.get(JSON.stringify([ref.id, ref.status])) !== JSON.stringify(ref));
      async function reconcile(items) {
        for (let pos = 0; pos < items.length; pos += 100) {
          if (!current(token)) return;
          const page = items.slice(pos, pos + 100);
          const result = await api().reconcileAccountNotices(page);
          if (!current(token)) return;
          if (!result?.ok || !Array.isArray(result.localOnly)) throw Error('电脑通知同步未完成，请重试');
          const retained = new Set(result.localOnly);
          for (const ref of page) {
            if (retained.has(ref.id)) localOnly.add(ref.id);
            else localOnly.delete(ref.id);
            verified.set(JSON.stringify([ref.id, ref.status]), JSON.stringify(ref));
          }
        }
      }
      const next = new Map(), cursors = new Set();
      try {
        await reconcile(batch);
        let before = '';
        do {
          if (!current(token)) return;
          const response = await api().accountNotices(before);
          if (!current(token)) return;
          if (!response?.ok || !Array.isArray(response.items)) throw Error('账号通知暂时无法加载，请重试');
          for (const item of response.items) next.set(item.id, normalize(item));
          before = response.nextCursor || '';
          if (before && cursors.has(before)) throw Error('通知分页已变化，请刷新');
          cursors.add(before);
        } while (before);
        // A previously shared task can be deleted. Keep its existing local history without a broken link.
        const removed = refs().filter(ref => ref.id.startsWith('handoff:') && previous?.rows.has(ref.id) && !next.has(ref.id));
        await reconcile(removed);
      } catch (error) {
        if (error.status === 404 || error.status === 405) { if (current(token)) reset(); return; }
        throw error;
      }
      if (!current(token)) return;
      const value = { token, verified, localOnly, rows: next };
      const changed = !previous || JSON.stringify([...previous.rows]) !== JSON.stringify([...next]) ||
        JSON.stringify([...previous.localOnly]) !== JSON.stringify([...localOnly]);
      snapshot = value;
      if (changed) repaint();
    }
    function refresh(token) {
      const next = queue.catch(() => {}).then(() => update(token));
      queue = next;
      return next;
    }
    function rows(list) {
      const state = active();
      if (!state) return list;
      const merged = [];
      const remaining = new Map(state.rows);
      for (const row of list) {
        const item = remaining.get(row.id);
        if (item) {
          const same = item.kind === 'mate_receipt' && item.receiptStatus === row.receiptStatus;
          merged.push({ ...row, ...item, ...(same ? { text: row.text || item.text, bodyText: row.bodyText || item.text } : { textMessage: null }) });
          remaining.delete(row.id);
        } else if (state.localOnly.has(row.id)) {
          merged.push({ ...row, taskId: null, accountLocalOnly: true });
        } else if (!state.verified.has(JSON.stringify([row.id, row.receiptStatus]))) {
          merged.push(row);
        }
      }
      return merged.concat([...remaining.values()]);
    }
    async function read(row) {
      const token = capture();
      const result = await api().readAccountNotice(row.id, row.receiptStatus);
      if (!current(token)) return false;
      if (!result?.ok) throw Error('未读状态未能保存，请重试');
      await refresh(token);
      return result.read;
    }
    return { rows, refresh, read, reset, find: id => active()?.rows.get(id) };
  }
  global.SoduWorkAccountNotices = { create };
})(window);
