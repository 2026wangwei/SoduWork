import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { action, openSite } from './chrome.mjs';
import { launch, until, verifyLoginBoundary } from './lab.mjs';
import { collect } from './pilot.mjs';
import { observe, counts, verifyTab } from './observe.mjs';

const form = '<form id="fixture-auth"><input type="password"><input autocomplete="one-time-code"></form>';
const oracle = JSON.parse(readFileSync(new URL('fixtures/expected.json', import.meta.url)));

// A third loopback origin, absent from both adapters. No scripts, input values,
// form submission, real identity provider or user profile are involved.
async function identitySite(t, returnUrl) {
  if (returnUrl) assert.ok(/^http:\/\/127\.0\.0\.1:\d+\/(?:ppm|erp)\.html$/.test(returnUrl));
  const requests = { redirects: 0, screens: 0, returns: 0, unexpected: 0 };
  const server = createServer((req, res) => {
    if (req.method === 'GET' && req.headers.host === '127.0.0.1:' + server.address().port) {
      if (req.url === '/favicon.ico') return res.writeHead(204).end();
      res.setHeader('Cache-Control', 'no-store');
      if (req.url === '/expired') {
        requests.redirects++;
        return res.writeHead(302, { location: '/sign-in' }).end();
      }
      if (req.url === '/resume' && returnUrl) {
        requests.returns++;
        return res.writeHead(302, { location: returnUrl }).end();
      }
      if (req.url === '/missing') {
        return res.writeHead(404, { 'Content-Type': 'text/html' }).end('<!doctype html><title>Missing</title>' + form);
      }
      if (req.url === '/sign-in') {
        requests.screens++;
        return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': "default-src 'none'; form-action 'none'; frame-ancestors 'none'" })
          .end('<!doctype html><title>Session expired</title>' + form);
      }
    }
    requests.unexpected++;
    res.writeHead(404).end();
  });
  t.after(() => { server.close(); server.closeAllConnections(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  return { origin, requests };
}

async function preview(lab, page, account) {
  await page.click('login-' + account);
  const popup = await action(lab, page);
  await popup.waitState('select');
  assert.ok(await popup.evaluate('!document.querySelector("#details") && !document.getElementById("date").checked'));
  await popup.click('date');
  await popup.click('preview');
  await popup.waitState('preview');
  return popup;
}

async function expire(lab, page, idp) {
  assert.ok(!Object.values(lab.origins).includes(idp.origin));
  await page.call('Page.navigate', { url: idp.origin + '/expired' });
  // Use browser metadata only. The driver does not evaluate JS on the identity page.
  const url = idp.origin + '/sign-in';
  await until(async () => (await lab.send('Target.getTargetInfo', { targetId: page.targetId })).targetInfo.url === url,
    'identity redirect');
  assert.deepEqual(idp.requests, { redirects: 1, screens: 1, returns: 0, unexpected: 0 });
  return { url };
}

async function invalidated(lab, popup) {
  const exists = async () => (await lab.send('Target.getTargets')).targetInfos.some(t => t.targetId === popup.targetId);
  const outcome = await until(async () => {
    if (!await exists()) return 'closed';
    try {
      if (await popup.evaluate('document.body.dataset.state === "STALE_BINDING" && !document.querySelector("#details")' +
          ' && document.getElementById("confirm").hidden')) return 'stale';
    } catch (error) { if (await exists()) throw error; }
  }, 'preview invalidation');
  if (outcome === 'stale' && await exists()) await popup.close();
  return outcome;
}

function expected(site) {
  const rows = site === 'ppm' ? [
    { status: '处理中', date: '2026-12-18' }, { status: '待验证', date: '2026-12-20' },
    { status: '待处理', date: '2026-12-21' }
  ] : oracle[site].B.normal.rows;
  const from = '2026-12-14', until = '2026-12-21';
  function aggregate(records) {
    const counts = {};
    for (const row of records) counts[row.status] = (counts[row.status] || 0) + 1;
    return { observedRows: records.length, counts };
  }
  return { site, subject: 'B', result: { coverage: 'selection', partial: false, ...aggregate(rows),
    period: { from, until, ...aggregate(rows.filter(row => from <= row.date && row.date < until)) } } };
}

for (const site of ['ppm', 'erp']) {
  test(site + ' blocks on-site forms and skips all injection at the identity origin', { timeout: 30000 }, async t => {
    const lab = await launch({ observe, signal: t.signal });
    t.after(lab.close);
    const page = await openSite(lab, site);
    const idp = await identitySite(t, page.url);
    await page.click('login-a');
    await page.evaluate('document.body.insertAdjacentHTML("beforeend", ' + JSON.stringify(form) + ')');
    const blocked = await action(lab, page);
    await blocked.waitState('AUTH_REQUIRED');
    // Only the initial eligibility probe can run on this registered route.
    assert.deepEqual(await counts(blocked), { scripts: 1, readers: 0, dispatches: 0 });
    await blocked.close();
    await page.call('Page.reload');
    await until(() => page.evaluate('document.readyState === "complete" && !!document.getElementById("login-a")'), 'reload');
    const first = await preview(lab, page, 'a');
    assert.deepEqual(await counts(first), { scripts: 3, readers: 1, dispatches: 0 });
    const login = await expire(lab, page, idp);
    const outcome = await invalidated(lab, first);
    const denied = await action(lab, login);
    await denied.waitState('SCOPE_DENIED');
    const identity = await counts(denied);
    assert.deepEqual(identity, { scripts: 0, readers: 0, dispatches: 0 });
    await denied.close();

    // Return to a fresh business document. Only a new explicit confirmation
    // can make the first native connection in this profile.
    await page.call('Page.navigate', { url: idp.origin + '/resume' });
    await until(async () => (await lab.send('Target.getTargetInfo', { targetId: page.targetId })).targetInfo.url === page.url,
      'business redirect');
    assert.equal(idp.requests.returns, 1);
    await until(() => page.evaluate('document.readyState === "complete" && !!document.getElementById("login-b")'), 'return');
    const second = await preview(lab, page, 'b');
    assert.equal((await counts(second)).dispatches, 0);
    await second.click('confirm');
    await second.waitState('done');
    assert.equal((await counts(second)).dispatches, 1);
    assert.equal(lab.traffic.unexpected + idp.requests.unexpected, 0);
    t.diagnostic(JSON.stringify({ preview: outcome, identity, ...idp.requests }));
  });

  test(site + ' ends desktop collection on redirect and requires a fresh approved turn', { timeout: 30000 }, async t => {
    const idp = await identitySite(t);
    let child, socket, redirected = false;
    await assert.rejects(collect({ site, signal: t.signal }, async (lab, page, address) => {
      child = lab.child;
      socket = address.path;
      await preview(lab, page, 'a');
      await expire(lab, page, idp);
      redirected = child.exitCode === null && existsSync(socket);
    }), { message: 'SCOPE_DENIED' });
    // The driver must reach the redirect. A failed setup or timeout is not a pass.
    assert.ok(redirected && !t.signal.aborted);
    assert.equal(child.exitCode, 0);
    assert.equal(existsSync(socket), false);
    const delivery = await collect({ site, signal: t.signal }, async (lab, page, address) => {
      assert.notEqual(address.path, socket);
      const popup = await preview(lab, page, 'b');
      await popup.click('confirm');
      await popup.waitState('done');
    });
    assert.deepEqual(delivery, expected(site));
    assert.equal(idp.requests.unexpected, 0);
    t.diagnostic(JSON.stringify({ oldTurn: 'denied', approvedWeekRows: delivery.result.period.observedRows }));
  });
}

test('operator checks reject ambiguous login addresses before starting the browser', async t => {
  for (const input of [undefined, 'http://example.org/login', 'https://example.org/other',
    'https://example.org/login?redirect=x', 'https://example.org/login#section', 'https://user@example.org/login',
    'https://example.org:443/login', 'https://127.0.0.1/login', 'https://host.local/login',
    'https://dev.localhost/login', 'https://example.org/login\n']) {
    await assert.rejects(verifyLoginBoundary(input, t.signal), { message: 'INVALID_LOGIN_PAGE' });
  }
});

test('a denied extension on an HTTP error page is not a successful login boundary check',
  { timeout: 30000 }, async t => {
    const lab = await launch({ observe, signal: t.signal });
    t.after(lab.close);
    const idp = await identitySite(t);
    await assert.rejects(verifyTab(lab, idp.origin + '/missing'), { message: 'LOGIN_UNAVAILABLE' });
    assert.deepEqual(await verifyTab(lab, idp.origin + '/sign-in'), {
      status: 200, state: 'SCOPE_DENIED', scripts: 0, readers: 0, dispatches: 0,
    });
    assert.equal(idp.requests.unexpected, 0);
  });
