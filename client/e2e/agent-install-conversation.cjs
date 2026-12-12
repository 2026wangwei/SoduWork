'use strict';
// Exercise the production desk, composer, transcript, and Runner guide with fixture IPC.
const electron = require('electron');
if (typeof electron === 'string') {
  const env = {...process.env};
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  const child = require('node:child_process').spawnSync(electron, [__filename], {
    env, windowsHide:true, timeout:60000, stdio:'inherit',
  });
  process.exit(child.status ?? 1);
}

const {app, BrowserWindow, session, net} = electron;
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const assert = require('node:assert/strict'), {fileURLToPath} = require('node:url');
const client = path.resolve(__dirname, '..'), desk = path.join(client, 'desk.html');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-setup-guide-'));
app.setPath('userData', directory);
app.disableHardwareAcceleration();
function configure() {
  const api = window.soduWorkAPI.conversationSession;
  const selection = {adapterId:'pi', modelName:'', modelLabel:'', thinkingLevel:'', reasoningEffort:''};
  const support = {supported:true, modes:['standard','readonly','full'], schema:'soduwork.access-policy/v1'};
  const runtime = {id:'pi', displayName:'Pi', modelMode:'managed', accessControl:support};
  const storageKey = 'fixture-install-record';
  window.effects = {executions:0, discoveries:0, reserves:0, saves:0};
  window.mode = 'readonly';
  const listeners = new Set();
  Object.assign(soduWorkAPI.accessPreferences, {
    get:async () => ({ok:true, mode}),
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  });
  window.setMode = next => { window.mode = next; for (const fn of listeners) fn({mode:next}); };
  const forbidden = async () => { effects.executions++; throw Error('Unexpected execution'); };
  Object.assign(api, {
    open:forbidden, send:forbidden, startFirstSend:forbidden,
    runtimes:async () => ({ok:true,runtimes:[runtime],availableRuntimes:[runtime]}),
    reserveWorkConversation:async request => {
      effects.reserves++;
      if (request.draftSelection.adapterId !== 'pi') throw Error('Expected Pi');
      const id = 'work.agent.install';
      localStorage.setItem(storageKey,JSON.stringify({id, actionId:id, prompt:request.agentInstallPrompt,
        seed:request.agentInstallRequest, files:[], state:{phase:'draft'}, revision:1}));
      return {ok:true, sessionId:'fixture-install', title:request.title};
    },
    workCards:async id => ({ok:true, sessionId:id, workOnly:true, draftSelection:selection,
      draftSelectionRevision:1, cards:id === 'fixture-install' ? [JSON.parse(localStorage.getItem(storageKey))] : []}),
    saveWorkCard:async (_id, value) => {
      effects.saves++;
      const card = {...value, revision:value.revision + 1};
      localStorage.setItem(storageKey,JSON.stringify(card));
      return {ok:true,card};
    },
  });
  Object.assign(SoduWorkAPI, {
    clientAuthSnapshot:() => ({state:'active',clientId:'fixture-device',user:{id:'fixture-user'}}),
    hubBase:() => 'https://workspace.invalid', myModels:async () => ({usable:[]}),
    agentSetup:async runnerId => {
      effects.discoveries++;
      if (runnerId !== 'fixture-runner') throw Error('Wrong Runner');
      return {machines:[{runnerId, label:'West', scope:'bound-runner', agents:[
        {key:'codebuddy', name:'CodeBuddy', installer:'npm', state:'missing', installed:false},
      ]}]};
    },
    agentInstall:forbidden,
  });
}

let win;
const js = source => win.webContents.executeJavaScript(source, true);
async function until(condition) {
  for (let i = 0; i < 140; i++) {
    if (await js(condition)) return;
    await new Promise(resolve => setTimeout(resolve, 35));
  }
  throw Error('Timed out waiting for ' + condition);
}
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},
    (_request, reply) => reply({cancel:true}));
  session.defaultSession.protocol.handle('file', request => {
    if (path.resolve(fileURLToPath(request.url.split('?')[0])) !== desk)
      return net.fetch(request.url,{bypassCustomProtocolHandlers:true});
    const html = fs.readFileSync(desk,'utf8').replace('<head>','<head><script>' +
      fs.readFileSync(path.join(client,'e2e/fixtures/page-audit-api.js'),'utf8') + '</script>')
      .replace('<script src="desk-boot.js"></script>','<script>fixtureInstallApi();(' + configure.toString() +
        ')()</script><script src="desk-boot.js"></script>');
    return new Response(html,{headers:{'Content-Type':'text/html;charset=utf-8'}});
  });
  win = new BrowserWindow({show:false, width:1360, height:900,
    webPreferences:{offscreen:true,backgroundThrottling:false,contextIsolation:true,nodeIntegration:false}});
  const load = async () => {
    await win.loadFile(desk,{query:{panel:'workspace',view:'create'}});
    await until('window.fixtureReady && WorkspaceHost.view === "create"');
  };
  await load();
  const prompt = 'Install CodeBuddy on West';
  await js("WorkspaceHost.open('create',{newSession:true,adapterId:'pi',prefill:'Other user',agentInstallOwner:'old-account',agentInstallRequest:{key:'codebuddy',runnerId:'fixture-runner'}})");
  assert.equal(await js('effects.reserves'),0);
  await js(`openCreateEntry({tab:'chat',newSession:true,adapterId:'pi',prefill:${JSON.stringify(prompt)},
    agentInstallRequest:{key:'codebuddy',runnerId:'fixture-runner',name:'CodeBuddy',runnerName:'West',machineScope:'bound-runner'}})`);
  await until('NativeChat.sessionInfo()?.sessionId === "fixture-install" && document.querySelector("#nchatInput")?.value === ' + JSON.stringify(prompt));
  assert.deepEqual(await js('effects'),{reserves:1,saves:0,discoveries:0,executions:0});
  await until('document.querySelector("#nchatSend")?.disabled === false');
  await js('document.querySelector("#nchatSend").click()');
  const confirm = 'document.querySelector(".agent-setup-chat[data-state=confirm] .primary")';
  await until(confirm);
  assert.equal(await js(confirm + '.disabled'),true);
  assert.equal(await js('document.querySelector("#nchatInput").value'),'');
  await js('setMode("standard")');
  await until(confirm + '?.disabled === false');
  await js('setMode("readonly")');
  await until(confirm + '?.disabled === true');
  assert.equal(await js('effects.executions'),0);
  assert.equal(await js('effects.discoveries'),1);
  await until('JSON.parse(localStorage.getItem("fixture-install-record")).state.progress?.state === "confirm"');
  await load();
  await js('WorkspaceHost.open("create",{chatId:"fixture-install"})');
  await until('document.querySelector(".agent-setup-chat button")');
  assert.equal(await js('document.querySelector("#nchatInput").value'),'');
  assert.deepEqual(await js('effects'),{reserves:0,saves:0,discoveries:0,executions:0});
  assert.deepEqual(await js('fixtureErrors'),[]);
  console.log('PASS: Pi draft, no-model submit, read-only controls, restart recovery and no execution.');
  win.destroy(); app.exit(0);
}).catch(async error => {
  console.error(error, await js('({effects:window.effects,info:window.NativeChat?.sessionInfo(),errors:window.fixtureErrors,body:document.body.innerText.slice(-700)})').catch(() => null));
  win?.destroy(); app.exit(1);
});
