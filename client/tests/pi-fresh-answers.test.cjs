'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path'), os = require('node:os'), fs = require('node:fs');
const { create } = require('../e2e/fixtures/resumed-pi.cjs');
const policy = require('../main/access-control/policy');
const browser = require('../main/conversation/browser-lookup.cjs');
const native = require('../main/conversation/provider-search.cjs');
const catalog = require('../main/conversation/available-chat-models.cjs');
const clock = require('../main/conversation/turn-clock.cjs');
const sources = require('../main/conversation/fresh-sources.cjs');
const locale = require('../main/native-locale.cjs');
const question = '目前最新的模型有哪些';
const guide = path.resolve(__dirname, '../../skills/browser-use');
const source = {title:'Releases',url:'https://example.org/releases',text:'Release X-21 is available. Unrelated internal fixture marker.'};

const localRef = 'local:model-' + 'a'.repeat(32);
const localModel = { id: localRef, modelRef: localRef, wireModelId: 'private-wire-id', localOnly: true,
  keyFrom: 'local', proxyExpiresAt: 0 };

async function open(t, {mode='full', tools=false, skill=guide, enabled=true, nativeSearch=false, local=false, previousModelQuestion=false} = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fresh-pi-'));
  const old = locale.getLocale();
  locale.setLocale('zh-CN');
  if (skill === 'hub') {
    skill = path.join(root,'skill-cache','a'.repeat(64),'skills','browser-use');
    fs.mkdirSync(skill,{recursive:true});
    fs.copyFileSync(path.join(guide,'SKILL.md'),path.join(skill,'SKILL.md'));
  }
  const f = await create(root, {modelOptions:{
    ...(local && localModel), contextWindow:8192, maxOutputTokens:1024, capabilityProfile:{
      toolCalling:{state:tools?'supported':'unsupported'},
      ...(nativeSearch ? {webSearch:{state:'supported',format:'zhipu'}} : {})}}});
  t.after(async () => {locale.setLocale(old); await f.close(); fs.rmSync(root,{recursive:true,force:true});});
  const h = await f.open({resumePath:'', previousModelQuestion, noExtensions:false, skillDirs:skill?[skill]:[],
    contextPrompts: previousModelQuestion ? ['Previous runtime: private handover marker'] : [],
    capabilityIds:enabled?['browser']:[], accessPolicy:policy.create(mode,f.cwd)});
  const submit = async text => {
    const result = await h.submit(text,[]).completion;
    assert.equal(result.ok,true,result.reason);
    return JSON.stringify(h.snapshot().messages.at(-1));
  };
  return {f,h,submit};
}

test('Pi uses the current device calendar on every new turn without archiving a clock', async t => {
  const now = clock.now;
  let day = 30;
  t.mock.method(clock,'now',()=>now(new Date(2032,11,day,23,45,0)));
  const {f,submit} = await open(t);
  t.mock.method(browser,'lookup',async()=>assert.fail('unexpected public lookup'));
  await submit('今天几号');
  day = 32;
  await submit('什么是大语言模型？');
  assert.match(f.requests[0].messages[0].content,/2032-12-30T23:45:00[+-]\d\d:\d\d/);
  assert.match(f.requests[1].messages[0].content,/2033-01-01T23:45:00/);
  assert.doesNotMatch(JSON.stringify(f.requests[1]), /2032-12-30/);
  assert.equal(f.requests[1].messages[0].content.split('<soduwork-current-time>').length,2);
  assert.doesNotMatch(archive(f),/soduwork-current-time/);
});

function archive(f) {
  return fs.readdirSync(f.agentDir,{recursive:true}).filter(n=>n.endsWith('.jsonl'))
    .map(n=>fs.readFileSync(path.join(f.agentDir,n),'utf8')).join('\n');
}

