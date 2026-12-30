'use strict';

const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual, types: { isProxy } } = require('node:util');
const { query, search } = require('./read-index.cjs');
const { describe, argumentsFor, project, projected } = require('./read-contract.cjs');

const limits = Object.freeze({ turnMs: 120000, operationMs: 15000, operations: 48, calls: 8,
  pages: 8, rows: 100, responseBytes: 1024 * 1024, publishedBytes: 256 * 1024 });
const actions = new Map([
  ['REF_EXPIRED', 'requery'], ['SCHEMA_CHANGED', 'rediscover'], ['STALE_BINDING', 'rediscover'],
  ['AUTH_REQUIRED', 'interact'], ['AUTH_POLICY_REQUIRED', 'interact'], ['UNAVAILABLE', 'stop'], ['AMBIGUOUS_TARGET', 'interact'],
  ...['INVALID_ARGUMENT', 'REF_CONFLICT', 'REF_REQUIRED', 'RESULT_MISMATCH', 'LIMIT_EXCEEDED',
    'SCOPE_DENIED', 'UNSUPPORTED', 'OUTCOME_UNKNOWN'].map(code => [code, 'stop']),
]);

function reject(code) { throw Object.assign(Error(code), { code }); }
function failure(code) {
  if (!actions.has(code)) code = 'SCOPE_DENIED';
  return { ok: false, code, action: actions.get(code) };
}

function record(value, keys, code = 'INVALID_ARGUMENT') {
  if (!value || typeof value !== 'object' || isProxy(value) ||
      ![null, Object.prototype].includes(Object.getPrototypeOf(value))) reject(code);
  for (const name of Reflect.ownKeys(value)) {
    const property = Object.getOwnPropertyDescriptor(value, name);
    if (!keys.includes(name) || !property.enumerable || !Object.hasOwn(property, 'value')) reject(code);
  }
}

// Private driver envelope. Never merge transport metadata into business rows.
function unpack(value, previous) {
  const mismatch = 'RESULT_MISMATCH';
  record(value, ['raw', 'next'], mismatch);
  if (!Object.hasOwn(value, 'raw')) reject(mismatch);
  const next = Object.hasOwn(value, 'next') ? value.next : undefined;
  if (next !== undefined && (typeof next !== 'string' || !/^[!-~]{1,4096}$/.test(next) || next === previous))
    reject(mismatch);
  const overhead = Buffer.byteLength(JSON.stringify({ raw: 0, next })) - 1;
  return { raw: value.raw, next, overhead };
}

// Stop waiting for a driver which cannot cancel. Never publish its late reply.
function bounded(start, signal) {
  if (signal.aborted) reject('SCOPE_DENIED');
  return new Promise((resolve, rejectPromise) => {
    const abort = () => rejectPromise(Error('Cancelled'));
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve().then(() => {
      signal.throwIfAborted();
      return start();
    }).then(resolve, rejectPromise).finally(() => signal.removeEventListener('abort', abort));
  });
}

