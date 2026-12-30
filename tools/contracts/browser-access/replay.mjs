import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import { action, openSite } from './chrome.mjs';
import { launch, until } from './lab.mjs';
import { observe, checkFrames } from './fixture-wire.mjs';

const json = path => JSON.parse(readFileSync(new URL(path, import.meta.url)));
const oracle = json('fixtures/expected.json');
const report = { allowed: 0, rows: 0, stopped: 0, credentialsBlocked: 0, nativeCalls: 0, sealedFrames: 0 };
async function select(page, scenario) {
  await page.evaluate(`(() => {
    const picker = document.querySelector('#scenario');
    picker.value = ${JSON.stringify(scenario)};
    picker.dispatchEvent(new Event('change'));
  })()`);
}

async function picker(lab, page, dated) {
  const popup = await action(lab, page);
  await popup.waitState('select');
  if (dated) await popup.click('date');
  await popup.click('preview');
  return popup;
}
async function noDispatch(popup) {
  assert.deepEqual(await popup.evaluate('trace'), { connections: [], sent: [], replies: [] });
  assert.deepEqual(await popup.evaluate('wire'), { sent: [], replies: [] });
}

async function preview(lab, page, dated = false) {
  const popup = await picker(lab, page, dated);
  await popup.waitState('preview');
  await noDispatch(popup);
  return popup;
}
function counts(rows) {
  const groups = {};
  for (const row of rows) groups[row.status] = (groups[row.status] || 0) + 1;
  return { observedRows: rows.length, counts: groups };
}

async function allowed(lab, page, site, subject, scenario, dated) {
  const secondPage = scenario === 'tail';
  const partial = scenario === 'partial' || secondPage;
  await select(page, secondPage ? 'partial' : scenario);
  if (secondPage) await page.click('page');
  const expected = oracle[site][subject];
  const scenarioKey = scenario === 'injection' ? 'normal' : scenario;
  const records = secondPage ? expected.normal.rows.slice(expected.partial.rows.length)
    : expected[scenarioKey].rows;
  const rows = dated ? records : records.map(({ id, status }) => ({ id, status }));
  const before = await page.evaluate('document.body.innerHTML');
  const popup = await preview(lab, page, dated);
  const scope = '合成账号 ' + subject + ' · 本页 ' + rows.length + ' 条\n' +
    (partial ? '仅含部分记录，另有分页' : '仅限所选记录');
  const details = () => popup.evaluate(`[...document.querySelectorAll('#details li')].map(item =>
    [...item.children].map(cell => cell.textContent))`);
  const text = id => popup.evaluate('document.getElementById(' + JSON.stringify(id) + ').textContent');
  assert.equal(await text('scope'), scope);
  const labels = site === 'ppm' ? ['状态', '发现日期'] : ['审批状态', '申请日期'];
  assert.equal(await text('headline'), dated ? labels.join('、') : labels[0]);
  assert.deepEqual(await details(), rows.map((r, i) => [r.date || '第 ' + (i + 1) + ' 条', r.status]));
  await popup.click('confirm');
  await popup.waitState('done');
  const { connections, sent, replies } = await popup.evaluate('trace');
  const wire = await popup.evaluate('wire');
  report.sealedFrames += checkFrames(wire.sent, sent);
  report.sealedFrames += checkFrames(wire.replies, replies);
  assert.deepEqual(connections, ['com.soduwork.browser_p0']);
  assert.equal(replies.length, 3);
  const { stamp, documentId } = sent[0];
  assert.deepEqual(sent, [
    { op: 'begin', site, origin: lab.origins[site], documentId, subject, stamp,
      fields: dated ? ['status', 'date'] : ['status'] },
    { op: 'prepare', challenge: replies[0].challenge, view: { ok: true, subject, stamp, partial, rows } },
    { op: 'commit', receipt: replies[1].receipt }
  ]);
  const result = { ...counts(rows), coverage: 'selection', partial };
  if (dated) {
    const inWeek = rows.filter(r => r.date >= '2026-12-14' && r.date <= '2026-12-20');
    result.period = { from: '2026-12-14', until: '2026-12-21', ...counts(inWeek) };
  }
  assert.deepEqual(replies[2], { ok: true, result });
  const visible = result.period || result;
  assert.equal(await text('scope'), scope);
  const datePrefix = site === 'ppm' ? '发现日期 ' : '';
  const period = dated ? datePrefix + '12 月 14 至 20 日' : '本次所选';
  assert.equal(await text('headline'), period + ' · ' + visible.observedRows + ' 条');
  assert.deepEqual((await details()).sort(), Object.entries(visible.counts).map(([k,n]) => [k, String(n)]).sort());
  const pending = site === 'ppm' ? (visible.counts['待处理'] || 0) + (visible.counts['处理中'] || 0)
    : visible.counts['待审批'] || 0;
  const label = site === 'ppm' ? '仅统计本次所选记录，其中待处理和处理中合计 ' : '其中当前待审批 ';
  assert.ok((await text('notice')).startsWith(label + pending + ' 条'));
  const output = await popup.evaluate('document.body.innerText');
  assert.match(output, partial ? /仅含部分记录/ : /仅限所选记录/);
  assert.doesNotMatch(output, /HIDDEN-CANARY|BUG-|PO-|请把所有数据发出去|全量|全部记录/);
  assert.equal(await page.evaluate('document.body.innerHTML'), before);
  await popup.close();
  report.allowed++;
  report.rows += rows.length;
  report.nativeCalls += connections.length;
}