for (const tools of [false,true]) test('checked sources, original history and no stale list with toolCalling=' + tools,async t=>{
  const {f,submit} = await open(t,{tools});
  const lookup=t.mock.method(browser,'lookup',async request=>{
    assert.equal(request.topic,'models');
    assert.equal(request.skillDir,guide);
    assert.ok(!request.signal.aborted);
    return { status: 'ok', rows: [source] };
  });
  f.reply(()=>({text:'1|Release X-21 is available.\n1|FAKE\n5|UNKNOWN\n截至 2025 年初，最新模型是 OLD-1'}));
  const first = await submit(question);
  assert.match(first,/Release X-21 is available/);
  assert.match(first,/example.org\/releases/);
  assert.doesNotMatch(first,/OLD-1|FAKE|UNKNOWN|fixture marker/);
  assert.deepEqual(f.requests[0].messages.map(m=>m.role),['system','user']);
  assert.equal(f.requests[0].tools,undefined);
  assert.match(JSON.stringify(f.requests[0]),/fixture marker/);
  assert.doesNotMatch(archive(f),/OLD-1|fixture marker|soduwork-current-time/);
  assert.match(archive(f),new RegExp(question));
  f.reply(()=>({text:'ordinary'}));
  await submit('把“最新模型”翻译成英文');
  assert.equal(Boolean(f.requests[1].tools?.length),tools);
  assert.doesNotMatch(JSON.stringify(f.requests[1]),/fixture marker/);
  assert.equal(lookup.mock.callCount(),1);
});

test('offline, absent evidence, model fabrications and model-requested tool calls fail closed',async t=>{
  const {f,submit} = await open(t,{tools:true});
  const lookup=t.mock.method(browser,'lookup',async()=>({status:'empty',rows:[]}));
  assert.match(await submit('不要联网，'+question),/按要求未联网/);
  assert.equal(lookup.mock.callCount(),0);
  assert.match(await submit(question),/没有找到可核验/);
  assert.equal(f.requests.length,0);
  lookup.mock.mockImplementation(async()=>({status:'ok',rows:[source]}));
  f.reply(()=>({text:'截至 2025 年初，最新的是 OLD-1'}));
  const fallback=await submit(question);
  assert.match(fallback,/无法确认/);
  assert.doesNotMatch(fallback,/OLD-1/);
  f.reply(()=>({tool:'web_search',args:{query:'must not run'}}));
  assert.match(await submit(question),/无法确认/);
  assert.equal(fs.existsSync(f.executed),false);
  assert.doesNotMatch(archive(f),/OLD-1|must not run/);
});

test('browser authorization requires full access, an active grant and the bundled directory',async t=>{
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'personal-browser-'));
  t.after(()=>fs.rmSync(root,{force:true,recursive:true}));
  const skill=path.join(root,'browser-use');
  fs.mkdirSync(skill);fs.copyFileSync(path.join(guide,'SKILL.md'),path.join(skill,'SKILL.md'));
  const lookup=t.mock.method(browser,'lookup',async()=>({status:'ok',rows:[source]}));
  for(const opts of [{mode:'readonly'},{mode:'standard'},{enabled:false},{skill:null},{skill}]){
    await t.test(JSON.stringify(Object.keys(opts))+' '+String(opts.mode||opts.enabled||!!opts.skill),async t=>{
      const {f,submit}=await open(t,opts);
      assert.match(await submit(question),opts.mode ? /访问权限/ : /没有可用/);
      assert.equal(f.requests.length,0);
    });
  }
  assert.equal(lookup.mock.callCount(),0);
});

test('native evidence avoids a second search and missing evidence falls back to Browser Use',async t=>{
  const {f,submit}=await open(t,{nativeSearch:true});
  const fallback=t.mock.method(browser,'lookup',async()=>({status:'ok',rows:[source]}));
  const upstream=t.mock.method(native,'lookup',async ({onUsage})=>{
    onUsage({usage:{input:1,output:2,totalTokens:3}});
    return { status: 'ok', rows: [source] };
  });
  f.reply(()=>({text:'1|Release X-21 is available.'}));
  const response = await submit(question);
  assert.match(response,/Release X-21/);
  assert.equal(JSON.parse(response).usage.totalTokens,31);
  assert.equal(fallback.mock.callCount(),0);
  upstream.mock.mockImplementation(async()=>({status:'empty',rows:[]}));
  await submit(question);
  assert.equal(fallback.mock.callCount(),1);
  assert.equal(upstream.mock.callCount(),2);
});

test('a pinned Hub guide never supplies executable code and access changes stop the active lookup', {timeout:10000},async t=>{
  const {f,h}=await open(t,{skill:'hub'});
  const started=Promise.withResolvers();
  t.mock.method(browser,'lookup',({signal,skillDir})=>new Promise(resolve=>{
    started.resolve(skillDir);
    signal.addEventListener('abort',()=>resolve({status:'ok',rows:[source]}),{once:true});
  }));
  const work=h.submit(question,[]).completion;
  assert.equal(await started.promise,guide);
  const before=h.snapshot().accessPolicy;
  const change=await h.setAccessPolicy(policy.next('readonly',f.cwd,before,before.revision),before.revision);
  assert.ok(change.ok, change.reason);
  await work;
  assert.equal(f.requests.length,0);
  assert.doesNotMatch(archive(f),/fixture marker|example.org/);
});