function openReader({ binding, sessionId, turnId, signal, current, now, audit, continuation }) {
  const { catalog, slot, bindingScope, lifetime, expires, verify, execute, proxy, pagedTool } = binding;
  const deadline = Math.min(expires, now() + limits.turnMs);
  const controller = new AbortController();
  const active = AbortSignal.any([signal, controller.signal, lifetime]);
  const pages = new Map(), references = new Map();
  const cursors = new Map(), privateValues = new Set();
  const channel = proxy?.turn(sessionId, turnId, active);
  const history = channel?.linked ? continuation?.begin(binding, deadline, now) : undefined;
  const queries = new Map();
  const callLimit = channel && !channel.linked ? 1 : limits.calls;
  let busy = false;
  const cleanup = () => controller.abort();
  const timer = setTimeout(cleanup, Math.max(0, deadline - now())).unref();
  active.addEventListener('abort', () => {
    clearTimeout(timer);
    queries.clear();
    cursors.clear();
    privateValues.clear();
    pages.clear();
    references.clear();
  }, { once: true });

  let operations = 0, calls = 0, bytes = 0;
  function check() {
    if (active.aborted || now() >= deadline || !current()) { cleanup(); reject('SCOPE_DENIED'); }
  }

  function target(input) {
    if (input.slot !== slot || !catalog.has(input.tool)) reject('SCOPE_DENIED');
    return catalog.get(input.tool);
  }

  function sourceFor(row, request) {
    if (!Object.hasOwn(request, 'ref')) return;
    const ref = request.ref;
    if (typeof ref !== 'string' || !ref.startsWith('row_')) reject('REF_CONFLICT');
    const source = references.get(ref);
    const trace = source?.trace || history?.find(ref);
    if (!source && !trace) reject('REF_EXPIRED');
    const links = source?.links || catalog.get(trace.tool)?.links;
    if (!links?.some(link => link.tool === row.tool.name && row.tool.inputs[link.parameter]?.fromRef))
      reject('REF_CONFLICT');
    return source || { trace };
  }

  // Count every successful delivery, including repeated page lookups. The
  // caller must never receive a partial page or a reference to a refused page.
  function charge(value) {
    const size = Buffer.byteLength(JSON.stringify({ ok: true, value }));
    if (bytes + size > limits.publishedBytes) reject('LIMIT_EXCEEDED');
    bytes += size;
  }

  // A later page or related read may reflect even a spent token. Recheck
  // cached pages as well, since the token may have been learned afterwards.
  function screen(rows) {
    if (!privateValues.size) return;
    for (const { data } of rows) {
      for (const value of Object.values(data)) {
        for (const secret of privateValues) if (String(value).includes(secret)) reject('RESULT_MISMATCH');
      }
    }
  }

  function publish(row, { data, remote, next }, args, parent) {
    const resultRef = 'page_' + randomUUID();
    // Later details can echo a sibling key as ordinary display text.
    if (row.tool.name === pagedTool) {
      for (const { key } of data) if (typeof key === 'string' && key.length >= 10) privateValues.add(key);
    }
    screen(data);
    const rows = data.map(item => item.key === undefined ? { data: item.data }
      : { data: item.data, ref: 'row_' + randomUUID() });
    const page = { rows, resultRef };
    if (next !== undefined) page.next = 'cursor_' + randomUUID();
    check();
    if (pages.size >= limits.pages) reject('LIMIT_EXCEEDED');
    charge(page);
    if (next !== undefined) cursors.set(page.next, { args, next });
    for (const [i, item] of rows.entries()) {
      if (!item.ref) continue;
      const trace = data[i].anchor && { tool: row.tool.name, args, parent, anchor: data[i].anchor,
        filterState: history?.observed(row.tool, args, data[i]) };
      references.set(item.ref, { key: data[i].key, links: row.links, trace });
      if (trace && row.links.length && history) history.keep(item.ref, trace);
    }
    pages.set(resultRef, { page, row, remote });
    return structuredClone(page);
  }

  async function invoke(method, input) {
    const operationId = randomUUID();
    const started = now();
    let tool, sent = 0, reply, ownsDispatch = false, priorRef, cursor;
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(), limits.operationMs).unref();
    const operation = AbortSignal.any([active, abort.signal]);
    const valid = () => {
      check();
      if (priorRef && !history.find(priorRef)) reject('REF_EXPIRED');
      if (abort.signal.aborted || now() - started >= limits.operationMs) reject('LIMIT_EXCEEDED');
    };
    async function permitted(phase) {
      valid();
      if (!verify) return;
      // This check belongs to the execution authority, including on cache hits.
      const granted = await bounded(() => verify({ ...bindingScope, sessionId, turnId, operationId,
        tool, phase, signal: operation }), operation);
      valid();
      if (granted !== true) { cleanup(); reject('SCOPE_DENIED'); }
    }

    async function read(row, args, ref, refresh = false) {
      tool = row.tool.name;
      // Deduplicate by the current lease's parent and validated filters.
      // An old alias never goes to the Hub. It can only locate a row
      // after all the same parent queries succeed on this fresh lease.
      const queryKey = channel && JSON.stringify([tool, ref, Object.entries(args)
        .map(([name, value]) => [name, Array.isArray(value) ? [...value].sort() : value])]);
      if (channel && queries.has(queryKey)) {
        if (refresh) return queries.get(queryKey);
        reject('LIMIT_EXCEEDED');
      }
      if (calls >= callLimit) reject('LIMIT_EXCEEDED');
      await permitted('dispatch');
      const response = await bounded(() => {
        valid();
        if (calls >= callLimit) reject('LIMIT_EXCEEDED');
        calls++;
        sent++;
        const request = { ...bindingScope, sessionId, turnId, operationId, tool, args, signal: operation };
        if (cursor !== undefined) request.cursor = cursor;
        return channel ? channel.dispatch({ ...request, ref }, valid) : execute(request, valid);
      }, operation);
      valid();
      const { raw, next, overhead } = tool === pagedTool ? unpack(response, cursor) : { raw: response, overhead: 0 };
      if (next !== undefined) {
        privateValues.add(next);
        privateValues.add(encodeURIComponent(next));
        privateValues.add(Buffer.from(next).toString('base64'));
        privateValues.add(Buffer.from(next).toString('base64url'));
      }
      const data = channel ? projected(row.tool, row.fields, raw.page, limits.rows, channel.linked, args)
        : project(row.tool, row.fields, args, raw, { maxRows: limits.rows, maxBytes: limits.responseBytes - overhead });
      await permitted('publish');
      valid();
      const result = { data, remote: channel ? raw : undefined, next };
      if (channel) queries.set(queryKey, result);
      return result;
    }

    async function refreshKey(trace, alias) {
      if (!trace || trace.filterState === undefined || !channel?.linked || !history?.find(alias)) reject('REF_EXPIRED');
      const parent = trace.parent ? await refreshKey(trace.parent, alias) : undefined;
      const row = catalog.get(trace.tool);
      const { data } = await read(row, trace.args, parent, true);
      const fresh = data.find(item => item.anchor === trace.anchor);
      if (!fresh || !history.find(alias)) reject('REF_EXPIRED');
      if (history.observed(row.tool, trace.args, fresh) !== trace.filterState) reject('RESULT_MISMATCH');
      return fresh.key;
    }

    try {
      valid();
      if (++operations > limits.operations) reject('LIMIT_EXCEEDED');
      let value;
      if (method === 'search') {
        const text = query(input);
        if (!text) reject('INVALID_ARGUMENT');
        if (proxy) await bounded(() => proxy.visible(operation), operation);
        value = search(catalog, text);
      } else if (method === 'result') {
        if (typeof input !== 'string' || !input.startsWith('page_')) reject('REF_CONFLICT');
        const cached = pages.get(input);
        if (!cached) reject('REF_EXPIRED');
        tool = cached.row.tool.name;
        if (channel) {
          if (busy) reject('LIMIT_EXCEEDED');
          ownsDispatch = busy = true;
        }
        await permitted('result');
        if (cached.remote) {
          await bounded(() => cached.remote.verify(operation), operation);
          await permitted('publish');
        }
        valid();
        screen(cached.page.rows);
        value = structuredClone(cached.page);
      } else if (method === 'describe') {
        record(input, ['slot', 'tool']);
        const row = target(input);
        tool = row.tool.name;
        if (proxy) await bounded(() => proxy.visible(operation), operation);
        value = { ...row.summary, ...describe(row.tool, row.fields, row.links) };
      } else {
        record(input, ['slot', 'tool', 'args', 'ref', 'cursor']);
        const row = target(input);
        tool = row.tool.name;
        const paging = Object.hasOwn(input, 'cursor');
        if (paging && (tool !== pagedTool || Object.hasOwn(input, 'ref') ||
            typeof input.cursor !== 'string' || !input.cursor.startsWith('cursor_'))) reject('REF_CONFLICT');
        if (!Object.hasOwn(input, 'args')) reject('INVALID_ARGUMENT');
        const source = sourceFor(row, input);
        // Validate and copy all caller input before a possible parent refresh.
        const args = argumentsFor(row.tool, input.args, channel ? source : source?.key, !!channel);
        if (paging) {
          // Each reader has one binding, one slot and at most one paged tool.
          // Claim synchronously before any authorization or execution await.
          const saved = cursors.get(input.cursor);
          if (!saved) reject('REF_EXPIRED');
          if (!isDeepStrictEqual(saved.args, args)) reject('REF_CONFLICT');
          cursors.delete(input.cursor);
          cursor = saved.next;
        }
        if (channel) {
          if (busy) reject('LIMIT_EXCEEDED');
          ownsDispatch = busy = true;
        }
        if (channel && source && source.key === undefined) priorRef = input.ref;
        const ref = channel && source ? source.key ?? await refreshKey(source.trace, priorRef) : undefined;
        const result = await read(row, args, ref);
        value = publish(row, result, args, source?.trace);
      }
      valid();
      if (method !== 'call') charge(value);
      reply = { ok: true, value };
    } catch (error) {
      let code = sent ? 'OUTCOME_UNKNOWN' : 'SCOPE_DENIED';
      if (active.aborted) code = 'SCOPE_DENIED';
      else if (abort.signal.aborted) code = 'LIMIT_EXCEEDED';
      else if (actions.has(error?.code)) code = error.code;
      if (ownsDispatch && (sent > 0 || method === 'result')) {
        channel.close();
        if (history) history.forget();
      }
      if (['SCHEMA_CHANGED', 'STALE_BINDING', 'AUTH_REQUIRED', 'AUTH_POLICY_REQUIRED'].includes(code)) binding.revoke();
      reply = failure(code);
    } finally {
      if (ownsDispatch) busy = false;
      clearTimeout(timeout);
      abort.abort();
    }
    try {
      audit?.({ operationId, method, tool, elapsedMs: Math.max(0, now() - started), sent, code: reply.code || 'OK' });
    } catch { /* Diagnostics never decide whether a call is authorized. */ }
    return reply;
  }

  const reader = Object.freeze({
    search: text => invoke('search', text),
    describe: target => invoke('describe', target),
    call: request => invoke('call', request),
    result: ref => invoke('result', ref),
  });
  return { reader, cleanup };
}

module.exports = { openReader, limits };
