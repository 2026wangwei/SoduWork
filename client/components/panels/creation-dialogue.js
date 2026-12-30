/* Local, single-use turns share the composer, never the model transcript. */
(function (global) {
  'use strict';
  const t = text => global.SoduWorkI18n?.translateText?.(text) || text;
  const normalize = text => text.trim().toLowerCase().replace(/[。！.!]$/, '');
  const notify = text => global.petSay?.(t(text));
  const creator = global.SoduWorkCreation;
  const registry = global.SoduWorkCreatorRegistry;
  const unavailable = '创建助手不可用，内容已保留，请重试';
  const failed = '操作未完成，请重新尝试。';
  const cancelled = '已取消这次操作。';
  const unmatched = new WeakMap();
  const interrupted = new WeakMap();
  const cancelOnlyKeys = new WeakMap();
  let session;

  function turn(ctx, allowLeading = false, explain = false) {
    const snap = ctx._snap, rows = snap?.messages || [];
    const index = rows.findLastIndex(row => row.role === 'user');
    const user = rows[index];
    if (!ctx._ref || !snap || creator.restricted(ctx) || snap.history?.messageEnd < snap.history?.totalMessages) {
      if (explain) notify('请在当前对话打开最新成果');
      return;
    }
    if (snap.pendingUi || snap.pendingPermissions?.length) {
      if (explain) notify('请先处理对话中的待确认事项');
      return;
    }
    if (ctx._pending || ctx._localQueue?.length || !rows.slice(index + 1).some(row => row.role === 'assistant') ||
        global.ChatDeliveries?.isSettled(snap) === false) {
      if (explain) notify('本轮对话尚未就绪，请稍后再检查成果');
      return;
    }
    // Manual plugin review needs a stable turn identity, never an inferred user prompt.
    const history = snap.history;
    if (!user && !(allowLeading && rows[0]?.role === 'assistant' && history?.messageStart > 0 &&
        history.messageEnd === history.totalMessages && history.messageEnd > history.messageStart &&
        typeof history.leadingUserSubmissionId === 'string' && history.leadingUserSubmissionId.trim())) {
      if (explain) notify('无法确认这份成果对应的提问，请重新打开原对话后再试');
      return;
    }
    const id = user ? user.submissionId || user.sentAt || history?.messageIndices?.[index] || index
      : history.leadingUserSubmissionId;
    return { user, key: JSON.stringify([ctx._ref, ctx._viewEpoch, ctx._draftScopeEpoch, id]) };
  }
  function reset(ctx) {
    if (session?.ctx !== ctx) return;
    const old = session;
    session = undefined;
    old.dispose();
    old.source?.(false);
    old.root.remove();
  }
  function node(tag, cls, value) {
    const el = global.document.createElement(tag);
    el.className = cls;
    if (value) el.textContent = value;
    return el;
  }
  function message(role, label) {
    const item = node('div', 'nmsg ' + role);
    item.append(node('div', role === 'user' ? 'nbubble' : 'ntext', label));
    return item;
  }
  function confirmation(request, detail) {
    // Keep the local preview out of automatic translation and missing-phrase reports.
    if (request.previewFormat !== 'sql') {
      const text = node('i', 'connector-preview', request.label + '\n' + detail);
      text.dataset.userContent = '';
      return text;
    }
    const block = node('div', 'connector-sql');
    block.dataset.userContent = '';
    block.append(node('i', 'connector-target', request.label));
    // The host separates optional warnings from the statement with one blank line.
    const separator = detail.indexOf('\n\n');
    if (separator >= 0) block.append(node('i', 'connector-warning', detail.slice(0, separator)));
    const statement = node('pre', 'connector-preview', separator < 0 ? detail : detail.slice(separator + 2));
    statement.tabIndex = 0;
    statement.setAttribute('aria-label', 'SQL');
    block.append(statement);
    return block;
  }
  function pendingKey(ctx) {
    const request = ctx._snap?.pendingUi;
    if (ctx._ref && registry.handles(request?.method) && request.requestId)
      return JSON.stringify([ctx._ref, ctx._viewEpoch, ctx._draftScopeEpoch, request.method, request.requestId]);
  }
  function begin(ctx, list, key, kind, start, manual, source, request, checkpoint, local) {
    if (session) reset(session.ctx);
    const root = node('div', 'nchat-inner');
    root.dataset.creationDialogue = kind;
    root.setAttribute('aria-live', 'polite');
    list.after(root);
    const receipt = local || request ? undefined : global.NativeChat?.creationReceipt(ctx._ref, kind);
    const owner = global.SoduWorkAPI.taskStorageKey('ops');
    const hooks = [];
    const entry = request ? checkpoint?.entry : registry.get(kind);
    const pending = checkpoint?.pending;
    let prompt, question, choices, textHandler, fieldInput, validate, timer, installed, hint, closed = false;
    let approving = false, compact = false, natural = false, priorDraft, localEditor, restoreComposer, closeReview;
    const controls = new Map();
    function clearControls() {
      closeReview?.();
      closeReview = undefined;
      for (const input of controls.values()) input.value = '';
      controls.clear();
      restoreComposer?.();
      restoreComposer = undefined;
    }
    const allowLeading = manual && kind === 'plugin';
    const sameTurn = () => {
      if (local) return local.current();
      return (request ? pendingKey(ctx) : turn(ctx, allowLeading)?.key) === key;
    };
    const ownsView = () => session === row && root.isConnected && sameTurn() &&
      global.SoduWorkAPI.taskStorageKey('ops') === owner;
    const enabled = () => (!entry || creator.enabled(kind)) && (!row.extension || creator.enabled(row.extension.kind));
    const current = () => !closed && ownsView() && enabled();
    function dispose() {
      closed = true;
      if (natural) {
        root.dataset.setupState = 'finished';
        const input = localEditor;
        localEditor = undefined;
        if (input?.dataset?.localSetup === 'true') {
          delete input.dataset.localSetup;
          const restore = owner === global.SoduWorkAPI.taskStorageKey('ops') && input === composer();
          input.value = restore ? priorDraft || '' : '';
          priorDraft = undefined;
          if (restore) input.dispatchEvent(new Event('input', { bubbles: true }));
        }
      }
      clearTimeout(timer);
      choices = textHandler = null;
      clearControls();
      if (fieldInput) fieldInput.value = '';
      fieldInput = validate = null;
      for (const fn of hooks.splice(0)) registry.read(fn);
    }
    function paint(item) {
      prompt?.remove();
      root.append(item);
      prompt = item;
      hint = undefined;
      const scroll = root.closest('.nchat-scroll');
      if (manual || scroll?.dataset.scrollFollow !== 'paused') item.scrollIntoView({ block: 'nearest' });
      manual = false;
    }
    function finish(title, detail, done = true) {
      if (!current()) return;
      dispose();
      if (!done) {
        row.source?.(false);
        row.source = null;
      }
      // A receipt may exit the creator or return to its parent. Keep the
      // status until the next turn, unless the installed card is the receipt.
      session = undefined;
      if (done) receipt?.();
      if ((title || detail) && !session && root.isConnected && sameTurn()) {
        session = row;
        const status = message('ai', [t(title), detail && (natural ? detail : t(detail))].filter(Boolean).join(' '));
        if (natural) status.dataset.userContent = '';
        paint(status);
        if (local) local.release();
      } else {
        row.source?.(false);
        root.remove();
      }
    }
    const expired = () => Number.isFinite(request?.expiresAt) && request.expiresAt <= Date.now();
    function expire() {
      dispose();
      paint(message('ai', t(pending?.expired || '操作已过期，请重新开始。')));
    }
    async function answer(action, extra = {}) {
      if (!current() || !request) return;
      if (expired()) return expire();
      if (action === 'approve' && !approving) return cancelRequest(ctx, list, key, request);
      const ref = ctx._ref;
      // A repaint while IPC is in flight must not reissue the same choice.
      cancelOnlyKeys.set(ctx, key);
      dispose();
      let ok;
      try {
        const result = await ctx._api().answerUi(ref, { ...extra, method: request.method, requestId: request.requestId, action });
        ok = result?.ok;
      } catch { /* Reconcile against the current owner before presenting another action. */ }
      if (!ownsView()) return;
      if (ok) {
        const status = registry.read(() => pending?.status(action));
        paint(message('ai', t(typeof status === 'string' && status || (action === 'cancel' ? cancelled : '正在核对连接配置…'))));
      } else if (expired()) expire();
      else {
        // An uncertain reply must never replay the original approval or setup.
        cancelRequest(ctx, list, key, request);
        notify(failed);
      }
    }
    function cancel() {
      if (!current()) return;
      if (request) {
        const pause = !request.paused && request.kind !== 'confirm' && registry.read(() => pending?.cancel(request)) === 'pause';
        return answer(pause ? 'pause' : 'cancel');
      }
      if (installed) return finish('插件已安装到本机。', '已取消后续配置。');
      finish(cancelled, '可以继续描述需求。', false);
    }
    function button(item, group, choice, nativeActions = false) {
      let style = nativeActions ? 'sw-btn' : 'nask-btn';
      if (choice.primary) style += nativeActions ? ' sw-btn-primary' : ' primary';
      const el = node('button', style, t(choice.label));
      el.type = 'button';
      el.dataset.creationChoice = choice.id;
      el.addEventListener('click', () => {
        if (!current() || prompt !== item || !choices?.includes(choice)) return;
        if (fieldInput && choice.id !== 'cancel' && (fieldInput.value.trim() || composer()?.value?.trim()))
          return explain('请先提交已输入的内容，或清空后选择其他选项。');
        // Approval belongs to this click only, never a typed alias or a delayed callback.
        approving = choice.id === 'approve' && request?.kind === 'confirm';
        try { accept(choice.run, t(choice.label)); }
        finally { approving = false; }
      });
      group.append(el);
    }
    const composer = () => local?.input || ctx._mount?.()?.querySelector?.('#nchatInput');
    function fieldControl(item, group, field, title) {
      const input = node('input', 'connector-field');
      input.dataset.creationField = field.key;
      input.type = 'text';
      input.autocomplete = 'off';
      input.spellcheck = false;
      input.placeholder = field.placeholder;
      input.setAttribute('aria-label', t(title));
      if (field.joinLines) input.addEventListener('paste', event => {
        const text = event.clipboardData?.getData('text/plain');
        if (!text || !/[\r\n]/.test(text)) return;
        // A single-line input would concatenate an address and the next field.
        event.preventDefault();
        input.setRangeText(text.replace(/[\r\n]+/g, ' '), input.selectionStart, input.selectionEnd, 'end');
      });
      const next = node('button', 'sw-btn sw-btn-primary', t('下一步'));
      next.type = 'button';
      next.dataset.creationChoice = 'next';
      function submit() {
        if (!current() || prompt !== item || !textHandler) return;
        if (input.value.trim()) return reply(ctx, input);
        const other = composer();
        if (other?.value?.trim()) return reply(ctx, other);
        explain('请先填写这一项。');
        input.focus();
      }
      next.addEventListener('click', submit);
      input.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        event.stopPropagation();
        submit();
      });
      group.append(input, next);
      fieldInput = input;
      validate = field.validate;
    }
    // Private forms have no composer fallback, hidden form data or native submission.
    function privateForm(item, group, { fields, check, submit, prefill }) {
      const editor = composer();
      if (editor && !editor.readOnly) {
        const previous = editor.placeholder;
        const reminder = t('请在上方卡片中填写，内容不会进入对话。');
        editor.readOnly = true;
        editor.placeholder = reminder;
        restoreComposer = () => {
          editor.readOnly = false;
          if (editor.placeholder === reminder) editor.placeholder = previous;
        };
      }
      const grid = node('div', 'creation-fields');
      const next = node('button', 'sw-btn sw-btn-primary', t('下一步'));
      next.type = 'button';
      next.dataset.creationChoice = 'next';
      const active = () => current() && prompt === item && !!choices;
      function complete() {
        if (!active()) return;
        if (expired()) return expire();
        const data = Object.create(null);
        for (const { key, secret } of fields) {
          const value = controls.get(key).value;
          data[key] = secret ? value : value.trim();
        }
        const problem = registry.read(() => check(data), { message: failed });
        if (problem) {
          explain(problem.message || failed);
          controls.get(problem.key)?.focus();
          return;
        }
        accept(() => submit(data));
      }
      next.addEventListener('click', complete);
      for (const field of fields) {
        const labelText = t(field.label);
        const alreadyOptional = /(?:（|\()可选(?:[，,][^）)]*)?(?:）|\))|\boptional\b/i.test(labelText);
        const label = node('label', '', labelText + (!field.required && !field.default && !alreadyOptional ? t('（可选）') : ''));
        const bool = field.type === 'boolean' && !field.secret;
        const input = node(bool ? 'select' : 'input', 'connector-field');
        if (bool) {
          for (const value of ['true', 'false']) {
            const option = node('option', '', t(value === 'true' ? '是' : '否'));
            option.value = value;
            input.append(option);
          }
        } else {
          input.type = field.secret ? 'password' : 'text';
          input.placeholder = field.secret ? '' : field.example || '';
          input.spellcheck = false;
          input.autocapitalize = 'off';
          input.addEventListener('paste', event => {
            const text = event.clipboardData?.getData('text/plain');
            if (!text || !/[\r\n]/.test(text)) return;
            event.preventDefault();
            if (!active()) return;
            const clean = field.joinLines ? text.replace(/[\r\n]+/g, ' ') : field.paste?.(text) || text;
            if (/[\r\n]/.test(clean)) return explain('输入无效，请按要求重新填写。');
            input.setRangeText(clean, input.selectionStart, input.selectionEnd, 'end');
          });
        }
        input.autocomplete = field.secret ? 'new-password' : 'off';
        input.required = field.required;
        // Keep local corrections out of field metadata, placeholders and DOM attributes.
        input.value = prefill?.(field.key) ?? (field.secret ? '' : field.default || '');
        input.dataset.creationField = field.key;
        input.addEventListener('keydown', event => {
          if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229 || !active()) return;
          event.preventDefault();
          event.stopPropagation();
          const after = fields[fields.indexOf(field) + 1];
          if (after) controls.get(after.key).focus();
          else complete();
        });
        controls.set(field.key, input);
        label.append(input);
        grid.append(label);
      }
      item.append(grid);
      group.append(next);
    }
    function show(title, detail, options, onText, cancellable, { field, form, review, plain } = {}) {
      if (!current()) return;
      if (!Array.isArray(options) || options.some(option =>
        typeof option?.id !== 'string' || !option.id || option.id === 'cancel' || typeof option.label !== 'string' ||
        typeof option.run !== 'function' || option.aliases && (!Array.isArray(option.aliases) ||
          option.aliases.some(alias => typeof alias !== 'string'))) || onText && typeof onText !== 'function')
        throw new TypeError('Invalid creator prompt');
      natural = !!plain;
      const className = review ? '' : 'nask-ui show';
      const item = natural ? message('ai', title) : node('div', className);
      question = !natural && (options.length || onText) ? t(title) : '';
      choices = [...options];
      textHandler = onText;
      fieldInput = validate = null;
      if (cancellable) choices.push({ id: 'cancel', label: request?.paused ? '结束本次请求' : '取消', aliases: ['cancel', '退出'], run: cancel });
      clearControls();
      if (natural) {
        item.dataset.userContent = '';
        root.dataset.setupState = onText || options.length ? 'waiting' : 'working';
        const input = composer();
        if (input?.dataset && input.dataset.localSetup !== 'true') {
          localEditor = input;
          priorDraft = input.value;
          input.dataset.localSetup = 'true';
          if (input.value) clearInput(input);
        }
      } else if (review) {
        // Keep the same single-use choices and expiry for the modal and typed replies.
        item.hidden = true;
        closeReview = review(() => { if (current() && prompt === item) cancel(); });
      } else if (request?.kind === 'confirm' && request.previewFormat === 'sql' && detail) {
        // Match the native question shell while retaining the host's single-use
        // approval checkpoint. A typed answer must never authorize a write.
        item.className = 'access-request access-question ask-panel connector-sql-confirm';
        const body = node('div', 'access-body');
        body.append(node('div', 'access-target', t(title)), confirmation(request, detail));
        const footer = node('footer');
        const actions = node('div', 'ask-actions');
        for (const choice of choices.filter(option => option.id !== 'approve')) button(item, actions, choice, true);
        for (const choice of choices.filter(option => option.id === 'approve')) button(item, actions, choice, true);
        footer.append(actions);
        item.append(body, footer);
      } else {
        item.append(node('b', '', t(title)));
        if (detail) item.append(request?.kind === 'confirm' ? confirmation(request, detail) : node('i', '', t(detail)));
        const group = node('div', 'nask-btns');
        if (form) privateForm(item, group, form);
        if (field && onText) fieldControl(item, group, field, title);
        for (const choice of choices) button(item, group, choice);
        if (choices.length) item.append(group);
      }
      const focus = manual && !composer()?.value?.trim() && (fieldInput || controls.values().next().value);
      paint(item);
      if (focus) focus.focus({ preventScroll: true });
      if (natural && onText) composer()?.focus?.({ preventScroll: true });
      clearTimeout(timer);
      if (cancellable) timer = setTimeout(() => {
        if (prompt !== item || !choices) return;
        if (!current()) return dispose();
        if (request) return expire();
        if (installed) return cancel();
        finish('操作已过期，请重新开始。', '', false);
      }, Number.isFinite(request?.expiresAt) ? Math.max(1, request.expiresAt - Date.now()) : 15 * 60 * 1000);
    }
    const flow = {
      current, cancel, answer,
      // A companion view can mirror an option from this exact prompt. Approval stays on the card.
      choose(option) {
        if (!current() || !choices?.includes(option) || fieldInput || controls.size ||
            option.id === 'approve' || request?.kind === 'confirm') return;
        accept(option.run, t(option.label));
      },
      onDispose(fn) {
        if (closed) registry.read(fn);
        else hooks.push(fn);
      },
      installed(plugin) { installed = plugin; },
      finish(title, detail, done = true, connectionId) {
        if (!current()) return;
        if (request) return flow.ask(title, detail, [{ id: 'retry', label: '重试', run: () => start(flow) }]);
        // Bind the host's routing hint before releasing the creator. It is
        // optional, and never part of the next message or saved draft.
        if (done && kind === 'connector' && connectionId && !ctx.creationStarter) {
          const api = ctx._api?.();
          if (api?.rememberConnector) return Promise.resolve(api.rememberConnector(ctx._ref, connectionId))
            .catch(() => {}).then(() => finish(title, detail, done));
        }
        if (done && installed) {
          for (const extension of registry.all()) {
            if (!creator.enabled(extension.kind)) continue;
            const next = registry.read(() => extension.afterInstall?.(installed), null);
            if (next !== undefined && typeof next !== 'function') return cancel();
            if (next) {
              row.extension = extension;
              return run(() => next({ ...flow, finish }, title, detail));
            }
          }
        }
        finish(title, detail, done);
      },
      skip() {
        if (!current()) return;
        if (request) return cancel();
        if (local) return finish('没有找到匹配的连接，请核对服务名称或提供 MCP 服务地址。', '', false);
        unmatched.set(ctx, key);
        reset(ctx);
        sync(ctx, list, true);
      },
      compact() { compact = true; },
      prompt: (title, onText, options = [], cancellable = true) =>
        show(title, '', options, onText, cancellable, { plain: true }),
      // Local setup and reader choices share this turn's expiry, ownership
      // and cleanup. A question can never approve an operation.
      questions: (!request || request.kind === 'select' && request.reader === true) &&
        global.SoduWorkQuestions?.askUserQuestion ? (options, done) => {
        show('', '', [], null, true, { review(dismiss) {
          let live = true;
          const dialog = global.SoduWorkQuestions.askUserQuestion({
            ...options, anchor: ctx._mount?.()?.querySelector?.('.nbox'),
            onAnswer(result) {
              if (live && current() && choices) accept(() => done(result));
            },
            onCancel() { if (live) dismiss(); },
          });
          if (!dialog) Promise.resolve().then(dismiss);
          return () => { live = false; dialog?.close(); };
        } });
      } : undefined,
      form: (title, detail, form, options = []) => show(title, detail, options, null, true, { form }),
      ask: (title, detail, options = [], onText, field, review) => show(title, detail, options, onText, true, { field, review }),
      busy: (title, cancellable = false) => show(title, '', [], null, cancellable),
    };
    async function run(fn) {
      try { await fn(); }
      catch {
        if (!current()) return;
        if (request) return cancelRequest(ctx, list, key, request);
        if (installed) return cancel();
        finish(failed, '', false);
      }
    }
    function accept(fn, reply) {
      choices = textHandler = null;
      clearTimeout(timer);
      manual = true;
      clearControls();
      if (!natural && !compact && !prompt?.hidden) {
        if (question) root.insertBefore(message('ai', question), prompt);
        if (reply) root.insertBefore(message('user', reply), prompt);
      }
      void run(fn);
    }
    function explain(text) {
      if (!current() || !prompt) return;
      if (!hint) {
        hint = node('i', '');
        hint.setAttribute('role', 'status');
        prompt.append(hint);
      }
      hint.textContent = t(text);
      hint.scrollIntoView({ block: 'nearest' });
    }
    function consume(text, clear, sourceInput) {
      if (!current() || !choices) return false;
      if (controls.size) {
        explain('请在上方卡片中填写，内容不会进入对话。');
        return false;
      }
      // Field values like "default" or "cancel" are literal when typed in the card.
      const inline = sourceInput === fieldInput;
      if (fieldInput && (inline ? composer() : fieldInput)?.value?.trim()) {
        explain('请只在一处填写，清空另一处后再继续。');
        return false;
      }
      const choice = !inline && choices.find(item => [item.label, t(item.label), ...item.aliases || []]
        .some(value => normalize(value) === normalize(text)));
      if (choice?.id === 'approve' && request?.kind === 'confirm') {
        explain('请核对内容后点击确认执行。');
        return false;
      }
      const handler = textHandler;
      if (!choice && !handler) {
        explain(choices.length ? '请回复上方选项，或取消后继续对话。' : '正在处理，请稍候');
        return false;
      }
      const problem = !choice && registry.read(() => validate?.(text), failed);
      if (problem) {
        explain(typeof problem === 'string' ? problem : failed);
        sourceInput.focus?.();
        return false;
      }
      clear();
      // Never reflect arbitrary values into the transcript, even for a field
      // marked public by an authored definition.
      accept(choice ? choice.run : () => handler(text), choice ? t(choice.label) : t('已提供信息'));
      return true;
    }
    const row = session = { ctx, root, key, owner, entry, list, request, allowLeading, dispose, consume, explain, source, enabled,
      local, sameTurn, active: () => !closed, privateReply: () => natural && current() };
    if (expired()) return expire();
    source?.(true);
    void run(async () => {
      await start(flow);
      if (current() && !prompt) throw new TypeError('Creator did not present a prompt');
    });
  }

  // A failed checkpoint handler must not re-run the original operation on retry.
  function cancelRequest(ctx, list, key, request) {
    cancelOnlyKeys.set(ctx, key);
    begin(ctx, list, key, request.method, flow => flow.ask(unavailable, ''), false, null, request);
  }

  function active(ctx) { return session?.ctx === ctx && session.active(); }
  function dismissReceipt(ctx) {
    if (session?.ctx === ctx && session.local && !session.active()) reset(ctx);
  }
  function clearInput(input) {
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  function reply(ctx, input) {
    const text = input?.value?.trim();
    if (!active(ctx) || !text) return false;
    if (session.privateReply()) {
      if (ctx._attachments?.has?.() || ctx._messageAttachments?.has?.() || global.ConnectorSecretFile?.marked(text)) {
        session.explain('请移除附件，直接在输入框中回复。');
        return false;
      }
      return session.consume(input.value, () => clearInput(input), input);
    }
    if (ctx._messageAttachments?.has?.() || global.ConnectorSecretFile?.marked(text) ||
        global.CreationCredentials.contains(text)) {
      session.explain('请移除附件或凭据。敏感信息只填写到配置卡片。');
      return false;
    }
    return session.consume(text, () => clearInput(input), input);
  }
  // Resolve the installed creator, but do not create a model turn, grant its
  // development tools or put the user's setup message in the turn journal.
  async function startLocal(ctx, state, text, input, current, localOnly = false) {
    if (state?.kind !== 'connector' || !global.SoduWorkConnectorSetupConversation) return;
    const entry = registry.get(state.kind);
    const intent = localOnly ? state.templateKey && { templateKey: state.templateKey } :
      registry.read(() => entry?.setupIntent?.(text.trim(), state));
    if (!intent) return;
    const owner = global.SoduWorkAPI.taskStorageKey('ops');
    const list = ctx.creationStarter ? input.closest('.cp-mid')?.querySelector('.cp-hero-note')
      : ctx._mount()?.querySelector('#nchatList');
    const view = () => JSON.stringify([ctx._ref, ctx._viewEpoch, ctx._draftScopeEpoch, ctx.questionEpoch]);
    const key = view();
    const same = () => input.isConnected && list?.isConnected && view() === key &&
      owner && owner === global.SoduWorkAPI.taskStorageKey('ops') && !pendingKey(ctx) && !creator.restricted(ctx);
    if (!same() || !current() || active(ctx) || ctx._pending || ctx._snap?.pendingUi || ctx._localQueue?.length) {
      notify('请等待当前对话完成后再连接。');
      return false;
    }
    try {
      if (!await creator.resolve(ctx, state, text, []) || !same() || !current() || active(ctx)) return false;
    } catch {
      notify(unavailable);
      return false;
    }
    const submissionId = global.crypto.randomUUID();
    creator.bindSubmission(state, submissionId, Date.now());
    const localRequest = creator.takeSubmission(state, { text, submissionId });
    const request = localOnly ? intent : localRequest || intent;
    if (intent.custom && request.endpoint) request.custom = true;
    clearInput(input);
    const local = {
      input, current: same,
      release: () => creator.releaseLocal(ctx, state),
    };
    begin(ctx, list, key, state.kind, flow =>
      global.SoduWorkConnectorChat.start(flow, { ...request, localOnly }), true, null, null, null, local);
    return true;
  }
  function open(ctx, button, manual = true, expected) {
    if (creator.restricted(ctx)) return false;
    const list = button.closest('#nchatList');
    const card = button.closest('.nplugin-draft');
    let draft;
    const entry = (expected ? [expected] : registry.all()).find(item => {
      if (!item.artifact || !creator.enabled(item.kind)) return false;
      draft = registry.read(() => item.artifact.read(button, card));
      return !!draft;
    });
    if (!entry) {
      if (manual) notify(unavailable);
      return true;
    }
    const artifact = entry.artifact;
    if (!list || !card || draft.ref !== ctx._ref || !draft.revision || !draft.target) {
      if (manual) notify('请在当前对话打开最新成果');
      return true;
    }
    const latest = turn(ctx, manual && entry.kind === 'plugin', manual);
    if (!latest) return true;
    if (active(ctx)) {
      session.root.scrollIntoView({ block: 'nearest' });
      return true;
    }
    // A preflight repaint can replace the card. Only hide its exact verified revision.
    const hidden = new Map();
    const source = hide => {
      for (const [parent, display] of hidden) {
        if (!hide || parent.isConnected === false) {
          parent.style.display = display;
          hidden.delete(parent);
        }
      }
      if (!hide) return;
      for (const item of list.querySelectorAll(artifact.selector)) {
        const parent = item.closest('.nplugin-draft');
        if (!parent || hidden.has(parent)) continue;
        const other = item === button ? draft : registry.read(() => artifact.read(item, parent));
        if (other?.ref === draft.ref && other.target === draft.target && other.revision === draft.revision) {
          hidden.set(parent, parent.style.display || '');
          parent.style.display = 'none';
        }
      }
    };
    // A manual historical artifact cannot borrow the latest user's input.
    const current = !manual || button.closest('.nmsg.ai[data-delivery-current="true"][data-delivery-final="true"]');
    const state = current && creator.current(ctx);
    begin(ctx, list, latest.key, entry.kind, flow => artifact.start(flow, draft, current ? latest.user?.text || '' : '',
      state?.kind === entry.kind ? state : undefined, current ? latest.user : undefined), manual, source);
    return true;
  }
  function openTarget(ctx, target) {
    if (!target.closest('.nplugin-draft')) return false;
    const match = registry.artifactTarget(target);
    if (!match) return false;
    if (!match.entry?.artifact) {
      notify(unavailable);
      return true;
    }
    return open(ctx, match.button, true, match.entry);
  }
  function sync(ctx, list, settled) {
    const key = pendingKey(ctx);
    if (session?.ctx === ctx && !session.enabled()) {
      if (!session.request) interrupted.set(ctx, session.key);
      reset(ctx);
    }
    if (key) {
      if (session?.ctx === ctx && session.key === key && session.root.isConnected &&
          session.owner === global.SoduWorkAPI.taskStorageKey('ops')) return;
      const request = ctx._snap.pendingUi;
      const checkpoint = registry.checkpoint(request);
      if (!checkpoint?.pending || (checkpoint.entry && !creator.enabled(request.method)) || cancelOnlyKeys.get(ctx) === key)
        return cancelRequest(ctx, list, key, request);
      return begin(ctx, list, key, request.method, flow => checkpoint.pending.start(flow, request), false, null, request, checkpoint);
    }
    if (session?.ctx === ctx && session.local && session.sameTurn() && session.root.isConnected &&
        session.owner === global.SoduWorkAPI.taskStorageKey('ops')) return;
    const state = creator.current(ctx);
    if (!state?.kind && !session) return;
    const latest = settled && turn(ctx, session?.ctx === ctx && session.allowLeading);
    if (session?.ctx === ctx && (session.key !== latest?.key || !session.root.isConnected ||
        session.owner !== global.SoduWorkAPI.taskStorageKey('ops'))) reset(ctx);
    if (session) return session.source?.(true);
    if (!latest?.user || interrupted.get(ctx) === latest.key || !creator.enabled(state?.kind)) return;
    const entry = registry.get(state.kind);
    if (!entry) return;
    const kind = entry.kind;
    const plugins = latest.user.plugins?.length ? latest.user.plugins : ctx._snap.activePlugins;
    if (!Array.isArray(plugins) || !plugins.some(item => (item?.pluginId || item) === entry.pluginId)) return;
    const plan = unmatched.get(ctx) === latest.key ? undefined :
      registry.read(() => entry.plan?.(latest.user.text, state, latest.user), null);
    if (plan !== undefined && (typeof plan?.start !== 'function' ||
        plan.preferArtifact !== undefined && typeof plan.preferArtifact !== 'boolean')) {
      interrupted.set(ctx, latest.key);
      notify(unavailable);
      return;
    }
    if (entry.artifact && !entry.artifact.manualOnly && (!plan || plan.preferArtifact)) {
      const selector = '.nmsg.ai[data-delivery-current="true"][data-delivery-final="true"] ' + entry.artifact.selector;
      const actions = list.querySelectorAll(selector);
      if (actions.length === 1) return open(ctx, actions[0], false, entry);
    }
    if (plan) begin(ctx, list, latest.key, kind, plan.start, false);
  }
  registry.onRemove(entry => {
    if (session?.entry !== entry && session?.extension !== entry) return;
    const { ctx, list, key, request } = session;
    if (!request) interrupted.set(ctx, key);
    reset(ctx);
    if (request) sync(ctx, list, false);
  });
  global.addEventListener('soduwork-data-scope-changed', () => { if (session) reset(session.ctx); });
  global.SoduWorkCreationDialogue = Object.freeze({ sync, open, openTarget, reset, active, reply, startLocal, dismissReceipt });
})(window);
