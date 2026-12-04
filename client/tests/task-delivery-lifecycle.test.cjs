'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const delivery = require('../main/pi-session/task-delivery.cjs');
const outputs = require('../main/pi-session/outputs');

test('an explicit file contract cannot silently complete with an empty output inventory', async t => {
  const f = workspace(t), actions = [];
  t.mock.method(global, 'fetch', async (url, options) => {
    if (String(url).endsWith('/attachments')) return Response.json([]);
    if (options?.body) { const body = JSON.parse(options.body); actions.push(body.action); return Response.json({turn:{state:'queued'}}); }
    return Response.json({id:'t', workRouting:{outputContract:{deliverables:[{path:'report.md'}]}}});
  });
  const turn = await require('../main/pi-session/task-input').prepare({hub:'https://fixture.invalid'},
    't', 'chat', 'turn', 'Write a report', {}, {handle:f.handle});
  await assert.rejects(turn.afterTurn('completed'), /未采集到.*交付文件/);
  await turn.afterTurn('failed');
  assert.deepEqual(actions, ['prepare', 'fail']);
});

test('file-backed rework with a prose contract captures only a revision in the bound workspace', async t => {
  const bound = workspace(t), staging = workspace(t), receipts = [], task = {
    id: 't', workRouting: {outputContract: {kind: 'office-artifact', deliverables: ['Revised essay']}},
  };
  bound.write('essay.txt', 'First delivery', Date.now() - 10000);
  staging.write('essay.html', '<p>Unrelated workspace</p>');
  t.mock.method(global, 'fetch', async (url, options) => {
    if (url.endsWith('/attachments')) return Response.json([]);
    if (url.endsWith('/tasks/t')) return Response.json(task);
    if (url.endsWith('/conversation-delivery')) {
      receipts.push(await options.body.get('files').text());
      return Response.json({ok: true});
    }
    const {action} = JSON.parse(options.body);
    receipts.push(action);
    return Response.json({turn: {state: 'queued', requiresReworkFiles: true}, task});
  });
  const prepare = id => require('../main/pi-session/task-input').prepare({hub: 'https://fixture.invalid'},
    't', 'chat', id, 'Convert to HTML', {}, {handle: bound.handle});
  const missing = await prepare('first');
  await assert.rejects(missing.afterTurn('completed'), /未采集到.*交付文件/);
  await missing.afterTurn('failed');
  const revision = await prepare('retry');
  bound.write('essay.html', '<p>Revised essay</p>');
  await revision.afterTurn('completed');
  assert.deepEqual(receipts, ['prepare', 'fail', 'prepare', '<p>Revised essay</p>', 'complete']);
});

test('legacy rework uses the rejected version instead of an older primary attachment', async t => {
  for (const mode of ['text', 'files', 'cached', 'current', 'unavailable']) await t.test(mode, async t => {
    const f = workspace(t), calls = [];
    const isFile = mode === 'files' || mode === 'cached';
    const manifest = isFile ? { primary: [{name:'old.txt'}] } : { primary: [], text: 'Text-only version' };
    const artifact = {id:'v2', taskId:'t', kind:'files', manifest};
    const task = {id:'t', workRouting:{reworkPending:{requestId:'review', versionId:'v2'}}};
    t.mock.method(global, 'fetch', async (url, options) => {
      if (url.endsWith('/tasks/t')) return Response.json(task);
      if (url.endsWith('/attachments')) return Response.json([{id:'old', filename:'old.txt', role:'output',
        evidenceMeta:{category:'primary'}, url:'/api/v1/attachments/old?ticket=test'}]);
      if (url.includes('/attachments/old?')) return new Response('Old file');
      if (url.endsWith('/trace')) {
        calls.push('trace');
        if (mode === 'unavailable') return Response.json({}, {status:404});
        return Response.json({approvals:[{id:'review', taskId:'t', action:'review', status:'rejected', artifactVersionId:'v2'}],
          artifacts:[artifact]});
      }
      const {action} = JSON.parse(options.body);
      calls.push(action);
      return Response.json({turn:{state:'queued', ...(mode === 'current' ? {requiresReworkFiles:false} : {})},
        task:{...task, ...(mode === 'cached' ? {delivery:{artifact, manifest}} : {})}});
    });
    const turn = await require('../main/pi-session/task-input').prepare({hub:'https://fixture.invalid'},
      't', 'chat', 'turn', 'Revise', {reworkSession:true, expectedReworkRequestId:'review'}, {handle:f.handle});
    if (isFile) {
      await assert.rejects(turn.afterTurn('completed'), /未采集到.*交付文件/);
      await turn.afterTurn('failed');
    } else await turn.afterTurn('completed');
    assert.deepEqual(calls, ['prepare', ...(['cached', 'current'].includes(mode) ? [] : ['trace']), isFile ? 'fail' : 'complete']);
  });
});

