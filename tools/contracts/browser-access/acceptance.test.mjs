import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { attach } from './chrome.mjs';
import { launch, until } from './lab.mjs';

function command(...args) {
  return execFileSync(process.execPath, [join(import.meta.dirname, 'acceptance.mjs'), ...args],
    { encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'] });
}

test('the offline runner has no URL, configuration or desktop handoff input', async () => {
  for (const args of [['https://fixture.invalid/login'], ['--demo', '--json'], ['--html', 'private-input']]) {
    assert.throws(() => command(...args), error => error.status === 2 && error.stdout === '' &&
      !error.stderr.includes('fixture.invalid') && !error.stderr.includes('private-input'));
  }
  await assert.rejects(launch({ acceptance: true, pilot: { site: 'ppm' } }), /SCOPE_DENIED/);
});

test('the standalone report represents every verified scope, including empty and inaccessible products',
  { timeout: 90000 }, async t => {
    const dir = mkdtempSync(join(tmpdir(), 'sw-selection-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const html = command('--html');
    assert.doesNotMatch(html, /BUG-\d+|127\.0\.0\.1|HIDDEN-CANARY|chrome-extension:|documentId|"stamp"|"receipt"|<script[^>]+src=/);
    const file = join(dir, 'report.html');
    writeFileSync(file, html, { mode: 0o600 });
    const lab = await launch({ signal: t.signal });
    t.after(lab.close);
    const { targetId } = await lab.send('Target.createTarget', { url: pathToFileURL(file).href });
    const page = await attach(lab.send, targetId);
    await until(() => page.evaluate('!!document.querySelector(".bar")'), 'report');
    // Enumerate allowed scopes independently. A duplicated result must not
    // hide a missing product/filter pair, even if the totals still match.
    const scopes = [];
    for (const subject of ['A', 'B']) {
      for (const product of subject === 'A' ? ['atlas', 'nova'] : ['atlas']) {
        for (const filter of ['all', 'active']) {
          const pages = subject === 'A' && product === 'atlas' && filter === 'all' ? [1, 2] : [1];
          for (const number of pages) for (const dated of [false, true])
            scopes.push([subject, product, filter, number, dated]);
        }
      }
    }
    const keys = await page.evaluate('evidence.views.map(v => [v.subject,v.product,v.filter,v.page,v.dated])');
    assert.deepEqual(keys.sort(), scopes.sort());
    assert.deepEqual(await page.evaluate('evidence.statusCodes'),
      ['OPEN', 'PROCESSING', 'PENDING_VERIFY', 'CLOSED', 'REJECTED']);
    assert.deepEqual(await page.evaluate('[...document.querySelectorAll(".bar > span")].map(s => s.textContent)'),
      ['待处理', '处理中', '待验证', '已关闭', '已驳回']);
    for (const [width, height, value] of [[1200, 900, 'light'], [390, 970, 'dark']]) {
      await page.call('Emulation.setDeviceMetricsOverride', { width, height, mobile: false, deviceScaleFactor: 1 });
      await page.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
      const result = await page.evaluate(`(() => {
        const button = v => document.querySelector('button[value="' + v + '"]');
        const select = v => { if (button(v).disabled) throw Error('Disabled option'); button(v).click(); };
        let views = 0;
        for (const view of evidence.views) {
          select(view.subject);
          select(view.product);
          select(view.filter);
          select(view.page);
          const dates = document.getElementById('dates');
          if (dates.checked !== view.dated) dates.click();
          const bars = [...document.querySelectorAll('.bar b')].map(b => Number(b.textContent));
          if (JSON.stringify(bars) !== JSON.stringify(view.observed) ||
              Number(el('total').textContent) !== bars.reduce((sum,x) => sum+x, 0) ||
              button('nova').disabled !== (view.subject === 'B') || button('2').disabled !== !view.partial ||
              document.documentElement.scrollWidth > innerWidth) throw Error('Inconsistent report');
          views++;
        }
        select('A'); select('all'); select('2');
        select('A'); select('atlas'); select('all');
        if (button('2').getAttribute('aria-pressed') !== 'true' || el('total').textContent !== '0')
          throw Error('Reselecting the same scope reset the page');
        if (!el('note').textContent.includes('示例周之外')) throw Error('Wrong empty week');
        select('nova'); select('active');
        if (!el('note').textContent.includes('空列表')) throw Error('Wrong empty selection');
        select('B');
        if (!button('nova').disabled || button('atlas').getAttribute('aria-pressed') !== 'true')
          throw Error('Carried a previous product');
        for (const summary of document.querySelectorAll('summary')) summary.parentElement.open = true;
        const stops = [...document.querySelectorAll('.case small')].map(node => node.textContent);
        if (stops.filter(s => s === '范围不符').length !== 12 ||
            stops.filter(s => s === '预览失效').length !== 4 ||
            stops.filter(s => s === '用户取消').length !== 1) throw Error('Wrong stop classification');
        return [views, document.querySelectorAll('.case').length,
          document.documentElement.scrollWidth <= innerWidth, performance.getEntriesByType('resource').length];
      })()`);
      assert.deepEqual(result, [14, 17, true, 0]);
    }
  });
