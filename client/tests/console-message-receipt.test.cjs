'use strict';
const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const source = require('./renderer-source.cjs');

async function fixture(reply, storage = new Map(), owner = 'owner') {
  const requests = [], stops = [], feedback = [];
  const window = {
    crypto: webcrypto, navigator: {}, addEventListener() {}, dispatchEvent() {},
    soduWorkAPI: { deviceAuthBootstrap: async () => ({ ok: true, stored: true, clientId: 'device',
      user: { id: owner }, session: 'test-session', expiresIn: 1800 }) },
  };
  const context = vm.createContext({
    window, User: { id: 'device' }, navigator: { platform: 'test' },
    URL, URLSearchParams, TextEncoder, Response, FormData, AbortController, CustomEvent: class {},
    console, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v),
      removeItem: k => storage.delete(k) },
    esc: String, petSay: value => feedback.push(value),
    fetch: async (url, init) => {
      if (url.includes('/ai-session')) return Response.json({ ok: true, ref: 'live', items: [] });
      if (url.endsWith('/ai-consoles')) return Response.json({ runs: [{ taskId: 'task', ref: 'other' }] });
      if (url.endsWith('/ai-stop')) {
        stops.push(JSON.parse(init.body));
        return Response.json({ ok: true });
      }
      if (!url.endsWith('/ai-say')) return Response.json({});
      const body = JSON.parse(init.body);
      requests.push(body);
      const value = await reply(body, requests.length);
      return value instanceof Response ? value : Response.json(value);
    },
  });
  const load = file => vm.runInContext(source.readFileSync(path.join(__dirname, '..', file), 'utf8'), context);
  load('api.js');
  const api = context.SoduWorkAPI = window.SoduWorkAPI;
  await api.registerClient();
  return { api, requests, stops, context, load, feedback, window };
}

const accepted = ({ messageId }) => ({ ok: true, messageId, delivery: 'accepted' });
const lose = () => { throw new TypeError('lost response'); };

test('an uncertain message survives a console restart and is scoped to its owner, task and execution', async () => {
  const storage = new Map(), text = 'send the report';
  const first = await fixture(lose, storage);
  await assert.rejects(first.api.aiSay('task', text, 'ref'));
  assert.equal(JSON.stringify([...storage]).includes(text), false);
  const other = await fixture(accepted, storage, 'another-user');
  const next = await fixture(accepted, storage);
  const original = first.requests[0].messageId;
  assert.ok(original);
  assert.notEqual((await other.api.aiSay('task', text, 'ref')).messageId, original);
  assert.notEqual((await next.api.aiSay('other-task', text, 'ref')).messageId, original);
  assert.notEqual((await next.api.aiSay('task', text, 'other-ref')).messageId, original);
  assert.notEqual((await next.api.aiSay('task', 'different', 'ref')).messageId, original);
  assert.equal((await next.api.aiSay('task', text, 'ref')).messageId, original);
  assert.notEqual((await next.api.aiSay('task', text, 'ref')).messageId, original);
});

test('unknown replies stay fenced until a matching rejection or acceptance', async () => {
  const f = await fixture(({ messageId }, n) => [
    { pending: true, uncertain: true, messageId, delivery: 'uncertain' },
    { ok: true, messageId: 'wrong', delivery: 'accepted' },
    new Response('{}', {status: 409}),
    { ok: false, messageId, delivery: 'rejected', error: 'offline' },
    { ok: true, messageId, queued: true, delivery: 'queued' },
    { ok: true, messageId, delivery: 'accepted' },
  ][n - 1]);
  const send = () => f.api.aiSay('task', 'hello', 'ref');
  for (let i = 0; i < 4; i++) await assert.rejects(send());
  assert.equal(new Set(f.requests.map(r => r.messageId)).size, 1);
  const queued = await send();
  assert.notEqual(queued.messageId, f.requests[0].messageId);
  assert.notEqual((await send()).messageId, queued.messageId);
});

test('unavailable storage or a competing window cannot start another send', async () => {
  const f = await fixture(accepted, { get() {}, set() {}, delete() {} });
  await assert.rejects(f.api.aiSay('task', 'hello', 'ref'), /存储/);
  f.window.navigator.locks = { request: async (_, opts, call) => {
    assert.equal(opts.ifAvailable, true);
    return call(null);
  }};
  await assert.rejects(f.api.aiSay('task', 'hello', 'ref'), /正在发送/);
  assert.equal(f.requests.length, 0);
});

