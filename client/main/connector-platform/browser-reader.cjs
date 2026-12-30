'use strict';

const { isProxy } = require('node:util').types;
const { index } = require('./read-index.cjs');
const { openReader, limits } = require('./read-session.cjs');

// Fixed desktop policy for the two synthetic sites. No page text, driver
// declaration, field name or tool description is supplied by the browser.
const toolName = 'view_summary';
const week = { from: '2026-12-14', until: '2026-12-21' };
const sites = {
  ppm: {
    slot: 'webppm',
    statuses: { '待处理': 'openCount', '处理中': 'inProgressCount', '待验证': 'pendingVerifyCount',
      '已关闭': 'closedCount', '已驳回': 'rejectedCount' },
    terms: ['ppm', '缺陷', '待验证', 'defects', 'issues', 'bugs'],
    purpose: 'PPM 缺陷状态，待验证单列。发现日无法证明创建日，未解决口径未知。PPM defect status.',
    date: '发现日期 / Discovered',
  },
  erp: {
    slot: 'weberp',
    statuses: { '待审批': 'pendingCount', '已批准': 'approvedCount', '已驳回': 'rejectedCount' },
    terms: ['erp', '采购', '订单', '审批', 'purchase', 'orders'],
    purpose: 'ERP 采购单当前状态，待审批、已批准、已驳回。ERP orders pending, approved or rejected.',
    date: '申请日期 / Requested',
  },
};

function summaryLabels(site) {
  return { statuses: Object.keys(sites[site].statuses), date: sites[site].date.split(' / ')[0] };
}

function requireSummary(condition) {
  if (!condition) throw Error('RESULT_MISMATCH');
}

// Inspect descriptors before reading values, including for sparse counters.
// A rejected reply cannot run a getter, a proxy trap or a serialization hook.
function record(value, required, optional = []) {
  requireSummary(value && typeof value === 'object' && !isProxy(value) && !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype && required.every(key => Object.hasOwn(value, key)));
  for (const key of Reflect.ownKeys(value)) {
    const field = Object.getOwnPropertyDescriptor(value, key);
    requireSummary((required.includes(key) || optional.includes(key)) &&
      field.enumerable && Object.hasOwn(field, 'value'));
  }
}

function count(value) {
  requireSummary(Number.isSafeInteger(value) && value >= 0 && value <= limits.rows && !Object.is(value, -0));
  return value;
}

function group(source, statuses, total) {
  const observedRows = count(source.observedRows);
  const counts = {};
  record(source.counts, [], statuses);
  let sum = 0;
  for (const status of statuses) {
    if (!Object.hasOwn(source.counts, status)) continue;
    const n = count(source.counts[status]);
    if (total) requireSummary(n <= (total.counts[status] ?? 0));
    sum += n;
    counts[status] = n;
  }
  requireSummary(sum === observedRows);
  return { observedRows, counts };
}

function validateSummary(site, result) {
  requireSummary(site === 'ppm' || site === 'erp');
  record(result, ['coverage', 'observedRows', 'counts', 'partial'], ['period']);
  requireSummary(result.coverage === 'selection' && typeof result.partial === 'boolean');
  const statuses = Object.keys(sites[site].statuses);
  const safe = { coverage: 'selection', ...group(result, statuses), partial: result.partial };
  if (Object.hasOwn(result, 'period')) {
    const period = result.period;
    record(period, ['from', 'until', 'observedRows', 'counts']);
    requireSummary(period.from === week.from && period.until === week.until);
    safe.period = { ...week, ...group(period, statuses, safe) };
  }
  return safe;
}

function projection(site, summary) {
  const { slot, terms, statuses, purpose, date } = sites[site];
  // The dated grant replaces the selection counts. Never expose a total
  // from which the caller could infer observations outside the approved week.
  const dated = Object.hasOwn(summary, 'period');
  const selected = dated ? summary.period : summary;
  const row = { coverage: 'selection', partial: summary.partial, observedRows: selected.observedRows };
  const text = { type: 'string', required: true };
  const integer = { type: 'integer', required: true, minimum: 0, maximum: limits.rows };
  const fields = { coverage: text, partial: { type: 'boolean', required: true }, observedRows: integer };
  for (const [label, name] of Object.entries(statuses)) {
    fields[name] = integer;
    row[name] = selected.counts[label] ?? 0;
  }
  const approved = [...Object.keys(fields), 'from', 'until'];
  if (dated) {
    Object.assign(row, week);
    Object.assign(fields, { from: text, until: text });
  }
  const scope = '仅本次所选，非全量。Selection only. partial=分页/pages.';
  const period = dated ? ' ' + date + ' [' + week.from + ', ' + week.until + ')' : '';
  const tool = {
    name: toolName, purpose: purpose + ' ' + scope + period,
    terms: [...terms, ...Object.keys(statuses), '网页', '汇总', '统计', '状态', 'summary', 'status', 'counts'],
    inputs: {}, output: { fields, expose: Object.keys(fields) },
  };
  const spec = { capabilities: { browser_summary: [toolName] }, tools: [tool] };
  const catalog = index(spec, slot, { [toolName]: approved }, { [toolName]: Object.keys(row) });
  return { slot, catalog, execute: () => row };
}

function openBrowserReader(options) {
  const denied = { code: 'SCOPE_DENIED' };
  if (!options || Object.hasOwn(options, 'continuation') ||
      (Object.hasOwn(options, 'caller') && options.caller !== 'chat')) return denied;
  const { site, result, owner, sessionId, turnId, current, signal, expires, now = Date.now, audit = () => {} } = options;
  if (typeof owner !== 'string' || !/^[0-9a-f]{32}$/.test(owner) ||
      ![sessionId, turnId].every(id => typeof id === 'string' && id.length <= 160 && id.trim()) ||
      !(signal instanceof AbortSignal) || signal.aborted || !Number.isSafeInteger(expires)) return denied;
  function live() {
    try { return current() === true && !signal.aborted && now() < expires; } catch { return false; }
  }
  if (!live()) return denied;
  let view;
  try { view = projection(site, validateSummary(site, result)); } catch { return { code: 'RESULT_MISMATCH' }; }
  const lifetime = new AbortController();
  const binding = { ...view, bindingScope: { owner, slot: view.slot, caller: 'chat' }, expires,
    lifetime: lifetime.signal, revoke: () => lifetime.abort() };
  return openReader({ binding, sessionId, turnId, signal, current: live, now, audit });
}

module.exports = { validateSummary, openBrowserReader, summaryLabels };
