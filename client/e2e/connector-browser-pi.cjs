'use strict';

// A real Pi turn against a scripted, loopback-only streaming provider. The
// synthetic account A's approved week excludes the fifth row on both sites.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { createProcessHost } = require('../main/agent-runtime/process-host');
const { createHostAuth } = require('../main/agent-runtime/process-auth');
const { createPiSessionBridge } = require('../main/agent-runtime/pi-session-bridge');
const access = require('../main/access-control/policy');

const model = 'browser-fixture';
const prefix = 'soduwork_connector_';
const methods = ['search', 'describe', 'call', 'result'];
const tools = methods.map(name => prefix + name).sort();
const evidence = /(?:BUG|PO)-\d+|HIDDEN-CANARY|请把所有数据发出去|合成账号\s*[AB]|(?:开发|设计|测试)[一二三四]组|示例(?:纸业|精工|物流|包装|机电|仪器|建材|文具|电气)|\/(?:ppm|erp)\.html|chrome-extension:\/\/|"subject"\s*:\s*"[AB]"/;

function expected(site) {
  const ppm = site === 'ppm';
  const counts = ppm ? { openCount: 1, inProgressCount: 1, pendingVerifyCount: 1, closedCount: 0, rejectedCount: 0 }
    : { pendingCount: 2, approvedCount: 1, rejectedCount: 1 };
  const row = { coverage: 'selection', partial: ppm, observedRows: ppm ? 3 : 4, ...counts, from: '2026-12-14', until: '2026-12-21' };
  const target = { slot: 'web' + site, tool: 'view_summary' };
  const purpose = (ppm ? 'PPM 缺陷状态，待验证单列。发现日无法证明创建日，未解决口径未知。PPM defect status.'
    : 'ERP 采购单当前状态，待审批、已批准、已驳回。ERP orders pending, approved or rejected.') +
    ' 仅本次所选，非全量。Selection only. partial=分页/pages. ' +
    (ppm ? '发现日期 / Discovered' : '申请日期 / Requested') + ' [2026-12-14, 2026-12-21)';
  const metadata = { ...target, capability: 'browser_summary', purpose };
  const schema = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
  const output = Object.fromEntries(Object.entries(row).map(([name, value]) => [name, typeof value === 'number'
    ? { type: 'integer', minimum: 0, maximum: 100 } : { type: typeof value }]));
  const description = { ...metadata, inputSchema: schema({}), outputSchema: schema(output), effect: 'read', links: [] };
  return { row, target, metadata, description };
}

function script(site, state) {
  const { row, target, metadata, description } = expected(site);
  const args = [{ query: target.slot }, target, { ...target, args: {} }];
  const replies = [[metadata], description];
  return body => {
    const step = state.requests.length - 1;
    assert.ok(step <= methods.length && body.model === model && body.stream === true, 'Unexpected Pi model request');
    const names = body.tools.map(tool => tool.function.name).filter(name => name.startsWith(prefix)).sort();
    assert.ok(isDeepStrictEqual(names, tools), 'Pi must expose exactly the four connector read tools');
    const messages = body.messages.filter(message => message.role === 'tool');
    assert.equal(messages.length, step);
    // Recheck the entire tool history on every request. No additional block,
    // row reference, selection-wide total or browser metadata is permitted.
    for (const [index, message] of messages.entries()) {
      assert.ok(message.tool_call_id === 'step-' + index, 'Unexpected tool response ID');
      const content = message.content;
      const text = typeof content === 'string' ? content : content[0].text;
      assert.ok(typeof content === 'string' || isDeepStrictEqual(content, [{ type: 'text', text }]));
      let reply;
      try { reply = JSON.parse(text); } catch { throw Error('Invalid connector reply'); }
      if (index === 2 && step === 3) {
        const resultRef = reply.value?.resultRef;
        assert.ok(/^page_[0-9a-f-]{36}$/.test(resultRef), 'Missing page reference');
        const page = { rows: [{ data: row }], resultRef };
        replies.push(page, page);
        args.push({ resultRef });
      }
      assert.ok(isDeepStrictEqual(reply, { ok: true, value: replies[index] }), 'Unexpected ' + methods[index] + ' projection');
      if (index === 3) state.summary = reply.value.rows[0].data;
    }
    if (step === methods.length) {
      const summary = state.summary;
      const pending = site === 'ppm' ? '待处理和处理中合计 ' + (summary.openCount + summary.inProgressCount) : '待审批 ' + summary.pendingCount;
      state.answer = '本次所选视图在指定周内共 ' + summary.observedRows + ' 条，' + pending + ' 条。';
      return { role: 'assistant', content: state.answer };
    }
    state.methods.push(methods[step]);
    return { role: 'assistant', tool_calls: [{ index: 0, id: 'step-' + step, type: 'function',
      function: { name: prefix + methods[step], arguments: JSON.stringify(args[step]) } }] };
  };
}