for (const contract of [{}, {kind:'repository-change'}, {kind:'office-artifact'}]) {
  test('text and kind-only contracts retain normal no-file completion: ' + (contract.kind || 'text'), async t => {
    const f = workspace(t), actions = [];
    t.mock.method(global, 'fetch', async (url, options) => {
      if (String(url).endsWith('/attachments')) return Response.json([]);
      if (options?.body) { const body = JSON.parse(options.body); actions.push(body.action); return Response.json({turn:{state:'queued'}}); }
      return Response.json({id:'t', workRouting:{outputContract:contract}});
    });
    const turn = await require('../main/pi-session/task-input').prepare({hub:'https://fixture.invalid'},
      't', 'chat', 'turn', 'Answer', {}, {handle:f.handle});
    await turn.afterTurn('completed');
    assert.deepEqual(actions, ['prepare', 'complete']);
  });
}

test('an incomplete scan cannot present a partial explicit file delivery as complete', async t => {
  const f = workspace(t); f.write('report.md', '# Report');
  const original = f.handle.outputSnapshotAsync;
  f.handle.outputSnapshotAsync = async () => ({...await original(), truncated:true});
  await assert.rejects(delivery.capture(f.handle, 'completed', {}, {requiresFiles:true}), /扫描.*不完整/);
});

test('completed journal recovers a generated file with preserved old mtime without uploading unrelated old files', async t => {
  const f = workspace(t), journal = require('../main/conversation/file-change-journal');
  const since = Date.now() - 1000;
  f.write('unrelated.md', '# Historical', 1000);
  const before = await journal.snapshot(f.cwd);
  f.write('winter-poem.md', '# Winter poem', 1000);
  const changes = journal.compare(before, await journal.snapshot(f.cwd), {turnId:'turn'});
  f.handle.outputSnapshotAsync = async () => ({
    ...await outputs.scanAsync(f.cwd, since, since, changes), fileChanges: changes,
  });
  const payload = await delivery.capture(f.handle, 'completed');
  assert.deepEqual(payload?.files.map(x => x.name), ['winter-poem.md']);
  assert.equal(Buffer.from(payload.files[0].data, 'base64').toString(), '# Winter poem');
});

test('journal-authorized capture rejects replacement content even when size and mtime are preserved', async t => {
  const f = workspace(t), journal = require('../main/conversation/file-change-journal');
  const since = Date.now() - 1000, before = await journal.snapshot(f.cwd);
  f.write('report.md', '# First', 1000);
  const changes = journal.compare(before, await journal.snapshot(f.cwd), {turnId:'turn'});
  f.handle.outputSnapshotAsync = async () => {
    const scanned = await outputs.scanAsync(f.cwd, since, since, changes);
    assert.equal(scanned.files.length, 1);
    f.write('report.md', '# Other', 1000);
    return { ...scanned, fileChanges: changes };
  };
  await assert.rejects(delivery.capture(f.handle, 'completed'), /变化|更新/);
});