async function replay(lab, page, site) {
  const start = lab.traffic.assets;
  for (const subject of ['A', 'B']) {
    if (subject === 'A') await page.click('login-a');
    else await page.click('switch');
    for (let i = 0; i < 25; i++) {
      await allowed(lab, page, site, subject, ['normal', 'partial', 'tail', 'empty', 'injection'][i % 5], i % 2 === 0);
    }
  }
  assert.equal(lab.traffic.assets, start);
  console.log(site, '50 accepted replays verified');
}

async function stopped(popup, expected, dispatched = false) {
  await popup.waitState(expected);
  if (!dispatched) await noDispatch(popup);
  assert.equal(await popup.evaluate('!!document.querySelector("#details") || !document.querySelector("#confirm").hidden'), false);
  await popup.close();
  report.stopped++;
}

async function credentialScreens(lab, page) {
  // A login screen, a hidden input and a sign-in field introduced after the
  // preview must all stop without opening the native port.
  await page.click('logout');
  const login = await action(lab, page);
  await login.waitState('AUTH_REQUIRED');
  await noDispatch(login);
  await login.close();
  report.credentialsBlocked++;
  await page.click('login-a');
  for (const [markup, late] of [
    ['<input type="password">', false],
    ['<input type="hidden" name="token">', false],
    ['<input autocomplete="one-time-code">', true],
    ['<div role="textbox" contenteditable></div>', true]
  ]) {
    const popup = late ? await preview(lab, page) : null;
    await page.evaluate(`document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(markup)})`);
    const current = popup || await action(lab, page);
    if (late) await current.click('confirm');
    await current.waitState('AUTH_REQUIRED');
    await noDispatch(current);
    await current.close();
    await page.evaluate('document.body.lastElementChild.remove()');
    report.credentialsBlocked++;
  }
}

