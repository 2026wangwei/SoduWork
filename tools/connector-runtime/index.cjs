'use strict';

// Server-side only. The caller owns the saved connection and the decision to
// call a tool. A web request may supply validated business values, never this config.
const { execFile, spawn } = require('node:child_process');
const path = require('node:path');
const { TextDecoder, types } = require('node:util');
const registry = require('./drivers.json');

const MAX_REQUEST = 1024 * 1024;
const MAX_RESPONSE = 4 * MAX_REQUEST;
const TIMEOUT = 60_000;
const worker = ['-I', '-B', path.join(__dirname, 'worker.py')];
const messages = {
  CLOSED: 'Connector closed.',
  INVALID_REQUEST: 'Invalid connector request or configuration.',
  NOT_ALLOWED: 'Operation denied by the database or filesystem.',
  OUTCOME_UNKNOWN: 'Check the database before retrying. The operation may have completed.',
  FAILED: 'Connector unavailable or operation failed.',
};

class ConnectorError extends Error {
  constructor(code) {
    super(messages[code]);
    this.name = 'ConnectorError';
    this.code = code;
  }
}

function requireValid(condition) {
  if (!condition) throw new ConnectorError('INVALID_REQUEST');
}

function record(value) {
  return value !== null && typeof value === 'object' &&
    [null, Object.prototype].includes(Object.getPrototypeOf(value));
}

// Reject lossy JSON (undefined predicates, nonfinite numbers, getters, holes)
// before sending anything. Capture the connection and each call synchronously.
function snapshot(value) {
  let remaining = MAX_REQUEST;
  function copy(item, depth) {
    requireValid(depth < 32 && --remaining >= 0);
    if (item === null || typeof item === 'boolean') return item;
    if (typeof item === 'number') {
      requireValid(Number.isFinite(item) && (!Number.isInteger(item) || Number.isSafeInteger(item)));
      return item;
    }
    if (typeof item === 'string') {
      remaining -= item.length;
      requireValid(remaining >= 0);
      return item;
    }
    // Reflecting a proxy can run caller code and hide settings or predicates.
    requireValid(!types.isProxy(item));
    const array = Array.isArray(item);
    requireValid(array || record(item));
    const keys = Reflect.ownKeys(item);
    if (array) requireValid(keys.length === item.length + 1);
    const result = array ? [] : Object.create(null);
    for (const key of keys) {
      if (array && key === 'length') continue;
      requireValid(typeof key === 'string' && (!array || key === String(result.length)));
      const field = Object.getOwnPropertyDescriptor(item, key);
      requireValid(field?.enumerable && Object.hasOwn(field, 'value'));
      remaining -= key.length;
      result[key] = copy(field.value, depth + 1);
    }
    return result;
  }
  try { return copy(value, 0); }
  catch { throw new ConnectorError('INVALID_REQUEST'); }
}

function workerOptions() {
  const env = { PATH: process.env.PATH || '' };
  if (process.platform === 'win32') env.SystemRoot = process.env.SystemRoot;
  return { cwd: __dirname, env, shell: false, windowsHide: true };
}

function callRequest(tool, args) {
  requireValid(typeof tool === 'string' && /^[a-z][a-z0-9_]{0,119}$/.test(tool));
  const input = snapshot(args);
  requireValid(record(input));
  return { action: 'call', tool, arguments: input };
}

function run(python, request) {
  const input = JSON.stringify(request);
  requireValid(Buffer.byteLength(input) <= MAX_REQUEST);
  const writing = request.action === 'autocommit' || (request.action === 'call' && request.tool === 'database_change');
  const lost = () => new ConnectorError(writing ? 'OUTCOME_UNKNOWN' : 'FAILED');
  return new Promise((resolve, reject) => {
    // A single request per process. Neither argv nor environment carries credentials.
    try {
      const child = execFile(python, worker, {
        ...workerOptions(), encoding: 'buffer', maxBuffer: MAX_RESPONSE, timeout: TIMEOUT, killSignal: 'SIGKILL',
      }, (error, stdout) => {
        if (error) {
          const neverStarted = ['ENOENT', 'EACCES', 'ENOEXEC'].includes(error.code);
          return reject(neverStarted ? new ConnectorError('FAILED') : lost());
        }
        try {
          const reply = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(stdout));
          if (reply?.ok === true && Object.hasOwn(reply, 'value')) return resolve(reply.value);
          if (reply?.ok === false && typeof reply.code === 'string' && Object.hasOwn(messages, reply.code))
            return reject(new ConnectorError(reply.code));
        } catch { /* Never forward malformed output or driver diagnostics. */ }
        reject(lost());
      });
      // The exit callback also covers a worker that closes its pipe early.
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    } catch { reject(new ConnectorError('FAILED')); }
  });
}

