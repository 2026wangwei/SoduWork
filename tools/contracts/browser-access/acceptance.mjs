// PPM offline scope exercise. No user-supplied URL, adapter, credential,
// external report or model. Only synthetic cases enter the local evidence.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { action, openSite } from './chrome.mjs';
import { launch } from './lab.mjs';
import { observe, checkFrames } from './fixture-wire.mjs';

// Test answers are independent of both the page and the entitlement ledger.
// The two strings describe expected status distributions across the page
// and within the half-open discovery week. Preserve truly empty selections.
const labels = ['待处理', '处理中', '待验证', '已关闭', '已驳回'];
const scenarios = [
  ['A', 'atlas', 'all', 1, true,  '11100', '11100'],
  ['A', 'atlas', 'all', 2, true,  '10010', '00000'],
  ['A', 'atlas', 'active', 1, false, '21000', '11000'],
  ['A', 'nova', 'all', 1, false, '00011', '00011'],
  ['A', 'nova', 'active', 1, false, '00000', '00000'],
  ['B', 'atlas', 'all', 1, false, '11100', '01100'],
  ['B', 'atlas', 'active', 1, false, '11000', '01000'],
];
function expected(pattern) {
  const amounts = Array.from(pattern, Number);
  const counts = Object.fromEntries(labels.map((label, i) => [label, amounts[i]]).filter(([, n]) => n));
  return { observedRows: amounts.reduce((a, n) => a + n, 0), counts };
}

async function select(page, subject, product, filter, number) {
  await page.click('logout');
  await page.click('login-' + subject.toLowerCase());
  assert.equal(await page.evaluate('!!document.getElementById("product-nova")'), subject === 'A');
  await page.click('product-' + product);
  await page.click('filter-' + filter);
  if (number === 2) await page.click('page');
}
async function start(lab, page, dated) {
  const popup = await action(lab, page);
  await popup.waitState('select');
  assert.equal(await popup.evaluate('document.getElementById("date").checked'), false);
  assert.match(await popup.evaluate('document.getElementById("dateLabel").textContent'), /^发现日期$/);
  if (dated) await popup.click('date');
  await popup.click('preview');
  return popup;
}
async function accept(lab, page, item, dated, evidence) {
  const [subject, product, filter, number, partial, all, week] = item;
  await select(page, subject, product, filter, number);
  const before = await page.evaluate('document.body.innerHTML');
  const popup = await start(lab, page, dated);
  await popup.waitState('preview');
  const text = id => popup.evaluate('document.getElementById(' + JSON.stringify(id) + ').textContent');
  const label = product === 'atlas' ? '星图' : '新星';
  const state = filter === 'all' ? '所有状态' : '待处理和处理中';
  const selection = { product, filter, page: number };
  const scope = '合成账号 ' + subject + '　产品 · ' + label + '　第 ' + number + ' 页\n状态 · ' + state +
    '\n本页 ' + expected(all).observedRows + ' 条 · ' + (partial ? '仅含部分记录，另有分页' : '仅限所选记录');
  assert.equal(await text('scope'), scope);
  assert.match(await text('fieldNotice'), /核对可见范围/);
  assert.match(await text('notice'), /核对可见范围/);
  assert.equal(await text('headline'), dated ? '状态、发现日期' : '状态');
  assert.deepEqual(await popup.evaluate('trace.connections'), []);
  await popup.click('confirm');
  await popup.waitState('done');
  const { connections, sent, replies } = await popup.evaluate('trace');
  const wire = await popup.evaluate('wire');
  assert.deepEqual(connections, ['com.soduwork.browser_p0']);
  assert.deepEqual(sent.map(r => r.op), ['begin', 'prepare', 'commit']);
  assert.equal(replies.length, 3);
  assert.deepEqual(sent[0].selection, selection);
  assert.deepEqual(sent[1].view.selection, selection);
  assert.equal(sent[0].subject, subject);
  assert.equal(sent[1].view.subject, subject);
  assert.deepEqual(sent[0].fields, dated ? ['status', 'date'] : ['status']);
  for (const row of sent[1].view.rows)
    assert.deepEqual(Object.keys(row).sort(), dated ? ['date', 'id', 'status'] : ['id', 'status']);
  const result = { coverage: 'selection', partial, ...expected(all) };
  if (dated) result.period = { from: '2026-12-14', until: '2026-12-21', ...expected(week) };
  assert.deepEqual(replies[2], { ok: true, result });
  evidence.sealedFrames += checkFrames(wire.sent, sent) + checkFrames(wire.replies, replies);
  const group = replies[2].result.period || replies[2].result;
  const observed = labels.map(label => group.counts[label] || 0);
  assert.equal(await text('scope'), scope);
  assert.equal(await text('headline'), (dated ? '发现日期 12 月 14 至 20 日' : '本次所选') + ' · ' + group.observedRows + ' 条');
  assert.equal(await text('notice'), '仅统计本次所选记录，其中待处理和处理中合计 ' + (observed[0] + observed[1]) + ' 条。');
  assert.deepEqual(await popup.evaluate('[...document.querySelectorAll("#details li")].map(el => [el.firstChild.textContent, Number(el.lastChild.textContent)])'),
    labels.filter(key => group.counts[key]).map(key => [key, group.counts[key]]));
  assert.doesNotMatch(await popup.evaluate('document.body.innerText'), /BUG-|HIDDEN-CANARY|未解决|创建日期|负责人|全量/);
  assert.equal(await page.evaluate('document.body.innerHTML'), before);
  evidence.views.push({ subject, product, filter, page: number, partial, dated, observed });
  await popup.close();
}