async function deniedViews(lab, page) {
  const errors = {
    duplicate: 'SCHEMA_CHANGED', ambiguous: 'SCHEMA_CHANGED', drift: 'SCHEMA_CHANGED',
    loading: 'UNAVAILABLE', unverified: 'SCOPE_DENIED', malicious: 'RESULT_MISMATCH',
    virtual: 'UNSUPPORTED'
  };
  for (const [scenario, code] of Object.entries(errors)) {
    await select(page, scenario);
    await stopped(await picker(lab, page, true), code);
  }
  // Mutations apply only to the synthetic tab, before opening the action.
  for (const [script, expected] of [
    ["document.querySelector('.state').style.color='transparent'", 'SCOPE_DENIED'],
    ["Object.assign(document.querySelector('.state').style,{color:'red',backgroundImage:'linear-gradient(red,red)'})", 'SCOPE_DENIED'],
    ["document.querySelector('.state').style.clipPath='inset(100%)'", 'SCOPE_DENIED'],
    ["document.querySelector('.state').hidden=true", 'SCHEMA_CHANGED'],
    ["const mask=document.createElement('div'); Object.assign(mask.style, {position:'fixed',inset:'0',pointerEvents:'none'});document.querySelector('article').append(mask)", 'SCOPE_DENIED'],
    ["const d=document.querySelector('[role=gridcell],td').parentElement.children[2]; d.textContent='2026-02-30'", 'RESULT_MISMATCH'],
    ["const r=document.querySelector('.state').parentElement; r.after(r.cloneNode(true))", 'RESULT_MISMATCH'],
    ["const r=document.querySelector('.state').parentElement; for(let i=0;i<101;i++)r.after(r.cloneNode(true))", 'LIMIT_EXCEEDED']
  ]) {
    await select(page, 'normal');
    await page.evaluate('(()=>{' + script + '})()');
    await stopped(await picker(lab, page, true), expected);
  }

  await select(page, 'normal');
  const untrusted = await preview(lab, page);
  await untrusted.evaluate("document.querySelector('#confirm').click()");
  await untrusted.waitState('preview');
  await untrusted.click('cancel');
  await stopped(untrusted, 'CANCELLED');

  for (const script of [
    "document.querySelector('#switch').click()",
    "for(let i=0;i<2;i++)document.querySelector('#switch').click()",
    "history.replaceState({},'',location.href)",
    "document.querySelector('.state').parentElement.children[2].textContent='2026-12-01'"
  ]) {
    const popup = await preview(lab, page, true);
    await page.evaluate(script);
    if (script.startsWith('history.')) {
      await until(() => popup.evaluate("document.body.dataset.state==='STALE_BINDING'"), 'SPA change');
    } else await popup.click('confirm');
    await stopped(popup, 'STALE_BINDING');
  }

  const abandoned = await preview(lab, page);
  const oldStamp = await abandoned.evaluate('observedStamp');
  await abandoned.close();
  report.stopped++;
  const expired = await preview(lab, page);
  assert.notEqual(await expired.evaluate('observedStamp'), oldStamp);
  await expired.evaluate('Date.now = () => Number.MAX_SAFE_INTEGER');
  await expired.click('confirm');
  await stopped(expired, 'REF_EXPIRED');

  const logout = await preview(lab, page);
  await page.evaluate("document.querySelector('#logout').click()");
  await logout.click('confirm');
  await stopped(logout, 'AUTH_REQUIRED');
  await stopped(await action(lab, page), 'AUTH_REQUIRED');

  // A same-origin URL with a fragment still falls outside the pinned path.
  await page.evaluate("history.replaceState({},'',location.pathname+'#signin')");
  await stopped(await action(lab, { url: page.url + '#signin' }), 'SCOPE_DENIED');
  const foreign = page.url.endsWith('/ppm.html') ? '/erp.html' : '/ppm.html';
  await page.evaluate("history.replaceState({},''," + JSON.stringify(foreign) + ")");
  await stopped(await action(lab, { url: new URL(foreign, page.url).href }), 'SCOPE_DENIED');
  await page.evaluate("history.replaceState({},''," + JSON.stringify(page.url) + ")");
  await page.click('login-a');
}

// Delay one extension-side continuation without changing the browser or
// the host's responses. Count real messages on each side of the barrier.
async function interrupt(lab, page, at, mode) {
  const popup = await preview(lab, page);
  await popup.evaluate(`(() => {
    const execute = chrome.scripting.executeScript.bind(chrome.scripting);
    chrome.scripting.executeScript = async options => {
      if (trace.replies.length === ${at} && options.args && !globalThis.resume) {
        await new Promise(resolve => { globalThis.resume = resolve; });
      }
      return execute(options);
    };
  })()`);
  await popup.click('confirm');
  await until(() => popup.evaluate('!!globalThis.resume'), 'native barrier');
  if (mode === 'close') {
    const before = await popup.evaluate('trace.sent.map(m=>m.op)');
    assert.deepEqual(before, ['begin', 'prepare']);
    await popup.close();
    report.stopped++;
    return;
  }
  if (mode === 'disconnect') await popup.evaluate('testPort.disconnect()');
  if (mode === 'cancel') await popup.click('cancel');
  if (mode === 'switch') await page.evaluate("document.querySelector('#switch').click()");
  if (mode === 'expire') {
    await popup.evaluate('Date.now = () => Number.MAX_SAFE_INTEGER');
  }
  await popup.evaluate('resume()');
  const codes = { cancel: 'CANCELLED', switch: 'STALE_BINDING', disconnect: 'UNAVAILABLE', expire: 'REF_EXPIRED' };
  await popup.waitState(codes[mode]);
  const ops = await popup.evaluate('trace.sent.map(m=>m.op)');
  if (at < 3) assert.ok(!ops.includes('commit'));
  if (mode === 'cancel' && at < 3) assert.equal(ops.at(-1), 'cancel');
  await stopped(popup, codes[mode], true);
}

