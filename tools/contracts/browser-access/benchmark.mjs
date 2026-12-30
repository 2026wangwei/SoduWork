// Run against local fixtures only. Cold time starts before temporary profile
// creation. Warm time starts at the next toolbar action in the same tab.
// Both end on the approved aggregate, without a model or human think time.
import assert from 'node:assert/strict';
import { launch } from './lab.mjs';
import { openSite, action } from './chrome.mjs';

function stats(samples) {
  samples.sort((a, b) => a - b);
  const percentile = fraction => Math.round(samples[Math.ceil(fraction * samples.length) - 1]);
  return { n: samples.length, p50Ms: percentile(0.5), p95Ms: percentile(0.95) };
}

async function measure(site, signal) {
  const cold = [], warm = [];
  for (let i = 0; i < 20; i++) {
    signal.throwIfAborted();
    const start = performance.now();
    const lab = await launch({ review: { site, dated: true }, signal });
    try {
      const page = await openSite(lab, site);
      await page.click('login-a');
      for (let j = 0; j < 3; j++) {
        const time = performance.now();
        const popup = await action(lab, page);
        await popup.waitState('select');
        await popup.click('date');
        await popup.click('preview');
        await popup.waitState('preview');
        await popup.click('confirm');
        await popup.waitState('done');
        const end = performance.now();
        assert.match(await popup.evaluate('document.getElementById("headline").textContent'),
          site === 'ppm' ? /3 条$/ : /4 条$/);
        if (j === 0) cold.push(end - start);
        else warm.push(end - time);
        await popup.close();
      }
      assert.equal(lab.traffic.unexpected, 0);
    } finally { await lab.close(); }
  }
  return { site, cold: stats(cold), warm: stats(warm) };
}

const session = new AbortController();
const abort = () => session.abort();
process.once('SIGINT', abort);
process.once('SIGTERM', abort);
try {
  assert.equal(process.argv.length, 2);
  for (const site of ['ppm', 'erp']) console.log(JSON.stringify(await measure(site, session.signal)));
} finally {
  process.off('SIGINT', abort);
  process.off('SIGTERM', abort);
}
