'use strict';
const { grantLifetime } = require('./device-auth-request');
const { scopeOf, REFRESH_MS } = require('./release-notes-source.cjs');
const targets = new WeakMap();

// Keep the checked Hub and login lifetime outside the signed manifest and IPC status.
function bind(runtime, manifest, identity, notify) {
  if (!runtime.releaseNotesOf) return;
  const previous = targets.get(runtime);
  previous?.signal?.removeEventListener('abort', previous.notify);
  const signal = grantLifetime(identity);
  const scope = scopeOf(identity, manifest.channel);
  targets.set(runtime, { manifest, signal, scope, notify });
  signal?.addEventListener('abort', notify, { once: true });
}

// A missing or withdrawn translation restores the signed text. Polling progress
// shares a single request, including when there are no notes yet.
function present(runtime, out) {
  const target = targets.get(runtime);
  const manifest = runtime.status.manifest;
  if (!target || target.manifest !== manifest || target.signal?.aborted) return;
  const locale = require('./native-locale.cjs').getLocale();
  let entry = target.entry;
  if (!entry || entry.locale !== locale) entry = target.entry = { locale, text: '' };
  if (!entry.pending && (!entry.checked || Date.now() - entry.checked >= REFRESH_MS)) {
    entry.pending = Promise.resolve()
      .then(() => runtime.releaseNotesOf(manifest.version, locale, manifest.channel, target.scope))
      .catch(() => null)
      .then(row => {
        if (targets.get(runtime) !== target || target.signal?.aborted || target.entry !== entry ||
            runtime.status.manifest !== manifest || require('./native-locale.cjs').getLocale() !== locale) return;
        const text = row ? [row.summary, ...row.sections.flatMap(s =>
          [s.title, ...s.items.map(i => '• ' + i.text)])].join('\n').trim() : '';
        if (text !== entry.text) {
          entry.text = text;
          target.notify();
        }
      }).catch(() => {}).finally(() => {
        entry.pending = null;
        entry.checked = Date.now();
      });
  }
  if (entry.text) out.releaseNotes = entry.text;
}
// A cached installer can be ready before its preview. Never hold the native
// prompt for the full network timeout or start a second lookup.
async function waitForPrompt(runtime) {
  const target = targets.get(runtime);
  const pending = target?.entry?.pending;
  if (!pending || target.signal?.aborted || target.manifest !== runtime.status.manifest) return;
  let timer;
  try {
    await Promise.race([pending, new Promise(resolve => { timer = setTimeout(resolve, 1000); })]);
  } finally { clearTimeout(timer); }
}
module.exports = { bind, present, waitForPrompt };
