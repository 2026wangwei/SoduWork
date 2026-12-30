'use strict';

const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const owners = new WeakMap();
const methods = Object.freeze(['search', 'describe', 'call', 'result']);
const denied = () => ({ ok: false, code: 'SCOPE_DENIED', action: 'stop' });

// Desktop approval can be waiting before a reader has an encoded lease.
// Keep cancellation local to the native handle and generation. A resolver
// arriving after cancel must see the same aborted signal for that turn.
const approvals = new WeakMap();
function approval(handle, turn) {
  const prior = approvals.get(handle);
  if (prior && prior.turn === turn) return prior;
  const next = { turn, controller: new AbortController() };
  approvals.set(handle, next);
  prior?.controller.abort();
  return next;
}

function approvalSignal(handle, turn) {
  return approval(handle, turn).controller.signal;
}

function cancelApproval(session) {
  if (!session?.handle) return;
  const turn = session.state.data?.state?.execution?.turnQueue?.activeQueueId;
  if (turn) approval(session.handle, turn).controller.abort();
  else approvals.get(session.handle)?.controller.abort();
}

// Only the host resolver can mark a grant. Never serialize its callbacks,
// identity, binding or private lease to the worker as ordinary RPC data.
function attachReader(grant, ref, recipient, approvalSignal) {
  if (!ref || typeof ref !== 'string' || typeof grant?.cleanup !== 'function' ||
      !methods.every(method => typeof grant.reader?.[method] === 'function')) throw Error('Invalid reader grant');
  owners.set(grant, { ref, approvalSignal, recipient: recipient && Object.freeze({ ...recipient }) });
  return grant;
}

function channel(handles, running) {
  const byId = new Map(), bySession = new Map();

  function release(id) {
    const entry = byId.get(id);
    if (!entry) return;
    byId.delete(id);
    bySession.delete(entry.ref);
    try { entry.grant.cleanup(); } catch { /* Invocation is already disabled. */ }
  }

  function current({ ref, session, turn, revision, recipient, approvalSignal }) {
    const view = session?.state.data?.state;
    const queue = view?.execution?.turnQueue;
    return !approvalSignal?.aborted && running() && handles.get(ref) === session && session?.handle.inFlight() &&
      Boolean(turn && queue?.activeQueueId === turn && !queue.paused && !queue.activeTaskId &&
        isDeepStrictEqual(queue.activeRecipient, recipient) &&
        require('../pi-session/connector-recipient.cjs').compatible(view.activePlugins, recipient) &&
        !view.taskId && !view.taskIds?.length && !view.nextAccessPolicy &&
        ['standard', 'full'].includes(view.accessPolicy?.mode) &&
        Number.isSafeInteger(revision) && view.accessPolicy.revision === revision);
  }

  function encode(grant) {
    const { ref, recipient, approvalSignal } = owners.get(grant) || {};
    const session = handles.get(ref), view = session?.state.data?.state;
    // A late response may only clean up its own grant. Check before
    // replacing any lease already issued to a newer turn of this session.
    if (approvalSignal) {
      const pending = approvals.get(session?.handle);
      if (approvalSignal.aborted || pending?.controller.signal !== approvalSignal ||
          pending.turn !== view?.execution?.turnQueue?.activeQueueId) {
        try { grant.cleanup(); } catch { /* Never published. */ }
        return { tag: 'soduwork.reader', data: null };
      }
    }
    const id = randomUUID();
    const entry = { ref, recipient, session, grant, approvalSignal, turn: view?.execution?.turnQueue?.activeQueueId,
      revision: view?.accessPolicy?.revision };
    release(bySession.get(ref));
    byId.set(id, entry);
    bySession.set(ref, id);
    if (!current(entry)) {
      release(id);
      return { tag: 'soduwork.reader', data: null };
    }
    return { tag: 'soduwork.reader', data: id };
  }

  async function invoke(id, method, input, signal) {
    const entry = byId.get(id);
    if (!entry || !methods.includes(method)) return denied();
    if (signal.aborted || !current(entry)) { release(id); return denied(); }
    const stop = () => release(id);
    signal.addEventListener('abort', stop, { once: true });
    try {
      const result = await entry.grant.reader[method](input);
      if (entry !== byId.get(id) || !current(entry)) { release(id); return denied(); }
      return result;
    } catch {
      release(id);
      return denied();
    } finally {
      signal.removeEventListener('abort', stop);
    }
  }

  return {
    encode, invoke, release,
    invalidate(ref) { cancelApproval(handles.get(ref)); release(bySession.get(ref)); },
    refresh(ref) {
      const session = handles.get(ref), pending = approvals.get(session?.handle);
      const execution = session?.state.data?.state?.execution;
      if (pending && (pending.turn !== execution?.turnQueue?.activeQueueId || execution?.queueImmediate?.pending))
        pending.controller.abort();
      const id = bySession.get(ref), entry = byId.get(id);
      if (entry && !current(entry)) release(id);
    },
    close() {
      for (const session of handles.values()) cancelApproval(session);
      for (const id of byId.keys()) release(id);
    },
    get size() { return byId.size; },
  };
}

// Keep the opaque ID in this closure. The model only receives the result of
// the four allowed operations, never a proxy, a session ID or a transport.
function proxy(peer, id) {
  if (!id) return { code: 'SCOPE_DENIED' };
  let active = true;
  const reader = Object.fromEntries(methods.map(method => [method, async (input, signal) => {
    if (!active || signal?.aborted) return denied();
    try {
      const result = await peer.call('connectorRead', [id, method, input], { signal });
      return active && !signal?.aborted ? result : denied();
    } catch { return denied(); }
  }]));
  return {
    reader: Object.freeze(reader),
    cleanup() {
      if (!active) return;
      active = false;
      peer.notify('releaseReader', [id]);
    },
  };
}

module.exports = { approvalSignal, attachReader, isReader: grant => owners.has(grant), channel, proxy };