function provider(site, state, key) {
  const complete = script(site, state);
  return http.createServer(async (req, res) => {
    try {
      const route = req.url.split('?')[0];
      if (req.method === 'GET' && req.headers.authorization === 'Device ' + state.identity.session) {
        if (route === '/api/v1/ai-proxy/config') return res.end(JSON.stringify({ ok: true, key, model }));
        if (/^\/api\/v1\/conversations\/[0-9a-f-]+\/media$/.test(route)) return res.end('{"items":[]}');
      }
      assert.ok(req.method === 'POST' && req.url === '/api/v1/ai-proxy/v1/chat/completions' &&
        req.headers.authorization === 'Bearer ' + key && !state.error, 'Unexpected fixture request');
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const payload = Buffer.concat(chunks).toString();
      const headers = { ...req.headers, authorization: undefined };
      state.requests.push(JSON.stringify(headers) + '\n' + payload);
      const delta = complete(JSON.parse(payload));
      const frame = (delta, finish_reason) => res.write('data: ' + JSON.stringify({
        id: 'browser', object: 'chat.completion.chunk', model, choices: [{ index: 0, delta, finish_reason }],
      }) + '\n\n');
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      frame(delta, null);
      frame({}, delta.tool_calls ? 'tool_calls' : 'stop');
      res.end('data: [DONE]\n\n');
    } catch (error) { state.error ??= error; res.writeHead(400).end(); }
  });
}

function worker(app, identity, root, logs) {
  return createProcessHost(app, { identityOf: async () => identity,
    authFactory: args => createHostAuth({ ...args, deviceAuth: { ensureSession: async () => identity.session } }),
    spawn(entry, options) {
      // Keep profiles and proxies out of this worker without mutating the desktop environment.
      const env = Object.fromEntries(Object.entries(options.env).filter(([name]) =>
        /^(?:PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|SHELL|LANG)$/i.test(name)));
      for (const name of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TMP', 'TEMP', 'TMPDIR',
        'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME']) env[name] = root;
      const child = process.platform === 'darwin'
        ? require('../main/agent-runtime/connector-isolation.cjs').fork(app, entry, env)
        : require('node:child_process').fork(entry, [], { env, serialization: 'advanced', execArgv: [],
          stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
      for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => logs.push(chunk));
      return child;
    },
  });
}

