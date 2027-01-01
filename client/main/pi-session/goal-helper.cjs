'use strict';

const attribution = require('./usage-attribution');
const history = require('./history-seed');

function record(ctx, manager, message) {
  const receipt = history.accountingReceipt({ message, timestamp: Date.now() }, 'pi');
  if (!receipt) return;
  // Freeze the settled worker prefix before adding an auxiliary call. The
  // reporter relies on immutable, chronological prefixes across snapshots.
  const state = ctx.acc.state;
  state.accountingHistory = [...require('./event-snapshot').accountingReceipts(state), receipt];
  state.accountingMessageFrom = state.messages.length;
  try { manager.appendCustomEntry(history.GOAL_USAGE_ENTRY, receipt); }
  catch { /* Preserve live accounting even if the journal is closing. */ }
}

// The verifier and presenter have private SDK sessions but share the lifetime
// and accounting of the goal turn that opened them, including direct resumes.
function start(ctx) {
  const controller = new AbortController();
  const { promise, resolve } = Promise.withResolvers();
  const manager = ctx.piSession.sessionManager;
  const prep = ctx.prep;
  return {
    signal: controller.signal,
    abort: () => controller.abort(),
    completion: promise,
    finish: resolve,
    prep,
    record(message) {
      record(ctx, manager, message);
    },
  };
}

function attach(session, accumulator, turn) {
  const signal = turn?.signal;
  signal?.throwIfAborted();
  const stamp = attribution.create(() => turn?.prep);
  const abort = () => {
    try { Promise.resolve(session.abort?.()).catch(() => {}); }
    catch { /* A settled session can already be disposing. */ }
  };
  const unsubscribe = session.subscribe(event => {
    // SDK authentication can finish after an earlier abort, before agent_start.
    if (signal?.aborted && event.type === 'agent_start') abort();
    try {
      stamp(event);
      if (event.type === 'message_end' && event.message?.role === 'assistant') turn?.record(event.message);
    } catch { /* Accounting cannot change the outcome of a goal. */ }
    try { accumulator.push(event); } catch { /* Isolated helper output. */ }
  });
  signal?.addEventListener('abort', abort, { once: true });
  return () => {
    signal?.removeEventListener('abort', abort);
    unsubscribe?.();
  };
}

module.exports = { start, attach, record };
