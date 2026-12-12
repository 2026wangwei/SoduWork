/* Render a user-submitted installation request inside its owning conversation. */
(function (global) {
  'use strict';
  const cards = new Map();
  const approvals = new Map();
  let controller, owner;

  const scope = () => String(global.SoduWorkAPI?.taskStorageKey?.('ops') || '');
  const txt = value => global.SoduWorkI18n?.translateText?.(value) || String(value || '');
  const node = (tag, value, className) => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (value) el.textContent = value;
    return el;
  };
  const isCurrent = card => card.context.owner === scope() && card.context.isCurrent?.() === true;
  const canAct = card => isCurrent(card) && card.context.canAct?.() === true;
  function reset() {
    cards.clear(); approvals.clear();
    controller?.reset(); controller = null; owner = null;
  }
  global.addEventListener?.('soduwork-data-scope-changed', reset);

  function receive(card, session) {
    if (!session || card.context.owner !== scope()) return;
    card.session = session; card.pending = false;
    if (isCurrent(card)) paint(card);
    const state = {state:session.state, action:session.action || ''};
    if (typeof session.ok === 'boolean') state.ok = session.ok;
    if (session.completedAction) state.completedAction = session.completedAction;
    if (session.probeKind) state.probeKind = session.probeKind;
    const key = JSON.stringify(state);
    if (card.saved !== key) {
      card.saved = key;
      void Promise.resolve(card.context.onChange?.(state)).then(saved => {
        if (card.saved !== key) return;
        const failed = saved === false;
        if (failed !== !!card.saveFailed) { card.saveFailed = failed; if (isCurrent(card)) paint(card); }
      }, () => {
        if (card.saved !== key) return;
        card.saveFailed = true;
        if (isCurrent(card)) paint(card);
      });
    }
  }
  function getController() {
    if (owner !== scope()) reset();
    if (!controller) {
      owner = scope();
      controller = global.AgentInstallController.create({
        scope, canAct: session => {
          const card = approvals.get(session.id);
          return !!card && canAct(card) && card.session?.id === session.id;
        },
        onChange: session => {
          for (const card of cards.values()) {
            if (card.session?.id === session.id) receive(card, session);
          }
        }
      });
    }
    return controller;
  }
  async function prepare(card) {
    if (!isCurrent(card) || card.pending) return;
    card.pending = true; card.error = ''; paint(card);
    try {
      const {runnerId, key, machineScope} = card.request;
      const session = await getController().prepare(runnerId, key, machineScope);
      if (cards.get(card.id) === card) receive(card, session);
    } catch (error) {
      if (cards.get(card.id) !== card) return;
      card.pending = false; card.error = error?.message || '无法读取所选执行机的安装状态。请确认执行机在线后重新检查。';
      if (isCurrent(card)) paint(card);
    }
  }
  async function confirm(card, action) {
    if (!canAct(card) || card.pending || card.session?.action !== action) return;
    const id = card.session.id;
    approvals.set(id, card); card.pending = true; card.error = ''; paint(card);
    try {
      const session = await getController().confirm(id, action);
      if (cards.get(card.id) === card) receive(card, session);
    } catch (_) {
      if (cards.get(card.id) !== card) return;
      card.pending = false; card.error = '请重新检查执行机，确认上次操作的结果。';
      if (isCurrent(card)) paint(card);
    } finally {
      if (approvals.get(id) === card) approvals.delete(id);
    }
  }
  function button(parent, label, run, disabled = false) {
    const el = node('button', txt(label), 'btn-mini'); el.type = 'button'; el.disabled = disabled;
    el.dataset.action = label;
    el.addEventListener('click', run); parent.appendChild(el); return el;
  }
  function paint(card) {
    const {mount, request, session} = card;
    const openLog = mount.querySelector('details')?.open === true;
    const active = mount.contains(document.activeElement) ? document.activeElement?.dataset.action : '';
    const restore = card.context.state || {};
    const state = session?.state || restore.state;
    const root = node('section', '', 'agent-setup-chat'); root.dataset.state = state || 'checking';
    const header = node('header');
    header.append(node('strong', session?.name || request.name || request.key),
      node('span', session?.machine || request.runnerName || request.runnerId));
    root.appendChild(header);
    const titles = {confirm:'等待确认安装',installed:'已安装',guide:'安装与配置说明',
      running:'正在执行',lost:'上次操作结果待确认',error:'操作未完成'};
    let title = titles[state] || '正在检查执行机';
    if (state === 'done') {
      const result = session || restore;
      if (result.completedAction === 'probe' && result.probeKind !== 'model-connectivity') title = result.ok === true ? '实测通过' : '实测未通过';
      else if (result.probeKind === 'model-connectivity') title = result.ok === true ? '模型连接通过' : '模型连接失败';
      else if (result.completedAction === 'install') title = result.ok === true ? '安装完成' : '安装未完成';
      else title = '上次操作结果待确认';
    }
    if (!session && state && state !== 'done') title = '上次操作结果待确认';
    root.appendChild(node('b', txt(title)));
    const agent = session?.agent || {};
    if (session?.env?.node || session?.env?.npm) {
      const versions = [session.env.node && ('Node ' + session.env.node), session.env.npm && ('npm ' + session.env.npm)];
      root.appendChild(node('small', txt('执行机环境') + ' · ' + versions.filter(Boolean).join(' · ')));
    }
    const dependency = agent.dependencyEnvironment;
    if (dependency?.scope === 'agent' && dependency.runtime && dependency.version) {
      const runtime = {node:'Node.js',python:'Python'}[dependency.runtime] || dependency.runtime;
      root.appendChild(node('small', txt('底座独立环境') + ' · ' + runtime + ' ' + dependency.version));
    } else if (dependency?.scope) {
      const label = {native:'原生程序',external:'厂商安装环境',service:'远程服务'}[dependency.scope];
      if (label) root.appendChild(node('small', txt(label)));
    }
    if (card.error || session?.detail) root.appendChild(node('p', txt(card.error || session.detail)));
    if (state === 'confirm' || state === 'guide') {
      if (agent.installHow) root.appendChild(node('p', txt(agent.installHow)));
      if (state === 'confirm' && ['npm','managed'].includes(agent.installer))
        root.appendChild(node('p', txt('安装文件将写入所选执行机的 SoduWork 工具目录。')));
    }
    if (['installed','guide','error','done'].includes(state) && agent.configHow)
      root.appendChild(node('p', txt(agent.configHow)));
    if (agent.accountSetup?.command && agent.auth !== 'authed') {
      root.append(node('small', agent.accountSetup.shell), node('pre', agent.accountSetup.command));
    }
    if (Array.isArray(session?.lines) && session.lines.length) {
      const logs = node('details'), output = node('pre', session.lines.map(txt).join('\n'));
      logs.open = openLog;
      logs.append(node('summary', txt('执行记录')), output); root.appendChild(logs);
    }
    const ops = node('div', '', 'agent-setup-chat-ops');
    if (card.saveFailed && session) {
      root.appendChild(node('p', txt('此进度尚未保存到会话。')));
      button(ops, '重新保存', () => {
        if (isCurrent(card)) { card.saved = ''; receive(card, session); }
      });
    }
    if (agent.source && /^https:\/\//i.test(agent.source))
      button(ops, '官方说明', () => { if (isCurrent(card)) void global.soduWorkAPI?.openExternal?.(agent.source); });
    if (agent.accountSetup?.command && agent.auth !== 'authed')
      button(ops, '复制命令', () => { if (isCurrent(card)) void global._copyText?.(agent.accountSetup.command); });
    if (['confirm','installed','done'].includes(state) && ['install','probe'].includes(session?.action) && !card.error) {
      const action = session.action;
      const label = action === 'install' ? '确认安装' : '运行实测';
      const allowed = canAct(card);
      if (!allowed && isCurrent(card)) root.appendChild(node('p', txt('当前会话权限不允许安装或实测。')));
      button(ops, label, () => confirm(card, action), card.pending || !allowed).classList.add('primary');
    }
    if ((card.error || state) && !(state === 'running' && session)) {
      button(ops, '重新检查', () => prepare(card), card.pending || !isCurrent(card));
    }
    if (ops.childElementCount) root.appendChild(ops);
    mount.replaceChildren(root);
    if (active) Array.from(ops.children).find(el => el.dataset.action === active && !el.disabled)?.focus();
  }
  function render(mount, request, context) {
    if (!mount || !request?.key || !request.runnerId || !context?.sessionId || !context.owner || context.owner !== scope()) return;
    if (owner !== scope()) { reset(); owner = scope(); }
    const id = JSON.stringify([context.owner,context.sessionId,context.cardId || '',request.runnerId,request.key]);
    for (const [key, saved] of cards) {
      if (key !== id && !saved.mount.isConnected && !saved.pending && saved.session?.state !== 'running') cards.delete(key);
    }
    let card = cards.get(id);
    if (card) { card.mount = mount; card.context = context; }
    else {
      card = {id,mount,request,context,session:null,error:'',pending:false,saved:''};
      cards.set(id, card);
    }
    paint(card);
    // Opening a saved transcript never repeats installation or a chargeable test.
    if (!card.session && !card.pending && !card.error && !context.state?.state)
      queueMicrotask(() => { if (cards.get(id) === card && !card.session && !card.pending) void prepare(card); });
  }
  global.AgentSetupChat = {render, reset};
})(window);
