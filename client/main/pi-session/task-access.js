'use strict';
const catalog = require('../agent-runtime/runtime-catalog');

// Local requirement creation already applies system preferences; only backend dispatch without explicit permissions uses the standard fallback.
// Restored sessions retain recorded policy; runtimes without unified permissions keep native authorization.
function withTaskAccessDefault(options) {
  const opts = options || {};
  if (!opts.taskRef || !opts.taskSession || opts.chatId || opts.accessMode) return opts;
  if (opts.mode === 'readonly') return { ...opts, accessMode: 'readonly' };
  const access = catalog.runtime(opts.adapterId || 'pi')?.accessControl;
  return access?.supported && access.modes.includes('standard')
    ? { ...opts, accessMode: 'standard' } : opts;
}

// A bot may only use its selected local runtime with standard permissions.
// Check both the live session and a pending policy change for the next turn.
function supportsStandardSession(handle, adapterId) {
  const access = catalog.runtime(adapterId)?.accessControl;
  if (!access?.supported || !access.modes.includes('standard') || handle?.adapterId !== adapterId) return false;
  const snapshot = handle.snapshot?.();
  return snapshot?.accessControl?.supported === true && snapshot.accessPolicy?.mode === 'standard' &&
    (!snapshot.nextAccessPolicy || snapshot.nextAccessPolicy.mode === 'standard');
}

module.exports = { withTaskAccessDefault, supportsStandardSession };