test('preview and task capture retain distinct outcomes for a backdated receipt', async t => {
  const journal = require('../main/conversation/file-change-journal');
  const artifacts = require('../main/conversation/artifact-runtime');
  for (const state of ['original', 'same metadata', 'new size', 'new mtime', 'retimed original', 'missing', 'unreadable']) {
    await t.test(state, async t => {
      const f = workspace(t), since = Date.now(), target = path.join(f.cwd, 'report.md');
      const before = await journal.snapshot(f.cwd);
      f.write('report.md', 'First', 1000);
      const changes = journal.compare(before, await journal.snapshot(f.cwd), { turnId: 'turn' });
      const pack = scan => ({ ...scan, fileChanges: changes });
      f.handle.outputSnapshot = () => pack(outputs.scan(f.cwd, since, since, changes));
      f.handle.outputSnapshotAsync = async () => pack(await outputs.scanAsync(f.cwd, since, since, changes));
      if (state === 'same metadata') f.write('report.md', 'Other', 1000);
      if (state === 'new size') f.write('report.md', 'Longer', 1000);
      if (state === 'new mtime') f.write('report.md', 'Other', 2000);
      if (state === 'retimed original') f.write('report.md', 'First', 2000);
      if (state === 'missing') fs.unlinkSync(target);
      if (state === 'unreadable') {
        const sourcePaths = new Set([target, fs.realpathSync.native(target)]);
        for (const [api, key] of [[fs, 'openSync'], [fs.promises, 'open']]) {
          const open = api[key].bind(api);
          t.mock.method(api, key, (file, ...args) => {
            if (sourcePaths.has(file)) throw Object.assign(Error('EACCES'), { code: 'EACCES' });
            return open(file, ...args);
          });
        }
      }
      const previews = [artifacts.snapshot(f.handle), await artifacts.snapshotAsync(f.handle)];
      for (const preview of previews) assert.equal(preview.items.some(item => item.relative === 'report.md'), state === 'original');
      const capture = delivery.capture(f.handle, 'completed');
      if (state === 'original') assert.equal(Buffer.from((await capture).files[0].data, 'base64').toString(), 'First');
      else if (['retimed original', 'missing'].includes(state)) assert.equal(await capture, null);
      else await assert.rejects(capture, /变化|更新|EACCES/);
    });
  }
});

function workspace(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'soduwork-task-delivery-'));
  t.after(() => fs.rmSync(cwd, {recursive:true, force:true}));
  let turnSince = Date.now() - 1000;
  const handle = {cwd, sessionId:'chat', snapshot:()=>({status:'idle'}),
    outputSnapshot:()=>outputs.scan(cwd, 0, 0),
    outputSnapshotAsync:()=>outputs.scanAsync(cwd, 0, turnSince)};
  const write = (name, data, at = Date.now()) => {
    const target = path.join(cwd, name); fs.mkdirSync(path.dirname(target), {recursive:true});
    fs.writeFileSync(target, data); fs.utimesSync(target, at / 1000, at / 1000);
  };
  return {cwd, handle, write, since:value=>{turnSince=value;}};
}

test('automatic text review requires negotiated support, a current manuscript and the matching Hub acknowledgement', async t => {
  const crypto = require('node:crypto');
  const f = workspace(t), {prepare} = require('../main/pi-session/task-input');
  const identity = {hub:'http://fixture',clientId:'d',session:
    Buffer.from(JSON.stringify({typ:'device',uid:'u',cid:'d',iat:1,exp:9e9})).toString('base64url') + '.' + '0'.repeat(64)};
  let supported = true, loseAck = false;
  const complete = [];
  const task = {id:'t',status:'doing',workRouting:{executionSubmissionMode:'auto'}};
  t.mock.method(global,'fetch', async (url,options) => {
    if (url.endsWith('/tasks/t')) return Response.json(task);
    if (url.endsWith('/attachments')) return Response.json([]);
    const body = JSON.parse(options.body);
    const state = {prepare:'queued',start:'running',complete:'completed'}[body.action];
    const turn = {turnId:body.turnId,conversationId:body.conversationId,executor:'native',state,supportsTextDelivery:supported};
    if (state === 'completed') {
      complete.push(body);
      if (body.deliveryText && !loseAck) turn.textDelivery = {versionId:'version',requestId:'approval',
        sha256:crypto.createHash('sha256').update(body.deliveryText).digest('hex')};
    }
    return Response.json({turn,task});
  });
  async function run(id, answer) {
    const job = await prepare(identity,'t','chat',id,'写一篇散文',{submissionMode:'auto'},{handle:f.handle,app:{getPath:()=>f.cwd}});
    assert.equal(job.deliveryPrompt.includes('<!-- soduwork-delivery-text:' + id), supported);
    assert.doesNotMatch(job.text, /soduwork-delivery-text/);
    await job.beforeTurn();
    return job.afterTurn('completed',{ok:true,snapshot:{status:'idle',messages:[
      {role:'user',submissionId:id},{role:'assistant',text:answer ?? '<!-- soduwork-delivery-text:' + id + ' -->\n雨后。\n<!-- /soduwork-delivery-text -->'},
    ]}});
  }
  await run('first'); assert.equal(complete.at(-1).deliveryText,'雨后。');
  await run('unmarked', '只是进度说明。'); assert.equal(complete.at(-1).deliveryText,undefined);
  supported = false;
  await run('legacy'); assert.equal(complete.at(-1).deliveryText,undefined);
  supported = true; loseAck = true;
  await assert.rejects(run('unconfirmed'),/未确认本轮正文/);
});

