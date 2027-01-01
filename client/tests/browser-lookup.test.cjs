'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const { Readable } = require('node:stream');
const { lookup, modelCatalogs } = require('../main/conversation/browser-lookup.cjs');
const { vendorFor } = require('../main/conversation/provider-search.cjs');
const { publicLookup } = require('../main/package-media-request.cjs');

// Only HTTPS is stubbed. A browser launch is a regression even on machines
// where Chrome happens to be available outside the desktop sandbox.
function fixture(t, respond) {
  const skillDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lookup-test-'));
  const scripts = path.join(skillDir, 'scripts');
  fs.mkdirSync(scripts);
  fs.writeFileSync(path.join(scripts, 'browser-session.mjs'), '');
  fs.writeFileSync(path.join(scripts, 'browser.mjs'),
    "import fs from 'node:fs'; fs.writeFileSync(new URL('./launched', import.meta.url), 'yes');");
  t.after(() => {
    try { assert.equal(fs.existsSync(path.join(scripts, 'launched')), false); }
    finally { fs.rmSync(skillDir, { recursive: true, force: true }); }
  });
  const urls = [];
  t.mock.method(https, 'get', (url, options, resolve) => {
    urls.push(url);
    assert.equal(options.lookup, publicLookup);
    assert.equal(options.agent, false);
    assert.equal(options.headers.Authorization, undefined);
    const { status = 200, headers, body = '' } = respond(url);
    const stream = Readable.from([Buffer.from(body)]);
    stream.statusCode = status;
    stream.headers = { 'content-type': 'text/html', ...headers };
    resolve(stream);
    return stream;
  });
  return { skillDir, urls };
}

const article = '<title>Release notes</title><main><script>bad()</script>' + 'Article text '.repeat(10) + '</main>';
const search = links => '<a href="https://unrelated.example.com/">Header</a><ol>' +
  links.map(url => '<li class="item b_algo"><h2><a href="' + url + '">Result</a></h2></li>').join('') + '</ol>';

test('official catalogs send no prompt, tolerate partial failure, and narrow to a named provider', async t => {
  const {skillDir, urls} = fixture(t, url => url.includes('deepseek.com') ? {body:article} : {status:403});
  const { status, rows } = await lookup({skillDir, topic:'models', query:'最新大语言模型 发布 官方'});
  assert.equal(status, 'partial');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].url, 'https://api-docs.deepseek.com/updates/');
  assert(urls.length >= 3 && urls.every(url => url.startsWith('https:') && !url.includes('?')));
  urls.length = 0;
  assert.deepEqual(await lookup({skillDir, topic:'general', query:'DeepSeek latest models'}), { status: 'ok', rows });
  assert.deepEqual(urls, [rows[0].url]);
});

test('excluded and previously covered catalogs are not fetched', async t => {
  const {skillDir, urls} = fixture(t, () => ({body:article}));
  const exclude = ['OpenAI', 'Anthropic Claude'];
  const { status, rows } = await lookup({skillDir, topic:'models', query:'最新大语言模型 发布 官方', exclude});
  const catalogs = modelCatalogs();
  for (const [name, url] of catalogs) assert.equal(vendorFor(url), name);
  assert.deepEqual(urls, catalogs.filter(([name]) => !exclude.includes(name)).map(([, url]) => url));
  assert.equal(status, 'ok');
  assert.deepEqual(rows.map(row => row.url), urls);
  urls.length = 0;
  assert.deepEqual(await lookup({skillDir, query:'OpenAI latest models', exclude}), { status: 'blocked', rows: [] });
  assert.deepEqual(urls, []);
  const remaining = catalogs.filter(([name]) => name !== 'DeepSeek').map(([name]) => name);
  const last = await lookup({skillDir, topic:'models', query:'最新大语言模型 发布 官方', exclude:remaining});
  assert.equal(last.status, 'ok');
  assert.deepEqual(last.rows.map(row => vendorFor(row.url)), ['DeepSeek']);
});