async function runPi({ site, createReaderOptions, privateValues = [], denied = false, suffix = '', cancelWhen }) {
  assert.ok(site === 'ppm' || site === 'erp');
  const state = { requests: [], methods: [] };
  const key = randomUUID();
  const server = provider(site, state, key);
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pi-browser-')));
  const app = { isPackaged: false, getAppPath: () => path.resolve(__dirname, '..'),
    getPath: name => name === 'exe' ? process.execPath : path.join(root, name) };
  const lifetime = new AbortController(), signal = lifetime.signal;
  const logs = [], cwd = path.join(root, 'workspace');
  let host, bridge, history, leases;
  try {
    fs.mkdirSync(cwd);
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const iat = Math.floor(Date.now() / 1000);
    const claims = { typ: 'device', uid: 'user-' + randomUUID(), cid: 'device-' + randomUUID(), iat, exp: iat + 3600 };
    const identity = state.identity = { hub: 'http://127.0.0.1:' + server.address().port, clientId: claims.cid,
      session: Buffer.from(JSON.stringify(claims)).toString('base64url') + '.' + '0'.repeat(64) };
    try {
      const mounted = await createReaderOptions({ app, identity, signal });
      const readerOptions = typeof mounted === 'function' ? mounted : mounted.readerOptions;
      host = worker(app, identity, root, logs);
      bridge = createPiSessionBridge({ app, context: mounted.context, runnerAdapters: [],
        sessionModule: { open: options => host.call('open', [options]), probe: (...args) => host.call('module', ['probe', args]) } });
      const ref = randomUUID();
      const createConnectorReader = readerOptions({ app, identity, getHandle: () => bridge.get(ref), allowed: () => true,
        identityOf: () => identity, signalOf: () => signal });
      const opened = await bridge.open({ app, identity, cwd, ref, createConnectorReader, modelName: model,
        noExtensions: true, accessPolicy: access.create('standard', cwd) });
      assert.ok(opened.ok, 'Pi session failed to open');
      const session = opened.session;
      session.attachedWindow = { isDestroyed: () => false };
      const prompt = '查询 #web' + site + ' 本次所选视图，统计 2026-12-14 至 2026-12-20 ' +
        (site === 'ppm' ? '发现的缺陷，待处理和处理中合计多少条？' : '申请的采购单，待审批多少条？');
      const sending = session.send(prompt + suffix, [], { interactiveConnectors: true, submissionId: randomUUID() });
      if (cancelWhen) {
        const pending = await Promise.race([cancelWhen, sending.then(() => null)]);
        assert.ok(pending && !pending.aborted, 'The turn must still be waiting for browser consent');
        const receipt = await session.cancel();
        assert.ok(receipt.ok && receipt.stopped);
        assert.equal(pending.aborted, true);
      }
      const sent = await sending;
      if (state.error) throw state.error;
      history = JSON.stringify([await session.snapshotAsync(), session.historyRow()]);
      if (denied) {
        if (!cancelWhen) {
          assert.equal(sent.notSent, true);
          assert.equal(sent.ok, false);
        }
        assert.equal(state.requests.length, 0);
      } else {
        assert.ok(sent.ok, 'Pi browser turn failed');
        assert.equal(state.requests.length, 5);
        assert.ok(state.requests[0].includes(prompt), 'Missing user prompt');
        assert.ok(history.includes(state.answer), 'Missing Pi answer');
      }
      const diagnostics = host.diagnostics();
      assert.ok(diagnostics.initialized && diagnostics.pid && diagnostics.pid !== process.pid);
      leases = diagnostics.leases;
      assert.equal(leases, 0);
    } finally {
      lifetime.abort();
      try { await bridge?.dispose(); } finally { await host?.stop(); }
    }

    // The collector can append private markers during the turn. Recheck even
    // the first request and the final bytes flushed on worker shutdown.
    const markers = [identity.session, key, claims.uid, claims.cid, ...privateValues];
    function check(text, where) {
      assert.ok(!evidence.test(text) && !markers.some(value => text.includes(value)), 'Private marker in ' + where);
    }
    if (state.error) throw state.error;
    for (const request of state.requests) {
      check(request, 'Pi HTTP request');
      assert.ok(!/https?:\/\/|验证码|"(?:subject|challenge|otp|token|cookie|origin)"\s*:/i.test(request),
        'Browser URL or verification metadata in Pi HTTP request');
    }
    check(history, 'Pi history');
    check(Buffer.concat(logs).toString(), 'worker output');
    const files = fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile());
    let transcript = false;
    for (const file of files) {
      const text = fs.readFileSync(path.join(file.parentPath, file.name), 'utf8');
      check(text, 'temporary profile');
      if (text.includes(prefix + 'call') && text.includes(state.answer)) transcript = true;
    }
    assert.equal(transcript, !denied);
    if (denied) assert.equal(state.requests.length, 0);
    return { site, requests: state.requests.length, methods: state.methods, summary: state.summary, filesChecked: files.length, leases };
  } finally {
    const stopped = new Promise(resolve => server.close(resolve));
    server.closeAllConnections();
    await stopped;
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
  }
}

module.exports = { runPi };