test('a native clarification keeps the original requirement and delivers the answer from its workspace', async t => {
  const f = workspace(t), calls = [], prepare = require('../main/pi-session/task-input').prepare;
  const identity = {hub:'http://fixture', clientId:'d', session:
    Buffer.from(JSON.stringify({typ:'device', uid:'u', cid:'d', iat:1, exp:9e9})).toString('base64url') + '.' + '0'.repeat(64)};
  const task = {id:'t', status:'doing', workRouting:{outputContract:{deliverables:['文章.md']}}};
  const runtime = {handle:f.handle, app:{getPath:()=>f.cwd}};
  let messages = [], oldHub = false;
  f.handle.snapshot = () => ({status:'idle', messages});
  const reply = (id, input, text) => {
    messages = [...messages, {role:'user', submissionId:id, text:input},
      {role:'assistant', blocks:[{kind:'text', text}]}];
    return {ok:true, snapshot:f.handle.snapshot()};
  };
  t.mock.method(global, 'fetch', async (url, options) => {
    if (url.endsWith('/tasks/t')) return Response.json(task);
    if (url.endsWith('/attachments')) return Response.json([]);
    if (url.endsWith('/conversation-delivery')) {
      calls.push([options.body.get('turnId'), 'upload', await options.body.get('files').text()]);
      return Response.json({ok:true});
    }
    const {action, conversationId, turnId, executor, awaitingClarification, expectedClarificationTurnId} = JSON.parse(options.body);
    calls.push([turnId, action, awaitingClarification || expectedClarificationTurnId || '']);
    const state = {prepare:'queued', start:'running', complete:awaitingClarification ? 'awaiting_input' : 'completed', cancel:'cancelled'}[action];
    const turn = {state, conversationId, turnId, executor};
    if (expectedClarificationTurnId && !oldHub) turn.clarificationOf = expectedClarificationTurnId;
    task.workRouting.conversationTurn = turn;
    return Response.json({turn, task});
  });
  const initial = await prepare(identity,'t','chat','first','Write an article',{},runtime);
  assert.match(initial.text, /等待需求补充/);
  await initial.beforeTurn();
  const question = reply('first', initial.text, '等待需求补充：文章须引用哪份授权采访？');
  assert.equal((await initial.afterTurn('completed',question)).clarificationTurnId,'first');
  await initial.afterTurn('completed', question);
  assert.deepEqual(calls.map(c => c.slice(1)), [['prepare',''], ['start',''], ['complete',true]]);
  const options = {reuseConversation:true, followUp:true, expectedClarificationTurnId:'first'};
  await assert.rejects(prepare(identity,'t','chat','wrong','Hello',{...options, expectedClarificationTurnId:'other'},runtime), /状态已变化/);
  for (const executionContext of [{strategy:'workflow', workflowBindingId:'remote-workflow'}, {runner:{mode:'remote'}}]) {
    task.workRouting.executionContext = executionContext;
    await assert.rejects(prepare(identity,'t','chat','foreign','Answer',options,runtime), /状态已变化/);
  }
  delete task.workRouting.executionContext;
  const answer = await prepare(identity,'t','chat','answer','Use the public interview transcript.',options,runtime);
  assert.equal(answer.text, 'Use the public interview transcript.');
  await answer.beforeTurn();
  f.write('文章.md','# Draft based on the authorized interview');
  await answer.afterTurn('completed', reply('answer', answer.text, '文章已完成。'));
  assert.deepEqual(calls.slice(3), [['answer','prepare','first'], ['answer','start',''],
    ['answer','upload','# Draft based on the authorized interview'], ['answer','complete','']]);
  task.status = 'done';
  await assert.rejects(prepare(identity,'t','chat','late','Thanks',options,runtime),
    error => /需求已经结束/.test(error.message) && error.code !== 'TASK_FINISHED');
  oldHub = true;
  task.status = 'doing';
  task.workRouting.conversationTurn = {state:'awaiting_input', executor:'native', turnId:'first', conversationId:'chat'};
  await assert.rejects(prepare(identity,'t','chat','unbound','Answer',options,runtime), /状态已变化/);
  assert.deepEqual(calls.slice(-2), [['unbound','prepare','first'], ['unbound','cancel','']]);
});

