'use strict';

// Synthetic, one-port grants only. Chrome checks the manifest independently.
// Neither the caller argument nor a DOM marker proves a user's identity.
const { randomBytes } = require('node:crypto');
// Read the lab's bundled rules, never the temporary extension copy or a
// caller-supplied declaration. The host validates every row independently.
const adapters = require('../extension/adapters.json');

const LIFETIME_MS = 15_000;
const MAX_ROWS = 100;
const PERIOD = { from: '2026-12-14', until: '2026-12-21' };
const SELECTION_KEYS = ['product', 'filter', 'page'];
const DOCUMENT = /^(?:[a-f\d]{32}|[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12})$/i;
const STAMP = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}\/\d{1,16}$/;
const token = () => randomBytes(32).toString('base64url');
const deny = code => ({ ok: false, code });
const matches = (pattern, value) => typeof value === 'string' && pattern.test(value);

function exact(value, names) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
}

function fixtureOrigin(value) {
  if (!matches(/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}$/, value)) return false;
  const port = Number(value.split(':').at(-1));
  return port >= 1024 && port <= 65535;
}

function validBegin(request, origins, policy) {
  const keys = ['op', 'site', 'origin', 'documentId', 'subject', 'fields', 'stamp'];
  if (policy) keys.push('selection');
  if (!exact(request, keys)) return false;
  const { site, origin, documentId, subject, fields, stamp } = request;
  return typeof site === 'string' && Object.hasOwn(adapters, site) && origins[site] === origin &&
    matches(DOCUMENT, documentId) && matches(STAMP, stamp) && ['A', 'B'].includes(subject) &&
    Array.isArray(fields) && fields[0] === 'status' &&
    (fields.length === 1 || (fields.length === 2 && fields[1] === 'date')) &&
    (!policy || (site === 'ppm' && exact(request.selection, SELECTION_KEYS) &&
      policy.accepts(subject, request.selection)));
}

