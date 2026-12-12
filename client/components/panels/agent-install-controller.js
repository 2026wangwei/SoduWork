/* Device-scoped Agent setup jobs for the built-in Pi installation conversation. */
(function (global) {
  'use strict';

  const machineScopes = new Set(['current-instance', 'personal-cloud', 'bound-runner']);
  class SetupError extends Error {}
  function publicError(reason) {
    if (reason instanceof SetupError) return reason.message;
    const status = Number(reason?.status || reason?.statusCode);
    if (status === 401 || status === 403) return '当前账号没有权限操作这台执行机。';
    if (status === 404 || status === 409) return '所选执行机或底座已不可用，请重新探测。';
    return '暂时无法联系所选执行机，请检查连接后重新探测。';
  }
  function canManage(machine) {
    return machine.online !== false && machine.eligible !== false && machine.canManage !== false
      && !machine.deploymentRestricted && machine.mode !== 'disabled';
  }
  function plan(agent, machine) {
    const state = agent.setupState || agent.displayState || agent.state || '';
    if (!canManage(machine)) return ['guide', '', '当前执行机离线或受管理权限限制。'];
    if (agent.installed === true || (!('installed' in agent) && ['ready', 'ok', 'bad', 'unauthed', 'nollm'].includes(state))) {
      if (['nollm', 'unauthed', 'unknown', 'disabled', 'setup'].includes(state) || agent.modelGone) {
        return ['guide', '', '请先按底座详情完成账号或模型配置，再重新探测。'];
      }
      if (state !== 'broken') return ['installed', 'probe', '已经安装。可以测试此执行机的真实连接。'];
    }
    if (agent.key === 'museapp') return ['guide', '', '请先在执行机上配置 MuseApp 的服务地址，再重新探测。'];
    if (agent.installSupported === false) return ['guide', '', '当前执行机没有适用的一键安装包。'];
    if (agent.installer === 'manual') return ['guide', '', '请按照厂商说明在所选执行机上安装，再重新探测。'];
    if (agent.installable === false || !['managed', 'npm'].includes(agent.installer) || ['unknown', 'disabled'].includes(state)) {
      return ['guide', '', '请在底座管理中核对当前执行机的安装状态。'];
    }
    return ['confirm', 'install', state === 'broken' ? '可以修复此执行机的现有安装。' : '可以在此执行机安装底座。'];
  }
  function create(options = {}) {
    const api = options.api || global.SoduWorkAPI;
    const scopeKey = options.scope || (() => api?.taskStorageKey?.('ops'));
    const sessions = new Map();
    const byTarget = new Map();
    const preparing = new Map();
    let epoch = 0, sequence = 0, owner = '';
    function reset() {
      epoch++;
      for (const session of sessions.values()) clearTimeout(session.timer);
      sessions.clear();
      byTarget.clear();
      preparing.clear();
    }
    function stamp() {
      const next = String(scopeKey() || '');
      if (next !== owner) { reset(); owner = next; }
      if (!next) throw Error('当前账号身份不可用，请重新打开底座管理。');
      return epoch;
    }
    function check(stamped) {
      if (stamp() !== stamped) throw Error('账号、Hub 或会话已切换，请重新打开底座管理。');
    }
    function snapshot(session) {
      if (!session) return null;
      const { id, runnerId, key, name, machine, env, agent, machineScope, state, action, completedAction, detail, lines, ok, probeKind } = session;
      return { id, runnerId, key, name, machine, machineScope, env: { ...env },
        agent: { ...agent, ...(agent.accountSetup ? { accountSetup: { ...agent.accountSetup } } : {}),
          ...(agent.dependencyEnvironment ? { dependencyEnvironment: { ...agent.dependencyEnvironment } } : {}) },
        state, action, completedAction, detail, lines: [...lines], ok, probeKind };
    }
    function publish(session, patch) {
      Object.assign(session, patch);
      const view = snapshot(session);
      if (options.onChange) options.onChange(view);
      return view;
    }
    function get(id) {
      stamp();
      return snapshot(sessions.get(id));
    }
    async function discover(runnerId, machineScope) {
      const captured = stamp();
      if (machineScope && !machineScopes.has(machineScope)) throw Error('无法识别所选执行机。');
      const local = !runnerId || machineScope === 'current-instance';
      let setup;
      try {
        setup = local && api?.localAgentSetup ? await api.localAgentSetup()
          : runnerId && api?.agentSetup ? await api.agentSetup(runnerId) : null;
      } catch (error) { check(captured); throw Error(publicError(error)); }
      check(captured);
      const machines = (Array.isArray(setup?.machines) ? setup.machines : []).filter(machine => {
        if (!machine?.runnerId || machine.execution === 'backend' || (runnerId && machine.runnerId !== runnerId)) return false;
        const kind = machine.scope || (machine.isCurrentDevice === true ? 'current-instance' : '');
        return machineScopes.has(kind) && (!machineScope || kind === machineScope) && (!local || kind === 'current-instance');
      });
      if (runnerId && machines.length !== 1) throw new SetupError('找不到已选执行机，请重新打开底座管理。');
      if (machines.length === 1 && machines[0].scope === 'personal-cloud') {
        if (!api?.cloudEnvironments) throw new SetupError('当前客户端无法核对这台云端执行机的管理权限。');
        let inventory;
        try { inventory = await api.cloudEnvironments(); } catch (error) { check(captured); throw Error(publicError(error)); }
        check(captured);
        const row = inventory?.environments?.find(item => item.id === machines[0].runnerId);
        if (!row || row.online !== true || !canManage(row)) throw new SetupError('当前账号无法管理这台云端执行机。');
      }
      return { machines };
    }
    function assignPlan(session, machine, agent) {
      const [state, action, detail] = plan(agent, machine);
      const { name, installer, pkg, version, installHow, configHow, source, accountSetup, installSupported, setupState, auth } = agent;
      Object.assign(session, { state, action, detail, name: name || agent.key, machine: machine.label || machine.host || machine.runnerId,
        machineScope: machine.scope || 'current-instance', env: { node: machine.env?.node || '', npm: machine.env?.npm || '' },
        agent: { key: agent.key, name, installer, pkg, version, installHow, configHow, source, accountSetup,
          installSupported, setupState, auth, installed: agent.installed === true, dependencyEnvironment: agent.dependencyEnvironment },
        installAction: setupState === 'broken' || agent.state === 'broken' ? 'update' : 'install', lines: [], ok: undefined });
    }
    async function prepare(runnerId, key, machineScope) {
      if (typeof runnerId !== 'string' || !runnerId.trim() || !key) throw Error('请选择执行机和底座。');
      const captured = stamp();
      const target = JSON.stringify([runnerId, key]);
      const previous = byTarget.get(target);
      if (previous?.state === 'running' && machineScope && previous.machineScope !== machineScope) {
        throw Error('执行机归属已变更，请重新打开底座管理。');
      }
      if (previous?.state === 'running') return snapshot(previous);
      const pending = preparing.get(target);
      if (pending) return pending;
      const request = prepareTarget(captured, target, runnerId, key, machineScope);
      preparing.set(target, request);
      try { return await request; }
      finally { if (preparing.get(target) === request) preparing.delete(target); }
    }
    async function prepareTarget(captured, target, runnerId, key, machineScope) {
      const { machines } = await discover(runnerId, machineScope);
      check(captured);
      const machine = machines[0];
      const agent = machine?.agents?.find(item => item.key === key);
      if (!agent) throw Error('所选执行机未上报这个底座，请重新探测。');
      const existing = byTarget.get(target);
      if (existing?.state === 'running' || (existing?.uncertain && plan(agent, machine)[1] === 'install')) return snapshot(existing);
      if (existing) sessions.delete(existing.id);
      const session = { id: 'agent-setup-' + (++sequence), runnerId, key, epoch: captured };
      assignPlan(session, machine, agent);
      sessions.set(session.id, session);
      byTarget.set(target, session);
      return publish(session, {});
    }
    function active(session) {
      try { return stamp() === session.epoch && sessions.get(session.id) === session; }
      catch (_) { return false; }
    }
    function permitted(session, action) {
      return !options.canAct || options.canAct(snapshot(session), action) === true;
    }
    function schedule(session, delay) {
      session.timer = setTimeout(() => { void poll(session); }, delay);
    }
    const interval = options.pollMs ?? 1000;
    async function poll(session) {
      if (!active(session)) return;
      let job;
      try { job = await api.agentJob(session.jobId); }
      catch (error) {
        if (!active(session)) return;
        // The Hub returns 404 while the selected Runner is disconnected. Its
        // own explicit job-not-found response is 410 after it reconnects.
        if ([401, 403, 410].includes(Number(error?.status))) {
          publish(session, { state: 'lost', action: '', detail: '无法继续读取这项作业，请重新探测此执行机。' });
          return;
        }
      }
      if (!active(session)) return;
      if (!job) {
        session.delay = Math.min(Math.max(interval, session.delay || 0) * 2, 15000);
        publish(session, { detail: '暂时无法连接执行机，恢复后继续查询原作业。' });
        schedule(session, session.delay);
        return;
      }
      const expectedAction = session.action === 'install' ? session.installAction : session.action;
      if (job.state === 'lost' || (job.key && job.key !== session.key) || (job.action && job.action !== expectedAction)) {
        publish(session, { state: 'lost', action: '', detail: '作业已过期或不属于所选底座，请重新探测。' });
        return;
      }
      if (job.state === 'done') {
        const completedAction = session.action, probe = completedAction === 'probe';
        const ok = job.ok === true;
        const detail = probe ? (ok ? (session.fallback ? '执行机使用回退模型完成了底座测试。' : '执行机已完成底座测试。') : '底座测试失败，请检查账号或模型配置。')
          : (ok ? '执行机已完成安装。可重新探测并测试连接。' : '安装未成功。可在底座管理中检查依赖、网络和账号配置。');
        const lines = ['已检查执行机和底座。', '作业已提交。', ok ? '执行机已完成作业。' : '执行机报告作业失败。'];
        if (ok && !probe) {
          try {
            const { machines } = await discover(session.runnerId, session.machineScope);
            if (!active(session)) return;
            const agent = machines[0].agents?.find(row => row.key === session.key);
            if (agent && ['installed', 'guide'].includes(plan(agent, machines[0])[0])) {
              assignPlan(session, machines[0], agent);
              publish(session, { completedAction, ok, lines: [...lines, '已重新探测底座状态。'] });
              return;
            }
          } catch (_) { if (!active(session)) return; }
        }
        publish(session, { state: 'done', ok, completedAction, action: '', detail, lines, probeKind: probe ? 'agent-execution' : undefined });
        return;
      }
      session.delay = interval;
      const count = Array.isArray(job.lines) ? job.lines.length : 0;
      publish(session, { detail: '作业正在所选执行机运行。', lines: ['已检查执行机和底座。', '作业已提交。',
        count ? '执行机已上报 ' + count + ' 条进度记录。' : '作业执行中。'] });
      schedule(session, interval);
    }
    async function confirm(id, action) {
      stamp();
      const s = sessions.get(id);
      if (!s) throw Error('安装确认已失效，请重新选择底座。');
      if (s.state === 'running') return snapshot(s);
      if (!['install', 'probe'].includes(action) || action !== s.action || !['confirm', 'installed'].includes(s.state)) return snapshot(s);
      if (!permitted(s, action)) return publish(s, { state: 'error', action: '', detail: '当前会话权限已变更，请重新打开底座管理。' });
      const expectedInstallAction = s.installAction;
      publish(s, { state: 'running', ok: undefined, completedAction: '', probeKind: '', detail: '正在确认执行机和底座状态。', lines: [] });
      let submitted = false;
      try {
        const { machines } = await discover(s.runnerId, s.machineScope);
        check(s.epoch);
        const machine = machines[0], agent = machine?.agents?.find(item => item.key === s.key);
        if (!agent) throw new SetupError('所选执行机已不再报告这个底座，请重新探测。');
        if (!permitted(s, action)) throw new SetupError('当前会话权限已变更，请重新打开底座管理。');
        const current = plan(agent, machine);
        const installAction = (agent.setupState || agent.state) === 'broken' ? 'update' : 'install';
        if (current[1] !== action || (action === 'install' && expectedInstallAction !== installAction)) {
          assignPlan(s, machine, agent);
          return publish(s, {});
        }
        submitted = true;
        const result = action === 'probe' ? await api.agentProbe(s.key, '', s.runnerId) : await api.agentInstall(s.key, installAction, s.runnerId);
        check(s.epoch);
        if (action === 'probe' && result?.localOnly && ['agent-execution', 'model-connectivity'].includes(result.probeKind)) {
          const detail = result.ok !== true ? '本机测试失败，请检查模型配置。' : result.probeKind === 'agent-execution'
            ? '本机底座执行测试已通过。' : '本机模型连接测试已通过。';
          return publish(s, { state: 'done', action: '', completedAction: action, probeKind: result.probeKind, ok: result.ok === true, detail,
            lines: ['已检查执行机和底座。', detail] });
        }
        const jid = result?.jobId;
        if (typeof jid !== 'string' || !jid.trim() || (jid.startsWith('runner|') && jid.split('|')[1] !== s.runnerId)) throw Error('Invalid job binding');
        s.jobId = jid;
        s.fallback = Boolean(result.fellBackFrom);
        schedule(s, interval);
        return publish(s, { detail: '作业已提交，正在等待执行机上报进度。', lines: ['已检查执行机和底座。', '作业已提交。'] });
      } catch (error) {
        check(s.epoch);
        const rejected = [400, 401, 403, 404, 409, 422].includes(Number(error?.status));
        s.uncertain = submitted && !rejected;
        return publish(s, { state: s.uncertain ? 'lost' : 'error', action: '',
          detail: s.uncertain ? '提交结果尚未确认。请在底座管理中检查原作业，避免重复安装。' : publicError(error) });
      }
    }
    return { discover, prepare, confirm, get, reset };
  }
  global.AgentInstallController = { create };
})(typeof window !== 'undefined' ? window : globalThis);
