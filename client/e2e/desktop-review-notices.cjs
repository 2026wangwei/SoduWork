'use strict';
// Exercise account-scoped storage, WebSocket event consumption and the native workspace relay in separate renderers.
const electron = require('electron');
if (typeof electron === 'string') {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  const child = require('node:child_process').spawnSync(electron, [__filename], { env, windowsHide: true, stdio: 'inherit', timeout: 50000 });
  process.exit(child.status ?? 1);
}
const { app, BrowserWindow, ipcMain } = electron;
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const client = path.resolve(__dirname, '..'), scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'soduwork-review-'));
app.setPath('userData', path.join(scratch, 'profile'));
app.on('window-all-closed', () => {});
const windows = new Map();
let overlay;
for (const channel of ['client-update-status', 'work-root-default']) ipcMain.handle(channel, () => null);
ipcMain.on('soduwork-work-broadcast', (event, kind, payload) => {
  if (kind === 'task-notice') return require('../main/workspace-state.cjs').routeTaskNotice(event, payload, BrowserWindow, windows, overlay);
  if (kind === 'notices') for (const win of BrowserWindow.getAllWindows())
    if (win.webContents !== event.sender) win.webContents.send('soduwork-work-broadcast', kind, payload);
});
const js = (win, code) => win.webContents.executeJavaScript(code);
async function until(condition, label) {
  for (let i = 0; i < 120; i++) { if (await condition()) return; await new Promise(resolve => setTimeout(resolve, 30)); }
  throw Error('Timed out waiting for ' + label);
}
const html = path.join(scratch, 'fixture.html');
fs.writeFileSync(html, '<!doctype html><meta charset=utf-8><div id="pet" style="width:60px;height:60px"></div><div id="petBubble"></div>');
async function make(panel) {
  const win = new BrowserWindow({ show: false, x: -30000, y: -30000, width: 400, height: 240,
    webPreferences: { preload: path.join(client, 'preload.js'), contextIsolation: true, backgroundThrottling: false } });
  if (panel === 'overlay') overlay = win; else windows.set(panel, win);
  await win.loadFile(html);
  await js(win, `window.__deskPanel=${JSON.stringify(panel)};window.identity='member-a';window.calls=[];
    window.SoduWorkAPI={taskStorageKey:kind=>identity+':'+kind,clientAuthSnapshot:()=>({state:'active',user:{id:identity}})};
    window._syncSidebar=()=>{};window.openDetailEntry=id=>calls.push(['open',id]);window.shapeCount=0;
    window.requestOverlayShapeSync=()=>shapeCount++;void 0;`);
  const scripts = ['core/task-sync.js', 'core/store-lifecycle.js', 'core/store.js', 'core/notice-persistence.js',
    'core/mate-notice-sync.js', 'core/win-bridge.js'];
  if (panel === 'overlay') scripts.push('components/pet/pet-ui.js', 'components/settings/settings.js'); else scripts.push('desk-boot.js');
  for (const file of scripts) await js(win, fs.readFileSync(path.join(client, file), 'utf8') + '\nvoid 0;');
  await js(win, `const originalSay=window.petSay;window.petSay=(...args)=>{calls.push(['say',args[0]]);return originalSay(...args)};
    window.playOpenBox=()=>calls.push(['sound']);void 0;`);
  assert.equal(await js(win, 'MateNoticeSync.persistent'), true);
  if (panel === 'workspace') win.showInactive();
  return win;
}
function deliver(win, id, taskId = 'task-1') {
  const event = { type: 'notice', text: id ? 'Review the new revision' : 'AI 完成了「验收」：交付成果（可在需求详情里审核）', taskId, ...(id && { kind: 'delivery_review', noticeEventId: id }) };
  return js(win, 'Store.applyServerEvent(' + JSON.stringify(event) + ');void 0;');
}
app.whenReady().then(async () => {
  await make('overlay');
  let workspace = await make('workspace');
  const tool = await make('console');
  await js(overlay, 'cfg.petVisible=false;applyPetVisible();void 0');
  await deliver(overlay, 'review:1');
  await until(() => js(workspace, 'calls.length===1 && document.querySelector("#deskToast.show")'), 'relay after overlay-only receipt');
  await Promise.all([deliver(workspace, 'review:1'), deliver(tool, 'review:1'), deliver(overlay, 'review:1')]);
  await until(() => js(tool, 'noticeUnread()===1'), 'unread replication');
  await js(tool, 'soduWorkAPI.broadcast("task-notice",{scope:"member-a:notices",id:"task_notice:review:1"});void 0');
  assert.deepEqual(await js(overlay, 'calls'), []);
  assert.deepEqual(await js(tool, 'calls'), []);
  assert.equal(await js(overlay, 'petBubble.classList.contains("show")'), false);
  await js(overlay, 'cfg.petVisible=true;applyPetVisible();petSayUndo("Undo",()=>calls.push(["undo"]));void 0');
  assert.equal(await js(overlay, 'petBubble.matches(".show.undoable")'), true);
  await js(overlay, 'cfg.petVisible=false;applyPetVisible();petBubble.click();petSayUndo("Hidden",()=>calls.push(["undo"]));void 0');
  assert.equal(await js(overlay, '!petBubble.matches(".show,.undoable") && !petBubble._undoHandler && !petBubble._openHandler && bubbleTimer===null && shapeCount>0'), true);
  await js(overlay, 'cfg.petVisible=true;applyPetVisible();calls=[];void 0');
  await Promise.all([deliver(workspace, 'review:2'), deliver(tool, 'review:2'), deliver(overlay, 'review:2')]);
  await until(() => js(workspace, 'calls.length===2 && noticeUnread()===2'), 'one new review after rework');
  assert.deepEqual(await js(overlay, 'calls'), []);
  await js(overlay, 'petSay("Open task",5000,{taskId:"task-1"});cfg.petVisible=false;applyPetVisible();petBubble.click();void 0');
  assert.equal(await js(overlay, '!petBubble._openHandler && !calls.some(row=>row[0]==="open")'), true);
  workspace.hide();
  await deliver(tool, 'review:3');
  await until(() => js(workspace, 'noticeUnread()===3'), 'hidden workspace keeps unread review');
  assert.equal(await js(workspace, 'calls.length'), 2);
  workspace.destroy(); windows.delete('workspace');
  await deliver(overlay, 'review:4');
  await until(() => js(tool, 'noticeUnread()===4'), 'closed workspace keeps unread review');
  workspace = await make('workspace');
  await js(workspace, 'MateNoticeSync.restore()');
  assert.equal(await js(workspace, 'noticeUnread()'), 4);
  await deliver(workspace, 'review:4');
  await Promise.all([deliver(overlay, ''), deliver(workspace, ''), deliver(tool, '')]);
  await until(() => js(workspace, 'calls.length===1 && noticeUnread()===5'), 'one untyped legacy review');
  const row = await js(workspace, 'MateNoticeSync.rows("received").find(item=>item.id==="task_notice:review:1")');
  await js(workspace, 'markNoticeRead(' + JSON.stringify(row.id) + ')');
  await until(() => js(tool, 'noticeUnread()===4'), 'durable read state');
  await js(workspace, 'clearNotices()');
  await deliver(tool, 'review:1');
  await js(workspace, 'MateNoticeSync.restore()');
  assert.equal(await js(workspace, 'noticeUnread()'), 0);
  await js(workspace, "identity='member-b';dispatchEvent(new Event('soduwork-data-scope-changed'));void 0");
  await deliver(overlay, 'review:5');
  await until(() => js(overlay, 'noticeUnread()===1'), 'review belongs to previous member');
  await js(workspace, 'MateNoticeSync.restore()');
  assert.equal(await js(workspace, 'noticeUnread()'), 0);
  assert.equal(await js(workspace, 'calls.length'), 1);
  await js(workspace, 'petSay("Saved");void 0');
  assert.equal(await js(workspace, 'deskToast.textContent'), 'Saved');
  console.log('PASS workspace-only review relay, persistence, replay, legacy, identity and pet visibility');
}).then(() => app.exit(0), error => { console.error(error); app.exit(1); });