test('no hits, unavailable tools, blocked pages and timeouts remain distinguishable', async t => {
  let reply;
  const {skillDir} = fixture(t, () => reply);
  const request = {skillDir, query:'DeepSeek latest models'};
  assert.deepEqual(await lookup({...request, skillDir:undefined}), { status: 'unavailable', rows: [] });
  for (const [status, code] of [['blocked',403], ['timeout',504], ['error',503]]) {
    reply = {status:code};
    assert.deepEqual(await lookup(request), { status, rows: [] });
  }
  reply = {body: search([])};
  assert.deepEqual(await lookup({skillDir, query:'AI news'}), { status: 'empty', rows: [] });
});

test('only fetch public result pages; ignore arbitrary redirects, challenge and oversize responses', async t => {
  const source = 'https://docs.example.com/releases';
  const redirect = 'https://www.bing.com/ck/a?u=a1'+Buffer.from(source).toString('base64url');
  const links = ['https://127.0.0.1/', 'https://0x7f000001', 'https://user@example.com/', 'file:///tmp',
    'http://other.example/path', 'https://example.org:444/', redirect, source, 'https://other.example.com/',
    'https://large.example.com/', 'https://challenge.example.com/'];
  const {skillDir, urls} = fixture(t, url => {
    if (url.includes('www.bing.com')) return {status:302,headers:{location:'https://cn.bing.com/search?ignored'}};
    if (url.includes('cn.bing.com')) return {body: search(links)};
    if (url.includes('other.')) return {status:302,headers:{location:'https://localhost/'}};
    if (url.includes('large.')) return {body:'A'.repeat(1024*1024+1)};
    if (url.includes('challenge.')) return {body:article.replace('Release notes','Captcha')};
    return {body:article};
  });
  const { status, rows } = await lookup({skillDir,query:'OpenAI latest releases news'});
  assert.equal(status, 'partial');
  assert.deepEqual(rows.map(row => row.url), [source]);
  assert.deepEqual(urls, ['https://www.bing.com/search?q=OpenAI%20latest%20releases%20news',
    'https://cn.bing.com/search?q=OpenAI%20latest%20releases%20news', source, ...links.slice(-3)]);
});

test('aborts, malformed queries and parser errors yield no evidence', async t => {
  const {skillDir, urls} = fixture(t, () => ({body:'<div>'.repeat(10000)}));
  for (const query of ['','https://credential@example.com','$(command)','x'.repeat(101)]) {
    assert.deepEqual(await lookup({skillDir,query}), { status: 'blocked', rows: [] });
  }
  assert.deepEqual(await lookup({skillDir,query:'test', signal:AbortSignal.abort()}), { status: 'blocked', rows: [] });
  assert.equal(urls.length, 0);
  assert.deepEqual(await lookup({skillDir,query:'OpenAI latest releases news'}), { status: 'error', rows: [] });
});

test('a replaced Browser Use module cannot be loaded or trigger a network request', {
  skip: process.platform === 'win32',
}, async t => {
  const {skillDir, urls} = fixture(t, () => ({body:article}));
  const imported = path.join(skillDir, 'scripts', 'browser-session.mjs');
  fs.unlinkSync(imported);
  fs.symlinkSync(path.join(skillDir, 'scripts', 'browser.mjs'), imported);
  assert.deepEqual(await lookup({skillDir,query:'DeepSeek latest models'}), { status: 'blocked', rows: [] });
  assert.deepEqual(urls, []);
});

test('stopping after search discards all results', async t => {
  const controller = new AbortController();
  const {skillDir, urls} = fixture(t, url => {
    if (url.startsWith('https://www.bing.com/')) return {body:search(['https://first.example.com/', 'https://next.example.com/'])};
    controller.abort();
    return {body:article};
  });
  assert.deepEqual(await lookup({skillDir,query:'OpenAI latest releases news',signal:controller.signal}),
    { status: 'blocked', rows: [] });
  assert.equal(urls.length, 2);
});

