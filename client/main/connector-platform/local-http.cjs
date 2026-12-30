'use strict';

const https = require('node:https');
const { publicLookup } = require('../package-media-request.cjs');
const { parse, byteLimit } = require('./declaration.cjs');

function failure(code) { return Object.assign(Error(code), { code }); }
function validCredential(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9._~+/-]{8,4096}={0,2}$/.test(value);
}

// Only request-scoped SSE is accepted. Ignore comments and transient
// notifications, and require exactly one final response before EOF.
function eventStream(bytes) {
  const lines = new TextDecoder('utf-8', { fatal: true }).decode(bytes).split(/\r\n|\r|\n/, 8193);
  if (lines.length > 8192) throw new RangeError();
  const malformed = () => { throw new SyntaxError(); };
  let data = [], count = 0, message;
  for (const line of lines.slice(0, -1)) {
    if (line.startsWith(':')) continue;
    if (line) {
      const colon = line.indexOf(':');
      const field = colon < 0 ? line : line.slice(0, colon);
      const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
      if (field === 'data') data.push(value);
      continue;
    }
    if (!data.length) continue;
    if (message || ++count > 128) malformed();
    const item = parse(Buffer.from(data.join('\n')));
    data = [];
    if (item?.jsonrpc !== '2.0') malformed();
    if (Object.hasOwn(item, 'method')) {
      if (!['notifications/progress', 'notifications/message'].includes(item.method) ||
          ['id', 'result', 'error'].some(field => Object.hasOwn(item, field))) malformed();
      continue;
    }
    message = item;
  }
  if (!message || data.length || lines.at(-1)) malformed();
  return message;
}

async function body(response, rpc) {
  const status = response.statusCode;
  if (status === 401) throw failure('AUTH_REQUIRED');
  if (status === 403 || (status >= 300 && status < 400)) throw failure('SCOPE_DENIED');
  const rpcError = rpc && [400, 404].includes(status);
  if (status !== 200 && !rpcError) throw failure('OUTCOME_UNKNOWN');
  const type = response.headers['content-type'] || '';
  const encoding = response.headers['content-encoding'];
  const length = response.headers['content-length'];
  const media = /^(application\/json|text\/event-stream)(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.exec(type)?.[1].toLowerCase();
  const stream = media === 'text/event-stream';
  if (!media || (stream && (!rpc || rpcError)) ||
      (response.headersDistinct?.['content-type']?.length ?? 1) !== 1 ||
      (encoding !== undefined && encoding !== 'identity')) throw failure('SCHEMA_CHANGED');
  if (length !== undefined && (!/^[0-9]+$/.test(length) || Number(length) > byteLimit))
    throw failure('LIMIT_EXCEEDED');
  const chunks = [];
  let size = 0;
  for await (const chunk of response) {
    if ((size += chunk.length) > byteLimit) throw failure('LIMIT_EXCEEDED');
    chunks.push(chunk);
  }
  if (!response.complete || (length !== undefined && size !== Number(length))) throw failure('OUTCOME_UNKNOWN');
  let value;
  try { value = (stream ? eventStream : parse)(Buffer.concat(chunks)); }
  catch (error) { throw failure(error instanceof RangeError ? 'LIMIT_EXCEEDED' : 'SCHEMA_CHANGED'); }
  if (rpcError) {
    if (value?.jsonrpc === '2.0' && !Object.hasOwn(value, 'result') &&
        [-32021, -32022, -32601].includes(value.error?.code)) throw failure('UNSUPPORTED');
    throw failure('SCHEMA_CHANGED');
  }
  return value;
}

function reflected(data, key) {
  const text = JSON.stringify(data);
  return text.includes(key) || text.includes(encodeURIComponent(key)) ||
    text.includes(Buffer.from(key).toString('base64')) || text.includes(Buffer.from(key).toString('base64url'));
}

// A read has one deadline across all exchanges. The driver receives only
// the method permitted for this binding, with a fixed target and no key.
function session({ approved, signal, guard, credential }) {
  let sent = false;
  async function exchange(url, request, route) {
    guard();
    if (signal.aborted || sent) throw failure('SCOPE_DENIED');
    const rpc = !!request;
    const business = !rpc || request.method === 'tools/call';
    const payload = rpc ? JSON.stringify(request) : undefined;
    if (rpc && Buffer.byteLength(payload) > byteLimit) throw failure('LIMIT_EXCEEDED');
    const headers = rpc ? { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json', ...route }
      : { Accept: 'application/json' };
    let response, key, dispatched = false;
    try {
      response = await new Promise((resolve, reject) => {
        const req = https.request(url, {
          method: rpc ? 'POST' : 'GET', agent: false, lookup: publicLookup, rejectUnauthorized: true, signal,
          headers: { ...headers, 'Accept-Encoding': 'identity' },
        }, resolve);
        req.on('error', reject);
        // Neither credential nor body leaves the process until this exact
        // connection has completed public DNS, TLS and live consent checks.
        req.once('socket', socket => socket.once('secureConnect', () => {
          try {
            if (!socket.authorized || signal.aborted) throw failure('SCOPE_DENIED');
            guard();
            key = typeof credential === 'function' ? credential() : credential;
            if (!validCredential(key)) throw failure('AUTH_REQUIRED');
            if (signal.aborted) throw failure('SCOPE_DENIED');
            guard();
            req.setHeader('Authorization', 'Bearer ' + key);
            dispatched = true;
            if (business) sent = true;
            req.end(payload);
          } catch (error) {
            reject(error);
            req.destroy();
          }
        }));
      });
      if (!dispatched || signal.aborted) throw failure('SCOPE_DENIED');
      guard();
      const raw = await body(response, rpc);
      guard();
      if (signal.aborted) throw failure('SCOPE_DENIED');
      if (reflected(raw, key)) throw failure('RESULT_MISMATCH');
      return raw;
    } finally {
      response?.destroy();
    }
  }

  function get(path, query) {
    const url = new URL(path, approved.target);
    if (url.origin !== approved.target || url.pathname !== path) throw failure('SCOPE_DENIED');
    url.search = query.toString();
    return exchange(url);
  }
  const methods = ['server/discover', 'tools/list', 'tools/call'];
  let next = 0;
  function post({ request, headers }) {
    const business = request.method === 'tools/call';
    if (next >= methods.length || request.method !== methods[next++] ||
        (business && (headers['Mcp-Name'] !== approved.tool || request.params.name !== approved.tool)) ||
        (!business && Object.keys(headers).length !== 2) ||
        headers['Mcp-Method'] !== request.method || headers['MCP-Protocol-Version'] !== approved.mcp.protocolVersion ||
        Object.keys(headers).some(name => !['Mcp-Method', 'Mcp-Name', 'MCP-Protocol-Version'].includes(name) &&
          !approved.mcp.mirrors.some(item => name === 'Mcp-Param-' + item.suffix))) throw failure('SCOPE_DENIED');
    return exchange(new URL(approved.target), request, headers);
  }
  return { methods: approved.mcp ? { post } : { get }, sent: () => sent };
}

module.exports = { session, validCredential };