// Each case starts in a fresh application view with no outstanding grant.
const stops = [
  ['缺失账号', 'A', 'identity.remove()'],
  ['重复产品标记', 'A', 'product.after(product.cloneNode(true))'],
  ['产品名称不符', 'A', 'product.textContent = "产品 · 新星"'],
  ['产品标记透明', 'A', 'product.style.opacity = "0"'],
  ['越权产品', 'B', 'product.dataset.product = "nova"; product.textContent = "产品 · 新星"'],
  ['同数量替换越权行', 'B', 'rows[2].cells[0].textContent = "BUG-301"; rows[2].cells[2].textContent = "2026-12-14"'],
  ['混入另一产品', 'A', 'rows[0].cells[0].textContent = "BUG-401"'],
  ['日期被替换', 'A', 'rows[0].cells[2].textContent = "2026-12-13"'],
  ['状态被替换', 'A', 'rows[2].cells[1].textContent = "已关闭"'],
  ['伪造筛选条件', 'A', 'filter.dataset.filter = "active"; filter.textContent = "状态 · 待处理和处理中"'],
  ['移除分页凭据', 'A', 'document.getElementById("page").remove()'],
  ['伪造空结果', 'B', 'rows[0].parentElement.replaceChildren(); const p = document.createElement("p"); p.role = "status"; p.textContent = "暂无数据"; document.querySelector("article").append(p)'],
  ['预览后切换产品', 'A', 'document.getElementById("product-nova").click()', 'STALE_BINDING'],
  ['预览后切换账号', 'A', 'document.getElementById("switch").click()', 'STALE_BINDING'],
  ['预览后翻页', 'A', 'document.getElementById("page").click()', 'STALE_BINDING'],
  ['筛选切换后恢复原值', 'A', 'document.getElementById("filter-active").click(); document.getElementById("filter-all").click()', 'STALE_BINDING'],
  ['拒绝本次共享', 'A', '', 'CANCELLED'],
];
async function block(lab, page, [name, subject, change, code = 'SCOPE_DENIED'], evidence) {
  await select(page, subject, 'atlas', 'all', 1);
  const mutate = () => page.evaluate('(() => {const identity = document.querySelector("[data-subject]"),' +
    'product = document.querySelector("[data-product]"), filter = document.querySelector("[data-filter]"),' +
    'rows = document.querySelectorAll("tbody tr");' + change + '})()');
  if (code === 'SCOPE_DENIED') await mutate();
  const popup = await start(lab, page, true);
  if (code !== 'SCOPE_DENIED') {
    await popup.waitState('preview');
    await mutate();
    await popup.click(code === 'CANCELLED' ? 'cancel' : 'confirm');
  }
  await popup.waitState(code);
  if (code === 'SCOPE_DENIED') assert.equal(await popup.evaluate('typeof observedStamp'), 'undefined');
  assert.deepEqual(await popup.evaluate('trace.connections'), []);
  assert.deepEqual(await popup.evaluate('wire'), { sent: [], replies: [] });
  assert.equal(await popup.evaluate('!document.getElementById("details") && document.getElementById("confirm").hidden'), true);
  evidence.stops.push({ name, code });
  await popup.close();
}

async function run(mode) {
  const demo = mode === '--demo';
  const controller = new AbortController();
  const abort = () => { controller.abort(); process.exitCode = 130; };
  process.once('SIGINT', abort);
  process.once('SIGTERM', abort);
  let lab;
  try {
    lab = await launch({ acceptance: true, demo, observe, signal: controller.signal });
    const page = await openSite(lab, 'ppm');
    if (demo) {
      console.log('选择合成账号后从浏览器扩展菜单打开 SoduWork。关闭整个测试浏览器即可结束。');
      await once(lab.child, 'exit');
      return;
    }
    const evidence = {
      version: 1, environment: 'synthetic', coverage: 'selection',
      statusCodes: ['OPEN', 'PROCESSING', 'PENDING_VERIFY', 'CLOSED', 'REJECTED'], labels,
      active: ['OPEN', 'PROCESSING'],
      discoveryWeek: { from: '2026-12-14', until: '2026-12-21' },
      views: [], stops: [], sealedFrames: 0,
    };
    await page.click('login-a');
    for (const item of scenarios) for (const dated of [false, true]) await accept(lab, page, item, dated, evidence);
    for (const entry of stops) await block(lab, page, entry, evidence);
    assert.equal(lab.traffic.unexpected, 0);
    assert.equal(evidence.sealedFrames, evidence.views.length * 6);
    return evidence;
  } finally {
    await lab?.close();
    process.off('SIGINT', abort);
    process.off('SIGTERM', abort);
  }
}

const args = process.argv.slice(2);
if (args.length > 1 || (args.length && !['--demo', '--json', '--html'].includes(args[0]))) {
  console.error('Usage: node acceptance.mjs [--demo | --json | --html]');
  process.exitCode = 2;
} else {
  const result = await run(args[0]);
  if (result && args[0] === '--html') {
    const html = readFileSync(new URL('acceptance.html', import.meta.url), 'utf8');
    process.stdout.write(html.replace('/*EVIDENCE*/null', () => JSON.stringify(result).replaceAll('<', '\\u003c')));
  } else if (result) console.log(JSON.stringify(result, null, args.length ? 0 : 2));
}
