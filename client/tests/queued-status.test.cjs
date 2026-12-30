'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
global.window = global;
const status = require('../components/panels/panels-chat-status');
const workspace = require('../components/panels/chat-workspace-info');

test('queued snapshots preserve reported status before stale thinking and tool activity', () => {
  const snapshot = {
    status: 'queued', statusText: '排队中',
    messages: [{ role: 'user' }, { role: 'assistant', blocks: [{ kind: 'thinking', text: 'old thought' }] }],
    tools: [{ name: 'bash', state: 'running', args: { command: 'npm test' } }],
    execution: { running: false, longRunning: true, stalled: true, quality: { phase: 'implementing' } },
  };
  for (const pending of ['', 'new request']) {
    assert.equal(status.work(snapshot, pending), '排队中');
    assert.equal(workspace.status(snapshot, pending), '排队中');
  }
  snapshot.statusText = '等待执行设备连接';
  assert.equal(status.work(snapshot), snapshot.statusText);
  assert.equal(workspace.status(snapshot), snapshot.statusText);
  delete snapshot.statusText;
  assert.equal(status.work(snapshot), '排队中');
  assert.equal(workspace.status(snapshot), '排队中');
});

test('metrics follow queue, running and cancellation transitions', () => {
  const current = { snap: { status: 'queued', statusText: '排队中', execution: { running: false } } };
  const view = status.createThinking(() => current);
  assert.equal(status.runtimeBusy(current.snap), true, 'queued work remains cancellable');
  assert.match(view.metricsHtml(true), /data-thinking-label>排队中</);
  current.snap.status = 'streaming';
  current.snap.execution.running = true;
  assert.match(view.metricsHtml(true), /data-thinking-label>处理中</);
  assert.equal(status.work(current.snap), '正在分析任务需求');
  current.snap.status = 'idle';
  current.snap.execution.running = false;
  assert.equal(status.runtimeBusy(current.snap), false);
  assert.match(view.metricsHtml(false), /data-thinking-label>已处理</);
});

test('the active file preparation takes precedence over earlier prose, then yields to the tool and its result', () => {
  const first = { role: 'assistant', done: true, blocks: [{ kind: 'text', text: '开始生成文件' }] };
  const row = { id: 'a', after: 1, name: 'write', state: 'running', args: { path: 'src/main.js' } };
  const snap = { status: 'streaming', messages: [{ role: 'user' }, first], tools: [],
    toolPreparations: [{ ...row, phase: 'preparing' }] };
  assert.equal(status.work(snap), '正在编写程序代码');
  snap.tools.push(row);
  assert.equal(status.work(snap), '正在编写程序代码');
  row.state = 'done';
  assert.equal(status.work(snap), '正在分析执行结果');
  snap.messages.push({ role: 'assistant', blocks: [{ kind: 'text', text: '结果' }, { kind: 'thinking' }] });
  assert.equal(status.work(snap), '正在梳理解决思路');
  snap.messages.at(-1).blocks.push({ kind: 'text', text: '已完成' });
  assert.equal(status.work(snap), '正在组织回复内容');
  snap.messages.push({ role: 'user' });
  assert.equal(status.work(snap), '正在分析任务需求');
});

test('the spark stays visible with a distinct phase during tool calls and streaming text', () => {
  const snap = { status: 'streaming', messages: [{ role: 'user' }] };
  const view = status.createThinking(() => ({ snap }));
  for (const [tool, label] of [
    [{ name: 'bash', args: { command: 'npm test' } }, '正在执行自动化测试'],
    [{ name: 'Build', toolKind: 'execute' }, '正在等待执行结果'],
    [{ name: 'generate_image' }, '正在处理图像生成任务'],
    [{ name: 'search' }, '正在检索相关信息'],
    [{ name: 'read', args: { path: 'notes.txt' } }, '正在读取文档内容'],
    [{ name: 'mcp__example__custom' }, '正在等待外部服务响应'],
  ]) {
    snap.tools = [{ ...tool, state: 'running', after: 0 }];
    assert.equal(status.work(snap), label);
    assert.notEqual(global.ChatTools.render(snap.tools[0])?.title, label);
    assert.match(view.statusHtml(true), /nstatus-spark/);
  }
  snap.tools[0].state = 'done';
  assert.match(view.statusHtml(true), /nstatus-spark.*正在分析执行结果</);
  snap.messages.push({ role: 'assistant', blocks: [{ kind: 'text', text: '结果' }] });
  assert.match(view.statusHtml(true), /nstatus-spark.*正在组织回复内容</);
  snap.execution = { quality: { phase: 'reviewing' } };
  assert.match(view.statusHtml(true), /nstatus-spark.*正在核验执行结果</);
});