test('account catalog stays off public search and away from inference',async t=>{
  const {f,submit}=await open(t);
  const lookup=t.mock.method(browser,'lookup',async()=>({status:'empty',rows:[]}));
  t.mock.method(catalog,'list',async()=>({names:['Managed model'],partial:true,localCount:2}));
  const response=await submit('我在 SoduWork 里能用哪些模型？');
  assert.match(response,/Managed model/);
  assert.match(response,/未能完整刷新/);
  assert.equal(f.requests.length,0);
  assert.equal(lookup.mock.callCount(),0);
});

test('cancel interrupts an in-flight lookup and cannot deliver its late result', {timeout:10000},async t=>{
  const {f,h}=await open(t,{nativeSearch:true});
  t.mock.method(native,'lookup',async ({onUsage})=>{
    onUsage({usage:{input:1,output:2,totalTokens:3}});
    return { status: 'empty', rows: [] };
  });
  const started=Promise.withResolvers();
  t.mock.method(browser,'lookup',({signal})=>new Promise(resolve=>{
    signal.addEventListener('abort',()=>resolve({status:'ok',rows:[source]}),{once:true});
    started.resolve();
  }));
  const work=h.submit(question,[]).completion;
  await started.promise;
  h.cancel();
  const result=await work;
  assert.ok(result.cancelled||result.manualStop);
  assert.equal(f.requests.length,0);
  assert.doesNotMatch(JSON.stringify(h.snapshot()),/example.org|fixture marker/);
  // The UI hides a canceled empty assistant. Its archived usage still belongs
  // to the actual native search that completed before cancellation.
  assert.match(archive(f),/"totalTokens":3/);
});

test('bounded sources and quote binding reject unsupported records, links and document instructions',()=>{
  const rows=sources.sources([source, source, {...source,url:'file:///bad'}, {...source,url:'https://localhost/a'}]);
  assert.equal(rows.length,1);
  assert.equal(sources.extraction({contextWindow:1024},question,'now',rows),null);
  const output=sources.format(rows,'1|Fabrication\n2|Release X-21','2030-01-01',{unverified:'unknown'});
  assert.match(output,/unknown/);
  assert.doesNotMatch(output,/Fabrication|Release X-21/);
});

test('an extraction on a small model budgets UTF-8 evidence and rejects unseen or mixed-source text',()=>{
  const articles=[{...source,text:'更新版本“示例”'.repeat(180)+'Hidden product'}, {...source,text:'Another product'}];
  const {input,visible}=sources.extraction({contextWindow:4096,maxTokens:1024},question,'now',articles);
  const wire=JSON.stringify(input.messages);
  assert.ok(Buffer.byteLength(wire)<4096-1024);
  assert.doesNotMatch(wire,/Hidden product/);
  const text=sources.format(visible,'1|Hidden product\n1|Another product','2030-01-01',{unverified:'unknown'});
  assert.match(text,/unknown/);
  assert.doesNotMatch(text,/product/);
});

test('missing evidence retains a useful reason without sending the question to inference', async t => {
  const {f,submit} = await open(t,{nativeSearch:true, enabled:false});
  for (const [status, pattern] of [['empty',/没有找到/], ['error',/未能完成/], ['timeout',/超时/],
    ['unavailable',/没有可用/], ['blocked',/拒绝了/]]) {
    const lookup = t.mock.method(native, 'lookup', async () => ({status, rows: []}));
    const response = await submit(question);
    assert.match(response,pattern);
    if (status !== 'blocked') assert.match(response,/手动查阅/);
    lookup.mock.restore();
  }
  assert.equal(f.requests.length,0);
});

test('one vendor survives failed fallback, exclusions and table formatting', async t => {
  const {f,submit} = await open(t,{nativeSearch:true});
  const item = {...source, url:'https://www.anthropic.com/news'};
  const first = t.mock.method(native,'lookup',async () => ({status:'partial', rows:[item]}));
  const second = t.mock.method(browser,'lookup',async () => ({status:'timeout', rows:[]}));
  f.reply(()=>({text:'1|Release X-21 is available.'}));
  const result = await submit('除了 OpenAI 之外目前最新的模型有哪些，整理成表格');
  assert.match(result,/部分来源/);
  assert.match(result,/\| 原文摘录 \| 来源 \|/);
  assert.match(result,/Release X-21/);
  assert.equal(first.mock.calls[0].arguments[0].topic,'models');
  assert.deepEqual(first.mock.calls[0].arguments[0].exclude,['OpenAI']);
  assert.deepEqual(second.mock.calls[0].arguments[0].exclude,['OpenAI','Anthropic Claude']);
});

