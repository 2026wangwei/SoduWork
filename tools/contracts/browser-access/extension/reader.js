'use strict';

// This file is injected repeatedly into the same extension isolated world.
(() => {
  if (typeof globalThis.readView === 'function') return;

  class Rejected extends Error {}
  function requireView(condition, code = 'SCHEMA_CHANGED') {
    if (!condition) throw new Rejected(code);
  }

  // Keep no fields or identities between reads. Any DOM edit invalidates a
  // prior snapshot, including an account switch immediately followed by undo.
  let documentKey;
  let observer;
  let timer;
  let deadline;
  let revision = 0;
  const invalidate = () => { revision += 1; };
  function releaseView() {
    if (!observer) return;
    observer.disconnect();
    window.navigation?.removeEventListener('currententrychange', invalidate);
    window.removeEventListener('pagehide', releaseView);
    clearTimeout(timer);
    observer = undefined;
    documentKey = undefined;
    revision = 0;
  }

  function stamp(key) {
    if (!observer) {
      documentKey = key;
      observer = new MutationObserver(invalidate);
      observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
      window.navigation?.addEventListener('currententrychange', invalidate);
      window.addEventListener('pagehide', releaseView);
      deadline = Date.now() + 120_000;
      timer = setTimeout(releaseView, 120_000);
    }
    if (observer.takeRecords().length) invalidate();
    return documentKey + '/' + revision;
  }

  // Only the simple, opaque, untransformed text of the fixtures is supported.
  // Hit-testing alone misses transparent glyphs and click-through overlays.
  function checkPaint(element, box) {
    const ink = getComputedStyle(element);
    requireView(ink.webkitTextFillColor === ink.color && ink.color.startsWith('rgb(') &&
      ink.webkitTextSecurity === 'none' && ink.letterSpacing === 'normal' && ink.textTransform === 'none' &&
      Number.parseFloat(ink.fontSize) >= 10, 'SCOPE_DENIED');
    for (let node = element; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      const bounds = node.getBoundingClientRect();
      requireView(style.opacity === '1' && style.filter === 'none' && style.transform === 'none' &&
        style.rotate === 'none' && style.scale === 'none' && style.translate === 'none' &&
        style.maskImage === 'none' && style.clipPath === 'none' && style.clip === 'auto' &&
        style.backgroundImage === 'none' && style.mixBlendMode === 'normal' &&
        style.backgroundColor !== ink.color && box.left >= bounds.left && box.top >= bounds.top &&
        box.right <= bounds.right && box.bottom <= bounds.bottom, 'SCOPE_DENIED');
      for (const pseudo of ['::before', '::after']) {
        requireView(getComputedStyle(node, pseudo).content === 'none', 'SCOPE_DENIED');
      }
    }
  }

  function textReader() {
    // Geometry only. Disallow even small overlaps in these non-overlapping
    // layouts, including layers with pointer-events:none. Keep no DOM cache.
    const nodes = document.body.querySelectorAll('*');
    requireView(nodes.length <= 1024, 'LIMIT_EXCEEDED');
    const layers = Array.from(nodes, node => [node, node.getBoundingClientRect()]);
    return function visibleText(element, code = 'SCHEMA_CHANGED') {
      requireView(element.childNodes.length === 1 && element.firstChild.nodeType === Node.TEXT_NODE, code);
      requireView(element.firstChild.length <= 128, code);
      requireView(!element.closest('[hidden], [inert], [aria-hidden="true"]') &&
        element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }), 'SCOPE_DENIED');
      const range = document.createRange();
      range.selectNodeContents(element);
      const box = range.getBoundingClientRect();
      const { offsetLeft, offsetTop, width, height } = window.visualViewport;
      requireView(box.width > 0 && box.height > 0 && box.left >= offsetLeft && box.top >= offsetTop &&
        box.right <= offsetLeft + width && box.bottom <= offsetTop + height,
        'SCOPE_DENIED');
      checkPaint(element, box);
      for (const [node, rect] of layers) {
        if (rect.width && rect.height && rect.left < box.right && rect.right > box.left &&
            rect.top < box.bottom && rect.bottom > box.top) requireView(node.contains(element), 'SCOPE_DENIED');
      }
      requireView(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === element,
        'SCOPE_DENIED');
      return element.firstChild.data;
    };
  }

  function readSubject(visibleText) {
    const markers = document.querySelectorAll('[data-subject]');
    requireView(markers.length === 1, 'SCOPE_DENIED');
    const subject = markers[0].getAttribute('data-subject');
    requireView((subject === 'A' || subject === 'B') &&
      visibleText(markers[0], 'SCOPE_DENIED') === '合成账号 ' + subject, 'SCOPE_DENIED');
    return subject;
  }

  // Scope markers are evidence to be checked against the local fixture
  // ledger in the popup. Never use a page-provided selector or label.
  function readSelection(visibleText) {
    function marker(attribute, labels) {
      const nodes = document.querySelectorAll('[' + attribute + ']');
      requireView(nodes.length === 1 && !nodes[0].closest('table, [role="grid"]'), 'SCOPE_DENIED');
      const key = nodes[0].getAttribute(attribute);
      requireView(Object.hasOwn(labels, key) && visibleText(nodes[0], 'SCOPE_DENIED') === labels[key],
        'SCOPE_DENIED');
      return key;
    }
    return {
      product: marker('data-product', { atlas: '产品 · 星图', nova: '产品 · 新星' }),
      filter: marker('data-filter', { all: '状态 · 所有状态', active: '状态 · 待处理和处理中' }),
      page: Number(marker('data-page', { 1: '第 1 页', 2: '第 2 页' })),
    };
  }

  // Accept only the two reviewed structures. Adapter data cannot supply
  // selectors, expressions or arbitrary actions.
  function structure({ role, label }) {
    const views = document.querySelectorAll('table, [role="table"], [role="grid"], [role="treegrid"]');
    requireView(views.length === 1);
    const view = views[0];
    requireView(view.getAttribute('aria-label') === label);
    requireView(!document.querySelector('[aria-busy="true"]'), 'UNAVAILABLE');
    requireView(!view.matches('[aria-rowcount], [aria-colcount], [aria-owns]') &&
      !view.querySelector('[aria-rowindex], [aria-colindex], [aria-colspan], [aria-rowspan], [colspan], [rowspan]'),
      'UNSUPPORTED');
    if (role === 'table') {
      requireView(view.matches('table:not([role])') && view.children.length === 2);
      const [head, body] = view.children;
      requireView(head.matches('thead') && head.children.length === 1 && body.matches('tbody'));
      requireView(body.children.length <= 100, 'LIMIT_EXCEEDED');
      return { header: head.firstElementChild, rows: [...body.children], row: 'tr', label: 'th', cell: 'td' };
    }
    requireView(role === 'grid' && view.matches('div[role="grid"]') && view.children.length > 0);
    requireView(view.children.length <= 101, 'LIMIT_EXCEEDED');
    const [header, ...rows] = view.children;
    return { header, rows, row: 'div[role="row"]', label: 'div[role="columnheader"]', cell: 'div[role="gridcell"]' };
  }

  function cells(row, layout, headers, isHeader) {
    requireView(row.matches(layout.row) && row.children.length === headers.length);
    const list = [...row.children];
    for (const [i, header] of headers.entries()) {
      const cell = list[i];
      requireView(cell.matches(isHeader ? layout.label : layout.cell));
      // A null slot describes a hidden column. Its label and data are never read.
      if (header === null) {
        requireView(cell.hidden && !cell.getClientRects().length);
      } else {
        requireView(!cell.hidden);
      }
    }
    return list;
  }

  function readRows(adapter, fields, visibleText, permitted) {
    const { headers, columns, idPrefix, statuses } = adapter;
    const layout = structure(adapter);
    const labels = cells(layout.header, layout, headers, true);
    for (const [i, header] of headers.entries()) {
      if (header !== null) requireView(visibleText(labels[i]) === header);
    }
    const indexes = ['id', 'status', 'date'].map(key => headers.indexOf(columns[key]));
    requireView(new Set(headers).size === headers.length && new Set(indexes).size === indexes.length &&
      indexes.every(i => i >= 0 && headers[i] !== null));
    const [idIndex, statusIndex, dateIndex] = indexes;
    const seen = new Set();
    return layout.rows.map(row => {
      const list = cells(row, layout, headers, false);
      const id = visibleText(list[idIndex], 'RESULT_MISMATCH');
      requireView(id.startsWith(idPrefix) && /^[1-9][0-9]{0,8}$/.test(id.slice(idPrefix.length)) && !seen.has(id),
        'RESULT_MISMATCH');
      // The exercise can verify the visible key before reading any other
      // field on the row. The isolated world drops the entire view on error.
      if (permitted) requireView(permitted.has(id), 'SCOPE_DENIED');
      seen.add(id);
      const status = visibleText(list[statusIndex], 'RESULT_MISMATCH');
      requireView(statuses.includes(status), 'RESULT_MISMATCH');
      if (fields.length === 1) return { id, status };
      const date = visibleText(list[dateIndex], 'RESULT_MISMATCH');
      requireView(/^[1-9]\d{3}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) &&
        new Date(date).toISOString().slice(0, 10) === date, 'RESULT_MISMATCH');
      return { id, status, date };
    });
  }

  function pagination(count, visibleText, selection) {
    const empty = document.querySelectorAll('[role="status"]');
    const pager = document.querySelectorAll('footer button, [aria-label="下一页"], [aria-label="上一页"]');
    if (!count) {
      requireView(empty.length === 1 && visibleText(empty[0]) === '暂无数据' && !pager.length, 'UNAVAILABLE');
      return false;
    }
    requireView(!empty.length && pager.length <= 1);
    if (!pager.length) return false; // No paging evidence never proves completeness.
    const label = pager[0].getAttribute('aria-label');
    if (selection) requireView(label === (selection.page === 1 ? '下一页' : '上一页'), 'SCOPE_DENIED');
    requireView(['上一页', '下一页'].includes(label) && pager[0].matches('footer button:enabled') &&
      visibleText(pager[0]) === label);
    return true;
  }

  function readView(adapter, fields, key, initial) {
    // A popup may be destroyed before its pagehide cleanup runs. Each new
    // preview owns a fresh observer. Old reads and releases cannot take it.
    if (initial) releaseView();
    else if (!observer || documentKey !== key || Date.now() >= deadline) {
      return { ok: false, code: 'STALE_BINDING' };
    }
    try {
      // The extension separately pins the exact synthetic origin and tab.
      requireView(window === window.top && location.protocol === 'http:' && location.hostname === '127.0.0.1' &&
        location.port && location.href === location.origin + adapter.path, 'SCOPE_DENIED');
      if (adapter.acceptance === true) {
        requireView(adapter.path === '/ppm.html' && adapter.role === 'table', 'SCOPE_DENIED');
      }
      requireView(Array.isArray(fields) && fields[0] === 'status' &&
        (fields.length === 1 || (fields.length === 2 && fields[1] === 'date')), 'SCOPE_DENIED');
      // These two synthetic views never need form fields. Refuse them even
      // when hidden or added after preview, without reading field values.
      requireView(!document.querySelector(
        '[data-login], form, input, textarea, [autocomplete], [contenteditable], [role="textbox"]'), 'AUTH_REQUIRED');
      requireView(document.visibilityState === 'visible' && document.readyState === 'complete', 'UNAVAILABLE');
      requireView(!document.querySelector('iframe, frame, object, embed'), 'UNSUPPORTED');
      const visibleText = textReader();
      const subject = readSubject(visibleText);
      const selection = adapter.acceptance === true ? readSelection(visibleText) : undefined;
      const target = selection && globalThis.SoduWorkSelection?.scope(subject, selection);
      if (selection) requireView(target, 'SCOPE_DENIED');
      const orders = adapter.orders === true;
      const orderKeys = orders && globalThis.SoduWorkSelection?.orderKeys(subject);
      if (orders) requireView(orderKeys && adapter.path === '/erp.html' && adapter.role === 'grid', 'SCOPE_DENIED');
      const rows = readRows(adapter, fields, visibleText, orders ? orderKeys : target?.keys);
      // The order fixture has exactly two pages. Its page-size rule is
      // verified independently against the complete row set below.
      let page = selection;
      if (orders) page = { page: rows.length === 3 ? 1 : 2 };
      const partial = pagination(rows.length, visibleText, page);
      if (orders) requireView(globalThis.SoduWorkSelection.acceptsOrders(
        subject, rows, partial, fields.length === 2
      ), 'SCOPE_DENIED');
      if (selection) requireView(globalThis.SoduWorkSelection.accepts(
        subject, selection, rows, partial, fields.length === 2
      ), 'SCOPE_DENIED');
      return { ok: true, subject, stamp: stamp(key), partial, rows, ...(selection ? { selection } : {}) };
    } catch (error) {
      releaseView();
      return { ok: false, code: error instanceof Rejected ? error.message : 'UNAVAILABLE' };
    }
  }

  Object.defineProperty(globalThis, 'readView', { value: readView });
  Object.defineProperty(globalThis, 'releaseView', {
    value: key => { if (documentKey === key) releaseView(); }
  });
})();