test('legacy named deliveries use supported file types and portable relative path boundaries', () => {
  const {requiresFiles} = require('../main/pi-session/task-clarification.cjs');
  const named = value => requiresFiles({}, {outputs:[value]});
  for (const name of ['result.gif', 'report.MARKDOWN', 'outline.odt', 'slides.odp', 'planning.ods',
    'bundle.7z', 'bundle.tar.gz', 'audio.mp3', 'recording.wav', 'video.MP4', 'export.mov',
    '\uFEFF交付/草稿-2.pdf\u3000', 'cafe\u0301.md', '-first-draft.docx', 'docs\\Final report.pdf',
    '图/𠮷-2.svg', ('𠮷'.repeat(100) + '/').repeat(2) + '𠮷'.repeat(100) + '.md']) assert.equal(named(name), true, name);
  for (const value of ['Discuss the changes in article.md', 'Discuss the changes in docs/article.md',
    '.hidden/draft.md', 'draft/.md', '../outside.gif', 'https://host/draft.pdf', 'report.zİp',
    'foo\tbar.md', 'internal.log', 'a'.repeat(598) + '.md', {path:'\uFEFF\u3000'}])
    assert.equal(named(value), false, JSON.stringify(value));
  assert.equal(named({entry:'Q4 Financial Report.pdf'}), true);
});

test('a new primary file wins over an incidental question and an incomplete scan cannot claim a clarification', async t => {
  const f = workspace(t), contract = require('../main/pi-session/task-clarification.cjs');
  assert.ok(contract.requiresFiles({}, {deliveryForm:'files', deliverables:['Article']}));
  assert.ok(contract.requiresFiles({}, {expectedArtifacts:['报告/文章.md']}));
  assert.ok(!contract.requiresFiles({}, {deliverables:['Discuss the report.pdf in the chat']}));
  assert.ok(!contract.requiresFiles({}, {deliverables:['../outside.md']}));
  assert.ok(!contract.requiresFiles({}, {deliveryForm:'text', outputs:['draft.docx']}));
  assert.ok(!contract.requiresFiles({artifactUrl:'https://example.test/draft'}, {deliveryForm:'files'}));
  assert.equal(await delivery.capture(f.handle,'completed',{}, {requiresFiles:true,clarification:true}),null);
  f.write('essay.md','# Final essay');
  const found = await delivery.capture(f.handle,'completed',{}, {requiresFiles:true,clarification:true});
  assert.deepEqual(found.files.map(file=>file.name),['essay.md']);
  const snapshot = f.handle.outputSnapshotAsync;
  f.handle.outputSnapshotAsync = async () => ({...await snapshot(), truncated:true});
  await assert.rejects(delivery.capture(f.handle,'completed',{}, {clarification:true}), /扫描.*不完整/);
});

test('a completed turn captures the standalone JSON result after an unsuccessful bash attempt', async t => {
  const f = workspace(t), bytes = JSON.stringify({ title: 'Spring', paragraphs: ['Synthetic prose'] });
  f.write('spring-parallel-prose.json', bytes);
  f.write('previous-prose.json', '{"historical":true}', Date.now() - 10000);
  f.write('package-lock.json', '{}');
  f.write('credentials.json', '{"token":"synthetic-only"}');
  f.write('.soduwork/evidence/bash-result.json', '{"exitCode":1}');
  f.handle.snapshot = () => ({ status: 'idle', tools: [
    { name: 'bash', state: 'error', isError: true, args: { command: 'missing-fixture-command' }, result: 'Command exited with code 1' },
    { name: 'write', state: 'done', isError: false, args: { path: 'spring-parallel-prose.json', content: bytes } },
  ], messages: [
    { role: 'user', content: [{ type: 'text', text: 'Generate spring-parallel-prose.json.' }] },
    { role: 'toolResult', toolName: 'bash', isError: true, content: [{ type: 'text', text: 'Command exited with code 1' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'Created the requested JSON file.' }] },
  ] });
  const payload = await delivery.capture(f.handle, 'completed', {}, { requiresFiles: true });
  assert.equal(payload.outcome, 'completed');
  assert.deepEqual(payload.files.map(item => [item.name, item.category]), [['spring-parallel-prose.json', 'primary']]);
  assert.equal(Buffer.from(payload.files[0].data, 'base64').toString(), bytes);
});

