'use strict';

// Device authentication, tickets and Hub row keys stay on the main-process
// side of the worker RPC. Only static failure codes can cross this boundary.
const { isDeepStrictEqual } = require('node:util');
const { fetchWithDeviceAuthRetry } = require('../device-auth-request');
const { parse, contentProblem, preflight } = require('./declaration.cjs');
const { id, version } = require('./mcp-read.schema.json').properties;
const idPattern = new RegExp(id.pattern), versionPattern = new RegExp(version.pattern);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

const statuses = new Set(['AUTH_POLICY_REQUIRED', 'AUTH_REQUIRED', 'SCOPE_DENIED', 'STALE_BINDING',
  'SCHEMA_CHANGED', 'RESULT_MISMATCH', 'REF_EXPIRED', 'REF_CONFLICT', 'REF_REQUIRED', 'INVALID_ARGUMENT', 'UNSUPPORTED', 'LIMIT_EXCEEDED', 'DISABLED', 'UNAVAILABLE']);
function failure(code) { return Object.assign(Error(code), { code }); }
const text = value => typeof value === 'string' && value.trim() === value && value.length > 0 &&
  value.length <= 160 && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(value);
const opaque = value => typeof value === 'string' && /^[A-Za-z0-9_-]{24,128}$/.test(value);

// The Hub must not reflect device proofs or private page identifiers into
// visible fields, even when an upstream string happens to pass schema checks.
function rejectReflection(content, privateValues) {
  const text = JSON.stringify(content);
  if (text && privateValues.some(value => typeof value === 'string' && value.length >= 8 && text.includes(value)))
    throw failure('RESULT_MISMATCH');
}