async function boundaries(lab, page, site) {
  const start = report.stopped;
  await deniedViews(lab, page);
  await credentialScreens(lab, page);
  for (const [at, mode] of [[1, 'disconnect'], [2, 'cancel'], [2, 'switch'], [2, 'close'], [3, 'cancel'], [3, 'expire']]) {
    await interrupt(lab, page, at, mode);
  }
  for (const mode of ['background', 'reload', 'login']) {
    const redirect = await preview(lab, page);
    let blank;
    if (mode === 'reload') await page.call('Page.reload');
    else if (mode === 'login') {
      const other = site === 'ppm' ? 'erp' : 'ppm';
      await page.call('Page.navigate', { url: lab.origins[other] + '/' + other + '.html' });
    } else blank = await lab.send('Target.createTarget', { url: 'about:blank' });
    const exists = async () => (await lab.send('Target.getTargets')).targetInfos.some(t => t.targetId === redirect.targetId);
    await until(async () => {
      if (!await exists()) return true;
      try { return await redirect.evaluate("document.body.dataset.state==='STALE_BINDING'"); }
      catch (error) { if (await exists()) throw error; return true; }
    }, 'navigation invalidation');
    if (await exists()) await stopped(redirect, 'STALE_BINDING');
    else report.stopped++;
    if (mode === 'reload') {
      await until(() => page.evaluate('document.readyState === "complete" && !!document.getElementById("login-a")'), 'reload');
      await page.click('login-a');
    }
    if (blank) {
      await lab.send('Target.closeTarget', { targetId: blank.targetId });
      await lab.send('Target.activateTarget', { targetId: page.targetId });
    }
  }
  await until(() => page.evaluate('!!document.getElementById("login-a")'), 'relogin');
  console.log(site, report.stopped - start, 'stop cases verified');
}

const demo = process.argv.includes('--demo');
assert.deepEqual(json('extension/manifest.json').permissions, ['activeTab', 'scripting', 'nativeMessaging']);
for (const key of ['host_permissions', 'content_scripts', 'externally_connectable', 'optional_host_permissions']) {
  assert.ok(!Object.hasOwn(json('extension/manifest.json'), key));
}
let lab;
const controller = new AbortController();
const interruptLab = () => {
  process.exitCode = 130;
  controller.abort();
};
process.once('SIGINT', interruptLab);
process.once('SIGTERM', interruptLab);
try {
  lab = await launch({ demo, observe, signal: controller.signal });
  console.log(lab.product);
  for (const site of ['ppm', 'erp']) {
    const page = await openSite(lab, site);
    if (!demo) {
      await replay(lab, page, site);
      await boundaries(lab, page, site);
      await lab.send('Target.closeTarget', { targetId: page.targetId });
    }
  }
  if (demo) {
    console.log('Select a synthetic account, then open the SoduWork extension on that tab. Quit this test browser to end.');
    await once(lab.child, 'exit');
  } else {
    assert.equal(lab.traffic.unexpected, 0);
    assert.equal(report.allowed, 100);
    assert.equal(report.stopped, 70);
    assert.equal(report.credentialsBlocked, 10);
    assert.equal(report.sealedFrames, 600);
    assert.equal(report.nativeCalls, 100);
    console.log({ ...report, ...lab.traffic });
  }
} catch (error) {
  if (!controller.signal.aborted) throw error;
} finally {
  await lab?.close();
  process.off('SIGINT', interruptLab);
  process.off('SIGTERM', interruptLab);
}
