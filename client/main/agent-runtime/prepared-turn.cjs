'use strict';
function currentOptions(state, opts) {
  const accessPolicy = state.nextAccessPolicy || state.accessPolicy || opts.accessPolicy;
  return { ...opts, capabilityIds: state.capabilityIds, accessPolicy,
    connectorTransport: 'runner', resolveAgentReader: undefined,
    readOnly: accessPolicy ? accessPolicy.mode === 'readonly' : opts.readOnly };
}

function discoveryOptions(state, opts) {
  // Remember a hit only in this dequeue's host context. A revocation while
  // preparing the turn must never reroute the request through the old CLI.
  const current = currentOptions(state, opts);
  current.connectorReaderMatched = false;
  if (typeof opts.matchConnectorReader === 'function') {
    current.matchConnectorReader = text => {
      // Only an explicit miss may continue to the existing connector path.
      try { if (opts.matchConnectorReader(text) === false) return false; }
      catch { /* Keep local discovery diagnostics out of the transcript. */ }
      current.connectorReaderMatched = true;
      return true;
    };
  }
  return current;
}

// Share plugin, skill, and on-demand connector preparation with Runner; credentials live only for the executing turn.
async function send(context) {
  const { state, opts, next, skillTurn, pluginTurn, emit, invalidateObservation,
    redactors, appendUser, dispatch, continueTurn, conversationPrompt, skillRows, TURN_SKILLS } = context;
  const cancelled = () => Boolean(state.disposed || state.cancelRequested || state.goalPaused || next.stopRequested);
  invalidateObservation();
  state.preparingPlugins = true;
  state.status = 'streaming';
  if (next.options.skills?.length) state.statusText = '正在加载所选技能…';
  else if (pluginTurn.requestedIds(next.options).length) state.statusText = '正在加载所选插件…';
  else state.statusText = next.attachments?.length ? '正在加载材料…' : '正在准备…';
  emit('changed');
  const selectedSkills = await skillTurn.prepareRunner(opts, next.options);
  // Use current turn permissions over the opening snapshot so a read-only revision cannot issue connector tickets.
  const current = currentOptions(state, opts);
  const prepared = selectedSkills.ok ? await pluginTurn.prepare(current, next.options, cancelled, {
    allowUnavailableApp: !next.options.taskId && !current.taskRef && current.intent !== 'goal' &&
      !state.goalEnabled && !state.goalVisible && !next.options.goalMode && !next.attachments?.length,
  }, next.text)
    : { ...selectedSkills, cleanup() {} };
  state.preparingPlugins = false;
  let imageGrant;
  try {
    if (cancelled() || prepared.cancelled) {
      state.status = 'aborted'; state.statusText = '已停止';
      return prepared.cancelled ? { ok: true, cancelled: true, notSent: true, reason: prepared.reason } : { ok: true, cancelled: true };
    }
    // Current Runner transports cannot bind a tool callback to the executing
    // agent and turn. Never forward a reader or its contents to a native job.
    if (!prepared.ok || prepared.reader || opts.connectorReaderMatched) {
      const failure = !prepared.ok ? prepared : {
        code: 'UNSUPPORTED', failureKind: 'connector-reader', retrySafe: false, notSent: true,
        reason: '当前运行时不支持按轮隔离的只读连接器，请切换到支持此能力的运行时。',
      };
      if (failure.failureKind === 'skill-selection') context.onSkillFailure(failure);
      // A first-turn local denial has no Runner job to observe. Keep the
      // failure receipt, but allow the user to switch to a capable adapter.
      if (failure.failureKind === 'connector-reader' && failure.notSent === true &&
          state.started === false && !state.recoveryRequired && !state.turnSubmissionPending &&
          !state.unconfirmedAdmissionKey) state.terminalConfirmed = true;
      state.status = 'unreachable'; state.statusText = failure.reason;
      state.completion = { reason: 'error', error: failure.reason };
      emit('changed');
      return { ok: false, reason: failure.reason, failureKind: failure.failureKind,
        retrySafe: failure.retrySafe !== false,
        ...(failure.code ? { code: failure.code } : {}),
        ...(failure.notSent === true ? { notSent: true } : {}),
        ...(failure.pluginAuthorization ? { pluginAuthorization: failure.pluginAuthorization } : {}) };
    }
    if (prepared.hasSecrets) redactors.add(prepared.redact);
    let materialUnderstanding = { eligible: false, prompt: '' };
    if (next.attachments?.length) {
      try {
        materialUnderstanding = await require('../conversation/conversation-input-preparation.cjs').prepare({
          text: Object.prototype.hasOwnProperty.call(next.options.inputPreparation || {}, 'userText')
            ? next.options.inputPreparation.userText : next.text,
          files: next.attachments, plugins: prepared.badges,
          fallback: Boolean(next.options.inputPreparation?.fallback), signal: next.signal,
        });
      } catch (error) {
        materialUnderstanding = { eligible: true, status: 'error', prompt: '本轮附件理解准备失败：' + String(error?.message || error) +
          '\n请不要假设附件内容已经读取；如需继续，请先说明处理目标或重新提供材料。' };
      }
    }
    if (cancelled()) return { ok: true, cancelled: true };
    if (context.selectedImage) {
      const revision = (state.nextAccessPolicy || state.accessPolicy)?.revision;
      imageGrant = await require('./image-generation-grant.cjs').acquire({
        app: context.app, handle: context.handle, identity: context.identity, selected: context.selectedImage,
        localChatRef: state.model.localOnly ? state.model.modelRef || state.model.id : undefined,
        turnId: next.options.submissionId || next.id,
        isCurrent: () => !cancelled() && state.status !== 'unreachable' && state.turnQueue.active() === next &&
          (state.nextAccessPolicy || state.accessPolicy)?.revision === revision &&
          require('./image-generation-grant.cjs').sameRoute(state, opts, next, context.selectedImage),
        onLocalUsage: receipt => {
          (state.imageUsage ||= []).push({ ...receipt, agent: state.adapterId, provider: '' });
          emit('usage');
        },
        onFile: mediaArtifact => emit('image-generation', { mediaArtifact }),
      });
      if (imageGrant) redactors.add(imageGrant.redact);
    }
    if (cancelled()) return { ok: true, cancelled: true };
    const materialPrompt = materialUnderstanding.eligible ? materialUnderstanding.prompt : '';
    const options = { ...next.options, plugins: prepared.badges,
      [TURN_SKILLS]: require('../pi-session/creation-turn.cjs').selected(next.options.pluginIds)
        ? [] : skillTurn.runnerRows(skillRows(state.selectedSkills), selectedSkills),
      [pluginTurn.RESOURCE_BUNDLES]: prepared.resourceBundles,
      promptText: prepared.augment([materialPrompt, next.options.promptText || conversationPrompt(next.text, current, state.messages),
        selectedSkills.prompt, imageGrant?.guide].filter(Boolean).join('\n\n')) };
    appendUser(next.text, next.attachments, prepared.badges, next.options.sentAt, next.options.submissionId);
    emit('turn-dequeued', { queueId: next.id, taskId: next.options.taskId || '' });
    return await (state.started ? continueTurn(next.text, next.attachments, options)
      : dispatch(next.text, next.attachments, options));
  } finally {
    if (imageGrant) { imageGrant.cleanup(); redactors.delete(imageGrant.redact); }
    prepared.cleanup();
  }
}
module.exports = { discoveryOptions, send };
