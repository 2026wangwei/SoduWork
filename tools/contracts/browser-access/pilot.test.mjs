import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { open, seal, maxFrame } from './native/delivery.cjs';
import { action, openSite } from './chrome.mjs';
import { until } from './lab.mjs';
import { collect } from './pilot.mjs';

const oracle = JSON.parse(readFileSync(new URL('fixtures/expected.json', import.meta.url)));
function aggregate(rows) {
  const counts = {};
  for (const { status } of rows) counts[status] = (counts[status] || 0) + 1;
  return { observedRows: rows.length, counts };
}

// Delay only the popup continuation. Both the original encrypted packet and
// the native host are unchanged. Nothing is installed in the fixture site.
function pauseDelivery(op) {
  const connect = chrome.runtime.connectNative.bind(chrome.runtime);
  globalThis.sent = [];
  chrome.runtime.connectNative = name => {
    const port = connect(name);
    const post = port.postMessage.bind(port);
    port.postMessage = message => { globalThis.sent.push(message.seq); post(message); };
    return port;
  };
  const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
  crypto.subtle.encrypt = async (algorithm, key, body) => {
    const packet = await encrypt(algorithm, key, body);
    if (algorithm.name === 'AES-GCM' && JSON.parse(new TextDecoder().decode(body)).op === op) {
      await new Promise(resolve => { globalThis.resumeDelivery = resolve; });
    }
    return packet;
  };
}

async function exercise(lab, page, site) {
  const other = await openSite(lab, site === 'ppm' ? 'erp' : 'ppm');
  await other.click('login-a');
  const foreign = await action(lab, other);
  await foreign.waitState('SCOPE_DENIED');
  await foreign.close();
  await lab.send('Target.closeTarget', { targetId: other.targetId });
  await lab.send('Target.activateTarget', { targetId: page.targetId });
  await page.click('login-a');

  for (const step of ['prepare', 'cancel', 'switch', 'approve']) {
    const popup = await action(lab, page);
    await popup.waitState('select');
    await popup.click('date');
    await popup.click('preview');
    await popup.waitState('preview');
    assert.match(await popup.evaluate('document.getElementById("notice").textContent'), /桌面端还会单独确认/);
    if (step !== 'approve') await popup.evaluate('(' + pauseDelivery.toString() + ')(' +
      JSON.stringify(step === 'prepare' ? 'prepare' : 'deliver') + ')');
    await popup.click('confirm');
    if (step === 'approve') {
      await popup.waitState('done');
      assert.match(await popup.evaluate('document.body.innerText'), /合成账号 B/);
      return;
    }
    await until(() => popup.evaluate('!!globalThis.resumeDelivery'), 'final delivery barrier');
    assert.equal(await popup.evaluate('document.getElementById("cancel").disabled'), false);
    if (step === 'cancel') await popup.click('cancel');
    else await page.evaluate('document.getElementById("switch").click()');
    await popup.evaluate('resumeDelivery()');
    await popup.waitState(step === 'cancel' ? 'CANCELLED' : 'STALE_BINDING');
    if (step === 'prepare') {
      assert.equal(await popup.evaluate('sent.includes(2)'), false);
      await page.evaluate('document.getElementById("switch").click()');
    }
    await popup.close();
  }
}

for (const site of ['ppm', 'erp']) {
  test(site + ' pilot rejects the other site and changed accounts, honors late cancellation and accepts B',
    { timeout: 30000 }, async t => {
      // The same one-use inbox stays open across all attempts. Delivering
      // either A preview would consume it before B could approve.
      let failure;
      const value = await collect({ site, signal: t.signal }, async (lab, page) => {
        try { await exercise(lab, page, site); }
        catch (error) { failure = error; throw error; }
      }).catch(error => { throw failure || error; });
      const rows = site === 'ppm' ? [
    { status: '处理中', date: '2026-12-18' }, { status: '待验证', date: '2026-12-20' },
    { status: '待处理', date: '2026-12-21' }
  ] : oracle[site].B.normal.rows;
      const from = '2026-12-14', until = '2026-12-21';
      assert.deepEqual(value, { site, subject: 'B', result: {
        coverage: 'selection', partial: false, ...aggregate(rows),
        period: { from, until, ...aggregate(rows.filter(row => from <= row.date && row.date < until)) }
      } });
    });
}

test('closing the selected tab terminates collection while the browser is still alive',
  { timeout: 12000 }, async t => {
    let closed = false;
    await assert.rejects(collect({ site: 'ppm', signal: t.signal }, async (lab, page) => {
      const result = await lab.send('Target.closeTarget', { targetId: page.targetId });
      closed = result.success && lab.child.exitCode === null;
    }), /SCOPE_DENIED/);
    assert.equal(closed, true);
  });

test('the desktop handoff authenticates the whole one-use message and limits frame size', () => {
  const key = randomBytes(32);
  const value = { site: 'ppm', subject: 'A', result: { coverage: 'selection', observedRows: 2 } };
  const bytes = seal(key, value);
  assert.equal(bytes.includes('observedRows'), false);
  assert.deepEqual(open(key, bytes), value);
  assert.throws(() => open(randomBytes(32), bytes));
  assert.throws(() => open(key, bytes.subarray(1)));
  assert.throws(() => seal(key, 'x'.repeat(maxFrame)));
  bytes[bytes.length - 1] ^= 1;
  assert.throws(() => open(key, bytes));
});
