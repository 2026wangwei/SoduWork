'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const { accountScopeKey } = require('../device-auth-request');
const { createChild } = require('./dsh-market-process.cjs');

const DEFAULT_SOURCE = 'https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json';
const rejected = code => Object.assign(Error(code), { code });
function owner(identity) {
  const id = accountScopeKey(identity);
  if (!id || !identity?.clientId || !identity.hub) return '';
  return crypto.createHash('sha256').update(JSON.stringify([identity.hub, identity.clientId, id])).digest('hex');
}

async function versionOf(root) {
  const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
  if (pkg.name !== '@deepseek-ai/dsh' || typeof pkg.version !== 'string') throw rejected('DSH_UNAVAILABLE');
  return pkg.version;
}

function createMarket({ root, app, account, service, identityOf, confirm, spawn = createChild, idleMs = 45000 }) {
  const home = path.join(app.getPath('userData'), 'dsh-extensions', account);
  const lifetime = new AbortController();
  let manager, runtime, busy = false, timer;
  const current = () => !!account && !lifetime.signal.aborted && owner(identityOf(app)) === account;
  function check() {
    if (!current()) throw rejected('DSH_ACCOUNT_CHANGED');
  }

  // The discovery process holds the search index only while browsing.
  // An explicitly started native profile has its own, independent lifecycle.
  async function catalog(action, payload) {
    check();
    clearTimeout(timer);
    if (!manager) {
      const child = await spawn({ root, home, onExit() { if (manager === child) manager = null; } });
      if (!current()) { await child.close(); throw rejected('DSH_ACCOUNT_CHANGED'); }
      manager = child;
    }
    const worker = manager;
    try {
      const result = await worker.call(action, payload, lifetime.signal);
      check();
      return result;
    } finally {
      if (worker === manager) {
        timer = setTimeout(() => { manager = null; void worker.close(); }, idleMs);
        timer.unref();
      }
    }
  }

  function revoke(session) {
    if (session !== runtime) return;
    runtime = null;
    session.stop.abort();
    for (const remove of session.remove) remove();
  }

  async function stop() {
    const session = runtime;
    if (!session) return;
    revoke(session);
    await session.child.close();
  }

  async function approve(action, data) {
    check();
    if (!await confirm(action, data)) throw rejected('DSH_CANCELLED');
    check();
  }

  function publish(session, items) {
    // Reserve room for the builtin descriptions and the extension. prefix
    // under the connector transport's 200,000 character limit.
    if (!Array.isArray(items) || items.length > 256 ||
        Buffer.byteLength(JSON.stringify(items)) > 180000) throw rejected('DSH_TOOL_LIMIT');
    for (const item of items) {
      if (!item || typeof item.name !== 'string' || !/^[a-zA-Z0-9][\w.-]{0,63}$/.test(item.name)
          || typeof item.description !== 'string' || item.inputSchema?.type !== 'object') throw rejected('DSH_BAD_TOOL');
      const name = 'extension.' + item.name;
      const id = 'dsh.' + name;
      const definition = { name, description: item.description.slice(0, 512), inputSchema: item.inputSchema };
      const remove = service.register({ id, source: 'dsh', permission: id, requires: ['mcp'] },
        async (args, scope, signal) => {
          if (session !== runtime || session.pending || scope.extensionOwner !== account ||
              !args || typeof args !== 'object' || Array.isArray(args)) throw rejected('DSH_DENIED');
          const encoded = JSON.stringify(args);
          if (Buffer.byteLength(encoded) > 16384) throw rejected('DSH_DENIED');
          session.pending = true;
          try {
            // External code can have side effects. This approval is per call,
            // even when a previous turn used the same name or arguments.
            signal.throwIfAborted();
            await approve('invoke', { name: item.name, args: encoded, adapterId: scope.adapterId });
            signal.throwIfAborted();
            if (session !== runtime || !scope.authorize({ id, permission: id })) throw rejected('DSH_DENIED');
            const result = await session.child.call('invoke', { name: item.name, args: JSON.parse(encoded) }, signal);
            check();
            return result;
          } finally { session.pending = false; }
        });
      session.remove.push(remove);
      session.tools.push(definition);
    }
  }

  async function start() {
    const selected = (await catalog('status')).installed.filter(row => row.enabled);
    if (!selected.length) throw rejected('DSH_NO_BUNDLE');
    await approve('start', selected);
    const session = { stop: new AbortController(), remove: [], tools: [] };
    session.child = await spawn({ root, home, native: true, onExit() { revoke(session); } });
    runtime = session;
    try {
      check();
      const items = await session.child.call('start', {}, session.stop.signal);
      check();
      if (runtime !== session) throw rejected('DSH_STOPPED');
      publish(session, items);
      session.ready = true;
      return { running: true, tools: session.tools.map(({ name, description }) => ({ name, description })) };
    } catch (error) { await stop(); throw error; }
  }

  async function request(action, payload = {}) {
    check();
    if (busy) throw rejected('DSH_BUSY');
    busy = true;
    try {
      if (action === 'status') {
        const state = await catalog('status');
        return { source: DEFAULT_SOURCE, ...state, version: await versionOf(root), available: true,
          running: !!runtime?.ready, tools: runtime?.tools.map(({ name, description }) => ({ name, description })) || [] };
      }
      if (action === 'stop') { await stop(); return { running: false }; }
      const { name, version, revision, enabled, locale, query, offset, limit } = payload;
      if (action === 'refresh') {
        const source = require('./dsh-market-source.cjs').validateSource(payload.source);
        if (new URL(source).search) throw rejected('DSH_MARKET_INVALID_SOURCE');
        return await catalog('refresh', { source, locale });
      }
      if (action === 'search') return await catalog('search', { locale, query, offset, limit });
      if (runtime) throw rejected('DSH_RUNNING');
      if (action === 'start') return await start();
      if (action === 'install') {
        const target = await catalog('resolve', { name, version, revision });
        await approve('install', target);
        return await catalog('install', target);
      }
      if (action === 'remove' || action === 'enable') return await catalog(action, { name, enabled });
      throw rejected('DSH_INVALID_REQUEST');
    } finally { busy = false; }
  }

  return {
    account, request,
    grant(identity) {
      if (!runtime?.ready || !current() || owner(identity) !== account) return null;
      return { tools: runtime.tools, account, signal: runtime.stop.signal };
    },
    async dispose() {
      lifetime.abort();
      clearTimeout(timer);
      const child = manager;
      manager = null;
      await Promise.all([stop(), child?.close()]);
    },
  };
}

module.exports = { createMarket, owner };