function calendarDay(value) {
  if (!matches(/^[1-9]\d{3}-\d{2}-\d{2}$/, value)) return false;
  const time = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

function count(target, status) {
  target.observedRows++;
  target.counts[status] = (target.counts[status] || 0) + 1;
}

function project(scope, view, policy, orders) {
  const viewKeys = ['ok', 'subject', 'stamp', 'partial', 'rows'];
  if (policy) viewKeys.push('selection');
  if (!exact(view, viewKeys) || view.ok !== true ||
      typeof view.partial !== 'boolean' || !Array.isArray(view.rows)) return deny('SCHEMA_CHANGED');
  if (view.subject !== scope.subject || view.stamp !== scope.stamp) return deny('STALE_BINDING');
  if (view.rows.length > MAX_ROWS) return deny('LIMIT_EXCEEDED');
  if (policy && (!exact(view.selection, SELECTION_KEYS) ||
      !SELECTION_KEYS.every(key => scope.selection[key] === view.selection[key]))) return deny('STALE_BINDING');

  // There is no evidence for site-wide coverage, even without a paging marker.
  const result = { coverage: 'selection', observedRows: 0, counts: {}, partial: view.partial };
  if (scope.dated) result.period = { ...PERIOD, observedRows: 0, counts: {} };
  const keys = scope.dated ? ['id', 'status', 'date'] : ['id', 'status'];
  const { idPrefix } = adapters[scope.site];
  const statuses = policy ? policy.statuses : adapters[scope.site].statuses;
  const seen = new Set();
  for (const row of view.rows) {
    if (!exact(row, keys)) return deny('SCOPE_DENIED');
    if (typeof row.id !== 'string' || !row.id.startsWith(idPrefix) ||
        !/^[1-9]\d{0,8}$/.test(row.id.slice(idPrefix.length)) ||
        !statuses.includes(row.status) || (scope.dated && !calendarDay(row.date))) return deny('SCHEMA_CHANGED');
    if (seen.has(row.id)) return deny('AMBIGUOUS_TARGET');
    seen.add(row.id);
    count(result, row.status);
    if (scope.dated && row.date >= PERIOD.from && row.date < PERIOD.until) count(result.period, row.status);
  }
  // Only the offline fixtures have an independent entitlement ledger. Never
  // accept a page's claims about which rows this account is allowed to see.
  if (policy && !policy.accepts(scope.subject, scope.selection, view.rows, view.partial, scope.dated))
    return deny('SCOPE_DENIED');
  if (orders && !orders.acceptsOrders(scope.subject, view.rows, view.partial, scope.dated))
    return deny('SCOPE_DENIED');
  return { ok: true, result };
}

function createGrant(caller, env, now = () => performance.now()) {
  if (![undefined, '0', '1'].includes(env.SW_BROWSER_PILOT) ||
      ![undefined, '0', '1'].includes(env.SW_BROWSER_ACCEPTANCE)) return null;
  const pilot = env.SW_BROWSER_PILOT === '1';
  const acceptance = env.SW_BROWSER_ACCEPTANCE === '1';
  if (pilot && acceptance) return null;
  const reviewSite = env.SW_BROWSER_REVIEW_SITE;
  const reviewDate = env.SW_BROWSER_REVIEW_DATED;
  if ((reviewSite !== undefined || reviewDate !== undefined) &&
      (pilot || acceptance || !['ppm', 'erp'].includes(reviewSite) || !['0', '1'].includes(reviewDate))) return null;
  const pilotSite = env.SW_BROWSER_PILOT_SITE;
  if (pilot && (typeof pilotSite !== 'string' || !Object.hasOwn(adapters, pilotSite))) return null;
  const id = env.SW_P0_EXTENSION_ID;
  if (!matches(/^[a-p]{32}$/, id) || caller !== 'chrome-extension://' + id + '/') return null;
  let origins;
  try { origins = JSON.parse(env.SW_P0_ORIGINS); } catch { return null; }
  if (!exact(adapters, ['ppm', 'erp']) || !exact(origins, Object.keys(adapters)) ||
      !fixtureOrigin(origins.ppm) || !fixtureOrigin(origins.erp) || origins.ppm === origins.erp) return null;

  const policy = (acceptance || (pilot && pilotSite === 'ppm') || reviewSite === 'ppm') ? require('../extension/selection.cjs') : null;
  const orders = ((pilot && pilotSite === 'erp') || reviewSite === 'erp') ? require('../extension/selection.cjs') : null;
  const deadline = now() + LIFETIME_MS;
  let stage = 'begin';
  let scope, challenge, receipt, pending, ticket, destination;

  function close(reply) {
    stage = 'closed';
    scope = challenge = receipt = pending = ticket = destination = undefined;
    return reply;
  }

  function receive(request) {
    if (stage === 'closed') return deny('STALE_BINDING');
    if (now() >= deadline) return close(deny('REF_EXPIRED'));
    if (request?.op === 'cancel' && exact(request, ['op'])) return close({ ok: true });
    if (request?.op !== stage) return close(deny('SCOPE_DENIED'));
    if (stage === 'begin') {
      if (!validBegin(request, origins, policy) || (pilot && request.site !== pilotSite)) return close(deny('SCOPE_DENIED'));
      if (reviewSite && (reviewSite !== request.site || (reviewDate === '0' && request.fields.length > 1)))
        return close(deny('SCOPE_DENIED'));
      const { site, documentId, subject, stamp, fields } = request;
      scope = { site, documentId, subject, stamp, dated: fields.length === 2 };
      if (policy) scope.selection = { ...request.selection };
      challenge = token();
      stage = 'prepare';
      return { ok: true, challenge };
    }
    if (stage === 'prepare') {
      if (!exact(request, ['op', 'challenge', 'view']) || request.challenge !== challenge)
        return close(deny('SCOPE_DENIED'));
      const projection = project(scope, request.view, policy, orders);
      if (!projection.ok) return close(projection);
      // Drop the raw view. Only the pilot needs the synthetic account.
      if (pilot) destination = { site: scope.site, subject: scope.subject };
      pending = projection;
      scope = challenge = undefined;
      receipt = token();
      stage = 'commit';
      return { ok: true, receipt };
    }
    if (stage === 'commit') {
      if (!exact(request, ['op', 'receipt']) || request.receipt !== receipt) return close(deny('SCOPE_DENIED'));
      if (!pilot) return close(pending);
      receipt = undefined;
      stage = 'deliver';
      ticket = token();
      return { ...structuredClone(pending), ticket };
    }
    // A pilot commit is still a local preview. A separate single-use ticket
    // permits desktop delivery only after the popup's final document check.
    if (!exact(request, ['op', 'ticket']) || request.ticket !== ticket) return close(deny('SCOPE_DENIED'));
    return close({ delivery: { ...destination, result: pending.result } });
  }

  return { receive, close, pilot, get closed() { return stage === 'closed'; } };
}

module.exports = { createGrant, LIFETIME_MS };