test('file, browser and connector labels follow the current operation and never echo arguments', () => {
  for (const [name, args, label, extra] of [
    ['write', {}, '正在生成文件内容', { phase: 'preparing' }],
    ['write_file', { file_path: 'src/INDEX.HTML' }, '正在构建页面内容'],
    ['create_file', { path: 'components/Page.vue' }, '正在构建页面内容'],
    ['write', { filePath: 'src/tool.py' }, '正在编写程序代码'],
    ['write', { path: 'report.docx' }, '正在生成文档内容'],
    ['edit', { path: 'report.md' }, '正在更新文档内容'],
    ['edit_file', { path: 'index.js' }, '正在应用文件变更'],
    ['delete_file', { path: 'index.html' }, '正在应用文件变更'],
    ['read', { path: 'guide.md' }, '正在准备读取文件', { phase: 'preparing' }],
    ['read', { path: 'notes.js/data.bin' }, '正在读取相关内容'],
    ['mcp__server__read_file', { path: 'src/index.tsx' }, '正在读取源代码'],
    ['glob', { pattern: '*.js' }, '正在检索工作区文件'],
    ['web_search', { query: 'npm test' }, '正在检索网络信息'],
    ['web_fetch', {}, '正在读取网页内容'],
    ['mcp__tools__browser_navigate', {}, '正在操作浏览器'],
    ['browser_take_screenshot', {}, '正在截取页面图像'],
    ['plugin_mcp_call', { server: 'browser_search' }, '正在等待外部服务响应'],
    ['mcp__web_search__custom', {}, '正在等待外部服务响应'],
    ['unknown', { prompt: 'npm install' }, '正在等待执行结果'],
  ]) {
    const tool = { name, state: 'running', args, ...extra };
    assert.equal(status.work({ tools: [tool] }), label, name);
  }
});

test('only recognized invocations specialize command status, including Windows and the bundled browser', () => {
  for (const [cmd, label] of [
    ['cd src && npm run test:unit', '正在执行自动化测试'],
    ['cmd.exe /c npm.cmd ci', '正在安装项目依赖'],
    ['npm install --help', '正在等待执行结果'],
    ['npx playwright screenshot --help', '正在等待执行结果'],
    ['cmd.exe /c npm.cmd ci -h', '正在等待执行结果'],
    ['cd project && npm install --dry-run', '正在等待执行结果'],
    ['npm install --dry-run=true', '正在等待执行结果'],
    ['npm install --dry-run=false', '正在安装项目依赖'],
    ['go test -v ./...', '正在执行自动化测试'],
    ['python3 -m pytest -v', '正在执行自动化测试'],
    ['pip install -v requests', '正在安装项目依赖'],
    ['npx playwright screenshot "https://example.invalid/?x=1&y=2" --help', '正在等待执行结果'],
    ['python3 -m pytest --version', '正在等待执行结果'],
    ['node scripts/browser.mjs shot "--help"', '正在等待执行结果'],
    ['npm install my-helper && node --version', '正在安装项目依赖'],
    ['npx playwright screenshot https://example.invalid page-help.png', '正在截取页面图像'],
    ['py -m pip install -r requirements.txt', '正在安装项目依赖'],
    ['node --test tests/chat.test.cjs', '正在执行自动化测试'],
    ['npx playwright test', '正在执行自动化测试'],
    ['python3 -m pytest', '正在执行自动化测试'],
    ['Set-Location client; npm run dev', '正在启动本地服务'],
    ['node "C:\\Browser Use\\browser.mjs" shot current out.png', '正在截取页面图像'],
    ['node scripts/browser.mjs do current', '正在操作浏览器'],
    ['node scripts/mcp.mjs call server tool', '正在等待外部服务响应'],
    ['node demo.js scripts/browser.mjs shot', '正在等待执行结果'],
    ['echo "npm test; npm run dev"', '正在等待执行结果'],
    ['git status', '正在等待执行结果'],
  ]) {
    assert.equal(status.work({ tools: [{ name: 'exec_command', state: 'running', args: { cmd } }] }), label, cmd);
  }
});

