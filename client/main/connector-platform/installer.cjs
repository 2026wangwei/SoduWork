'use strict';

const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { isTrusted } = require('../access-control/preferences');
const { connectionScope } = require('../platform-connections/runtime.cjs');
const { accountId } = require('../device-auth-request');
const { cachedIdentity } = require('../conversation/requirement-context');
const { readDeclaration } = require('../conversation/connector-draft.cjs');
const metadata = require('../conversation/metadata-snapshot.cjs');
const { create, failure } = require('./directory.cjs');
const { locked } = require('../personal-connectors/vault.cjs');
const upgrade = require('./upgrade.cjs');
const account = require('./local-account.cjs');

const channel = 'connector-definitions';
const service = 'soduWorkConnectorDefinitions';
const bindingService = 'soduWorkConnectorBindings';
const lifetime = 5 * 60 * 1000;

function handler(directory, registry, { app, session, dialog, BrowserWindow, identityOf, browser,
  signalOf = require('../device-auth').lifetimeSignal, trusted = isTrusted,
  enabled = () => process.env.SODUWORK_CONNECTOR_IMPORT === '1', now = () => performance.now() }) {
  // A single pending review per desktop page. Never accept a file path, a
  // declaration or a preflight conclusion from the renderer.
  const pages = new WeakMap();
  let closed = false;

  function clear(page) {
    clearTimeout(page.pending?.timer);
    page.pending = null;
  }

  function pageFor(sender) {
    if (!pages.has(sender)) {
      const page = {};
      pages.set(sender, page);
      // A reload may reuse the same WebContents and main frame.
      sender.once('did-navigate', () => {
        clear(page);
        pages.delete(sender);
      });
    }
    return pages.get(sender);
  }

  function source(event, action, input, guard, owner, signal) {
    if (action === 'hubReview') {
      if (!registry.canBrowse?.() || Object.keys(input).length !== 2 ||
          !Object.hasOwn(input, 'definition') || !Object.hasOwn(input, 'revision')) return;
      const pin = { definition: input.definition, revision: input.revision };
      return { current: () => registry.canBrowse() && signalOf(identityOf(app)) === signal,
        read: () => registry.publication(owner, pin, signal) };
    }
    if (action === 'builtinReview') {
      if (Object.keys(input).length !== 1 || !Object.hasOwn(input, 'provider') || !registry.canSuggest?.()) return;
      const adapter = require('./builtins/registry.cjs').byProvider(input.provider);
      if (!adapter || require('../conversation/connector-provider.cjs').directoryFlags(adapter.provider).disabled) return;
      return { current: registry.canSuggest,
        read: () => ({ bytes: Buffer.from(JSON.stringify(adapter.declaration)), revision: adapter.definition }) };
    }
    if (action === 'review') {
      const { ref, target, revision } = input;
      const handle = typeof ref === 'string' && session.get(ref);
      const current = () => handle && !handle.detached && !handle.inFlight?.() && !handle.readOnly &&
        !handle.taskRef && !handle.historyPreview && session.get(ref) === handle &&
        handle.attachedWindow?.webContents === event.sender && !handle.attachedWindow.isDestroyed?.();
      if (!current()) return;
      return { current, read: () => readDeclaration(session, ref, target, revision) };
    }
    return selectFile(event, guard);
  }

  async function selectFile(event, guard) {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return;
    const selection = await dialog.showOpenDialog(win, {
      title: '选择只读连接器声明', properties: ['openFile'],
      filters: [{ name: 'Connector JSON', extensions: ['json'] }],
    });
    guard();
    if (selection.canceled) return { cancelled: true };
    const [file] = selection.filePaths;
    if (selection.filePaths.length !== 1 || !path.isAbsolute(file) || path.extname(file).toLowerCase() !== '.json') return;
    return {
      current: () => !win.isDestroyed() && win.webContents === event.sender,
      read: () => metadata.readAsync(path.dirname(file), file, { maxBytes: 1024 * 1024, singleLink: true }),
    };
  }

  async function invoke(event, action, input, expected) {
    try {
      if (closed || !trusted(event) || !input || typeof input !== 'object') return failure('SCOPE_DENIED');
      const sender = event.sender;
      const identity = identityOf(app);
      if (!expected?.uid || expected.uid !== accountId(identity) || identity?.hub !== expected.hub ||
          identity?.clientId !== expected.clientId) return failure('SCOPE_DENIED');
      const owner = connectionScope(identity);
      const signal = signalOf(identity);
      const page = pageFor(sender);
      const guard = () => {
        if (closed || signal?.aborted || pages.get(sender) !== page || !trusted(event) || owner !== connectionScope(identityOf(app))) {
          throw Error('Stale identity or page');
        }
      };
      if (action === 'browserStatus' || action === 'browserForget')
        return await browser(action, input, { owner, signal, event, page, guard });
      if (action === 'hubCatalog') {
        if (!enabled() || !registry.canBrowse?.() || Object.keys(input).length) return failure('SCOPE_DENIED');
        const items = await registry.catalog(owner, signal);
        guard();
        if (!enabled() || !registry.canBrowse() || signalOf(identityOf(app)) !== signal) return failure('STALE_REVIEW');
        return { ok: true, items };
      }
      if (action === 'list') {
        const result = registry.decorate(owner, directory.list(owner, { checkBundle: true }));
        if (enabled() && result.ok && registry.canSuggest?.()) {
          // A locked personal vault must not hide unrelated installations.
          try {
            const suggestions = account.suggestions(identity, result.items);
            if (suggestions.length) result.builtins = suggestions;
          } catch { /* No suggestions while account state cannot be verified. */ }
        }
        return result;
      }
      if (action === 'remove') {
        await registry.revoke(owner, input.installationId, guard);
        guard();
        return await directory.remove(owner, input.installationId, guard);
      }
      if (['bindingReview', 'bindingConfirm', 'bindingCancel', 'bindingRevoke', 'bindingRecipient'].includes(action))
        return await registry.invoke(action, input, { owner, signal, event, page, guard });
      if (action === 'install' || action === 'upgrade' || action === 'cancel') {
        const prior = page.pending;
        if (!prior?.ticket || prior.ticket !== input.ticket || prior.owner !== owner ||
            prior.frame !== event.senderFrame || prior.signal !== signal) return failure('STALE_REVIEW');
        clear(page);
        if (action === 'cancel') return { ok: true };
        if (!enabled()) return failure('IMPORT_DISABLED');
        if (Boolean(prior.replacement) !== (action === 'upgrade') || Object.keys(input).length !== 1)
          return failure('STALE_REVIEW');
        if (prior.replacement && !upgrade.enabled()) return failure('UPGRADE_DISABLED');
        const validate = () => {
          guard();
          if (!enabled() || now() >= prior.deadline || !prior.source.current() || page.sequence !== prior.sequence ||
              (prior.replacement && (!upgrade.enabled() || signalOf(identityOf(app)) !== signal))) upgrade.stale();
        };
        // The native consent prompt may outlive the file, the chat receipt
        // or the page that opened it. Check the same source again afterwards.
        const reread = async () => {
          validate();
          const file = await prior.source.read();
          validate();
          if (!file || file.revision !== prior.revision) upgrade.stale();
          return file.bytes;
        };
        const bytes = await reread();
        if (!prior.replacement) return await directory.install(owner, bytes, prior, validate);
        const candidate = directory.prepare(owner, bytes, prior);
        const transition = { ...prior.replacement, candidate, validate, reread };
        return await registry.invoke('bindingReview', {}, { owner, signal, event, page, guard, transition });
      }
      if (!['choose', 'review', 'builtinReview', 'hubReview'].includes(action)) return failure('UNSUPPORTED');
      if (!enabled()) return failure('IMPORT_DISABLED');
      const origin = { review: 'studio', builtinReview: 'builtin', hubReview: 'hub', choose: 'file' }[action];
      const request = { owner, signal, frame: event.senderFrame, origin };
      clear(page);
      page.sequence = request.sequence = randomUUID();
      page.pending = request;
      const selected = await source(event, action, input, guard, owner, signal);
      guard();
      if (selected?.cancelled) return failure('CANCELLED');
      if (!selected?.current()) return failure('STALE_REVIEW');
      const file = await selected.read();
      guard();
      if (!enabled() || page.pending !== request || !selected.current() || !file) return failure('STALE_REVIEW');
      const review = directory.review(owner, file.bytes);
      if (!review.ok) return review;
      Object.assign(request, { source: selected, ticket: randomUUID(), revision: file.revision,
        definition: review.summary.definition, generation: review.generation, deadline: now() + lifetime });
      const response = { ok: true, ticket: request.ticket, summary: review.summary };
      if (review.replacement) {
        const pin = registry.upgradePin(owner, review.replacement.previousId);
        request.replacement = { ...review.replacement, pin };
        response.upgrade = { ...review.replacement.details, requiresBinding: pin.requiresBinding };
      }
      request.timer = setTimeout(() => clear(page), lifetime).unref();
      return response;
    } catch (error) {
      if (error?.message === locked) return failure('STORAGE_UNAVAILABLE');
      if (action === 'hubCatalog') return failure('UNAVAILABLE');
      if (error?.code === 'CONVERSATION_METADATA_TOO_LARGE') return failure('LIMIT_EXCEEDED');
      return failure('STALE_REVIEW');
    }
  }
  return { invoke, close() { closed = true; } };
}

function mount({ context, ipcMain, identityOf = cachedIdentity, ...options }) {
  const deps = { ...options, identityOf };
  return context.plugin({
    name: 'connector-definition-installer',
    provide: [service, bindingService],
    apply(ctx) {
      const directory = create(deps);
      const registry = require('./binding-host.cjs').create(directory, deps);
      const browser = require('./browser-management.cjs').manager({ ...deps, context });
      const ipc = handler(directory, registry, { ...deps, browser });
      ipcMain.handle(channel, ipc.invoke);
      ctx.on('dispose', () => {
        ipc.close();
        registry.close();
        directory.close();
        ipcMain.removeHandler(channel);
      });
      // Publish dependencies only after the management channel is ready.
      ctx.provide(bindingService);
      ctx.set(bindingService, registry);
      ctx.provide(service);
      ctx.set(service, directory);
    },
  });
}

module.exports = { mount };
