'use strict';

const { randomUUID } = require('node:crypto');
const { create } = require('./browser-pins.cjs');
const { failure } = require('./directory.cjs');

// The renderer can inspect the two bundled examples and forget a pinned
// account. It cannot create a pin, open a URL, choose a model or grant access.
function manager({ app, identityOf, safeStorage, BrowserWindow, dialog, context,
  now = () => performance.now() }) {
  const pages = new WeakMap();
  let pins;
  function service() {
    if (app.isPackaged || process.platform === 'win32' ||
        process.env.SODUWORK_BROWSER_READS !== '1' || process.env.SODUWORK_CONNECTOR_READS !== '1' ||
        process.env.SODUWORK_CHAT_CONNECTOR_READS === '0' || !context.get('soduWorkConnectorReads')) return;
    return context.get(require('./browser-pilot.cjs').service);
  }

  return async function invoke(action, input, { event, owner, page, signal, guard }) {
    guard();
    if (!signal || signal.aborted) return failure('SCOPE_DENIED');
    if (Array.isArray(input)) return failure('INVALID_ARGUMENT');
    const pilot = service();
    if (!pilot) return failure('DISABLED');
    const frame = event.senderFrame;
    if (action === 'browserStatus') {
      if (Object.keys(input).length) return failure('INVALID_ARGUMENT');
      pages.delete(page);
      pins ??= create({ app, identityOf, safeStorage });
      const { configured } = require('./browser-pilot.cjs');
      const { limits } = require('./read-session.cjs');
      const tickets = new Map();
      const items = ['ppm', 'erp'].map(site => {
        const pin = pins.read(owner, site);
        const item = { site, configured: configured(site), subject: pin.subject };
        if (pin.subject) {
          item.ticket = randomUUID();
          tickets.set(item.ticket, { site, pin });
        }
        return item;
      });
      guard();
      pages.set(page, { pilot, owner, signal, frame, tickets, deadline: now() + limits.turnMs });
      return { ok: true, items };
    }

    if (action !== 'browserForget' || Object.keys(input).length !== 1 || typeof input.ticket !== 'string')
      return failure('INVALID_ARGUMENT');
    const batch = pages.get(page);
    const prior = batch?.tickets.get(input.ticket);
    if (!prior || batch.frame !== frame || batch.pilot !== pilot || batch.signal !== signal || batch.owner !== owner)
      return failure('STALE_REVIEW');
    const { site, pin } = prior;
    batch.tickets.clear();
    const win = BrowserWindow.fromWebContents(event.sender);
    const current = () => {
      guard();
      return pages.get(page) === batch && now() < batch.deadline && service() === pilot &&
        win && !win.isDestroyed() && win.webContents === event.sender && event.senderFrame === frame;
    };
    if (!current() || pins.read(owner, site).generation !== pin.generation) return failure('STALE_REVIEW');
    const decision = await dialog.showMessageBox(win, {
      type: 'question', defaultId: 0, cancelId: 0, noLink: true, signal,
      message: '忘记 ' + site.toUpperCase() + ' 的合成账号 ' + pin.subject + '？',
      detail: '本机将移除该账号绑定，正在进行的网页共享会失效。其他站点的绑定和已发送的聊天记录会保留。',
      buttons: ['取消', '忘记绑定'],
    });
    if (decision?.response !== 1) return failure('CANCELLED');
    if (!current()) return failure('STALE_REVIEW');
    // save checks the vault generation again at the actual point of commit.
    pins.save(owner, site, null, pin, current);
    return { ok: true };
  };
}

module.exports = { manager };