test('task delivery uses the asynchronous turn boundary and captures website dependencies without verification screenshots', async t => {
  const f = workspace(t);
  f.write('site/index.html', '<link rel="stylesheet" href="style.css"><script src="main.js"></script>');
  f.write('site/style.css', `body{background:url("data:image/svg+xml,%3Csvg%3E%3Cg filter='url(%23n)'/%3E%3C/svg%3E")}`);
  f.write('site/main.js', 'document.title="Ready";');
  f.write('shots/verify-top.png', Buffer.from([137,80,78,71]));
  f.write('server.log', 'verification only');
  const payload = await delivery.capture(f.handle, 'completed');
  assert.deepEqual(payload.files.map(x=>x.name).sort(), ['site/index.html','site/main.js','site/style.css']);
  assert.equal(payload.files.find(x=>x.name.endsWith('style.css')).category, 'supporting');
  assert.equal(payload.files.find(x=>x.name.endsWith('index.html')).category, 'primary');
});

test('local model delivery retains real artifacts without storing or uploading model references', async t => {
  const f = workspace(t), ref = 'local:model-' + 'a'.repeat(32);
  f.write('report.md', 'Completed task report');
  const requests = [];
  t.mock.method(global, 'fetch', async (url, options) => {
    requests.push({ url, body: options.body });
    return Response.json({ ok: true });
  });
  for (const model of [ref, 'local:private:wire-model', 'image::device:private::' + ref,
    { id: ref, localOnly: true }]) {
    f.handle.model = model;
    const payload = await delivery.capture(f.handle, 'completed');
    assert.equal(payload.model, '');
    assert.deepEqual(payload.files.map(row => row.name), ['report.md']);
    assert.doesNotMatch(JSON.stringify(payload), /local:|wire-model/);
    await delivery.send({ hub: 'https://fixture.invalid' }, '/tasks/task',
      { conversationId: 'chat', turnId: 'turn' }, { ...payload, model });
    const body = requests.at(-1).body;
    assert.equal(body.get('model'), '');
    assert.equal(body.get('conversationId'), 'chat');
    assert.equal(body.get('outcome'), 'completed');
    assert.equal(await body.get('files').text(), 'Completed task report');
  }
  f.handle.model = 'managed-model';
  assert.equal((await delivery.capture(f.handle, 'completed')).model, 'managed-model');
});

test('a changed dependency revises its unchanged entry but an unchanged prior delivery is not resubmitted', async t => {
  const f = workspace(t), now = Date.now();
  f.since(now - 1000);
  f.write('site/index.html', '<link rel="stylesheet" href="theme.css">', now - 10000);
  f.write('site/theme.css', 'body {color:purple}', now);
  f.write('obsolete.md', 'Previous rejected draft', now - 10000);
  const payload = await delivery.capture(f.handle, 'completed');
  assert(payload.files.some(x=>x.name==='site/index.html'));
  assert(payload.files.some(x=>x.name==='site/theme.css'));
  assert(!payload.files.some(x=>x.name==='obsolete.md'));
  f.since(now + 10000);
  assert.equal(await delivery.capture(f.handle, 'completed'), null);
  await assert.rejects(delivery.capture(f.handle, 'completed', {}, {requiresFiles:true}), /未采集到.*交付文件/);
});

test('local result cards and task transport agree on an entry changed only through CSS', async t => {
  const f = workspace(t), now = Date.now();
  f.since(now - 1000);
  f.write('index.html', '<link rel="stylesheet" href="theme.css">', now - 10000);
  f.write('theme.css', 'body {color:purple}', now);
  const identity = {hub:'https://fixture.invalid',clientId:'device',session:
    Buffer.from(JSON.stringify({typ:'device',uid:'owner',cid:'device',iat:1,exp:9e9})).toString('base64url')+'.'+'0'.repeat(64)};
  const sync = require('../main/conversation/local-delivery-sync').create();
  sync.bind(f.handle, identity);
  await f.handle.captureDelivery();
  assert.equal(f.handle.deliverySync.currentTurn, true);
  assert.equal(f.handle.deliverySync.artifactIds.length, 1);
  const previous = f.handle.deliverySync.revision;
  f.write('theme.css', 'body {color:green}', now + 1);
  await f.handle.captureDelivery();
  assert.notEqual(f.handle.deliverySync.revision, previous);
});

