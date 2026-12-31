/* Generate visible execution-status wording from standard snapshots without scheduling sessions. */
(function (global) {
  'use strict';

  /*
   * Translate dynamic status fragments before concatenation because DOM lookup matches whole
   * phrases. zh-CN translation preserves the original text.
   */
  function tx(value) {
    const i18n = global.SoduWorkI18n;
    if (!i18n || typeof i18n.translateText !== 'function') return value;
    return i18n.translateText(value);
  }

  function needsWorkspaceRelocation(snapshot) {
    return snapshot?.localReplica === true && !snapshot.cloudHandoff &&
      snapshot.historyRecovery?.reasonCode === 'WORKSPACE_RELOCATION_REQUIRED';
  }

  function canSendHistoryDraft(snapshot) {
    if (!snapshot || snapshot.openBlocked || needsWorkspaceRelocation(snapshot)) return false;
    if (snapshot.localReplica && !snapshot.cloudHandoff && snapshot.execution?.canForkOnDevice === true &&
        !snapshot.execution.canContinueOnDevice) return true;
    if (snapshot.historyRecovery?.bodyMissing) return false;
    const reason = snapshot.historyRecovery?.reasonCode;
    if (snapshot.cloudHandoff) return reason === 'HISTORY_CACHED_TASK_COPY' && snapshot.cloudHandoff.workflow === true &&
      snapshot.cloudHandoff.workflowRecovery?.canRetry !== true;
    return snapshot.localReplica === true && snapshot.execution?.canContinueOnDevice !== true &&
      ['HISTORY_UNRESOLVED_TOOLS', 'HISTORY_CACHED_TASK_COPY'].includes(reason);
  }

  function canReopenHistory(snapshot) {
    return snapshot?.localReplica === true && !snapshot.openBlocked && !snapshot.cloudHandoff &&
      snapshot.execution?.readOnly === true && snapshot.execution.canContinueOnDevice === false &&
      (snapshot.historyRecovery?.bodyMissing ? snapshot.execution.canForkOnDevice === true
        : ['HISTORY_INCOMPLETE', 'WORKSPACE_RELOCATION_REQUIRED'].includes(snapshot.historyRecovery?.reasonCode));
  }

  function modelDiagnostic(value, inline = false) {
    const source = String(value || '');
    const http = source.match(/^(.*)（HTTP ([45]\d{2})）( \[soduwork-trace:[a-f0-9]{32}\])?$/);
    const detail = http ? http[1] : source;
    // Only our finite, sanitized model diagnostics have this catalog prefix.
    // Unknown provider text must not be translated as an ordinary UI label.
    const key = 'model.detail.' + detail;
    const translated = global.SoduWorkI18n?.t?.(key, '');
    if (!translated || translated === key) return source;
    if (inline && !http) return translated.replace(/[.。]$/, '');
    return http ? tx('{reason}（HTTP {status}）').replace('{reason}', () => translated)
      .replace('{status}', () => http[2]) + (http[3] || '') : translated;
  }

  function notice(value) {
    const source = String(value || '');
    const locale = global.SoduWorkI18n?.getLocale?.() || 'zh-CN';
    if (locale === 'zh-CN') return source;
    const diagnostic = modelDiagnostic(source);
    if (diagnostic !== source) return diagnostic;
    // Localize system-owned status envelopes only; model replies and user names stay untouched.
    const interrupted = source.match(/^模型服务在回答过程中中断了这一轮(?:（([\s\S]*)）)?。(?:已自动重试 (\d+) 次。)?已有内容和工具结果已保留，(可恢复这一轮继续|请检查模型服务或配置后再继续)。$/);
    if (interrupted) {
      const [, reason, count, action] = interrupted;
      const summary = reason ? tx('模型服务在回答过程中中断了这一轮（{reason}）。')
        .replace('{reason}', () => modelDiagnostic(reason, true)) : tx('模型服务在回答过程中中断了这一轮。');
      let retry = '';
      if (count === '1') retry = tx('已自动重试 1 次。');
      else if (count) retry = tx('已自动重试 {count} 次。').replace('{count}', () => count);
      return [summary, retry, tx('已有内容和工具结果已保留，' + action + '。')].filter(Boolean).join(' ');
    }
    const paused = source.match(/^上一项「([\s\S]+)」尚未完成，请处理后继续队列$/);
    if (paused) {
      // The title can contain punctuation or replacement tokens. Only translate the surrounding text.
      if (paused[1].startsWith('附件 ')) return tx('上一项「附件 {file}」尚未完成，请处理后继续队列')
        .replace('{file}', () => paused[1].slice('附件 '.length));
      return tx('上一项「{item}」尚未完成，请处理后继续队列').replace('{item}', () => paused[1]);
    }
    const wrapped = source.match(/^(这一轮没发出去|这一轮没跑成|打不开对话|开不了对话|需求执行失败)（([\s\S]*)）$/);
    if (wrapped) return tx(wrapped[1] + '（{reason}）').replace('{reason}', () => notice(wrapped[2]));
    const patterns = [
      ['当前会话没有授权', '请新建会话并开启对应能力后再使用这个插件', true],
      ['当前会话是只读模式，插件还需要', '请改为可读写后重新开始会话', true],
      ['当前对话尚未接入插件依赖的连接器', '请在插件或连接器设置中完成连接并启用后重试', false],
      ['当前对话底座不支持插件声明的能力', '', true],
    ];
    const labels = new Set(['浏览网页', 'Office 文档', '操作电脑', '文件处理', '命令与构建', '代码仓库']);
    const parts = source.split(new RegExp('；(?=' + patterns.map(([prefix]) => prefix + '：').join('|') + ')'));
    const localized = parts.map(part => {
      for (const [prefix, suffix, capabilities] of patterns) {
        const begin = prefix + '：', end = suffix ? '。' + suffix : '';
        if (!part.startsWith(begin) || (end && !part.endsWith(end))) continue;
        const namesSource = part.slice(begin.length, end ? -end.length : undefined);
        const names = capabilities ? namesSource.split('、').map(label => labels.has(label) ? tx(label) : label).join(', ') : namesSource;
        return tx(begin + '{names}' + end).replace('{names}', () => names);
      }
      return tx(part);
    });
    return localized.every((part, index) => part === parts[index]) ? tx(source) : localized.join('; ');
  }

  global.addEventListener?.('soduwork-locale-change', () => {
    global.document?.querySelectorAll?.('[data-runtime-notice]').forEach(node => {
      node.textContent = notice(node.getAttribute('data-runtime-notice'));
    });
  });

  const LONG_WORK_COPY = [
    '暂未收到新的执行结果，可随时停止',
    '当前步骤用时较长，可随时停止',
  ];

  function seed(ref) {
    let value = 0;
    for (const char of String(ref || 'soduwork')) value = (value * 31 + char.charCodeAt(0)) >>> 0;
    return value;
  }

  function longWork(ref, execution) {
    const elapsed = Math.max(90000, Number(execution && execution.elapsedMs) || 90000);
    const phase = Math.floor((elapsed - 90000) / 60000);
    return tx(LONG_WORK_COPY[(seed(ref) + phase) % LONG_WORK_COPY.length]);
  }

  function rotating(ref, now) {
    const phase = Math.floor(Number(now || Date.now()) / 14000);
    return tx(LONG_WORK_COPY[(seed(ref) + phase) % LONG_WORK_COPY.length]);
  }

  function work(snapshot, pending, ref, firstStage) {
    const snap = snapshot || {};
    const execution = snap.execution || {};
    if (!pending && waiting(snap)) return notice(snap.statusText || execution.controlled?.reason || '等待输入');
    if (snap.status === 'queued') {
      const position = Math.max(0, Number(execution.queuePosition || 0));
      const reported = String(snap.statusText || '').trim();
      // Preserve reported queue diagnostics ahead of stale output or an
      // optimistic draft. Only the standard position label is reconstructed.
      if (reported && !(position > 0 && /^排队中(?:\s*·\s*(?:第|前面)\s*\d+\s*项)?$/.test(reported)))
        return notice(reported);
      return tx('排队中') + (position > 0 ? ' · ' + tx('第 {count} 项').replace('{count}', () => String(position)) : '');
    }
    if (waitingForStart(snap, pending)) return Number(execution.startupWaitSince) > 0 &&
      Date.now() - Number(execution.startupWaitSince) >= 90000
      ? tx('执行环境启动时间较长，可停止后检查底座状态') : tx('等待启动');
    const harness = execution.harness || {};
    if (snap.modelRetry && snap.modelRetry.active) {
      const remaining = Math.ceil((Number(snap.modelRetry.retryAt) - Date.now()) / 1000);
      if (Number.isFinite(remaining) && remaining > 0) return tx('模型服务暂时异常，' + remaining +
        ' 秒后重连（' + snap.modelRetry.attempt + '/' + snap.modelRetry.max + '），已完成的工作会保留…');
      return tx('模型服务暂时异常，正在重连（' + snap.modelRetry.attempt + '/' + snap.modelRetry.max + '），已完成的工作会保留…');
    }
    if (execution.quality && execution.quality.phase === 'implementing') {
      return tx('正在按计划执行任务');
    }
    if (execution.quality && execution.quality.phase === 'repairing') {
      const focus = harness.focus && String(harness.focus.reason || '').trim();
      if (focus) return tx('正在定向修复：' + focus.slice(0, 58) + (focus.length > 58 ? '…' : ''));
      return tx('正在修复问题并重新验证');
    }
    if (execution.quality && execution.quality.phase === 'reviewing') {
      const score = harness.score;
      if (score && Number.isFinite(Number(score.total))) {
        return tx('正在独立复核，当前质量 ' + Number(score.total) + '/' +
          Number(score.threshold || harness.qualityThreshold || 85) + '…');
      }
      return tx('正在核验执行结果');
    }
    if (execution.stalled) {
      const tools = global.ChatTools?.displayTools?.(snap) || snap.tools || [];
      const running = [...tools].reverse().find((tool) => tool.state === 'running');
      const view = running && global.ChatTools && global.ChatTools.render(running);
      const idleSeconds = Math.max(1, Math.round(Number(execution.idleMs || 0) / 1000));
      if (view) {
        return [tx(view.title), tx(view.sub)].filter(Boolean).join(' ') +
          tx('已有 ' + idleSeconds + ' 秒没有新进展；现场已保留，达到本类安全上限后会自动停止并换方案…');
      }
      return longWork(ref, execution);
    }
    if (execution.longRunning) {
      const seconds = Math.round(Number(execution.tool?.elapsedMs) / 1000);
      return Number.isFinite(seconds) && seconds > 0
        ? tx('当前操作已持续 {seconds} 秒').replace('{seconds}', String(seconds))
        : tx('任务仍在执行，请稍候');
    }
    // One label throughout admission. A pending follow-up can still see the last turn's reply.
    if ((!ref && firstStage === 'checking') ||
        (pending && !execution.running && (snap.status !== 'streaming' || execution.waitingForStart))) return tx('正在准备本轮对话');
    if (global.ChatTools && global.ChatTools.status) return global.ChatTools.status(snap, pending);
    const tools = global.ChatTools?.displayTools?.(snap) || snap.tools || [];
    const running = [...tools].reverse().find((tool) => tool.state === 'running');
    if (running) return tx('正在等待执行结果');
    const last = snap.messages?.at(-1);
    if (last?.role === 'assistant' && last.blocks?.at(-1)?.kind === 'text') return tx('正在组织回复内容');
    if (last?.role === 'assistant' && last.blocks?.at(-1)?.kind === 'thinking') return tx('正在梳理解决思路');
    return tx('正在分析任务需求');
  }

  function waiting(snapshot) {
    return snapshot?.status === 'waiting-user' || Boolean(snapshot?.pendingUi ||
      snapshot?.pendingPermissions?.length || snapshot?.execution?.waitingPermission);
  }

  function waitingForStart(snapshot, pending) {
    // While the submitted bubble is still local, preparation owns both the clock
    // and the indicator. A confirmed queue position always takes precedence.
    return snapshot?.status === 'queued' || (!pending && snapshot?.execution?.waitingForStart === true);
  }

  // Streaming patches and a fresh render must choose the same status row.
  function progressIndicator(snapshot, pending) {
    if (waiting(snapshot)) return pending ? 'dot' : 'waiting';
    if (waitingForStart(snapshot, pending) || snapshot?.modelRetry?.active || snapshot?.execution?.stalled) return 'dot';
    return 'spark';
  }

  function activeCompletion(snapshot) {
    const execution = snapshot?.execution;
    const queue = execution?.turnQueue;
    if (!queue?.activeQueueId) return null;
    const receipt = queue.tasks?.find(task => task.queueId === queue.activeQueueId && task.status === 'completed');
    if (receipt) return Number(receipt.at) || 0;
    if (execution.timingTurn === queue.activeQueueId && execution.controlled?.status === 'completed')
      return Number(execution.terminalAt) || 0;
    return null;
  }

  function canStopGeneration(snapshot) {
    if (snapshot?.cloudHandoff?.canSend === false) return false;
    const execution = snapshot?.execution || {};
    return activeCompletion(snapshot) === null &&
      (['streaming', 'queued'].includes(snapshot?.status) || execution.running === true || execution.waitingForStart === true ||
        ['executing', 'implementing', 'reviewing', 'repairing'].includes(execution.quality?.phase));
  }

  function runtimeBusy(snapshot, pending, pendingSentAt) {
    const snap = snapshot || {};
    // An occupied queue is not evidence of model execution while it waits.
    if (!pending && waiting(snap)) return false;
    const execution = snap.execution || {};
    const quality = execution.quality || {};
    const queue = execution.turnQueue || {};
    const terminalAt = Number(execution.terminalAt || 0);
    const sentAt = Number(pendingSentAt || 0);
    const completedAt = activeCompletion(snap);
    // The finished turn can still own the queue while its output is saved.
    if (completedAt !== null) return Boolean(pending && completedAt > 0 && sentAt > completedAt);
    const pendingAfterTerminal = Boolean(pending && terminalAt > 0 &&
      Number.isFinite(sentAt) && sentAt >= terminalAt);
    const queuedAfterTerminal = Number(execution.queued || 0) > 0;
    // The provider and evidence cleanup remain fenced internally, but the
    // completed stalled turn must stop its timer. A later user submission or
    // an accepted queued turn starts visible work again.
    if (execution.stopKind === 'agent-stall' &&
        !pendingAfterTerminal && !queuedAfterTerminal) return false;
    return Boolean(['streaming', 'queued'].includes(snap.status) || execution.running ||
      queue.activeQueueId || queue.activeTaskId || pending ||
      ['executing', 'implementing', 'reviewing', 'repairing'].includes(quality.phase));
  }

  function usageValue(usage) {
    if (!usage || typeof usage !== 'object') return null;
    const read = keys => {
      for (const key of keys) {
        if (usage[key] == null || usage[key] === '') continue;
        const value = Number(usage[key]);
        if (Number.isFinite(value) && value >= 0) return value;
      }
      return null;
    };
    const input = read(['input', 'inputTokens', 'input_tokens', 'promptTokens', 'prompt_tokens']);
    const total = read(['total', 'totalTokens', 'total_tokens']);
    const output = read(['output', 'outputTokens', 'output_tokens', 'completionTokens', 'completion_tokens']);
    const reasoning = read(['reasoning', 'reasoningTokens', 'reasoning_tokens', 'output_reasoning_tokens', 'thinking_tokens']);
    const details = usage.output_tokens_details || usage.outputTokensDetails || usage.completion_tokens_details || {};
    const nested = Number(details.reasoning_tokens ?? details.reasoningTokens ?? 0);
    // Provider details are a breakdown of output, never an additional charge.
    // SoduWork's flattened reasoning field may be separate; a reported total wins.
    if (output !== null) {
      if (reasoning === null) return Math.round(output);
      if (total !== null && input !== null) {
        const cache = Object.hasOwn(usage, 'input')
          ? (read(['cacheRead', 'cacheReadTokens']) || 0) + (read(['cacheWrite', 'cacheWriteTokens']) || 0) : 0;
        return Math.round(Math.max(output, total - input - cache));
      }
      return Math.round(output + reasoning);
    }
    if (total !== null && input !== null) return Math.max(0, Math.round(total - input));
    if (reasoning !== null) return Math.round(reasoning);
    return nested > 0 ? Math.round(nested) : null;
  }

  function estimateOutput(message) {
    return (message?.blocks || []).reduce((total, block) => {
      if (!block || !['thinking', 'text'].includes(block.kind)) return total;
      let cjk = 0, other = 0;
      for (const char of String(block.text || '')) {
        if (/[\u3400-\u9fff]/.test(char)) cjk++;
        else if (!/\s/.test(char)) other++;
      }
      return total + cjk + Math.ceil(other / 4);
    }, 0);
  }

  const spark = '<span class="nstatus-spark" aria-hidden="true">' +
    '<svg viewBox="0 0 32 32" fill="currentColor" focusable="false">' +
    '<path transform="translate(13.08 18.05)" d="M-.95-11.36 C-.73-12.59 .73-12.59 .95-11.36 C2.14-4.78 4.37-2.27 10.88-.95 C12.11-.7 12.11 .7 10.88 .95 C4.37 2.27 2.14 4.78 .95 11.36 C.73 12.59 -.73 12.59 -.95 11.36 C-2.14 4.78 -4.37 2.27 -10.88 .95 C-12.11 .7 -12.11 -.7 -10.88 -.95 C-4.37 -2.27 -2.14 -4.78 -.95 -11.36Z"/>' +
    '<path transform="translate(25.13 6.78)" d="M-.57-5.1 Q0-6.48 .57-5.1 C1.24-2.22 2.04-1.31 4.93-.54 Q6.37 0 4.93 .54 C2.04 1.31 1.24 2.22 .57 5.1 Q0 6.48 -.57 5.1 C-1.24 2.22 -2.04 1.31 -4.93 .54 Q-6.37 0 -4.93 -.54 C-2.04 -1.31 -1.24 -2.22 -.57 -5.1Z"/>' +
    '</svg></span>';

  function updateCopy(copy, text) {
    if (copy.textContent === text) return;
    copy.textContent = text;
    if (copy.previousElementSibling?.classList.contains('nstatus-spark') &&
        global.matchMedia?.('(prefers-reduced-motion: no-preference) and (forced-colors: none)').matches &&
        !copy.getAnimations().some(animation => animation.id === 'nstatus-change')) {
      copy.animate([{ opacity: .55 }, { opacity: 1 }], { id: 'nstatus-change', duration: 170, easing: 'ease-out' });
    }
  }

  function createThinking(read) {
    let thinkingTimer = 0;
    let thinkingStartedAt = 0;
    let thinkingObservedElapsed = null;
    let thinkingRef = '';
    let thinkingTurnKey = '';
    let thinkingUseSubmitTime = false;
    let thinkingActive = false;
    let thinkingElapsedMs = 0;
    let slowStatusTimer = 0;
    let slowStatusSlot = -1;
    let estimateRef = "", feedbackAt = 0;
    const tokenEstimates = new Map();
    const state = () => (typeof read === 'function' ? read() : {}) || {};
    const escape = (value) => {
      const current = state();
      if (typeof current.esc === 'function') return current.esc(value);
      return String(value == null ? '' : value).replace(/&/g, '&amp;')
        .replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    };
    const tokenText = (value) => {
      const current = state();
      return typeof current.tokenText === 'function' ? current.tokenText(value) : String(Number(value || 0));
    };
    function turnMessages() {
      const current = state();
      if (current.pending) return [];
      const messages = (current.snap && current.snap.messages) || [];
      let lastUser = -1;
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        if (messages[i] && messages[i].role === 'user') { lastUser = i; break; }
      }
      const identity = String(current.ref || current.sessionId || "") + ":" + lastUser;
      if (estimateRef !== identity) { estimateRef = identity; tokenEstimates.clear(); }
      return lastUser >= 0 ? messages.slice(lastUser + 1) : [];
    }
    function estimateTokens(value, key) {
      const text = String(value || '');
      if (!text) return 0;
      const previous = tokenEstimates.get(key);
      const append = previous && text.startsWith(previous.text);
      let cjk = append ? previous.cjk : 0, other = append ? previous.other : 0;
      for (const char of append ? text.slice(previous.text.length) : text) {
        if (/[\u3400-\u9fff]/.test(char)) cjk += 1;
        else if (!/\s/.test(char)) other += 1;
      }
      tokenEstimates.set(key, { text, cjk, other });
      while (tokenEstimates.size > 64) tokenEstimates.delete(tokenEstimates.keys().next().value);
      return cjk + Math.ceil(other / 4);
    }
    function estimateMessage(message, index) {
      return ((message && message.blocks) || []).reduce((sum, block, blockIndex) =>
        sum + (block && (block.kind === 'thinking' || block.kind === 'text')
          ? estimateTokens(block.text, index + ':' + blockIndex) : 0), 0);
    }
    function tokenInfo() {
      const current = state();
      const messages = turnMessages();
      const live = current.snap?.status === 'streaming' || runtimeActive(current);
      let value = 0, estimated = false, known = false;
      messages.filter(message => message && message.role === 'assistant').forEach((message, index) => {
        const actual = usageValue(message.usage);
        if (actual !== null && message.done === true) { value += actual; known = true; return; }
        const estimate = estimateMessage(message, index);
        // Initial SDK usage is often all zero while thinking deltas are arriving.
        // A partial/stale counter must not freeze the visible live estimate.
        if (actual === null || (live && message.done !== true && estimate > actual)) {
          value += estimate; estimated = estimated || estimate > 0; known = known || estimate > 0;
        } else { value += actual; known = true; }
      });
      // A fresh turn starts its display counter at zero until output arrives.
      // Missing usage after a finished segment remains unknown.
      const hasTurn = (current.snap?.messages || []).some(message => message?.role === 'user');
      const initial = Boolean(current.pending || hasTurn && (live || current.snap?.status === 'queued')) &&
        messages.every(message => message?.role !== 'assistant' ||
          (message.done !== true && !(message.blocks || []).some(block => block &&
            (!['thinking', 'text'].includes(block.kind) || String(block.text || '').trim()))));
      return { value, estimated, known, initial };
    }
    function elapsedText(elapsedMs) {
      if (elapsedMs === null) return tx('未记录');
      const seconds = Math.max(0, Math.floor(Number(elapsedMs || 0) / 1000));
      if (seconds < 60) return seconds + 's';
      const minutes = Math.floor(seconds / 60);
      return minutes + 'm ' + String(seconds % 60).padStart(2, '0') + 's';
    }
    function runtimeActive(current) {
      const snap = current && current.snap || {};
      if (waiting(snap)) return false;
      const execution = snap.execution || {};
      const phase = execution.quality && execution.quality.phase;
      if (execution.stopKind === 'agent-stall') return false;
      return execution.running === true ||
        ['executing', 'implementing', 'reviewing', 'repairing'].includes(phase);
    }
    function snapshotElapsedMs() {
      const current = state();
      if (!runtimeActive(current) && (current.pending || !current.snap?.execution?.controlled &&
          !current.snap?.messages?.some(message => message.role === 'assistant'))) return null;
      const raw = current.snap?.execution?.elapsedMs;
      if (raw == null) return null;
      const value = Number(raw);
      return Number.isFinite(value) && value >= 0 ? value : null;
    }
    function completedElapsedMs(current) {
      if (current.pending || runtimeActive(current)) return null;
      const snap = current.snap || {}, messages = snap.messages || [];
      if (snap.execution?.controlled) return snapshotElapsedMs();
      if (snap.execution?.cloud) return snapshotElapsedMs();
      let final = -1, from = -1;
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i]?.role === 'assistant' && final < 0) final = i;
        if (messages[i]?.role === 'user') { from = i; break; }
      }
      if (final < 0 || messages[final].done === false) return null;
      const absolute = snap.history?.messageIndices?.[final] ?? ((Number(snap.history?.messageStart) || 0) + final);
      const receipt = (snap.turnMetrics || []).find(row => row.fromMessage <= absolute && row.toMessage >= absolute);
      if (Number.isFinite(receipt?.elapsedMs) && receipt.elapsedMs >= 0) return receipt.elapsedMs;
      const epoch = value => typeof value === 'number' ? value : Date.parse(value || '');
      const start = epoch(messages[from]?.sentAt), end = epoch(messages[final].completedAt);
      return Number.isFinite(start) && start > 0 && Number.isFinite(end) && end >= start ? end - start : null;
    }
    function turnKey(current) {
      if (!current.pending && current.snap?.execution?.timingTurn) {
        return 'runtime:' + current.snap.execution.timingTurn;
      }
      const pendingAt = Number(current && current.pendingSentAt);
      if (current && current.pending && Number.isFinite(pendingAt) && pendingAt > 0) {
        return 'pending:' + pendingAt;
      }
      const messages = (current && current.snap && current.snap.messages) || [];
      for (let index = messages.length - 1; index >= 0; index -= 1) {
        const message = messages[index];
        if (!message || message.role !== 'user') continue;
        const sentAt = Number(message.sentAt);
        return 'message:' + index + ':' + (Number.isFinite(sentAt) && sentAt > 0 ? sentAt : String(message.text || ''));
      }
      return '';
    }
    function elapsedMs() {
      const current = state();
      const execution = current.snap?.execution || {};
      if (!current.pending && execution.configured && current.snap?.taskGoal &&
          Number.isFinite(execution.elapsedMs)) {
        // Goal budgets accumulate across native turns. A new process start
        // must not replace the elapsed time acknowledged for earlier turns.
        const since = Number(execution.elapsedObservedAt || 0);
        return Math.max(0, execution.elapsedMs) + (execution.running && since > 0
          ? Math.max(0, Date.now() - since) : 0);
      }
      if (!current.pending && typeof execution.executionStartedAt === 'number') {
        if (execution.executionStartedAt <= 0) return 0;
        // Runner admission time is not model execution time. An authoritative
        // start replaces the optimistic submit clock, including after restore.
        return execution.running ? Math.max(0, Date.now() - execution.executionStartedAt)
          : Math.max(0, Number(execution.elapsedMs) || 0);
      }
      if (!current.pending && waiting(current.snap)) return snapshotElapsedMs();
      const completed = completedElapsedMs(current);
      if (current.snap?.execution?.cloud && !current.pending && snapshotElapsedMs() === null) return null;
      if (completed !== null) return completed;
      if (!thinkingActive && !current.pending && !runtimeActive(current)) {
        const sameTurn = thinkingRef === String(current.ref || current.sessionId || '') && thinkingTurnKey === turnKey(current);
        if (sameTurn && thinkingElapsedMs > 0) return thinkingElapsedMs;
        const saved = snapshotElapsedMs();
        if (saved > 0) return saved;
        // Restored delegated history can contain only the initiating user
        // message until its execution pages arrive. No clock means unknown.
        if (current.snap?.messages?.some(message => ['user', 'assistant'].includes(message.role))) return null;
      }
      // A fresh submit owns the clock. The runtime snapshot may still carry
      // the previous turn's elapsed value while the new request is being
      // accepted, so never let that stale value jump the display forward.
      const observed = thinkingUseSubmitTime ? null : snapshotElapsedMs();
      const local = thinkingStartedAt ? Math.max(0, Date.now() - thinkingStartedAt) : 0;
      const live = observed == null ? local : (thinkingStartedAt ? Math.max(observed, local) : observed);
      return Math.max(thinkingElapsedMs, live);
    }
    function displayText(current) {
      return String(typeof current.workStatus === 'function'
        ? current.workStatus() : work(current.snap, current.pending, current.ref)).trim();
    }
    function refreshStatusCopy() {
      const current = state();
      const doc = current.document || global.document;
      const status = doc && doc.querySelector('#nchatList [data-chat-node="runtime-status"]');
      const copy = status && status.querySelector('.nstatus-copy');
      if (!copy) return;
      updateCopy(copy, displayText(current));
      copy.classList.remove('swap');
    }
    function metricsHtml(busy, savedRecoveryEnded = false) {
      const current = state();
      if (waitingForStart(current.snap, current.pending)) {
        const label = current.snap.status === 'queued' ? '排队中' : '等待启动';
        return '<div data-chat-node="turn-metrics" class="nturn-metrics" aria-label="' + escape(tx('当前工作统计')) + '">' +
          '<span class="nstatus-metric"><span data-thinking-label>' + tx(label) + '</span> ' +
          '<b data-thinking-elapsed>' + elapsedText(queueElapsedMs(current)) + '</b></span></div>';
      }
      const tokens = tokenInfo();
      const failed = savedRecoveryEnded || ['failed', 'unreachable', 'no-output', 'incomplete'].includes(current.snap?.status);
      const label = busy ? '处理中' : failed ? '执行失败' : '已处理';
      return '<div data-chat-node="turn-metrics" class="nturn-metrics" aria-label="' + escape(tx('当前工作统计')) + '">' +
        '<span class="nstatus-metric"><span data-thinking-label>' + tx(label) + '</span> ' +
        '<b data-thinking-elapsed>' + elapsedText(elapsedMs()) + '</b></span><span class="nstatus-divider">·</span>' +
        '<span class="nstatus-metric" title="' + escape(tx('包含深度思考与回复；估算值以模型返回用量为准。')) + '">' +
        '<span data-thinking-estimate' + (tokens.estimated ? '' : ' hidden') + ' aria-label="估算">≈</span>' +
        '<b data-thinking-tokens>' + (tokens.known || tokens.initial ? tokenText(tokens.value) : '—') +
        '</b><em>tokens</em></span></div>';
    }
    function queueElapsedMs(current) {
      const execution = current.snap?.execution || {};
      if (current.snap?.status !== 'queued' && Number(execution.startupWaitSince) > 0)
        return Math.max(0, Date.now() - Number(execution.startupWaitSince));
      if (Number(execution.submittedAt) > 0) return Math.max(0, Date.now() - Number(execution.submittedAt));
      return typeof execution.queueWaitMs === 'number' ? Math.max(0, execution.queueWaitMs) : null;
    }
    function statusHtml(busy) {
      const current = state();
      const notices = [];
      const reasonCode = current.snap?.historyRecovery?.reasonCode;
      const reopen = current.ref && current.sessionId && canReopenHistory(current.snap);
      const fork = canSendHistoryDraft(current.snap) && current.snap.execution?.canForkOnDevice && !current.snap.cloudHandoff;
      if (fork) {
        if (reasonCode === 'HISTORY_TOO_LARGE' && current.snap.historyRecovery.reason) notices.push(current.snap.historyRecovery.reason);
        if (reasonCode === 'HISTORY_UNCONFIRMED_USER_TAIL')
          notices.push('暂时无法确认最后一条消息是否已发送。请重新打开会话核对，避免重复发送。');
        notices.push(current.snap.historyRecovery?.bodyMissing
          ? '暂时无法读取历史正文。发送后将在新对话中继续，仅使用当前输入。'
          : '原记录已保留。发送后将在新对话中继续，不会自动重试之前的操作。');
      }
      const newChatLabel = current.snap?.localReplica && (reasonCode === 'HISTORY_TOO_LARGE' ? '新建对话' :
        reasonCode === 'NATIVE_SEGMENT_UNAVAILABLE' ? '在新对话中继续' : '');
      // After a failed open the error panel already provides the reason and retry.
      const failedOpen = !current.ref && ['HISTORY_INCOMPLETE', 'HISTORY_CONCURRENT_UPDATE'].includes(reasonCode);
      if (!failedOpen && !canSendHistoryDraft(current.snap) &&
          (current.snap?.historyRecovery?.bodyMissing ||
          current.snap?.historyRecovery?.incomplete || reasonCode === 'HISTORY_RETIRED_TOOL_RECEIPT' ||
          current.snap?.localReplica && !current.snap.execution?.canContinueOnDevice))
        notices.push(current.snap.historyRecovery?.reason || '这条历史当前仅可查看');
      if (!busy && (current.snap?.artifactCaptureWarning || current.snap?.artifactBackupIncomplete))
        notices.push(current.snap.artifactCaptureWarning || '部分成果尚未保存到会话档案，请保留原工作目录');
      if (notices.length) {
        let action = '';
        const label = text => global.SoduWorkI18n?.html?.(text, text) || escape(tx(text));
        if (newChatLabel) action = '<button type="button" data-new-chat-from-history>' + label(newChatLabel) + '</button>';
        else if (reopen) action = '<button type="button" data-session-retry>' +
          label(reasonCode === 'WORKSPACE_RELOCATION_REQUIRED' ? '重新定位工作目录' : '重新打开会话') + '</button>';
        return '<div data-chat-node="runtime-status" class="nstatus show"><span class="nstatus-copy' +
          (newChatLabel || reopen || reasonCode === 'HISTORY_UNCONFIRMED_USER_TAIL' ? ' nstatus-history-reason' : '') + '">' +
          notices.map(label).join('<br>') + '</span>' + action + '</div>';
      }
      const progress = progressIndicator(current.snap, current.pending);
      if (progress === 'waiting') return '<div data-chat-node="runtime-status" class="nstatus show">' +
        '<span class="nstatus-copy">' + escape(work(current.snap, '', current.ref)) + '</span></div>';
      // busy includes the submitted prompt before the first runtime snapshot.
      const indicator = busy && progress === 'spark' ? spark : '<span class="ndot"></span>';
      return '<div data-chat-node="runtime-status" class="nstatus' + (busy ? ' show' : '') + '">' +
        indicator + '<span class="nstatus-copy">' + escape(displayText(current)) + '</span></div>';
    }
    function stopThinkingClock() {
      const current = state();
      const identity = String(current.ref || current.sessionId || '');
      if (thinkingRef && identity && thinkingRef !== identity) thinkingElapsedMs = completedElapsedMs(current) ?? snapshotElapsedMs() ?? 0;
      else thinkingElapsedMs = elapsedMs();
      if (thinkingTimer) clearInterval(thinkingTimer);
      thinkingTimer = 0; thinkingStartedAt = 0; thinkingObservedElapsed = null;
      thinkingTurnKey = turnKey(current);
      thinkingUseSubmitTime = false;
      if (identity) thinkingRef = identity;
      thinkingActive = false;
    }
    function refreshThinkingUi() {
      if (Date.now() - feedbackAt < 200) return;
      feedbackAt = Date.now();
      const current = state();
      const doc = current.document || global.document;
      const status = doc && doc.querySelector('#nchatList [data-chat-node="runtime-status"]');
      if (!thinkingStartedAt) return;
      const metrics = doc && doc.querySelector('#nchatList [data-chat-node="turn-metrics"]');
      const elapsed = waitingForStart(current.snap, current.pending)
        ? queueElapsedMs(current) : elapsedMs();
      const elapsedNode = metrics?.querySelector('[data-thinking-elapsed]');
      const tokenNode = metrics?.querySelector('[data-thinking-tokens]');
      const tokens = tokenInfo();
      const estimate = metrics?.querySelector('[data-thinking-estimate]');
      if (estimate) estimate.hidden = !tokens.estimated;
      if (elapsedNode) elapsedNode.textContent = elapsedText(elapsed);
      if (tokenNode) tokenNode.textContent = tokens.known || tokens.initial ? tokenText(tokens.value) : '—';
      const statusCopy = status?.querySelector('.nstatus-copy');
      if (statusCopy && (!((current.snap && current.snap.execution) || {}).stalled || waitingForStart(current.snap))) {
        updateCopy(statusCopy, displayText(current));
      }
    }
    function syncThinkingClock(active) {
      if (!active) { stopThinkingClock(); return; }
      const current = state();
      const identity = String(current.ref || current.sessionId || 'pending');
      const nextTurnKey = turnKey(current);
      const now = Date.now();
      const observed = snapshotElapsedMs();
      const turnChanged = thinkingTurnKey && nextTurnKey && nextTurnKey !== thinkingTurnKey;
      if (!thinkingActive || turnChanged) {
        thinkingActive = true;
        thinkingElapsedMs = 0;
        thinkingObservedElapsed = null;
        const sentAt = Number(current.pendingSentAt);
        const runtimeClock = current.snap?.execution?.cloud || current.snap?.execution?.controlled;
        const hasSubmitTime = (!runtimeClock || Boolean(current.pending)) &&
          Number.isFinite(sentAt) && sentAt > 0 && sentAt <= now;
        thinkingStartedAt = hasSubmitTime ? sentAt : now - (observed == null ? 0 : observed);
        thinkingUseSubmitTime = hasSubmitTime;
        thinkingRef = identity;
        thinkingTurnKey = nextTurnKey;
      }
      else if (thinkingRef !== identity && thinkingRef !== 'pending') {
        stopThinkingClock();
        thinkingActive = true;
        thinkingElapsedMs = 0;
        thinkingStartedAt = now - (observed == null ? 0 : observed);
        thinkingRef = identity;
        thinkingTurnKey = nextTurnKey;
      } else if (thinkingRef !== identity) thinkingRef = identity;
      if (observed != null && !thinkingUseSubmitTime) {
        const local = Math.max(0, now - thinkingStartedAt);
        // The local clock starts as soon as the user submits. The runtime's
        // elapsedMs starts later when the provider accepts the turn, so an
        // initial value of 0 (or a lower value after a snapshot) must never
        // rewind the visible timer. Rebase only when the runtime has advanced
        // beyond our local estimate, such as when reopening a running chat.
        if (observed > local) thinkingStartedAt = now - observed;
        thinkingObservedElapsed = Math.max(Number(thinkingObservedElapsed || 0), observed);
      }
      if (!thinkingTimer) thinkingTimer = setInterval(refreshThinkingUi, 1000);
    }
    function stopSlowStatusTicker() {
      if (slowStatusTimer) clearInterval(slowStatusTimer);
      slowStatusTimer = 0; slowStatusSlot = -1;
    }
    function refreshSlowStatus() {
      const current = state();
      const execution = (current.snap && current.snap.execution) || {};
      if (!execution.stalled || waitingForStart(current.snap)) return;
      const slot = Math.floor(Date.now() / 14000);
      if (slot === slowStatusSlot) return;
      slowStatusSlot = slot;
      const doc = current.document || global.document;
      const copy = doc && doc.querySelector('#nchatList [data-chat-node="runtime-status"] .nstatus-copy');
      if (!copy) return;
      copy.textContent = global.ChatStatus && typeof global.ChatStatus.rotating === 'function'
        ? global.ChatStatus.rotating(current.ref) : (typeof current.workStatus === 'function' ? current.workStatus() : tx('正在处理'));
      copy.classList.remove('swap');
      void copy.offsetWidth;
      copy.classList.add('swap');
    }
    function syncSlowStatusTicker(active) {
      if (!active || waitingForStart(state().snap)) { stopSlowStatusTicker(); return; }
      if (slowStatusTimer) return;
      slowStatusSlot = Math.floor(Date.now() / 14000);
      slowStatusTimer = setInterval(refreshSlowStatus, 1200);
    }
    function setDialogFocused(focused) {
      /* The focus-specific hint belongs to the composer, not this runtime row.
         Keep this method as a compatibility no-op for callers from older builds. */
      void focused;
      refreshStatusCopy();
    }
    return {
      statusHtml, metricsHtml, refreshThinkingUi, syncThinkingClock, stopThinkingClock, syncSlowStatusTicker,
      stopSlowStatusTicker, setDialogFocused,
    };
  }

  const api = { notice, longWork, rotating, work, runtimeBusy, canStopGeneration, needsWorkspaceRelocation,
    canSendHistoryDraft, canReopenHistory, createThinking, progressIndicator, updateCopy,
    outputTokens: usageValue, estimateOutput };
  global.ChatStatus = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