test('Browser Use extracts inert source text even with hostile embedded markup', async t => {
  const {urls} = fixture(t, () => ({body:'<title>Example</title><main><nav>navigation</nav>' +
    '<script>document.title="bad"</script></textarea></template><script>location.href="about:blank"</script>' +
    '<iframe src="https://unrelated.example.org/">secret</iframe><template>hidden</template>' +
    '<aside>aside</aside><div hidden>hidden</div><svg><title>icon</title></svg>' +
    '<p>' + '中文 content '.repeat(25) + '</p></main>'}));
  const { status, rows } = await lookup({skillDir:path.resolve(__dirname,'../../skills/browser-use'), query:'DeepSeek latest models'});
  assert.equal(status, 'ok');
  assert.equal(rows.length, 1);
  assert.deepEqual(urls, [rows[0].url]);
  assert.equal(rows[0].title, 'Example');
  assert.equal(rows[0].text, '中文 content '.repeat(25).trim());
});

test('catalog-only lookups contact fixed model release pages and never send search terms', async t => {
  const {skillDir, urls} = fixture(t, () => ({body:article}));
  const request = {skillDir, catalogOnly:true, topic:'general'};
  for (const query of ['AI news','Unknown latest models','Python latest stable release']) {
    assert.deepEqual(await lookup({...request,query}),{status:'catalogOnly',rows:[]});
  }
  assert.deepEqual(urls,[]);
  const result = await lookup({...request,query:'DeepSeek latest models'});
  assert.equal(result.status,'ok');
  const catalogs = new Map(modelCatalogs());
  assert.deepEqual(urls,[catalogs.get('DeepSeek')]);
  urls.length = 0;
  await lookup({...request,topic:'models',query:'最新大语言模型 发布 官方',exclude:['OpenAI']});
  catalogs.delete('OpenAI');
  assert.deepEqual(urls,[...catalogs.values()]);
});

test('an excessive tree does not discard valid catalogs or change their attribution', async t => {
  const {skillDir} = fixture(t, url => {
    if (url.includes('deepseek.com')) return {body:'<main><h1>版本 &amp; 公告</h1>' + '正文 '.repeat(1200)};
    if (url.includes('openai.com')) return {body:article + '<br>'.repeat(33000)};
    return {body:article + '<div>'.repeat(500)};
  });
  const result = await lookup({skillDir, topic:'models', query:'最新大语言模型 发布 官方', catalogOnly:true});
  assert.equal(result.status, 'partial');
  assert.equal(result.rows.length, 1);
  const [row] = result.rows;
  assert.equal(row.title, '版本 & 公告');
  assert.equal(vendorFor(row.url), 'DeepSeek');
  assert.equal(row.text.length, 3000);
  assert.ok(row.text.startsWith('版本 & 公告 正文'));
});

test('prefer visible main content to navigation and other articles, with article and body fallbacks', async t => {
  const content = 'Visible release '.repeat(15).trim();
  let body;
  const {skillDir} = fixture(t, () => ({body}));
  for (const html of [
    '<article>sidebar</article><div role="main">' + content + '</div>',
    '<main hidden>hidden</main><article>' + content + '</article><p>outside</p>',
    '<body><nav>navigation</nav>' + content + '<footer>footer</footer>',
  ]) {
    body = '<title>' + 'A'.repeat(200) + '</title>' + html;
    const result = await lookup({skillDir, query:'DeepSeek latest models'});
    assert.equal(result.rows[0].title, 'A'.repeat(160));
    assert.equal(result.rows[0].text, content);
  }
});

test('a canceled parser never publishes a snapshot', async () => {
  const { parseSnapshots } = require('../main/conversation/lookup-html.cjs');
  const controller = new AbortController();
  const pending = parseSnapshots([article], 'sources', controller.signal);
  controller.abort();
  await assert.rejects(pending, {name:'AbortError'});
});

test('cancellation during parser shutdown discards the completed snapshot', async t => {
  const { Worker } = require('node:worker_threads');
  const controller = new AbortController();
  const terminate = Worker.prototype.terminate;
  t.mock.method(Worker.prototype, 'terminate', function () {
    controller.abort();
    return terminate.call(this);
  });
  const {skillDir} = fixture(t, () => ({body:article}));
  const result = await lookup({skillDir, query:'DeepSeek latest models', signal:controller.signal});
  assert.deepEqual(result, {status:'blocked', rows:[]});
});