// One child per transaction, one in-flight frame at a time. Only the initial
// message contains the connection. Failed sessions are never resumed or replayed.
async function begin(python, connection, sessions) {
  let child;
  try {
    child = spawn(python, [...worker, '--transaction'], {
      ...workerOptions(), stdio: ['pipe', 'pipe', 'ignore'],
    });
  } catch { throw new ConnectorError('FAILED'); }

  let seq = 0, queued = 0, pending, timer, closed = false, ending = false;
  let tail = Promise.resolve();
  function stop(error) {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    child.stdin.end(); // EOF releases any uncommitted transaction.
    const kill = setTimeout(() => child.kill('SIGKILL'), 1000);
    kill.unref();
    child.once('close', () => clearTimeout(kill));
    if (pending) pending.reject(error);
    pending = undefined;
  }
  function lost() {
    stop(new ConnectorError(pending?.action === 'commit' ? 'OUTCOME_UNKNOWN' : 'FAILED'));
  }
  // A connection owns only its own children. Closing the private pipe makes
  // the worker roll back. Wait for process exit before reporting close().
  sessions.set(lost, new Promise(resolve => child.once('close', () => {
    sessions.delete(lost);
    resolve();
  })));
  child.on('error', lost);
  child.on('close', lost);
  child.stdin.on('error', lost);
  child.stdout.on('error', lost);
  child.stdout.on('data', chunk => {
    if (!pending || (pending.bytes += chunk.length) > MAX_RESPONSE + 1) return lost();
    const end = chunk.indexOf(10);
    pending.chunks.push(chunk);
    if (end < 0) return;
    if (end !== chunk.length - 1) return lost();
    let reply;
    try {
      const bytes = Buffer.concat(pending.chunks);
      reply = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch { return lost(); }
    if (reply?.seq !== pending.seq) return lost();
    if (reply.ok === false && typeof reply.code === 'string' && Object.hasOwn(messages, reply.code))
      return stop(new ConnectorError(reply.code));
    if (reply.ok !== true || !Object.hasOwn(reply, 'value') ||
        (pending.action !== 'call' && reply.value !== null)) return lost();
    const { action, resolve } = pending;
    pending = undefined;
    clearTimeout(timer);
    if (action === 'commit' || action === 'rollback') stop();
    else timer = setTimeout(lost, TIMEOUT);
    resolve(reply.value);
  });

  function submit(action, makeBody) {
    requireValid(!closed && !ending);
    const id = seq++;
    let input, size;
    try {
      input = JSON.stringify({ ...makeBody(), action, seq: id });
      size = Buffer.byteLength(input);
      requireValid(queued + size <= MAX_REQUEST);
    } catch {
      lost();
      throw new ConnectorError('INVALID_REQUEST');
    }
    queued += size;
    ending = action === 'commit' || action === 'rollback';
    const result = tail.then(() => new Promise((resolve, reject) => {
      queued -= size;
      requireValid(!closed);
      pending = { action, seq: id, resolve, reject, bytes: 0, chunks: [] };
      clearTimeout(timer);
      timer = setTimeout(lost, TIMEOUT);
      try { child.stdin.write(input + '\n'); }
      catch { lost(); }
    }));
    // A failed step closes the session before any queued commit can be sent.
    tail = result.then(() => {}, () => lost());
    return result;
  }

  await submit('begin', () => ({ connection }));
  return Object.freeze({
    async call(tool, args = {}) { return submit('call', () => callRequest(tool, args)); },
    async commit() { await submit('commit', () => ({})); },
    async rollback() { if (!closed) await submit('rollback', () => ({})); },
  });
}

function connect(settings, options = {}) {
  const connection = snapshot(settings);
  const config = snapshot(options);
  requireValid(record(config) && Object.keys(config).every(key => key === 'python'));
  const python = config.python;
  requireValid(python === undefined || (typeof python === 'string' && path.isAbsolute(python) && !python.includes('\0')));
  requireValid(record(connection) && Object.keys(connection).sort().join(',') === 'env,provider');
  const { provider, env } = connection;
  requireValid(typeof provider === 'string' && /^[a-z][a-z0-9-]{1,60}$/.test(provider));
  // Old permission fields must fail loudly. Ignoring a former restriction
  // could let an application use more of its database account than intended.
  requireValid(Object.hasOwn(registry, provider));
  const { fields, transactions, querySql } = registry[provider];
  requireValid(record(env) && Object.entries(env).every(([key, value]) =>
    fields.includes(key) && typeof value === 'string'));
  const executable = python ?? (process.platform === 'win32' ? 'python.exe' : 'python3');
  const sessions = new Map(), active = new Set();
  let closing, toolList;
  function check() {
    if (closing) throw new ConnectorError('CLOSED');
  }
  async function send(request) {
    check();
    const result = run(executable, { connection, ...request });
    active.add(result);
    try { return await result; } finally { active.delete(result); }
  }
  return Object.freeze({
    driver: provider,
    capabilities() {
      check();
      return { driver: provider, transactions, querySql, writes: transactions ? 'explicit' : 'native' };
    },
    close() {
      if (!closing) {
        closing = Promise.allSettled([...active, ...sessions.values()]).then(() => undefined);
        for (const release of sessions.keys()) release();
        for (const key of Object.keys(env)) delete env[key];
      }
      return closing;
    },
    async listTools() {
      check();
      // A connection has immutable settings and tool definitions. Share the
      // first validation, never a result object or a failed discovery attempt.
      toolList ??= send({ action: 'list' }).catch(error => {
        toolList = undefined;
        throw error;
      });
      return structuredClone(await toolList);
    },
    async health() { return send({ action: 'health' }); },
    async validateQuery(args) {
      check();
      requireValid(querySql);
      return send({ action: 'validate_query', arguments: snapshot(args) });
    },
    async call(tool, args = {}) {
      check();
      requireValid(tool !== 'database_change' || !transactions);
      return send(callRequest(tool, args));
    },
    async begin() {
      check();
      requireValid(transactions);
      return begin(executable, connection, sessions);
    },
    async autocommit(args) {
      check();
      requireValid(transactions);
      const input = snapshot(args);
      requireValid(record(input));
      return send({ action: 'autocommit', arguments: input });
    },
  });
}

module.exports = { connect, ConnectorError };