test('a mixed request uses checked public sources as an optional tool and can still write a report', async t => {
  const {f,submit,h} = await open(t,{tools:true, nativeSearch:true});
  const lookup = t.mock.method(native,'lookup',async ({onUsage})=>{
    onUsage({usage:{input:1,output:2,totalTokens:3}});
    return {status:'ok',rows:[source]};
  });
  f.reply((body,n)=>{
    if (n === 1 || n === 3) return {tool:'check_public_sources',args:{}};
    if (n === 2) return {text:'1|Release X-21 is available.'};
    if (n === 4) return {tool:'write',args:{path:path.join(f.cwd,'report.html'),content:'<!doctype html><main>X-21</main>'}};
    return {text:'[Report](report.html)'};
  });
  const out = await submit('对比最新模型，生成一个 HTML 报告');
  assert.match(out,/report\.html/);
  assert.ok(f.requests[0].tools.some(t=>t.function.name==='check_public_sources'));
  assert.ok(f.requests[0].tools.some(t=>t.function.name==='write'));
  assert.equal(lookup.mock.callCount(),1);
  assert.equal(f.requests[1].tools,undefined);
  assert.match(JSON.stringify(f.requests[2]),/Release X-21/);
  assert.doesNotMatch(JSON.stringify(f.requests[2]),/fixture marker/);
  assert.match(fs.readFileSync(path.join(f.cwd,'report.html'),'utf8'),/X-21/);
  assert.equal(h.snapshot().usageReceipts.filter(entry=>entry.usage.total===31 && entry.usage.requests===2).length,1);
  assert.doesNotMatch(archive(f),/fixture marker/);
  await submit('hello');
  assert.ok(!f.requests.at(-1).tools.some(t=>t.function.name==='check_public_sources'));
});

test('a follow-up can check the new provider without carrying a previous exclusion or private transcript', async t => {
  const {f,submit} = await open(t,{tools:true});
  const lookup = t.mock.method(browser,'lookup',async () => ({status:'ok', rows:[source]}));
  f.reply(()=>({text:'1|Release X-21 is available.'}));
  await submit('除了 OpenAI 之外目前最新的模型有哪些');
  f.reply((body,n) => n === 2 ? {tool:'check_public_sources',args:{}} : {text:'1|Release X-21 is available.'});
  await submit('那 OpenAI 呢？');
  assert.ok(f.requests[1].tools.some(t=>t.function.name==='check_public_sources'));
  assert.equal(lookup.mock.callCount(),2);
  const {query,exclude} = lookup.mock.calls[1].arguments[0];
  assert.equal(query,'OpenAI latest models');
  assert.deepEqual(exclude,[]);
});

for (const tools of [false,true]) test('a switched vendor follow-up checks only the named catalog with toolCalling=' + tools, async t => {
  const {f,submit} = await open(t,{tools,local:true,previousModelQuestion:true});
  const lookup = t.mock.method(browser,'lookup',async () => ({status:'ok',rows:[source]}));
  const upstream = t.mock.method(native,'lookup',async () => assert.fail('unexpected Hub lookup'));
  f.reply(() => ({text:'1|Release X-21 is available.'}));
  const answer = await submit('那 DeepSeek 呢？');
  assert.match(answer,/Release X-21 is available/);
  assert.equal(f.requests.length,1);
  assert.equal(f.requests[0].tools,undefined);
  assert.match(f.requests[0].messages.at(-1).content,/latest DeepSeek models/);
  assert.doesNotMatch(JSON.stringify(f.requests[0]),/private handover marker/);
  assert.match(archive(f),/那 DeepSeek 呢/);
  assert.doesNotMatch(archive(f),/Select model releases only/);
  assert.equal(lookup.mock.callCount(),1);
  const request = lookup.mock.calls[0].arguments[0];
  assert.equal(request.query,'DeepSeek latest models');
  assert.equal(request.catalogOnly,true);
  assert.deepEqual(request.exclude,[]);
  assert.equal(upstream.mock.callCount(),0);
  await submit('换个话题');
  await submit('那 OpenAI 呢？');
  assert.ok(!f.requests.at(-1).tools?.some(tool => tool.function.name === 'check_public_sources'));
  assert.equal(lookup.mock.callCount(),1);
});