async function liveConsole(reply) {
  const f = await fixture(reply);
  const element = () => ({ style: {}, classList: { add() {}, toggle() {} }, querySelectorAll: () => [],
    querySelector: () => null, addEventListener(name, fn) { this[name] = fn; } });
  const panel = element(), field = element(), body = element(), button = element(), foot = element();
  const echoed = [];
  body.insertAdjacentHTML = (_, html) => echoed.push(html);
  panel.querySelector = selector => selector === '[data-act="con-say"]' ? button : null;
  f.context.document = { getElementById: id => ({ aiConsolePanel: panel, conSay: field, conBody: body, conFoot: foot })[id],
    querySelectorAll: () => [] };
  f.load('components/panels/console.js');
  vm.runInContext("_con.tab = 'live'; openConsole('task')", f.context);
  await new Promise(setImmediate);
  field.value = 'hello';
  return { ...f, field, button, echoed, foot, run: code => vm.runInContext(code, f.context) };
}

test('live console keeps unconfirmed text, guards double submission and echoes only after receipt', async () => {
  const f = await liveConsole((body, n) => n === 1 ? lose() : accepted(body));
  const { field, button, echoed } = f;
  const attempt = button.click();
  field.keydown({ key: 'Enter' });
  await attempt;
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].expectedRef, 'live');
  assert.equal(field.value, 'hello');
  assert.match(f.feedback[0], /未确认/);
  assert.equal(echoed.length, 0);
  const retry = button.click();
  field.value = 'new draft';
  await retry;
  assert.equal(field.value, 'new draft');
  assert.deepEqual(f.requests[0], f.requests[1]);
  assert.equal(echoed.length, 1);
  await button.click();
  assert.equal(field.value, '');
  assert.notEqual(f.requests[2].messageId, f.requests[1].messageId);
});

test('an ACK during a live refresh clears the accepted draft even before the same run reloads', async () => {
  const sent = Promise.withResolvers(), response = Promise.withResolvers(), reload = Promise.withResolvers();
  const f = await liveConsole(body => { sent.resolve(body); return response.promise; });
  const attempt = f.button.click();
  const message = await sent.promise;
  f.api.aiSession = () => reload.promise;
  const refreshing = f.run('_conLoad(true)');
  response.resolve(accepted(message));
  await attempt;
  assert.equal(f.field.value, '');
  assert.deepEqual(f.echoed, []);
  reload.resolve({ ok: true, ref: 'live', items: [] });
  await refreshing;
  await f.button.click();
  assert.equal(f.requests.length, 1);
});

test('a raw to live switch cannot resubmit an unconfirmed draft to a replacement run', async () => {
  const f = await liveConsole((body, n) => n === 1 ? lose() : accepted(body));
  await f.button.click();
  f.api.aiSession = async () => ({ ok: true, ref: 'replacement', items: [] });
  f.run("_conSetTab('raw'); _conSetTab('live')");
  await new Promise(setImmediate);
  await f.button.click();
  assert.equal(f.requests.length, 1);
  assert.equal(f.field.value, 'hello');
  assert.match(f.foot.textContent, /执行会话已切换/);
  f.field.value = 'hello again';
  f.field.input();
  await f.button.click();
  assert.equal(f.requests[1].expectedRef, 'replacement');
  assert.notEqual(f.requests[0].messageId, f.requests[1].messageId);
});

test('only the latest reset can update the execution used by live sends and stops', async () => {
  const f = await liveConsole(accepted);
  await f.run('_conStopClick({})');
  assert.deepEqual(f.stops, [{ expectedRef: 'live' }]);
  const poll = Promise.withResolvers(), reload = Promise.withResolvers();
  let reads = 0;
  f.api.aiSession = () => ++reads === 1 ? poll.promise : reload.promise;
  const polling = f.run('_conLoad(false)');
  const refreshing = f.run('_conLoad(true)');
  poll.resolve({ ok: true, ref: 'live', items: [] });
  await polling;
  await f.run('_conLoad(false)');
  assert.equal(reads, 2);
  await f.button.click();
  await f.run('_conStopClick({})');
  assert.equal(f.stops.length, 1);
  assert.equal(f.requests.length, 0);
  reload.resolve({ ok: true, ref: 'replacement', items: [] });
  await refreshing;
  await f.button.click();
  assert.equal(f.requests[0].expectedRef, 'replacement');
  await f.run('_conStopClick({})');
  assert.deepEqual(f.stops[1], { expectedRef: 'replacement' });
});

test('an incremental poll for a replacement run waits for an explicit refresh before send or stop', async () => {
  const f = await liveConsole(accepted);
  f.api.aiSession = async () => ({ ok: true, ref: 'replacement', items: [] });
  await f.run('_conLoad(false)');
  assert.match(f.foot.textContent, /执行会话已切换/);
  await f.run('_conLoad(false)');
  await f.button.click();
  await f.run('_conStopClick({})');
  assert.equal(f.requests.length, 0);
  assert.equal(f.stops.length, 0);
  await f.run('_conLoad(true)');
  await f.button.click();
  assert.equal(f.requests[0].expectedRef, 'replacement');
});
