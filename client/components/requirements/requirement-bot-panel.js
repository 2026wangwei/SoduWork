/* Both controls share a single keyboard-accessible popover. */
(function (global) {
  'use strict';
  const B = global.RequirementBots, V = global.RequirementsView, R = global.Requirements;
  const title = mode => mode === 'review' ? '自动验收' : '自动接单';
  const label = mode => mode === 'review' ? '验收底座' : '执行底座';
  const avatar = mode => '<span aria-hidden="true" class="rbot rbot-' + mode + '">' +
    '<i class="rbot-body"></i><i class="rbot-head"><i class="rbot-ears"></i><i class="rbot-screen"><i></i></i></i></span>';
  const button = mode => '<button type="button" class="rq-bot-button" data-rq-bot="' + mode +
    '" aria-label="' + title(mode) + '" title="' + title(mode) + '" aria-expanded="false" aria-haspopup="dialog">' +
    avatar(mode) + '</button>';
  let host, origin, mode, select, toggle, choices, loadError;
  const agentName = id => global.AgentBrand?.LABELS[id] || id;
  function executionIdleReason(tasks) {
    const claimed = tasks.find(t => t.claimedByMe === true && R.stage(t) === 'ready');
    if (!claimed) return '暂无本机已认领的待开始需求';
    if (claimed.repoId && (!claimed.projectId || !claimed.repositoryIssue?.catalogId)) return '请先确认项目和仓库关联';
    if (B.route(claimed) === 'artifact') return '请在需求卡片确认交付方式';
    return '请在需求详情确认执行设置';
  }
  // Only receipts matching a current task and its exact delivery or review version are relevant.
  function status(name, tasks, jobs, agentId) {
    const eligible = tasks.filter(t => B.eligible(name, t, false, agentId));
    if (!eligible.length) return name === 'review' ? global.RequirementBotReview.idleReason(tasks) : executionIdleReason(tasks);
    const byKey = new Map(jobs.filter(j => j.mode === name).map(j => [j.key, j.status]));
    const counts = new Map();
    let reason;
    for (const task of eligible) {
      const key = B.keyFor(name, task), state = byKey.get(key) || 'waiting';
      counts.set(state, (counts.get(state) || 0) + 1);
      if (state === 'blocked') {
        const route = name === 'execute' && task.workRouting?.issueDelivery;
        reason ||= B.reason(key) || (route?.state === 'pending' && route.detail);
      }
    }
    if (reason) return counts.get('blocked') === 1 ? reason : counts.get('blocked') + ' 项受阻 · ' + reason;
    return [
      counts.has('blocked') && counts.get('blocked') + ' 项受阻，可在卡片重试',
      counts.has('waiting') && counts.get('waiting') + ' 项待启动',
      counts.has('starting') && counts.get('starting') + ' 项启动中',
      counts.has('started') && '已发起 ' + counts.get('started') + ' 项',
      counts.has('canceled') && '已取消 ' + counts.get('canceled') + ' 项',
    ].filter(Boolean).join(' · ');
  }
  // Keep single-item decisions with the requirement, separate from the two preferences.
  function cardAction(task) {
    const name = R.stage(task) === 'reviewing' ? 'review' : 'execute';
    const state = B.read(), agent = state[name].agentId, key = B.keyFor(name, task);
    const item = state.jobs.find(j => j.key === key);
    const cancel = item?.status === 'waiting';
    if (!cancel && (['starting','started'].includes(item?.status) || !B.eligible(name, task, true, agent))) return '';
    const action = name === 'review' ? '验收' : B.route(task) === 'artifact' ? '仅交成果' : '执行';
    const text = cancel ? '取消排队' : (item?.status === 'blocked' ? '重试' : '') + action + ' · ' + agentName(agent);
    return '<button type="button" role="menuitem" data-rq-bot-task="' + V.esc(task.id) +
      '" data-mode="' + name + '" data-key="' + V.esc(key) + '" data-agent="' + V.esc(agent) +
      '" data-action="' + (cancel ? 'cancel' : 'run') + '" title="' + V.esc(B.reason(key) || text) + '"' +
      (!cancel && !B.ready() ? ' disabled' : '') + '>' + V.esc(text) + '</button>';
  }
  function act(task, control) {
    const {mode, key, agent, action} = control.dataset;
    if (key !== B.keyFor(mode, task)) return false;
    if (action === 'cancel') return B.cancel(key);
    return agent === B.read()[mode].agentId && B.enqueue(task, true, mode);
  }
  function close() {
    if (!host) return;
    const previous = host; host = null;
    origin?.setAttribute('aria-expanded', 'false');
    global.ForwardSelect?.destroy(select);
    if (previous.matches(':popover-open')) previous.hidePopover();
    previous.remove();
  }
  function position() {
    if (!host || !origin?.isConnected) return;
    const lane = origin.closest('.rq-lane-head');
    const a = (lane || origin).getBoundingClientRect(), b = host.getBoundingClientRect();
    host.style.left = Math.max(8, Math.min(innerWidth - b.width - 8, a.right - b.width)) + 'px';
    host.style.top = Math.max(8, Math.min(innerHeight - b.height - 8, a.bottom + (lane ? 0 : 7))) + 'px';
  }
  function sync() {
    const state = B.read();
    for (const node of document.querySelectorAll('[data-rq-bot]')) {
      const name = node.dataset.rqBot, enabled = state[name].enabled;
      node.classList.toggle('is-active', enabled);
      node.title = title(name) + (enabled ? ' · ' + agentName(state[name].agentId) : ' · 已关闭');
      if (!host || name !== mode || !node.getClientRects().length) continue;
      origin = node; node.setAttribute('aria-expanded', 'true');
    }
    if (!host) return;
    if (!origin.isConnected) { close(); return; }
    const {enabled, agentId} = state[mode];
    const usable = choices?.some(row => row.id === agentId);
    toggle.setAttribute('aria-checked', String(enabled));
    toggle.disabled = !enabled && (!B.ready() || !usable);
    const message = !B.ready() ? '等待连接' : loadError || (choices && !usable ? '底座未就绪，请检查安装和登录状态' :
      enabled ? status(mode, B.tasksNow(), state.jobs, agentId) : '');
    const hint = host.querySelector('[role=status]');
    hint.hidden = !message; hint.textContent = message; hint.title = message;
    if (select.dataset.agent !== agentId) {
      select.dataset.agent = agentId;
      const options = (choices || []).map(({id, displayName}) => {
        const name = displayName || agentName(id), option = new Option(name, id);
        option.dataset.fwdRuntime = JSON.stringify({name, brand:id, remote:false, device:'本机'});
        return option;
      });
      if (!usable) {
        const missing = new Option(!choices ? '正在检测…' : agentName(agentId), agentId);
        missing.disabled = true; missing.hidden = true; options.unshift(missing);
      }
      select.replaceChildren(...options); select.value = agentId;
      select.disabled = !choices?.length;
      global.ForwardSelect?.enhance(select);
    }
    position();
  }
  async function loadChoices(panel) {
    try {
      const reply = await global.soduWorkAPI?.conversationSession?.runtimes();
      if (panel !== host) return;
      if (!reply?.ok || !Array.isArray(reply.availableRuntimes)) throw Error();
      choices = reply.availableRuntimes.filter(row => B.available(row.id, row.availability));
      if (!choices.length) loadError = '暂无可用底座';
    } catch (_) {
      if (panel !== host) return;
      choices = []; loadError = '底座检测失败，请重新打开';
    }
    delete select.dataset.agent; sync();
  }
  function open(anchor) {
    const requested = anchor.dataset.rqBot;
    if (host && mode === requested) { close(); return; }
    close(); mode = requested; origin = anchor; choices = null; loadError = '';
    const review = mode === 'review';
    host = document.createElement('section');
    host.className = 'rq-bot-pop'; host.setAttribute('popover','auto'); host.setAttribute('role','dialog');
    host.setAttribute('aria-label', title(mode));
    host.innerHTML = '<div class="rbot-top">' + avatar(mode) + '<strong id="rbotLabel">' +
      (review ? '自动验收' : '认领后自动执行') + '</strong>' +
      '<button type="button" role="switch" aria-labelledby="rbotLabel" aria-checked="false" title="' +
      (review ? '验收分配给我的当前及后续成果' : '处理我在本机已认领、尚未开始的需求') + '"></button></div>' +
      '<div class="rbot-picker"><span>' + label(mode) + '</span><select aria-label="' + label(mode) +
      '" data-forward-select="runtime" data-search-placeholder="搜索底座"></select></div><div role="status" hidden></div>';
    document.body.append(host);
    select = host.querySelector('select'); toggle = host.querySelector('[role=switch]');
    const save = config => {
      if (!B.configure(mode, config)) { delete select.dataset.agent; sync(); global.petSay?.('设置未保存，请检查连接'); }
    };
    toggle.onclick = () => save({enabled: toggle.getAttribute('aria-checked') !== 'true', agentId:select.value});
    select.onchange = () => save({enabled:B.read()[mode].enabled, agentId:select.value});
    host.addEventListener('toggle', event => { if (event.target === host && event.newState === 'closed') close(); });
    host.tabIndex = -1;
    host.showPopover({source:anchor}); host.focus({preventScroll:true});
    sync(); void loadChoices(host);
  }
  global.addEventListener('resize', position);
  for (const event of ['soduwork-task-source', 'soduwork-work-task-change', 'soduwork-approvals-changed']) {
    global.addEventListener(event, () => { if (host) sync(); });
  }
  global.RequirementBotPanel = { open, close, button, sync, status, cardAction, act };
})(window);
