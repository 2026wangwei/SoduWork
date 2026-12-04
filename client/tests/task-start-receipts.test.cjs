'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {create} = require('../main/pi-session/start-receipts.cjs');
function identity(uid = 'owner', hub = 'https://hub.example/base') {
  const now = Math.floor(Date.now() / 1000);
  const body = Buffer.from(JSON.stringify({typ: 'device', uid, cid: 'device', iat: now, exp: now + 3600})).toString('base64url');
  return {hub, clientId: 'device', session: body + '.' + 'a'.repeat(64), secret: 'must-not-be-persisted'};
}
function fixture(t, send) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'issue-start-receipt-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  let current = identity();
  const options = {app: {getPath: () => root}, identityOf: async () => current, request: send, intervalMs: 0};
  const service = create(options); t.after(() => service.dispose());
  return {service, options, root, switch: value => {current = value;},
    files: () => fs.readdirSync(path.join(root, 'task-start-receipts')).filter(x => x.endsWith('.json'))};
}
const scope = {conversationId: 'chat', turnId: 'turn'};

function markdown(outcome, content) {
  return {outcome, files: [{name:'冬天.md', category:'primary', contentType:'text/markdown',
    data:Buffer.from(content).toString('base64')}]};
}

// Exercise the production multipart uploader and JSON turn transport together.
async function receiveReceipts(t, handle) {
  const server = require('node:http').createServer(async (incoming, response) => {
    const request = new Request('http://localhost' + incoming.url, {method:'POST', headers:incoming.headers,
      body:incoming, duplex:'half'});
    let message;
    if (incoming.url === '/api/v1/tasks/issue/conversation-delivery') {
      const form = await request.formData();
      message = ['deliver', form.get('outcome'), form.get('paths'), await form.get('files').text()];
    } else if (incoming.url === '/api/v1/tasks/issue/conversation-turn') {
      const body = await request.json();
      message = [body.action, body.deliveryIssue?.code || body.submissionMode || ''];
    } else {
      response.writeHead(404).end();
      return;
    }
    response.writeHead((await handle(message)) || 200, {'content-type':'application/json'}).end('{}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const current = identity('owner', 'http://127.0.0.1:' + server.address().port);
  const f = fixture(t, require('../main/pi-session/task-input').request);
  f.switch(current);
  return {...f, receipt:f.service.forTask(current, 'issue')};
}

test('offline resumed delivery replays evidence and final bytes in order across restart', async t => {
  let online = false;
  const delivered = [];
  const f = await receiveReceipts(t, message => {
    if (!online && message[0] !== 'started') return 503;
    delivered.push(message);
  });
  await f.receipt(scope);
  await f.receipt.finish(scope, {action:'wait'}, {delivery:markdown('incomplete', 'draft')});
  await f.receipt.finish(scope, {action:'wait', deliveryIssue:{code:'capture_pending', reason:'Collecting'}});
  const final = markdown('completed', 'final');
  assert.equal((await f.receipt.finish(scope, {action:'complete', submissionMode:'auto'}, {delivery:final})).pending, true);
  final.files[0].data = Buffer.from('later edit').toString('base64');
  assert.deepEqual(delivered, [['started', '']]);
  f.service.dispose();
  online = true;
  const restarted = create(f.options);
  t.after(() => restarted.dispose());
  await restarted.flush();
  assert.deepEqual(delivered, [['started', ''], ['deliver','incomplete','冬天.md','draft'],
    ['wait','capture_pending'], ['deliver','completed','冬天.md','final'], ['complete','auto']]);
  assert.equal(f.files().length, 0);
});

test('acknowledging an in-flight evidence upload preserves the resumed manual delivery', async t => {
  const arrived = Promise.withResolvers(), release = Promise.withResolvers();
  const delivered = [];
  const f = await receiveReceipts(t, async message => {
    delivered.push(message);
    if (message[1] === 'incomplete') { arrived.resolve(); await release.promise; }
  });
  const first = f.receipt.finish(scope, {action:'wait'}, {delivery:markdown('incomplete', 'draft')});
  await arrived.promise;
  const final = f.receipt.finish(scope, {action:'complete', submissionMode:'manual'},
    {delivery:markdown('completed', 'final')});
  release.resolve();
  assert.deepEqual(await Promise.all([first, final]), [{pending:false},{pending:false}]);
  assert.deepEqual(delivered, [['deliver','incomplete','冬天.md','draft'], ['wait',''],
    ['deliver','completed','冬天.md','final'], ['complete','manual']]);
  assert.equal(f.files().length, 0);
});

for (const action of ['fail', 'cancel']) {
  test(`queued ${action} stays terminal when a late completion offers new files`, async t => {
    let online = false;
    const delivered = [];
    const f = await receiveReceipts(t, message => {
      if (!online) return 503;
      delivered.push(message);
    });
    await f.receipt.finish(scope, {action}, {delivery:markdown('incomplete', 'evidence')});
    online = true;
    await f.receipt.finish(scope, {action:'complete'}, {delivery:markdown('completed', 'late')});
    assert.deepEqual(delivered, [['deliver','incomplete','冬天.md','evidence'], [action,'']]);
    assert.equal(f.files().length, 0);
  });
}

test('capture failure survives offline restart as a failed attempt with its repair issue', async t => {
  let online=false; const sent=[];
  const f=fixture(t,async(_id,_route,body)=>{if(!online)throw Error('offline');sent.push(body);});
  const receipt=f.service.forTask(identity(),'issue');
  await receipt.finish(scope,{action:'wait',deliveryIssue:{code:'capture_pending',reason:'Capture pending.'}});
  await receipt.finish(scope,{action:'fail',deliveryIssue:{code:'capture_failed',reason:'Inspect workspace and retry delivery.'}});
  f.service.dispose();online=true;
  const restarted=create(f.options);t.after(()=>restarted.dispose());await restarted.flush();
  assert.deepEqual(sent.map(row=>[row.action,row.deliveryIssue?.code]),
    [['wait','capture_pending'],['fail','capture_failed']]);
  assert.equal(f.files().length,0);
});

test('restarted capture intent stays waiting until an explicit frozen completion is supplied', async t => {
  let online=false; const sent=[];
  const f=fixture(t,async(_id,_route,body)=>{if(!online)throw Error('offline');sent.push(body.action);});
  t.mock.method(require('../main/pi-session/task-delivery.cjs'),'send',async()=>sent.push('deliver'));
  await f.service.forTask(identity(),'issue').finish(scope,
    {action:'wait',deliveryIssue:{code:'capture_pending',reason:'Capture pending.'}});
  f.service.dispose();online=true;
  const restarted=create(f.options);t.after(()=>restarted.dispose());await restarted.flush();
  assert.deepEqual(sent,['wait']);
  await restarted.forTask(identity(),'issue').finish(scope,{action:'complete'},
    {delivery:{outcome:'completed',files:[{data:'frozen'}]}});
  assert.deepEqual(sent,['wait','deliver','complete']);
  assert.equal(f.files().length,0);
});

test('capture interruption survives restart as waiting and capture failure replaces its pending issue', async t => {
  let online=false; const sent=[];
  const f=fixture(t,async(_id,_route,body)=>{if(!online)throw Error('offline');sent.push(body);});
  const receipt=f.service.forTask(identity(),'issue');
  await receipt.finish(scope,{action:'wait',deliveryIssue:{code:'capture_pending',reason:'Capture pending.'}});
  const row=JSON.parse(fs.readFileSync(path.join(f.root,'task-start-receipts',f.files()[0]),'utf8'));
  assert.equal(row.steps[0].deliveryIssue.code,'capture_pending');
  await receipt.finish(scope,{action:'wait',deliveryIssue:{code:'capture_failed',reason:'Capture failed.'}});
  f.service.dispose();online=true;
  const restarted=create(f.options);t.after(()=>restarted.dispose());await restarted.flush();
  assert.deepEqual(sent.map(row=>[row.action,row.deliveryIssue?.code]),[['wait','capture_failed']]);
  assert.equal(f.files().length,0);
});

test('duplicate completion preserves acknowledged delivery and retries only the frozen terminal', async t => {
  let online = false; const order = [], uploads = [];
  const f = fixture(t, async (_identity, _route, body) => {
    order.push(body.action);
    if (body.action === 'complete' && !online) throw Error('completion response lost');
  });
  t.mock.method(require('../main/pi-session/task-delivery.cjs'), 'send', async (_id, _route, _scope, payload) => {
    order.push('deliver'); uploads.push(payload);
  });
  const receipt = f.service.forTask(identity(), 'issue');
  await receipt.finish(scope, {action:'complete',submissionMode:'manual'},
    {started:true,delivery:{files:[{data:'original'}]}});
  online = true;
  await receipt.finish(scope, {action:'complete',submissionMode:'auto'},
    {started:true,delivery:{files:[{data:'changed'}]}});
  assert.deepEqual(order,['started','deliver','complete','complete']);
  assert.deepEqual(uploads,[{files:[{data:'original'}]}]);
  assert.equal(f.files().length,0);
});

test('a lost upload response replays frozen bytes before completing without rerunning execution', async t => {
  const order = [], uploads = [];
  const f = fixture(t, async (_identity, _route, body) => { order.push(body.action); });
  t.mock.method(require('../main/pi-session/task-delivery.cjs'), 'send', async (_id, _route, receivedScope, payload) => {
    uploads.push({scope:receivedScope, payload:structuredClone(payload)});
    if (uploads.length === 1) throw Error('response lost after server stored the upload');
    return {ok:true, already:true};
  });
  const payload = {outcome:'completed', files:[{name:'report.md', category:'primary',
    contentType:'text/markdown', data:Buffer.from('# Frozen').toString('base64')}]};
  const result = await f.service.forTask(identity(), 'issue').finish(scope, {action:'complete'}, {delivery:payload});
  assert.equal(result.pending, true); assert.deepEqual(order, []);
  payload.files[0].data = Buffer.from('# Later content').toString('base64');
  await f.service.flush();
  assert.deepEqual(uploads[0], uploads[1]);
  assert.deepEqual(order, ['complete']); assert.equal(f.files().length, 0);
});

test('frozen delivery survives offline upload and restart before terminal acknowledgement', async t => {
  let online = false; const order = [], bytes = [];
  const f = fixture(t, async (_identity, _route, body) => {order.push(body.action);});
  t.mock.method(require('../main/pi-session/task-delivery.cjs'), 'send', async (id, route, receivedScope, payload) => {
    assert.equal(route, '/tasks/issue'); assert.deepEqual(receivedScope, scope);
    if (!online) throw Error('offline');
    order.push('deliver'); bytes.push(Buffer.from(payload.files[0].data, 'base64').toString());
  });
  const payload = {outcome:'completed',model:'',files:[{name:'result.txt',category:'primary',contentType:'text/plain',data:Buffer.from('frozen v1').toString('base64')}]};
  const result = await f.service.forTask(identity(), 'issue').finish(scope, {action:'complete'}, {started:true,delivery:payload});
  assert.equal(result.pending, true); assert.deepEqual(order, ['started']);
  payload.files[0].data = Buffer.from('changed later').toString('base64');
  f.switch(identity('other')); online = true; await f.service.flush();
  assert.deepEqual(order, ['started']);
  f.switch(identity());
  const restarted = create(f.options); t.after(()=>restarted.dispose());
  await restarted.flush();
  assert.deepEqual(order, ['started','deliver','complete']);
  assert.deepEqual(bytes, ['frozen v1']); assert.equal(f.files().length, 0);
});
test('an offline actual-start receipt survives recreation and retries without storing credentials', async t => {
  let online = false, calls = 0;
  const f = fixture(t, async (id, route, body) => {
    assert.equal(route, '/tasks/issue/conversation-turn');
    assert.equal(body.action, 'started'); assert.equal(body.turnId, 'turn');
    calls++; if (!online) throw Error('offline');
  });
  assert.equal((await f.service.record(identity(), 'issue', scope)).pending, true);
  assert.equal(f.files().length, 1);
  const raw = fs.readFileSync(path.join(f.root, 'task-start-receipts', f.files()[0]), 'utf8');
  assert.doesNotMatch(raw, /must-not-be-persisted|session|secret/);
  // The destination includes the non-secret Hub base path for isolation.
  assert.match(raw, /hub.example/);
  online = true;
  const restarted = create(f.options); t.after(() => restarted.dispose());
  await restarted.flush();
  assert.equal(f.files().length, 0); assert.ok(calls >= 2);
});
test('account, Hub base path and device scope cannot replay another destination receipt', async t => {
  let calls = 0, online = false;
  const f = fixture(t, async () => {calls++; if (!online) throw Error('offline');});
  assert.equal((await f.service.record(identity(), 'issue', scope)).pending, true);
  const before = calls; online = true;
  f.switch(identity('other')); await f.service.flush();
  f.switch(identity('owner', 'https://hub.example/other')); await f.service.flush();
  f.switch({...identity(), clientId: 'other-device'}); await f.service.flush();
  assert.equal(calls, before); assert.equal(f.files().length, 1);
  f.switch(identity()); await f.service.flush(); assert.equal(f.files().length, 0);
});
test('cancelled or replaced turns discard stale receipts', async t => {
  const f = fixture(t, async () => {throw Object.assign(Error('turn closed'), {status: 409});});
  await f.service.record(identity(), 'issue', scope);
  assert.equal(f.files().length, 0);
});
test('ownership is frozen before queue wait even when the token later expires', async t => {
  let calls = 0;
  const f = fixture(t, async () => {calls++;});
  const enqueue = f.service.forTask(identity(), 'issue');
  f.switch(identity('another-account'));
  assert.equal((await enqueue(scope)).pending, true);
  assert.equal(calls, 0);
  f.switch(identity()); await f.service.flush(); assert.equal(calls, 1);
});

test('offline start and each terminal outcome replay in order after app recreation', async t => {
  for (const action of ['complete', 'fail', 'wait', 'cancel']) {
    let online = false; const received = [];
    const f = fixture(t, async (id, route, body) => {
      if (!online) throw Error('offline');
      received.push(body.action);
      assert.equal(body.executor, 'native');
      if (body.action === action) assert.equal(body.submissionMode, 'manual');
    });
    const receipt = f.service.forTask(identity(), 'issue');
    await receipt(scope);
    assert.equal((await receipt.finish(scope, {action, submissionMode: 'manual', output: 'DO NOT SAVE'},
      {started: true})).pending, true);
    const raw = fs.readFileSync(path.join(f.root, 'task-start-receipts', f.files()[0]), 'utf8');
    assert.doesNotMatch(raw, /DO NOT SAVE|must-not-be-persisted|session|secret/);
    f.service.dispose(); online = true;
    const restarted = create(f.options); t.after(() => restarted.dispose());
    await restarted.flush();
    assert.deepEqual(received, ['started', action]); assert.equal(f.files().length, 0);
  }
});

test('a terminal appended during the start request is retained and sent by the same flush', async t => {
  let release, sent;
  const arrived = new Promise(resolve => {sent = resolve;});
  const seen = [];
  const f = fixture(t, async (id, route, body) => {
    seen.push(body.action);
    if (body.action === 'started') {sent(); await new Promise(resolve => {release = resolve;});}
  });
  const receipt = f.service.forTask(identity(), 'issue');
  const first = receipt(scope); await arrived;
  const terminal = receipt.finish(scope, {action: 'complete'}, {started: true});
  release(); await Promise.all([first, terminal]);
  assert.deepEqual(seen, ['started', 'complete']); assert.equal(f.files().length, 0);
});

test('a lost terminal response retries only that terminal after its start was acknowledged', async t => {
  let loseReply = true; const received = [];
  const f = fixture(t, async (id, route, body) => {
    received.push(body.action);
    if (body.action === 'complete' && loseReply) throw Error('response lost after commit');
  });
  const receipt = f.service.forTask(identity(), 'issue');
  assert.equal((await receipt.finish(scope, {action: 'complete'}, {started: true})).pending, true);
  const row = JSON.parse(fs.readFileSync(path.join(f.root, 'task-start-receipts', f.files()[0]), 'utf8'));
  assert.deepEqual(row.steps, [{action: 'complete'}]);
  f.service.dispose(); loseReply = false;
  const restarted = create(f.options); t.after(() => restarted.dispose()); await restarted.flush();
  assert.deepEqual(received, ['started', 'complete', 'complete']); assert.equal(f.files().length, 0);
});

test('a frozen clarification survives lost acknowledgement and replays only its completion after restart', async t => {
  let online = false;
  const attempts = [];
  const f = fixture(t, async (_identity, _route, body) => {
    attempts.push({...body});
    if (!online && body.action === 'complete') throw Error('reply lost');
    return {turn: {...scope, executor: 'native', state: 'awaiting_input'}};
  });
  const finish = f.service.forTask(identity(), 'issue').finish;
  const paused = await finish(scope, {action:'complete', awaitingClarification:true}, {started:true});
  assert.deepEqual(paused, {pending:true, awaitingClarification:true});
  assert.deepEqual(await finish(scope, {action:'complete'}), paused);
  const row = JSON.parse(fs.readFileSync(path.join(f.root, 'task-start-receipts', f.files()[0]), 'utf8'));
  assert.deepEqual(row.steps, [{action:'complete', awaitingClarification:true}]);
  f.service.dispose(); online = true;
  const restarted = create(f.options); t.after(() => restarted.dispose()); await restarted.flush();
  assert.deepEqual(attempts.map(x => [x.action, x.awaitingClarification]),
    [['started', undefined], ['complete', true], ['complete', true], ['complete', true]]);
  assert.equal(f.files().length, 0);
});

test('only an exact Hub acknowledgement confirms an online clarification and only complete carries it', async t => {
  const attempts = [];
  let turn = {...scope, executor:'native', state:'awaiting_input'};
  const f = fixture(t, async (_identity, _route, body) => { attempts.push(body); return {turn}; });
  const finish = f.service.forTask(identity(), 'issue').finish;
  for (const action of ['wait', 'fail', 'cancel']) {
    assert.deepEqual(await finish(scope, {action, awaitingClarification:true}), {pending:false});
    assert.equal(Object.hasOwn(attempts.at(-1), 'awaitingClarification'), false);
  }
  assert.deepEqual(await finish(scope, {action:'complete', awaitingClarification:true}), {pending:false, awaitingClarification:true});
  for (const changes of [{state:'completed'}, {conversationId:'other'}, {turnId:'old'}, {executor:'workflow'}]) {
    turn = {...scope, state:'awaiting_input', executor:'native', ...changes};
    assert.deepEqual(await finish(scope, {action:'complete', awaitingClarification:true}), {pending:false});
  }
  assert.deepEqual(await finish(scope, {action:'complete', awaitingClarification:'yes'}), {pending:false});
  assert.equal(Object.hasOwn(attempts.at(-1), 'awaitingClarification'), false);
});

test('terminal text survives lost acknowledgement and accepts only its immutable review receipt', async t => {
  const crypto = require('node:crypto');
  const text = '雨后\n一颗水珠。';
  const sha256 = crypto.createHash('sha256').update(text).digest('hex');
  const turn = {...scope, state:'completed', executor:'native', textDelivery:{sha256,versionId:'first-version',requestId:'review'}};
  const sent = [];
  let reply = null;
  const fixtureState = fixture(t, async (_identity, _route, body) => {
    sent.push(body);
    if (!reply) throw Error('offline');
    return {turn:reply};
  });
  const finish = fixtureState.service.forTask(identity(), 'issue').finish;
  assert.deepEqual(await finish(scope, {action:'complete',deliveryText:text}), {pending:true});
  assert.deepEqual(await finish(scope, {action:'complete',deliveryText:'Replacement'}), {pending:true});
  fixtureState.service.dispose();
  reply = turn;
  const replay = create(fixtureState.options); t.after(() => replay.dispose());
  await replay.flush();
  assert.ok(sent.length >= 2 && sent.every(body => body.deliveryText === text));
  assert.equal(fixtureState.files().length, 0);
  for (const [index, mismatch] of [{textDelivery:null}, {turnId:'other'}, {textDelivery:{...turn.textDelivery,sha256:'stale'}}].entries()) {
    const next = {...scope, turnId:'mismatch-' + index};
    reply = {...turn,...next,...mismatch};
    const count = sent.length;
    assert.deepEqual(await finish(next, {action:'complete',deliveryText:text}), {pending:false,textDeliveryUnconfirmed:true});
    assert.equal(sent.length, count + 1);
  }
});

test('a background manuscript replay without an acknowledgement is held for its owner without another submission', async t => {
  const body = {action:'complete',deliveryText:'An original manuscript.'};
  const legacy = {...scope, executor:'native', state:'completed'};
  const posts = [];
  let online = false;
  const f = fixture(t, async (_identity, _route, payload) => {
    if (!online) throw Error('offline');
    posts.push(payload);
    return {turn:legacy};
  });
  assert.deepEqual(await f.service.forTask(identity(), 'task').finish(scope, body), {pending:true});
  f.service.dispose();
  online = true;
  const replay = create(f.options); t.after(() => replay.dispose());
  await replay.flush();
  const directory = path.join(f.root, 'task-start-receipts');
  const names = fs.readdirSync(directory);
  assert.equal(names.length, 1);
  assert.match(names[0], /\.unconfirmed$/);
  const saved = JSON.parse(fs.readFileSync(path.join(directory, names[0]), 'utf8'));
  assert.deepEqual(saved.steps, [body]);
  assert.equal(replay.unconfirmedText(identity(), 'task', legacy), true);
  assert.equal(replay.unconfirmedText(identity('different-user'), 'task', legacy), false);
  assert.equal(replay.unconfirmedText(identity('owner', 'https://other.invalid'), 'task', legacy), false);
  assert.equal(replay.unconfirmedText(identity(), 'other-task', legacy), false);
  assert.equal(replay.unconfirmedText(identity(), 'task', {...legacy,turnId:'other'}), false);
  const confirmed = {...legacy, textDelivery:{requestId:'review', versionId:'v1',
    sha256:require('node:crypto').createHash('sha256').update(body.deliveryText).digest('hex')}};
  assert.equal(replay.unconfirmedText(identity(), 'task', confirmed), false);
  replay.dispose();
  const restarted = create(f.options); t.after(() => restarted.dispose());
  await restarted.flush();
  assert.equal(restarted.unconfirmedText(identity(), 'task', legacy), true);
  assert.deepEqual(await restarted.forTask(identity(), 'task').finish(scope, {...body,deliveryText:'Replacement'}),
    {pending:false,textDeliveryUnconfirmed:true});
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory, names[0]), 'utf8')).steps, [body]);
  assert.deepEqual(posts.map(item => item.deliveryText), [body.deliveryText]);
});

test('the installed receipt status IPC reveals only a boolean to the owning desktop account', async t => {
  const {fixture:installed} = require('./fixture/conversation-send-auth.cjs');
  const f = await installed(t, require('../main/agent-runtime/runtime-catalog').runtime('pi'));
  const owner = await f.identity(), turn = {...scope, executor:'native', state:'completed'};
  const store = create({app:f.app, identityOf:f.identity, intervalMs:0, request:async () => ({turn})});
  t.after(() => store.dispose());
  await store.forTask(owner, 'task').finish(scope, {action:'complete',deliveryText:'Original manuscript'});
  const status = f.handlers.get('requirement-text-delivery-unconfirmed');
  assert.equal(await status({}, 'task', turn), false);
  assert.equal(await status(f.event, 'task', turn), true);
  f.switchAccount();
  await f.identity();
  assert.equal(await status(f.event, 'task', turn), false);
});