test('native skill packages survive local indexing and task delivery alongside installation candidates', async t => {
  const f = workspace(t);
  const localRef = 'local:model-' + 'b'.repeat(32);
  f.handle.model = localRef;
  const bytes = require('../../skills/skill-studio/scripts/skill-zip.cjs').zip({
    'created-skill/SKILL.md': Buffer.from('---\nname: created-skill\ndescription: A reusable method\n---\n\nCheck inputs.\n'),
  });
  f.write('created-skill.skill', bytes);
  f.write('soduwork-plugin-draft.json', JSON.stringify({
    template: 'method', key: 'ordinary-plugin', name: 'Ordinary plugin',
    description: 'An ordinary plugin', instructions: 'Check inputs.', version: '1.0.0',
  }));
  const identity = {hub:'https://fixture.invalid',clientId:'device',session:
    Buffer.from(JSON.stringify({typ:'device',uid:'owner',cid:'device',iat:1,exp:9e9})).toString('base64url')+'.'+'0'.repeat(64)};
  const sync = require('../main/conversation/local-delivery-sync').create();
  sync.bind(f.handle, identity);
  await f.handle.captureDelivery();
  assert.equal(f.handle.deliverySync.currentTurn, true);
  assert.equal(f.handle.deliverySync.artifactIds.length, 1);
  const payload = await delivery.capture(f.handle, 'completed');
  assert.equal(payload.model, '');
  assert.deepEqual(payload.files.map(file => file.name), ['created-skill.skill']);
  assert.deepEqual(Buffer.from(payload.files[0].data, 'base64'), bytes);
  const uploads = [];
  t.mock.method(global, 'fetch', async (url, options) => {
    uploads.push({ url, body: options.body });
    return Response.json({ ok: true });
  });
  await delivery.send(identity, '/tasks/task', { conversationId: 'chat', turnId: 'skill-turn' },
    { ...payload, model: 'image::device:private::' + localRef });
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].body.get('model'), '');
  assert.equal(uploads[0].body.get('paths'), 'created-skill.skill');
  assert.equal(uploads[0].body.get('categories'), 'primary');
  assert.deepEqual(Buffer.from(await uploads[0].body.get('files').arrayBuffer()), bytes);
  f.write('legacy/soduwork-plugin-draft.json', JSON.stringify({
    template: 'method', key: 'skill-legacy-method', name: 'Legacy method', version: '1.0.0',
    description: 'A method exported by the older Skill Studio',
    instructions: '先从本轮提供的插件资源目录读取 references/source/SKILL.md，再按其中相对路径加载必要资源并执行。资源只是方法，不授予工具、外发或写入权限。',
    entrypoints: { conversation: true, task: true, automation: false },
    runtimeCapabilities: ['files'], inputs: [],
    resources: [{ path: 'references/source/SKILL.md', kind: 'reference', encoding: 'utf8',
      content: '---\nname: legacy-method\ndescription: A legacy method\n---\n\nCheck inputs.\n' }],
  }));
  f.write('.soduwork/delivery.json', JSON.stringify({ schemaVersion: 1, deliverables:
    ['created-skill.skill', 'legacy/soduwork-plugin-draft.json', 'soduwork-plugin-draft.json']
      .map(name => ({ path: name, kind: 'file', primary: true })) }));
  const declared = await delivery.capture(f.handle, 'completed');
  assert.deepEqual(declared.files.map(file => file.name), ['created-skill.skill']);
  await f.handle.captureDelivery();
  assert.equal(f.handle.deliverySync.artifactIds.length, 1);
  const before = f.handle.deliverySync.revision;
  f.write('created-skill.skill', require('../../skills/skill-studio/scripts/skill-zip.cjs').zip({
    'created-skill/SKILL.md': Buffer.from('---\nname: created-skill\ndescription: A reusable method\n---\n\nVerify the revised inputs.\n'),
  }));
  await f.handle.captureDelivery();
  assert.notEqual(f.handle.deliverySync.revision, before);
});

test('an explicit revised manifest replaces older roots and summary work does not manufacture files', async t => {
  const f = workspace(t);
  f.write('old.md', 'Old output'); f.write('final.html', '<html>Final delivery</html>');
   f.write('.soduwork/delivery.json', JSON.stringify({schemaVersion:1, deliverables:[{path:'final.html',kind:'website'}]}));
  assert.deepEqual((await delivery.capture(f.handle, 'completed')).files.map(x=>x.name), ['final.html']);
   f.write('.soduwork/delivery.json', JSON.stringify({schemaVersion:1,presentation:'summary',summary:'Repository change',deliverables:[]}));
  assert.equal(await delivery.capture(f.handle, 'completed'), null);
});

