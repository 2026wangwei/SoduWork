'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const electron = require('electron');

if (typeof electron === 'string') {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'soduwork-shared-requirement-'));
  const env = {...process.env};
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  try {
    const result = require('node:child_process').spawnSync(electron, [__filename, profile], {env, stdio:'inherit', timeout:60000});
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally {
    fs.rmSync(profile, {recursive:true,force:true});
  }
} else {
  const {app, BrowserWindow} = electron;
  app.setPath('userData', process.argv[2]);
  app.on('window-all-closed', () => {});
  let win;
  const js = code => win.webContents.executeJavaScript(code, true);
  app.whenReady().then(async () => {
    const source = require('../main/conversation/shared-requirement-view.cjs');
    const id = source.viewId('history-on-this-device');
    const body = {digest:'fixture',snapshot:{messages:[
      {role:'user',text:'创建星空网页',attachments:[{name:'source.md'}]},
      {role:'assistant',blocks:[{kind:'thinking',text:'已有思考'}, {kind:'text',text:'【验收分析结果】\n页面验收通过'}]},
    ],tools:[{after:1,name:'write_file',state:'done'}]},localArtifactHistory:{items:[{metadata:{primary:true,relative:'index.html',title:'星空探索'}}]}};
    const page = source.displayWindow(body, 80);
    const view = await require('../main/conversation/local-history-view.cjs').create({
      row:{id,deviceHistory:true,title:'星空探索',historyContentState:'available'},readWindow:async()=>page,historyPreview:true});
    const snap = view.snapshot();
    const recorded = {key:'receipt',id:'task',title:'创建星空网页',description:'独立保存的需求',anchor:{after:0}};
    snap.execution = {...snap.execution,sharedRequirementHistory:true,sharedRequirementRecords:[recorded],sharedRequirementArtifacts:page.artifacts};
    win = new BrowserWindow({show:false,width:980,height:700,webPreferences:{contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}});
    const network = [];
    win.webContents.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(request, done)=>{
      network.push(request.url); done({cancel:true});
    });
    await win.loadFile(path.join(__dirname,'fixtures/workbench-annotations.html'));
    await js(`window.reqId=${JSON.stringify(id)};window.snap=${JSON.stringify(snap)};
      window.routes=[];window.activity=[];
      window.WorkspaceHost={open(view,payload){routes.push([view,payload.requirementId]);return false;}};
      SoduWorkAPI.taskStorageKey=()=>'viewer-on-same-mac';
      window.soduWorkAPI={conversationSession:{
        openApplication:async id=>{activity.push('route');return{ok:true,handled:false}},
        open:async options=>{activity.push('open');return{ok:true,ref:'reader',sessionId:reqId,localReplica:true,snapshot:snap}},
        onEvent:()=>()=>{}, outputs:async()=>{throw Error('Unexpected outputs read')},
        workCards:async()=>{throw Error('Unexpected writable card access')},
        snapshot:async()=>{throw Error('Unexpected second snapshot')}, release:async()=>({ok:true})}};
      void 0`);
    const opened = await js("NativeChat.enter('',reqId,{passiveHistory:true})");
    assert.equal(opened, true, await js('JSON.stringify([errors,notices,document.body.innerText])'));
    const result = await js(`(() => {
      const list = document.getElementById('nchatList'), button = list.querySelector('[data-open-shared-requirement]');
      const thought = list.querySelector('details'); thought.open = true;
      const ordered = Array.from(list.children).map(row=>row.textContent);
      button.click();
      return {ordered, text:list.innerText, routes, activity, errors, notices,
        editable:!document.getElementById('nchatInput').disabled, footer:getComputedStyle(document.querySelector('.nchat-foot')).display,
        buttons:list.querySelectorAll('button').length, links:list.querySelectorAll('a').length};
    })()`);
    for (const label of ['独立保存的需求','已有思考','source.md','验收分析结果','页面验收通过','星空探索','index.html','write_file']) assert.ok(result.text.includes(label), label);
    assert.ok(result.ordered.findIndex(text=>text.includes('独立保存')) < result.ordered.findIndex(text=>text.includes('验收分析结果')));
    assert.deepEqual(result.routes,[['history','task']]); assert.deepEqual(result.activity,['route','open']);
    assert.equal(result.buttons,1); assert.equal(result.links,0); assert.equal(result.footer,'none'); assert.equal(result.editable,false);
    assert.deepEqual(result.errors,[]); assert.deepEqual(network,[]);
    // Keep the old owner's missing receipt request unresolved while switching away.
    await js(`const bridge = soduWorkAPI.conversationSession;
      const sharedOpen = bridge.open;
      const ownerSnap = {status:'idle',localReplica:true,historyOutputTaskIds:['task'],
        messages:[{role:'user',text:'主人历史',submissionId:'turn'}, {role:'assistant',text:'主人回复',done:true}],
        tools:[],execution:{readOnly:true,requirementPreview:true,canContinueOnDevice:true},
        requirementDeliveryReceipts:{tasks:{},indexedTaskIds:[]}};
      bridge.open=async options => options.chatId !== 'owner'
        ? sharedOpen(options) : {ok:true,ref:'owner-reader',sessionId:'owner',localReplica:true,
          taskId:'task',taskTitle:'已有需求',snapshot:ownerSnap};
      bridge.outputs=async () => ({artifacts:[]});
      bridge.requirementDeliveryReceipts=()=>new Promise(resolve=>{window.finishReceipt=resolve;});
      void 0`);
    const ownerOpened = await js("NativeChat.enter('','owner',{passiveHistory:true})");
    assert.ok(ownerOpened, await js('JSON.stringify([errors,notices,document.body.innerText])'));
    assert.match(await js("document.querySelector('#nchatList').innerText"), /主人历史/);
    assert.equal(await js('typeof window.finishReceipt'), 'function');
    assert.equal(await js("NativeChat.enter('',reqId,{passiveHistory:true})"),true);
    await js(`finishReceipt({ok:true,rows:[{id:'late',role:'output',filename:'late-owner.html',size:3,
      evidenceMeta:{conversationId:'owner',identifier:'turn'}}]});void 0`);
    // The transcript uses content-visibility:auto. Check the mounted history,
    // including rows Chromium may skip laying out inside this hidden window.
    const afterSwitch = await js("new Promise(resolve=>requestAnimationFrame(()=>resolve(document.querySelector('#nchatList').textContent)))");
    assert.match(afterSwitch,/独立保存的需求/);
    assert.doesNotMatch(afterSwitch,/主人历史|late-owner/);
    assert.deepEqual(await js('errors'),[]);
    await view.close();
    console.log('PASS: shared local requirement, receipt, acceptance, artifact and attachment paint on entry; one business detail action, zero HTTP requests.');
  }).then(()=>{win?.destroy();app.exit(0);},error=>{console.error(error);win?.destroy();app.exit(1);});
}