test('parallel feedback counts executing tools in this turn only and yields to user input', () => {
  const row = { state: 'running', name: 'write', id: 'file', after: 1, args: { path: 'a.html' } };
  const snap = { status: 'streaming', messages: [{ role: 'assistant' }, { role: 'user' }],
    tools: [{ ...row, id: 'old', after: 0 }, { id: 'web', after: 1, name: 'web_search', state: 'running' }],
    toolPreparations: [{ ...row, phase: 'preparing' }] };
  assert.equal(status.work(snap), '正在检索网络信息');
  snap.tools.push(row);
  assert.equal(status.work(snap), '正在并行处理多项操作');
  snap.tools.push({ name: 'ask_user_question', id: 'ask', state: 'running', after: 1 });
  assert.equal(status.work(snap), '等待输入');
  snap.tools.pop();
  snap.tools[1].state = 'done';
  assert.equal(status.work(snap), '正在构建页面内容');
  row.state = 'done';
  assert.equal(status.work(snap), '正在分析执行结果');
});

test('reported queue diagnostics and positions survive optimistic input without claiming execution', () => {
  const current = {pending:'new request',snap:{status:'queued',statusText:'排队中',
    messages:[{role:'assistant',blocks:[{kind:'thinking',text:'old thought'}]}],
    execution:{queuePosition:2,running:false,stalled:true,elapsedMs:808000,queueWaitMs:808000}}};
  const view = status.createThinking(() => current);
  assert.equal(status.work(current.snap,current.pending),'排队中 · 第 2 项');
  assert.equal(status.runtimeBusy(current.snap,current.pending),true);
  assert.match(view.metricsHtml(true),/排队中.*13m 28s/);
  assert.doesNotMatch(view.metricsHtml(true),/处理中|tokens/);
  assert.doesNotMatch(view.statusHtml(true),/思考|理解|团队协作/);
  current.snap.statusText='等待执行设备连接';
  assert.equal(status.work(current.snap,current.pending),'等待执行设备连接');
  assert.equal(workspace.status(current.snap,current.pending),'等待执行设备连接');
  current.snap.statusText='排队中 · 第 2 项';
  assert.equal(status.work(current.snap,current.pending),current.snap.statusText);
  assert.equal(workspace.status(current.snap,current.pending),current.snap.statusText);
});

test('a stale stalled flag cannot schedule copy rotations over queue or startup diagnostics', () => {
  const originalInterval=global.setInterval,originalClear=global.clearInterval;
  const timers=new Set();
  global.setInterval=callback=>{timers.add(callback);return callback;};
  global.clearInterval=timer=>timers.delete(timer);
  const current={snap:{status:'queued',execution:{stalled:true}}};
  const view=status.createThinking(()=>current);
  try {
    view.syncSlowStatusTicker(true);
    assert.equal(timers.size,0);
    current.snap={status:'streaming',execution:{stalled:true,waitingForStart:true}};
    view.syncSlowStatusTicker(true);
    assert.equal(timers.size,0);
    current.snap.execution.waitingForStart=false;
    view.syncSlowStatusTicker(true);
    assert.equal(timers.size,1,'a genuinely executing stalled turn retains its existing rotation');
    current.snap.status='queued';
    view.syncSlowStatusTicker(true);
    assert.equal(timers.size,0,'queue transition cancels the existing stalled-work ticker');
  } finally {view.stopSlowStatusTicker();global.setInterval=originalInterval;global.clearInterval=originalClear;}
});

test('startup guidance still refreshes after ninety seconds when a stale stalled flag remains', () => {
  const originalNow=Date.now;
  let now=1792810800000;
  Date.now=()=>now;
  const copy={textContent:'等待启动'};
  const current={ref:'stale-startup',snap:{status:'streaming',execution:{waitingForStart:true,
    executionStartedAt:0,startupWaitSince:now,stalled:true,running:false}},
    document:{querySelector:selector=>selector.includes('runtime-status')?{querySelector:()=>copy}:null}};
  const view=status.createThinking(()=>current);
  try {
    view.syncThinkingClock(true);
    now+=90000;
    view.refreshThinkingUi();
    assert.equal(copy.textContent,'执行环境启动时间较长，可停止后检查底座状态');
    current.snap.status='queued';
    current.snap.statusText='等待执行设备连接';
    now+=1000;
    view.refreshThinkingUi();
    assert.equal(copy.textContent,'等待执行设备连接');
  } finally {view.stopThinkingClock();Date.now=originalNow;}
});

test('waiting for user input retains its status and does not become active queued work', () => {
  const snapshot = { status: 'waiting-user', statusText: '等待输入',
    execution: { running: false, queued: 1, turnQueue: { activeQueueId: 'waiting' } } };
  assert.equal(status.work(snapshot), '等待输入');
  assert.equal(status.runtimeBusy(snapshot), false);
  assert.match(status.createThinking(() => ({ snap: snapshot })).statusHtml(false), /等待输入/);
});