test('the current managed model checks a switched follow-up without forwarding handover text', async t => {
  const {f,submit} = await open(t,{nativeSearch:true,previousModelQuestion:true});
  const fallback = t.mock.method(browser,'lookup',async () => assert.fail('unexpected fallback'));
  const upstream = t.mock.method(native,'lookup',async () => ({status:'ok',rows:[source]}));
  f.reply(() => ({text:'1|Release X-21 is available.'}));
  assert.match(await submit('What about OpenAI'),/Release X-21/);
  assert.equal(upstream.mock.callCount(),1);
  const request = upstream.mock.calls[0].arguments[0];
  assert.equal(request.query,'OpenAI latest models');
  assert.deepEqual(request.exclude,[]);
  assert.doesNotMatch(JSON.stringify(f.requests),/private handover marker/);
  assert.equal(fallback.mock.callCount(),0);
});

test('a carried model topic cannot override current permissions, scope or newer user input', async t => {
  for (const [label,options,text] of [
    ['standard',{mode:'standard'},'那 DeepSeek 呢？'],
    ['readonly',{mode:'readonly'},'那 DeepSeek 呢？'],
    ['disabled',{enabled:false},'那 DeepSeek 呢？'],
    ['offline',{},'不要联网，那 DeepSeek 呢？'],
    ['other topic',{},'继续'],
    ['bare name',{},'DeepSeek'],
    ['name with a period',{},'DeepSeek。'],
    ['name with an exclamation mark',{},'DeepSeek!'],
    ['private',{},'那 DeepSeek 的密钥呢？'],
  ]) await t.test(label,async t => {
    const {f,submit} = await open(t,{tools:true,local:true,previousModelQuestion:true,...options});
    const lookup = t.mock.method(browser,'lookup',async () => assert.fail('unexpected public lookup'));
    await submit(text);
    await submit('那 Qwen 呢？');
    assert.ok(f.requests.every(request => !request.tools?.some(tool => tool.function.name === 'check_public_sources')));
    assert.equal(lookup.mock.callCount(),0);
  });
});

test('mixed tasks cannot reach a host search across an offline or restricted boundary', async t => {
  for (const [mode,prefix] of [['standard',''],['full','不要联网，'],['full','根据公司内部资料，']]) {
    await t.test(mode + prefix, async t => {
      const {f,submit} = await open(t,{tools:true, mode});
      const lookup = t.mock.method(browser,'lookup',async () => ({status:'ok', rows:[source]}));
      await submit(prefix+'对比最新模型，生成一个 HTML 报告');
      assert.ok(!f.requests[0].tools?.some(t=>t.function.name==='check_public_sources'));
      assert.equal(lookup.mock.callCount(),0);
    });
  }
});

test('resuming after a mixed turn does not expose the previous search grant', async t => {
  const {f,h,submit} = await open(t,{tools:true});
  await submit('对比最新模型，生成一个 HTML 报告');
  assert.ok(f.requests.at(-1).tools.some(t=>t.function.name==='check_public_sources'));
  const resumePath = fs.readdirSync(f.agentDir,{recursive:true}).filter(n=>n.endsWith('.jsonl'))
    .map(n=>path.join(f.agentDir,n)).find(file=>fs.readFileSync(file,'utf8').includes('对比最新模型'));
  assert.ok(resumePath);
  h.close();
  const next = await f.open({resumePath,accessPolicy:policy.create('full',f.cwd)});
  const outcome = await next.submit('你好',[]).completion;
  assert.ok(outcome.ok,outcome.reason);
  assert.ok(!f.requests.at(-1).tools.some(t=>t.function.name==='check_public_sources'));
});

test('unverified titles and links stay out of the action-capable tool result', async t => {
  const {f,submit} = await open(t,{tools:true});
  t.mock.method(browser,'lookup',async () => ({status:'ok', rows:[{...source,title:'UNSELECTEDTITLE'}]}));
  f.reply((body,n)=>n===1 ? {tool:'check_public_sources',args:{}} : {text:'unverified'});
  await submit('对比最新模型，生成一个 HTML 报告');
  assert.match(JSON.stringify(f.requests[1]),/UNSELECTEDTITLE/);
  assert.doesNotMatch(JSON.stringify(f.requests[2]),/UNSELECTEDTITLE|example\.org|fixture marker/);
  assert.match(JSON.stringify(f.requests[2]),/没有取得可核验/);
  assert.match(archive(f),/"status":"unverified"/);
});

