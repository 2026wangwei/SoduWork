'use strict';

const { connectionScope } = require('../platform-connections/runtime.cjs');
const { cachedIdentity } = require('../conversation/requirement-context');
const { isDeepStrictEqual } = require('node:util');
const { randomUUID } = require('node:crypto');
const { approvalSignal } = require('../agent-runtime/process-reader.cjs');
const { attachReader } = require('../agent-runtime/process-grants');

const enabled = () => process.env.SODUWORK_CONNECTOR_READS === '1' &&
  process.env.SODUWORK_CHAT_CONNECTOR_READS !== '0';

// Mint a fresh resolver per native segment. A logical chat may change runtime
// without changing its public ref. A retired segment cannot borrow its successor.
function options({ app, identity, getHandle, allowed, service, browser, interact, reserved = () => false, identityOf = cachedIdentity,
  signalOf = require('../device-auth').lifetimeSignal }) {
  let owner;
  try { owner = connectionScope(identity); } catch { return; }
  return ({ adapterId, supportsReader, getNative }) => {
    function eligible(handle, native) {
      if (!handle || !native || handle.adapterId !== adapterId || handle.nativeSessionId !== native.sessionId ||
          connectionScope(identityOf(app)) !== owner) throw Error('SCOPE_DENIED');
      return allowed() === true && !handle.taskRef && !handle.taskIds?.length &&
        !handle.historyPreview && !handle.appPluginId && !handle.readOnly && !handle.detached &&
        !handle.requirementBotStart && handle.goalView?.()?.mode !== 'goal';
    }
    function matches(text) {
      if (!eligible(getHandle(), getNative())) return false;
      if (browser?.request(text)) return true;
      const reads = service();
      return reads ? reads.matches(owner, text) === true : reserved(owner, text);
    }
    if (supportsReader !== true) return { matchConnectorReader: matches };

    const history = require('./read-continuation.cjs').create();
    let issuedTurn;
    return {
      resolveAgentReader({ text, submissionId, recipient }) {
        const handle = getHandle(), native = getNative();
        const web = browser?.request(text);
        if (!eligible(handle, native) || (web && (recipient || !web.site))) {
          history.clear();
          return recipient || web ? { code: 'SCOPE_DENIED' } : null;
        }
        const signal = signalOf(identity);
        const snapshot = native?.snapshot();
        const queue = snapshot?.execution?.turnQueue;
        const turnId = queue?.activeQueueId, revision = snapshot?.accessPolicy?.revision;
        if (turnId && turnId === issuedTurn) return { code: 'SCOPE_DENIED' };
        const sessionId = handle?.sessionId;
        const nativeId = native.sessionId;
        const prior = history.previous(native, sessionId, revision, queue?.previousCompletedId, Date.now());
        // Only the worker's trusted selection path can mark the active
        // queue entry. Reopen the installation independently on this side.
        if (!isDeepStrictEqual(queue?.activeRecipient ?? undefined, recipient)) {
          history.clear();
          return { code: 'SCOPE_DENIED' };
        }
        const reads = service();
        if (!reads) {
          history.clear();
          return recipient || web || reserved(owner, text, prior) ? { code: 'SCOPE_DENIED' } : null;
        }
        let dependency, continuation;
        if (web) {
          history.clear();
          if (reserved(owner, text)) return { code: 'AMBIGUOUS_TARGET' };
        } else if (recipient) {
          history.clear();
          dependency = require('./installed-recipient.cjs').resolve(app, identityOf(app), recipient);
          if (!dependency || dependency.principal.digest !== recipient.digest ||
              dependency.principal.kind !== recipient.kind || dependency.principal.id !== recipient.id ||
              dependency.checksum !== recipient.checksum) return { code: 'SCOPE_DENIED' };
        } else {
          if (!reads.matches(owner, text, prior)) { history.clear(); return null; }
          continuation = history.start(native, sessionId, revision, turnId, prior);
        }
        const current = () => {
          if (!turnId || !sessionId || !Number.isSafeInteger(revision) || !signal || signal.aborted ||
              getHandle() !== handle || getNative() !== native || !eligible(handle, native) ||
              handle.sessionId !== sessionId || native.sessionId !== nativeId || !native.inFlight()) return false;
          const state = native.snapshot(), active = state.execution?.turnQueue;
          return active?.activeQueueId === turnId && !active.activeTaskId &&
            (active.activeSubmissionId || '') === submissionId && !active.paused &&
            !state.nextAccessPolicy && state.accessPolicy?.revision === revision &&
            ['standard', 'full'].includes(state.accessPolicy.mode) &&
            isDeepStrictEqual(active.activeRecipient ?? undefined, recipient) &&
            signalOf(identity) === signal && (!dependency || dependency.current() === true);
        };
        if (web) {
          const pilot = browser.get(), window = handle.attachedWindow;
          const selection = structuredClone(snapshot.modelSelection);
          if (!pilot || !current()) return { code: 'SCOPE_DENIED' };
          const approval = approvalSignal(native, turnId);
          const valid = () => !approval.aborted && current() && browser.get() === pilot && service() === reads &&
            handle.attachedWindow === window && !native.snapshot().execution?.queueImmediate?.pending &&
            !native.snapshot().activePlugins?.length &&
            isDeepStrictEqual(native.snapshot().modelSelection, selection);
          const model = selection?.activeModel;
          if (!model?.id || model.unavailable || selection.pending || !valid()) return { code: 'SCOPE_DENIED' };
          issuedTurn = turnId;
          return pilot.open({ owner, site: web.site, window, model: model.id, provider: model.providerId || '',
            sessionId, turnId, current: valid, signal: AbortSignal.any([signal, approval]) })
            .then(grant => {
              try {
                if (grant?.reader && valid()) return attachReader(grant, native.ref, undefined, approval);
              } catch { /* A changed session no longer owns the pending prompt. */ }
              grant?.cleanup?.();
              return { code: 'SCOPE_DENIED' };
            });
        }
        const window = handle.attachedWindow;
        let approval, selection;
        const valid = () => {
          if (!current()) return false;
          if (!approval) return true;
          const state = native.snapshot();
          return !approval.aborted && issuedTurn === turnId && service() === reads &&
            handle.attachedWindow === window && !window.isDestroyed?.() && !state.execution?.queueImmediate?.pending &&
            !state.activePlugins?.length && isDeepStrictEqual(state.modelSelection, selection);
        };
        async function choose(slots, pending) {
          // Reserve the queue entry before yielding. Only this desktop prompt
          // can translate an opaque answer into a slot from the original set.
          issuedTurn = turnId;
          approval = approvalSignal(native, turnId);
          selection = structuredClone(snapshot.modelSelection);
          const waiting = AbortSignal.any([pending, approval]);
          while (valid() && !waiting.aborted) {
            const options = slots.map(slot => ({ name: '#' + slot, key: randomUUID() }));
            const answer = await interact({ provider: 'connector', kind: 'select', reader: true,
              title: '这次使用哪个连接？', options }, { text, submissionId }, waiting);
            if (!valid() || waiting.aborted) return;
            if (answer?.action === 'resume') continue;
            if (answer?.action === 'cancel') return null;
            if (answer?.action !== 'select') return;
            const index = options.findIndex(item => item.key === answer.key);
            return slots[index];
          }
        }
        function finish(grant) {
          if (grant?.cancelled) return { cancelled: true };
          if (!grant?.reader) return { code: grant?.code || 'SCOPE_DENIED',
            ...(grant?.reason ? { reason: grant.reason } : {}) };
          try {
            if (valid()) {
              issuedTurn = turnId;
              return attachReader(grant, native.ref, recipient, approval);
            }
          } catch { /* An expired session cannot claim a pending grant. */ }
          grant.cleanup();
          return { code: 'SCOPE_DENIED' };
        }
        const grant = dependency
          ? reads.openAgent({ owner, sessionId, turnId, current, signal,
            principal: dependency.principal, slot: dependency.slot, definition: dependency.definition, tool: dependency.tool })
          : reads.open({ caller: 'chat', owner, text, sessionId, turnId, current: valid, signal, continuation,
            choose: window && submissionId && typeof interact === 'function' ? choose : undefined });
        return grant instanceof Promise ? grant.then(finish) : finish(grant);
      },
    };
  };
}

