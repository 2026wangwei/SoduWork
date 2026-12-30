'use strict';

// Only the host can supply a cursor or resolve a row reference. Reject
// alternate query parameters and never follow links from a provider.
function reject(code = 'RESULT_MISMATCH') { throw Object.assign(Error(code), { code }); }

function record(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ![null, Object.prototype].includes(Object.getPrototypeOf(value)) ||
      value.error || value.errors || value.errorMessages || value.ok === false || value.status === 'error') reject();
  return value;
}

function token(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9._~+/=%-]{1,4096}$/.test(value)) reject();
  return value;
}

function page(request, result, { items, key, size, entry }, next) {
  const list = result[items];
  if (!Array.isArray(list) || (next !== undefined && (!list.length || token(next) === request.cursor))) reject();
  if (list.length > size) reject('LIMIT_EXCEEDED');
  const seen = new Set(), rows = [];
  for (const item of list) {
    const row = entry(record(item));
    if (seen.has(row[key])) reject();
    seen.add(row[key]);
    rows.push({ ...row, position: rows.length + 1 });
  }
  return { raw: { [items]: rows }, ...(next === undefined ? {} : { next }) };
}

// Compare calendar fields independently of the offset. Keep the day shown
// by the source, even if converting to UTC would cross midnight.
function updatedDate(value) {
  if (typeof value !== 'string' ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)$/.test(value)) reject();
  const stamp = value.slice(0, 19);
  const time = Date.parse(stamp + 'Z');
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 19) !== stamp) reject();
  return stamp.slice(0, 10);
}

module.exports = { reject, record, token, page, updatedDate };
