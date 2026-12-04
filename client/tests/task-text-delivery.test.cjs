'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const delivery = require('../main/pi-session/task-text-delivery.cjs');
const start = '<!-- soduwork-delivery-text:answer -->', end = '<!-- /soduwork-delivery-text -->';
const article = '雨后\r\n\r\n草木清新。';
const marked = body => start + '\r\n' + body + '\r\n' + end;
const message = (text, id = 'answer') => ({ok:true, snapshot:{status:'idle',messages:[
  {role:'user',submissionId:id},{role:'assistant',done:true,blocks:[{kind:'text',text}]},
]}});

test('only a complete, current, explicitly delimited manuscript is returned for a text delivery', () => {
  assert.equal(delivery.extract(message(marked(article)), 'answer'), article);
  assert.equal(delivery.extract(message(marked('🌱'.repeat(20000))), 'answer').length, 40000);
  assert.throws(() => delivery.extract(message(marked('🌱'.repeat(20001))), 'answer'), /20000/);
  for (const bad of ['雨\0后','雨\uD83C后','雨\uDF31后','雨后\u0085'])
    assert.throws(() => delivery.extract(message(marked(bad)), 'answer'), /无法保存.*重交/);
  for (const result of [message(article),message('已完成。'),message(marked(article),'past'),
    message(marked('等待需求补充：请明确交付格式。')),message('> ' + marked(article)),
    message('示例：\n' + marked(article)), message('~~~\n' + marked(article) + '\n~~~'),
    message('    ' + marked(article)), message(marked(article) + '\n' + marked(article)), message(marked('')),
    {...message(marked(article)),ok:false}, {...message(marked(article)),cancelled:true}]) {
    assert.equal(delivery.extract(result, 'answer'), '');
  }
  const partial = message(marked(article)); partial.snapshot.messages.at(-1).done = false;
  assert.equal(delivery.extract(partial, 'answer'), '');
});

test('only native automatic review with a compatible delivery contract allows a text manuscript', () => {
  const can = (task, options = {}, executor = 'native') => delivery.eligible(task,{executor},{mode:'',infer:true,...options});
  assert.equal(can({}),true);
  assert.equal(can({}, {mode:'manual'}),false);
  assert.equal(can({workRouting:{executionSubmissionChoice:'manual'}}),false);
  assert.equal(can({}, {needsFiles:true}),false);
  assert.equal(can({}, {}, 'dispatch'),false);
  assert.equal(can({artifactUrl:'https://example.test/task'}),false);
  for (const contract of [{deliveryForm:'files'}, {deliveryForm:'url'}, {deliveryForm:'manual'},
    {kind:'repository-change'}, {kind:'production-release'}, {deliverables:['report.docx']}])
    assert.equal(can({workRouting:{outputContract:contract}}),false);
});

test('a Qwen turn carries the manuscript instruction only to the model and returns a scoped complete article', async t => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const {createRunnerRuntimeAdapter, runnerRefForDispatch} = require('../main/agent-runtime/runner-adapter');
  const runtimeSpec = require('../main/agent-runtime/runtime-catalog').runtime('qwen');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'soduwork-qwen-manuscript-'));
  t.after(() => fs.rmSync(cwd, {recursive:true, force:true, maxRetries:5}));
  const app = {getPath:() => cwd}, prompt = '写一篇散文', guide = delivery.prompt('answer');
  let ref, dispatch;
  const adapter = createRunnerRuntimeAdapter({app, runtimeSpec,
    modelConfig:{fetchModel:async () => ({ok:true,model:{id:'test',key:'test',baseUrl:'http://model.invalid'}})},
    runnerRuntime:{async rpc(op, body) {
      if (op === 'runtime.models') return {ok:true,data:{catalogAvailable:false,nativeDefaultAvailable:true,models:[]}};
      if (op === 'job.dispatch') {
        dispatch = body;
        ref = runnerRefForDispatch(body.dispatchId);
        return {ok:true,data:{ok:true,ref}};
      }
      if (op === 'job.session') return {ok:true,data:{ref,status:'done',round:1,items:[
        {seq:1,kind:'text',streamId:'reply',delta:true,text:start+'\r\n'},
        {seq:2,kind:'text',streamId:'reply',delta:true,done:true,text:article+'\r\n'+end},
      ].slice(body.since || 0)}};
      return {ok:true,data:{}};
    }}});
  const session = await adapter.createSession({native:{runner:{openOptions:{app,cwd,ref:'manuscript'}}}});
  try {
    const result = await session.send({text:prompt,options:{submissionId:'answer',deliveryPrompt:guide}}).completion;
    assert.equal(dispatch.ctx.conversationUserText,prompt);
    assert.equal(dispatch.ctx.conversationSubmissionId,'answer');
    assert.ok(dispatch.task.note.includes(guide));
    assert.equal(result.snapshot.messages.find(row => row.role === 'user').text,prompt);
    assert.equal(delivery.extract(result,'answer'),article);
  } finally { await session.dispose(); }
});
