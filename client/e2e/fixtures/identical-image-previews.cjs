'use strict';

const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const outputs = require('../../main/pi-session/outputs'), runtime = require('../../main/conversation/artifact-runtime');
const journal = require('../../main/conversation/file-change-journal'), history = require('../../main/conversation/device-history-artifacts.cjs');
const storage = require('../../main/conversation/device-artifact-archive.cjs'), versions = require('../../main/conversation/artifact-versions.cjs');

module.exports = async function verify({ client, scratch, ipcMain, run, until, small, tall }) {
  const ref = 'image-alias-fixture', turnId = 'turn:one', guard = () => {};
  const cwd = path.join(scratch, 'drawings'), profile = path.join(scratch, 'archive-profile');
  fs.mkdirSync(cwd); fs.mkdirSync(profile);
  const before = await journal.snapshot(cwd);
  // A valid ancillary chunk changes the original PNG but leaves all decoded pixels intact.
  const metadata = Buffer.from('tEXtSource\0Fixture'), chunk = Buffer.alloc(metadata.length + 8);
  chunk.writeUInt32BE(metadata.length - 4); metadata.copy(chunk, 4);
  chunk.writeUInt32BE(require('node:zlib').crc32(metadata), chunk.length - 4);
  const tagged = Buffer.concat([small.subarray(0, -12), chunk, small.subarray(-12)]);
  const names = ['绘画.png', '留档/绘画.png', '另一幅.png', '带注释.png'], originals = [small, small, tall, tagged];
  fs.mkdirSync(path.join(cwd, '留档'));
  for (const [i, name] of names.entries()) fs.writeFileSync(path.join(cwd, name), originals[i]);
  const live = { sessionId: ref, cwd, outputSnapshot: () => outputs.scan(cwd, 0, 0) };
  let handle = live;
  const opened = [];
  ipcMain.handle('pi-session-artifact-action', async (_event, scope, id, action) => {
    assert.equal(scope, ref);
    const reply = await runtime.action(handle, ref, id, action, {});
    opened.push({ action, id, path: reply.path });
    return reply;
  });
  await run(fs.readFileSync(path.join(client, 'components/panels/chat-workspace-controls.js'), 'utf8') + '\nvoid 0');
  await run(`window.aliasHost=document.createElement('section');document.body.append(aliasHost);
    window.aliasApi=soduWorkAPI.conversationSession;
    ChatWorkspaceControls.create({WB:{},ensure(){},nativeApi:()=>null,split:{bind(){}},scheduleNative(){},hideNative(){},
      openOutput:id=>aliasApi.artifactAction(${JSON.stringify(ref)},id,'image-full')}).bindWorkbench(aliasHost,()=>({ref:${JSON.stringify(ref)}}));void 0`);
  const filesFor = async () => runtime.decorate(ref, await runtime.viewSnapshotAsync(handle), handle);
  const liveRows = await filesFor();
  const entries = names.map(relative => liveRows.find(row => row.relative === relative));
  assert.ok(entries.every(Boolean), JSON.stringify(liveRows));
  const declaration = JSON.stringify({ type: 'gallery', items: names.map(url => ({ url })) });
  const draw = async (files, phase, payload = declaration) => {
    await run(`(()=>{const ref=${JSON.stringify(ref)},files=${JSON.stringify(files)},phase=${JSON.stringify(phase)};
      const snapshot={messages:[{role:'user',submissionId:${JSON.stringify(turnId)}},{role:'assistant'}],localReplica:phase==='history'};
      const html='<div class="nmsg user">生成图片</div><div class="nmsg ai" data-chat-node="message:1" data-delivery-current="true" data-delivery-final="true"><div class="ntext">'+md.rich(${JSON.stringify(payload)})+'</div></div>';
      if(phase==='live') {aliasHost.innerHTML=html;ChatOutputLinks.recoverMediaLines(aliasHost,files,ref,snapshot);}
      else aliasHost.innerHTML=ChatOutputLinks.decorate(html,files,ref,snapshot);
      ChatOutputLinks.hydrateImages(aliasHost,files,{ref,api:aliasApi});})()`);
    await until('aliasHost.querySelectorAll("[data-output-image]:not([data-image-alias]) .nmedia-item[data-media-state=ready]").length===3');
    assert.deepEqual(await run(`[...aliasHost.querySelectorAll('[data-image-alias]')].map(n=>[n.dataset.imageAlias,n.dataset.outputImage])`),
      [[names[1], files.find(file => file.relative === names[1]).artifactId]], phase);
    assert.equal(await run(`[...aliasHost.querySelectorAll('img')].filter(n=>n.getClientRects().length && n.naturalWidth).length`), 3, phase);
    const clicked = files.find(file => file.relative === names[1]).artifactId, count = opened.length;
    await run("aliasHost.querySelector('[data-image-alias]').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));void 0");
    for (let i = 0; i < 100 && !opened.slice(count).some(row => row.id === clicked); i++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.ok(opened.slice(count).some(row => row.id === clicked && row.path), phase + ' opens the exact second file');
  };
  try {
    await draw(entries.map(row => ({ ...row, changedInTurn: true })), 'live');
    await draw(entries.map(row => ({ ...row, changedInTurn: true })), 'settled');
    const change = journal.compare(before, await journal.snapshot(cwd), { turnId, userMessageIndex: 0 });
    const collected = await history.capture({ row: { id: ref, cwd, adapterId: 'pi' }, journal: change, verifiedTurn: true });
    const captured = await storage.preserve(profile, ref, collected, null, guard);
    const laterName = '第二轮.png', laterId = 'turn:two';
    const beforeLater = await journal.snapshot(cwd);
    fs.writeFileSync(path.join(cwd, laterName), small);
    const laterChange = journal.compare(beforeLater, await journal.snapshot(cwd), { turnId: laterId, userMessageIndex: 2 });
    const later = await history.capture({ row: { id: ref, cwd, adapterId: 'pi' }, previous: captured, journal: laterChange, verifiedTurn: true });
    const saved = await storage.preserve(profile, ref, later, captured, guard);
    handle = { sessionId: ref, localReplica: true };
    runtime.bindTurnArchives(handle, () => versions.readers(profile, ref, saved.archive, guard));
    const all = (await filesFor()).filter(file => file.versionId), frozen = all.filter(file => file.turnId === turnId);
    assert.equal(frozen.length, 4);
    assert.equal(new Set(frozen.map(file => file.versionId)).size, 4);
    assert.equal(new Set(frozen.map(file => file.versionHash)).size, 3);
    await run("aliasHost.replaceChildren(document.createTextNode('Another chat'));void 0");
    fs.rmSync(cwd, { recursive: true });
    await draw(frozen, 'history');
    const workspace = fs.realpathSync.native(scratch), workspaceKey = require('node:crypto').randomUUID();
    for (const file of frozen) {
      const result = await versions.exportCopy({ profile, id: ref, archive: captured.archive, versionId: file.versionId,
        workspace, workspaceKey, guard });
      assert.ok(fs.readFileSync(result.path).equals(originals[names.indexOf(file.relative)]));
    }
    // Old archived descriptors can still compare original bytes on an authorized read.
    await draw(frozen.map(({ versionHash, ...file }) => file), 'history');
    const laterRow = all.find(file => file.turnId === laterId);
    assert.equal(laterRow.versionHash, frozen.find(file => file.relative === names[0]).versionHash);
    await run(`(() => {
      const files=${JSON.stringify(all)},ref=${JSON.stringify(ref)};
      const messages=[{role:'user',submissionId:'turn:one'},{role:'assistant'},{role:'user',submissionId:'turn:two'},{role:'assistant'}];
      const reply=(index,text)=>'<div class="nmsg user"></div><div class="nmsg ai" data-chat-node="message:'+index+'" data-delivery-final="true"><div class="ntext">'+md.rich(text)+'</div></div>';
      aliasHost.innerHTML=ChatOutputLinks.decorate(reply(1,${JSON.stringify(declaration)})+reply(3,${JSON.stringify(laterName)}),files,ref,{messages,localReplica:true});
      ChatOutputLinks.hydrateImages(aliasHost,files,{ref,api:aliasApi});
    })()`);
    await until('aliasHost.querySelectorAll("[data-output-image]:not([data-image-alias]) .nmedia-item[data-media-state=ready]").length===4');
    assert.equal(await run('aliasHost.querySelector(\'[data-chat-node="message:3"] [data-output-image]\').dataset.outputImage'), laterRow.artifactId);
  } finally {
    ipcMain.removeHandler('pi-session-artifact-action');
    await run('aliasHost.remove();void 0');
  }
};