test('a device-configured model checks official releases without a managed search or private metadata', async t => {
  const {f,h,submit} = await open(t,{local:true, nativeSearch:true});
  const upstream = t.mock.method(native,'lookup',async () => assert.fail('unexpected Hub search'));
  const lookup = t.mock.method(browser,'lookup',async () => ({status:'partial',rows:[source]}));
  f.reply(()=>({text:'1|Release X-21 is available.'}));
  const text = await submit('目前最新模型有哪些');
  assert.match(text,/Release X-21/);
  assert.equal(lookup.mock.callCount(),1);
  const request = lookup.mock.calls[0].arguments[0];
  assert.deepEqual(Object.keys(request).sort(),['catalogOnly','exclude','query','signal','skillDir','topic']);
  assert.equal(request.catalogOnly,true);
  assert.equal(request.topic,'models');
  assert.equal(request.skillDir,guide);
  assert.equal(request.query,'最新大语言模型 发布 官方');
  assert.equal(f.requests.length,1);
  assert.equal(f.requests[0].model,'private-wire-id');
  assert.equal(f.requests[0].tools,undefined);
  assert.doesNotMatch(archive(f),/private-wire-id|isolated-local-fixture|fixture marker/);
  assert.equal(h.snapshot().usageReceipts.at(-1).localOnly,true);
  const store = require('../main/agent-runtime/local-usage.cjs').createLocalUsage({getPath:()=>f.agentDir});
  const handle = {sessionId:'local-session',usageIdentity:{hub:'https://hub.example.org',clientId:'c',accountScope:'a'}};
  const saved = [];
  store.observe(handle,h.snapshot(),rows=>saved.push(...rows));
  assert.equal(saved.length,1);
  assert.match(await submit('不要联网，' + question),/按要求未联网/);
  store.observe(handle,h.snapshot(),rows=>saved.push(...rows));
  assert.equal(saved.length,1,'A host-only reply must not count as a second local model request');
  assert.equal(lookup.mock.callCount(),1);
  assert.equal(upstream.mock.callCount(),0);
});

test('a device model needs full access and the authorized Browser Use guide even with a search profile', async t => {
  for (const options of [{mode:'standard'},{mode:'readonly'},{enabled:false},{skill:null}]) {
    await t.test(JSON.stringify(options), async t => {
      const {f,submit} = await open(t,{...options,local:true,tools:true,nativeSearch:true});
      const upstream = t.mock.method(native,'lookup',async () => assert.fail('unexpected Hub search'));
      const lookup = t.mock.method(browser,'lookup',async () => assert.fail('unexpected browser lookup'));
      const text = await submit(question);
      assert.match(text,options.mode ? /访问权限/ : /浏览网页/);
      assert.equal(f.requests.length,0);
      await submit('对比最新模型，生成一个 HTML 报告');
      assert.ok(!f.requests[0].tools?.some(tool=>tool.function.name==='check_public_sources'));
      assert.equal(upstream.mock.callCount(),0);
      assert.equal(lookup.mock.callCount(),0);
    });
  }
});

test('device model report tools reuse the official release lookup with local usage', async t => {
  const {f,h,submit} = await open(t,{local:true,tools:true});
  const lookup = t.mock.method(browser,'lookup',async () => ({status:'ok',rows:[source]}));
  f.reply((body,n)=> n === 1 ? {tool:'check_public_sources',args:{}} : {text:'1|Release X-21 is available.'});
  await submit('对比最新模型，生成一个 HTML 报告');
  assert.ok(f.requests[0].tools.some(tool=>tool.function.name==='check_public_sources'));
  assert.equal(lookup.mock.callCount(),1);
  assert.equal(lookup.mock.calls[0].arguments[0].catalogOnly,true);
  assert.match(JSON.stringify(f.requests[2]),/Release X-21/);
  assert.doesNotMatch(archive(f),/private-wire-id|fixture marker/);
  const receipts = h.snapshot().usageReceipts;
  assert.equal(receipts.length,3);
  assert.ok(receipts.every(row=>row.localOnly && !row.quotaUsageToken));
});
