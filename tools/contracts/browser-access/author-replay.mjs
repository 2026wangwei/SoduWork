// Author material selects only a trusted fixture and the maximum approved
// fields. Exercise the actual extension and native host with no desktop.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { action, openSite } from './chrome.mjs';
import { launch } from './lab.mjs';
import { checkFrames, observe } from './fixture-wire.mjs';

// Bind administrator evidence to the actual replay implementation,
// including the fixture, native host and extension files. A rebuild with
// different code or data needs fresh evidence even if totals are unchanged.
function runtimeDigest() {
  const files = ['author-replay.mjs', 'chrome.mjs', 'lab.mjs', 'fixture-wire.mjs',
    'native/host.cjs', 'native/grant.cjs', 'fixtures/ppm.html', 'fixtures/erp.html',
    'fixtures/site.css', 'fixtures/site.js', 'fixtures/selection.js', 'fixtures/selection.html',
    'fixtures/selection.css', ...readdirSync(new URL('extension/', import.meta.url)).map(name => 'extension/' + name)];
  const hash = createHash('sha256');
  for (const file of files.sort()) {
    const bytes = readFileSync(new URL(file, import.meta.url));
    hash.update(file).update('\0').update(createHash('sha256').update(bytes).digest());
  }
  return hash.digest('hex');
}

const oracle = {
  ppm: {
    A: [{ 待处理: 1, 处理中: 1, 待验证: 1 }, { 待处理: 1, 处理中: 1, 待验证: 1 }],
    B: [{ 待处理: 1, 处理中: 1, 待验证: 1 }, { 处理中: 1, 待验证: 1 }],
  },
  erp: {
    A: [{ 待审批: 3, 已批准: 1, 已驳回: 1 }, { 待审批: 2, 已批准: 1, 已驳回: 1 }],
    B: [{ 待审批: 1, 已批准: 2, 已驳回: 1 }, { 待审批: 1, 已批准: 2 }],
  },
};

function aggregate(counts) {
  return { observedRows: Object.values(counts).reduce((n, value) => n + value, 0), counts };
}

async function noDispatch(popup) {
  assert.deepEqual(await popup.evaluate('trace'), { connections: [], sent: [], replies: [] });
  assert.deepEqual(await popup.evaluate('wire'), { sent: [], replies: [] });
}

export async function replay(site, dated) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, 45000);
  process.once('SIGINT', abort);
  process.once('SIGTERM', abort);
  let lab;
  try {
    const runtime = runtimeDigest();
    lab = await launch({ review: { site, dated }, observe, signal: controller.signal });
    const page = await openSite(lab, site);
    const result = { environment: 'synthetic', browser: lab.product, runtime, accepted: 0, stops: [], sealedFrames: 0 };
    async function start() {
      const popup = await action(lab, page);
      await popup.waitState('select');
      assert.equal(await popup.evaluate('document.getElementById("date").disabled'), !dated);
      return popup;
    }
    async function stopped(popup, code) {
      await popup.waitState(code);
      await noDispatch(popup);
      result.stops.push(code);
      await popup.close();
    }

    await page.click('login-a');
    for (const subject of ['A', 'B']) {
      if (subject === 'B') await page.click('switch');
      for (const withDate of dated ? [false, true] : [false]) {
        const popup = await start();
        if (withDate) await popup.click('date');
        await popup.click('preview');
        await popup.waitState('preview');
        await noDispatch(popup);
        await popup.click('confirm');
        await popup.waitState('done');
        const { sent, replies, connections } = await popup.evaluate('trace');
        const wire = await popup.evaluate('wire');
        assert.deepEqual(connections, ['com.soduwork.browser_p0']);
        assert.deepEqual(sent.map(frame => frame.op), ['begin', 'prepare', 'commit']);
        assert.equal(sent[0].site, site);
        assert.equal(sent[0].subject, subject);
        assert.deepEqual(sent[0].fields, withDate ? ['status', 'date'] : ['status']);
        for (const row of sent[1].view.rows)
          assert.deepEqual(Object.keys(row).sort(), withDate ? ['date', 'id', 'status'] : ['id', 'status']);
        const [all, week] = oracle[site][subject];
        const expected = { coverage: 'selection', partial: site === 'ppm' && subject === 'A', ...aggregate(all) };
        if (withDate) expected.period = { from: '2026-12-14', until: '2026-12-21', ...aggregate(week) };
        assert.equal(replies.length, 3);
        assert.deepEqual(replies[2], { ok: true, result: expected });
        result.sealedFrames += checkFrames(wire.sent, sent) + checkFrames(wire.replies, replies);
        result.accepted++;
        await popup.close();
      }
    }
    if (!dated) {
      const popup = await start();
      await popup.evaluate('document.getElementById("date").checked = true');
      await popup.click('preview');
      await stopped(popup, 'SCOPE_DENIED');
    }
    const changed = await start();
    await changed.click('preview');
    await changed.waitState('preview');
    await page.evaluate('document.getElementById("switch").click()');
    await changed.click('confirm');
    await stopped(changed, 'STALE_BINDING');

    await page.evaluate(site === 'ppm'
      ? 'document.querySelector("tbody tr").cells[0].textContent = "BUG-401"'
      : 'document.querySelectorAll("[role=gridcell]")[1].textContent = "PO-211"');
    const wrong = await start();
    await wrong.click('preview');
    await stopped(wrong, 'SCOPE_DENIED');
    await page.click('switch');
    await page.evaluate('document.querySelector("th,[role=columnheader]").textContent = "更名"');
    const drift = await start();
    await drift.click('preview');
    await stopped(drift, 'SCHEMA_CHANGED');
    if (site === 'erp') {
      await page.click('switch');
      for (const tail of [false, true]) {
        await page.evaluate('document.getElementById("scenario").value="partial";' +
          'document.getElementById("scenario").dispatchEvent(new Event("change"))');
        if (tail) await page.click('page');
        await page.evaluate('document.getElementById("page").ariaLabel = document.getElementById("page").textContent = ' +
          JSON.stringify(tail ? '下一页' : '上一页'));
        const swapped = await start();
        await swapped.click('preview');
        await stopped(swapped, 'SCOPE_DENIED');
      }
    }
    assert.equal(runtimeDigest(), runtime);
    assert.equal(lab.traffic.unexpected, 0);
    controller.signal.throwIfAborted();
    return result;
  } finally {
    clearTimeout(timer);
    process.off('SIGINT', abort);
    process.off('SIGTERM', abort);
    await lab?.close();
  }
}