// Resolve services on demand. A native segment may outlive a plugin activation.
function desktop(context) {
  if (!enabled()) return;
  const pilot = process.env.SODUWORK_BROWSER_READS === '1' && require('./browser-pilot.cjs');
  return deps => options({ ...deps,
    browser: pilot ? { request: pilot.request, get: () => context.get(pilot.service) } : undefined,
    service: () => enabled() && context.get('soduWorkConnectorReads'),
    reserved(owner, text, prior) {
      const registry = context.get('soduWorkConnectorBindings');
      if (registry) return registry.reserved(owner, text, prior);
      // During teardown, never reroute a named request or a continuation.
      return !!prior || Boolean(require('./read-index.cjs').explicitSlots(text).length);
    },
  });
}

function install(plugins, dependencies) {
  const { context } = dependencies;
  require('./installer.cjs').mount({ ...dependencies,
    readsAvailable: () => Boolean(context.get('soduWorkConnectorReads')) });
  if (!context.get('soduWorkConnectorDefinitions') || !context.get('soduWorkConnectorBindings')) {
    console.warn('[desktop] Connector management is unavailable');
    return;
  }
  // Saved preferences can opt out of an enabled pilot, never opt into one.
  if (!enabled()) return;
  plugins.register({
    id: 'connector-reads', version: '1.0.0', apiVersion: 1, enabledByDefault: true,
    required: ['soduWorkConnectorDefinitions', 'soduWorkConnectorBindings'],
  }, (ctx, _config, signal) => {
    const registry = ctx.soduWorkConnectorBindings;
    const reads = require('./read-service.cjs').create({ registry,
      directory: ctx.soduWorkConnectorDefinitions, enabled: () => enabled() && !signal.aborted });
    ctx.on('dispose', () => {
      reads.close();
      registry.suspend();
    });
    ctx.provide('soduWorkConnectorReads');
    ctx.set('soduWorkConnectorReads', reads);
  });
  if (process.env.SODUWORK_BROWSER_READS === '1')
    require('./browser-pilot.cjs').install(plugins, dependencies, enabled);
}

module.exports = { desktop, install, options };