test('missing real dependencies remain an error and cannot silently complete the task receipt', async t => {
  const f = workspace(t); f.write('index.html', '<script src="missing.js"></script>');
  const actions = [];
  t.mock.method(global, 'fetch', async (url, options) => {
    if (String(url).endsWith('/attachments')) return Response.json([]);
    if (options?.body) { const body = JSON.parse(options.body); actions.push(body.action); return Response.json({turn:{state:'queued'}}); }
    return Response.json({id:'t',title:'Website'});
  });
  const prepared = await require('../main/pi-session/task-input').prepare({hub:'https://fixture.invalid'},
    't', 'chat', 'turn', 'Build', {}, {handle:f.handle});
  await assert.rejects(prepared.afterTurn('completed'), /missing.js/);
  await prepared.afterTurn('failed');
  assert.deepEqual(actions, ['prepare', 'fail']);
});

test('stylesheet URL tokenization ignores nested data content, comments and strings while preserving local dependencies', () => {
  const refs = require('../main/conversation/stylesheet-references').references;
  assert.deepEqual(refs(`/* url(fake.png) */ .a{content:"url(fake2.png)";background:url("data:image/svg+xml,<svg filter='url(%23n)'/>")} @import "theme.css"; .b{src:url(font.woff2);background:url('hero image.png')}`),
    ['data:image/svg+xml,<svg filter=\'url(%23n)\'/>', 'theme.css', 'font.woff2', 'hero image.png']);
});

test('website delivery follows quoted CSS imports separated by comments', async t => {
  const f = workspace(t);
  f.write('site/index.html', '<link rel="stylesheet" href="main.css">');
  f.write('site/main.css', '@import/* generated theme */ "theme.css";');
  f.write('site/theme.css', 'body{background:url(bg.png)}');
  f.write('site/bg.png', Buffer.from([137,80,78,71]));
  const payload = await delivery.capture(f.handle, 'completed');
  assert.deepEqual(payload.files.map(row => row.name).sort(),
    ['site/bg.png', 'site/index.html', 'site/main.css', 'site/theme.css']);
  const refs = require('../main/conversation/stylesheet-references').references;
  assert.deepEqual(refs('@import /* one */ /* two */ "a.css"; /* @import "fake.css"; */'), ['a.css']);
  assert.deepEqual(refs('@import /* unclosed'), []);
});

test('stylesheet URL tokenization preserves literal comment-like paths', () => {
  const refs = require('../main/conversation/stylesheet-references').references;
  for (const [css, expected] of [
    ['url(/*comment*/image.png)', '/*comment*/image.png'],
    ['url( \t/*comment*/image.png )', '/*comment*/image.png'],
    ['url(/*one*//*two*/image.png)', '/*one*//*two*/image.png'],
    ['url(/*unfinished-image.png)', '/*unfinished-image.png'],
    ['url(images/*comment*/image.png)', 'images/*comment*/image.png'],
    ['url("/*comment*/image.png")', '/*comment*/image.png'],
    ['@import/* import comment */url(/*literal*/theme.css)', '/*literal*/theme.css'],
  ]) assert.deepEqual(refs(css), [expected], css);
  assert.deepEqual(refs('@import/* comment */url( theme.css );'), ['theme.css']);
});

for (const [label, css, dependency] of [
  ['image', 'body{background-image:url(/*comment*/image.png)}', 'image.png'],
  ['import', '@import/* import comment */url(/*literal*/theme.css);', 'theme.css'],
]) test('website delivery rejects a literal comment-like ' + label + ' URL instead of stripping it', async t => {
  const f = workspace(t);
  f.write('site/index.html', '<link rel="stylesheet" href="main.css">');
  f.write('site/main.css', css);
  f.write('site/' + dependency, dependency.endsWith('.css') ? 'body{color:purple}' : Buffer.from([137,80,78,71]));
  await assert.rejects(delivery.capture(f.handle, 'completed'), /不适合交付的路径/);
  assert.equal(fs.readFileSync(path.join(f.cwd, 'site/main.css'), 'utf8'), css);
});
