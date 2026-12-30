'use strict';

// This is the independent entitlement ledger for a small offline exercise.
// Never treat a web page or a list of allowed columns as proof of row access.
// This file is shared by the temporary popup and native host, never the page.
(() => {
  const facts = {
    301: ['待处理', '2026-12-14'],
    302: ['处理中', '2026-12-18'],
    303: ['待验证', '2026-12-20'],
    304: ['已关闭', '2026-12-13'],
    305: ['待处理', '2026-12-21'],
    401: ['已驳回', '2026-12-16'],
    402: ['已关闭', '2026-12-17'],
  };
  const rights = {
    A: { atlas: [301, 302, 303, 304, 305], nova: [401, 402] },
    B: { atlas: [302, 303, 305] },
  };

  function scope(subject, selection) {
    if (!['A', 'B'].includes(subject) || !selection || Array.isArray(selection) ||
        Object.keys(selection).sort().join(',') !== 'filter,page,product') return false;
    const { product, filter, page } = selection;
    if (!['atlas', 'nova'].includes(product) || !Object.hasOwn(rights[subject], product) ||
        !['all', 'active'].includes(filter) || ![1, 2].includes(page)) return false;
    const ids = rights[subject][product].filter(id =>
      filter === 'all' || ['待处理', '处理中'].includes(facts[id][0]));
    const size = 3;
    if (page > Math.max(1, Math.ceil(ids.length / size))) return false;
    return { keys: new Set(ids.slice((page - 1) * size, page * size).map(id => 'BUG-' + id)),
      partial: ids.length > size };
  }

  function accepts(subject, selection, rows, partial, dated) {
    const target = scope(subject, selection);
    if (!target) return false;
    if (arguments.length === 2) return true;
    // Compare by business key. A reordered page is allowed, a same-count
    // substitution or an incomplete page is not. Empty is an explicit case.
    if (!Array.isArray(rows) || typeof dated !== 'boolean' || partial !== target.partial) return false;
    const expected = target.keys;
    if (rows.length !== expected.size) return false;
    for (const row of rows) {
      if (!row || !expected.delete(row.id) ||
          Object.keys(row).sort().join(',') !== (dated ? 'date,id,status' : 'id,status')) return false;
      const id = Number(row.id.slice(4));
      if (row.status !== facts[id][0] || (dated && row.date !== facts[id][1])) return false;
    }
    return expected.size === 0;
  }

  // The second independent fixture has one fixed list per account. A
  // missing list cannot prove an empty result for these synthetic subjects.
  const orders = {
    A: [[201, '待审批', 20], [202, '已批准', 18], [203, '待审批', 16], [204, '已驳回', 14], [205, '待审批', 13]],
    B: [[211, '已驳回', 21], [212, '待审批', 19], [213, '已批准', 17], [214, '已批准', 15]],
  };

  function orderKeys(subject) {
    if (!['A', 'B'].includes(subject)) return false;
    return new Set(orders[subject].map(([key]) => 'PO-' + key));
  }

  function acceptsOrders(subject, rows, partial, dated) {
    if (!orderKeys(subject) || !Array.isArray(rows) || typeof partial !== 'boolean' || typeof dated !== 'boolean')
      return false;
    const records = orders[subject];
    let page = records;
    if (partial) page = rows.length === 3 ? records.slice(0, 3) : records.slice(3);
    const expected = new Map(page.map(([key, status, day]) => ['PO-' + key, { status, day }]));
    if (rows.length !== expected.size) return false;
    for (const row of rows) {
      const fact = expected.get(row?.id);
      if (!fact || row.status !== fact.status ||
          Object.keys(row).sort().join(',') !== (dated ? 'date,id,status' : 'id,status') ||
          (dated && row.date !== '2026-12-' + fact.day)) return false;
      expected.delete(row.id);
    }
    return expected.size === 0;
  }

  const statuses = Object.freeze(['待处理', '处理中', '待验证', '已关闭', '已驳回']);
  const api = Object.freeze({ accepts, statuses, scope, orderKeys, acceptsOrders });
  if (typeof module !== 'undefined') module.exports = api;
  else if (!Object.hasOwn(globalThis, 'SoduWorkSelection'))
    Object.defineProperty(globalThis, 'SoduWorkSelection', { value: api });
})();