function create({ identity, request = fetchWithDeviceAuthRetry }) {
  async function send(method, body, signal) {
    const fallback = method === 'call' ? 'OUTCOME_UNKNOWN' : 'UNAVAILABLE';
    let result;
    try {
      const actor = identity();
      const origin = new URL(actor.hub);
      const native = ['open', 'catalog', 'declaration'].includes(method);
      if (!actor.session || (native && !actor.secret) || origin.username || origin.password || origin.pathname !== '/' ||
          origin.search || origin.hash || (origin.protocol !== 'https:' &&
            !(origin.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(origin.hostname))))
        throw failure('SCOPE_DENIED');
      const response = await request(actor, origin.origin + '/api/v1/connector-reads/' + method, {
        method: 'POST', redirect: 'error', credentials: 'omit', noAuthReplay: true,
        signal: AbortSignal.any([signal, AbortSignal.timeout(method === 'close' ? 2500 : 12000)]),
        // As with desktop peer enrollment, the session alone cannot issue
        // a lease. Send the device key solely to the trusted Hub's issuer.
        headers: { 'Content-Type': 'application/json', Accept: 'application/json',
          ...(native ? { 'X-Device-Key': actor.secret } : {}) }, body: JSON.stringify(body),
      });
      if (response.status !== 200 || !/^application\/json(?:;|$)/i.test(response.headers.get('content-type') || '')) {
        await response.body?.cancel?.().catch(() => {});
        if (response.status === 401) throw failure('AUTH_REQUIRED');
        if (response.status === 403) throw failure('SCOPE_DENIED');
        if (response.status === 404 && method === 'resolve') throw failure('AUTH_POLICY_REQUIRED');
        throw Error();
      }
      const parts = [];
      let bytes = 0;
      for await (const chunk of response.body) {
        if ((bytes += chunk.length) > 512 * 1024) throw failure('LIMIT_EXCEEDED');
        parts.push(chunk);
      }
      result = parse(Buffer.concat(parts));
      rejectReflection(result, [actor.session, actor.secret]);
    } catch (error) {
      if (signal.aborted) throw failure('SCOPE_DENIED');
      throw failure(statuses.has(error?.code) ? error.code : fallback);
    }
    signal.throwIfAborted();
    if (result?.ok === true && !Object.hasOwn(result, 'code') && !Object.hasOwn(result, 'error')) return result;
    if (result?.ok !== false) throw failure('RESULT_MISMATCH');
    const code = statuses.has(result?.code) ? result.code : fallback;
    const error = failure(code);
    if (method === 'resolve' && code === 'AUTH_REQUIRED' && result?.providers?.length === 1) {
      const id = result.providers[0]?.provider;
      if (typeof id === 'string' && /^managed:[a-z0-9][a-z0-9_.-]{0,63}$/.test(id)) error.provider = id;
    }
    throw error;
  }

  async function catalog(signal) {
    const { items } = await send('catalog', {}, signal);
    if (!Array.isArray(items) || items.length > 200) throw failure('RESULT_MISMATCH');
    const seen = new Set();
    return items.map(row => {
      if (!text(row?.id) || row.id.length > id.maxLength || !idPattern.test(row.id) || contentProblem(row.id) ||
          !text(row.version) || row.version.length > version.maxLength || !versionPattern.test(row.version) ||
          seen.has(row.id) || !digest(row.definition) || !digest(row.revision)) throw failure('RESULT_MISMATCH');
      seen.add(row.id);
      return { id: row.id, version: row.version, definition: row.definition, revision: row.revision };
    });
  }

  async function publication({ definition, revision }, signal) {
    if (!digest(definition) || !digest(revision)) throw failure('INVALID_ARGUMENT');
    const { declaration } = await send('declaration', { definition, revision }, signal);
    if (!declaration || typeof declaration !== 'object') throw failure('RESULT_MISMATCH');
    const bytes = Buffer.from(JSON.stringify(declaration));
    const { report, spec } = preflight(bytes);
    if (!report.valid || report.definition !== definition || spec.driver !== 'mcp.http/1' ||
        spec.authNeeds.length !== 2 || !spec.authNeeds.includes('organizationHeader') ||
        !spec.authNeeds.includes('userOAuth')) throw failure('RESULT_MISMATCH');
    return { bytes, revision };
  }

  async function resolve({ definition, installationId, spec }, signal) {
    if (spec.driver !== 'mcp.http/1' || !spec.tools.length || spec.tools.length > 8 || Object.keys(spec.tools[0].inputs).length ||
        spec.tools.slice(1).some(tool => !Object.values(tool.inputs).some(input => input.fromRef)) ||
        !spec.authNeeds.includes('organizationHeader') || !spec.authNeeds.includes('userOAuth'))
      throw failure('UNSUPPORTED');
    const { items } = await send('resolve', { definition, installationId }, signal);
    if (!Array.isArray(items) || !items.length || items.length > 64) throw failure('AUTH_POLICY_REQUIRED');
    const seen = new Set();
    const tool = spec.tools[0];
    const candidates = items.filter(item => text(item?.connectionName) && !contentProblem(item.connectionName));
    if (!candidates.length) throw failure('SCOPE_DENIED');
    return candidates.map(item => {
      const { instanceId, revision, policyRevision, reviewRevision, fields, label, environment, connectionName, slot, expiresAt } = item;
      if (![instanceId, revision, policyRevision, reviewRevision, label, environment, connectionName, slot].every(text) ||
          !/^[a-z][a-z0-9_-]{0,47}$/.test(slot) || contentProblem([label, environment, connectionName, slot]) ||
          seen.has(instanceId) || item.tool !== tool.name ||
          !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) throw failure('SCOPE_DENIED');
      rejectReflection([label, environment, connectionName, slot], [instanceId, revision, policyRevision, reviewRevision]);
      // Consent covers the complete declaration. Never drop a missing
      // relationship or combine a single-tool approval with a larger package.
      const related = item.related;
      if (spec.tools.length === 1 ? Object.hasOwn(item, 'related') :
        !related || typeof related !== 'object' || Array.isArray(related) ||
        Object.keys(related).length !== spec.tools.length - 1) throw failure('SCOPE_DENIED');
      const approved = {};
      for (const operation of spec.tools) {
        const name = operation.name;
        const grant = operation === tool ? fields : related[name];
        if (!Array.isArray(grant) || !grant.length || new Set(grant).size !== grant.length ||
            grant.some(k => !operation.output.expose.includes(k))) throw failure('SCOPE_DENIED');
        approved[name] = grant;
      }
      seen.add(instanceId);
      return { instanceId, revision, policyRevision, reviewRevision, slot, tool: tool.name, expiresAt,
        reviewer: 'hub', target: label + ' · ' + environment + ' · ' + connectionName, fields: approved };
    });
  }

  function connect(source, choice) {
    const { definition, installationId } = source;
    const { instanceId, revision, policyRevision, reviewRevision, tool } = choice;
    const { [tool]: fields, ...related } = choice.fields;
    const linked = Object.keys(related).length > 0;
    const pins = { definition, installationId, instanceId, revision, policyRevision, reviewRevision, fields,
      ...(linked ? { related } : {}) };
    async function visible(signal) {
      const items = await resolve(source, signal);
      if (!items.some(item => isDeepStrictEqual(item, choice))) throw failure('STALE_BINDING');
    }
    // A connection is reusable. A proof and its private result references
    // belong exclusively to one native turn, including concurrent chats.
    function turn(sessionId, turnId, lifetime) {
      let proof, expiresAt, closed = false;
      const privateRefs = new Set([instanceId, installationId, policyRevision, reviewRevision, revision]);
      function close() {
        if (closed) return;
        closed = true;
        lifetime.removeEventListener('abort', close);
        if (proof) void send('close', proof, AbortSignal.timeout(2500)).catch(() => {});
        privateRefs.clear();
      }
      function check() {
        if (closed || lifetime.aborted || !Number.isSafeInteger(expiresAt) || Date.now() >= expiresAt)
          throw failure('REF_EXPIRED');
      }
      async function dispatch({ tool: name, args, ref, signal }, valid) {
        try {
          if (closed || lifetime.aborted) throw failure('REF_EXPIRED');
          if (!proof) {
            if (name !== tool || ref !== undefined) throw failure('REF_REQUIRED');
            const opened = await send('open', { ...pins, sessionId, turnId }, signal);
            if (!opaque(opened.ticket)) throw failure('SCOPE_DENIED');
            proof = { ticket: opened.ticket, sessionId, turnId };
            privateRefs.add(opened.ticket);
            expiresAt = opened.expiresAt;
            lifetime.addEventListener('abort', close, { once: true });
          }
          check();
          valid();
          const body = { ...proof, tool: name, ...(ref === undefined ? {} : { ref, args }) };
          const { value } = await send('call', body, signal);
          check();
          if (!opaque(value?.resultRef) || !Array.isArray(value.rows) || value.rows.length > 100 ||
              privateRefs.has(value.resultRef)) throw failure('RESULT_MISMATCH');
          privateRefs.add(value.resultRef);
          for (const row of value.rows) {
            if (row?.ref === undefined) continue;
            if (!opaque(row.ref) || privateRefs.has(row.ref)) throw failure('RESULT_MISMATCH');
            privateRefs.add(row.ref);
            if (row.anchor !== undefined) privateRefs.add(row.anchor);
          }
          rejectReflection(value.rows.map(row => row?.data), [...privateRefs]);
          // Retrieval uses the matching Hub page and never replays a call.
          async function verify(nextSignal) {
            try {
              check();
              const current = await send('result', { ...proof, resultRef: value.resultRef }, nextSignal);
              check();
              if (!isDeepStrictEqual(current.value, value)) throw failure('RESULT_MISMATCH');
            } catch (error) { close(); throw error; }
          }
          return { page: value, verify, close };
        } catch (error) { close(); throw error; }
      }
      return { dispatch, linked, close };
    }
    return Object.freeze({ visible, turn });
  }
  return { catalog, publication, resolve, connect };
}

module.exports = { create };
