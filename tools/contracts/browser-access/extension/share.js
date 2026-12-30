import { connectChannel } from './secure-channel.mjs';

// One action popup, one selected document, one terminal result.
const ui = id => document.getElementById(id);
const state = () => document.body.dataset.state;
const viewKey = crypto.randomUUID();
const messages = {
  AUTH_REQUIRED: '请在网站中自行登录，再重新共享业务页。',
  SCHEMA_CHANGED: '表格或列名无法唯一确认，请检查视图。',
  RESULT_MISMATCH: '记录不符合已审核的字段格式，已停止。',
  SCOPE_DENIED: '请确认演示站点、账号标志和所选列完整可见。',
  LIMIT_EXCEEDED: '当前视图超出读取上限，请缩小范围。',
  UNSUPPORTED: '无法验证此页面结构或加载范围。',
  UNAVAILABLE: '页面或本机程序尚未就绪，请稍后重试。',
  STALE_BINDING: '页面、账号或记录已变化，请重新共享。',
  REF_EXPIRED: '本次共享已超时，请重新打开扩展。',
  CANCELLED: '本轮共享已取消。'
};
const pilotNotice = '确认后仅将汇总及合成账号交给本机桌面端。交给当前对话模型前，桌面端还会单独确认。';
let tabId, url, documentId, site, adapter, fields, snapshot, port, timer, channel, pilot, scoped, orders;
let ended = false;
let allowDate = true;
let abortExchange;
let deadline = Date.now() + 120000;

function requireActive(ok, code = 'STALE_BINDING') {
  if (Date.now() >= deadline) throw new Error('REF_EXPIRED');
  if (ended || !ok) throw new Error(code);
}
function render(step, text) {
  document.body.dataset.state = step;
  ui('options').hidden = ui('preview').hidden = step !== 'select';
  ui('confirm').hidden = step !== 'preview';
  ui('summary').hidden = !text;
  const panel = ui('summary');
  if (typeof text === 'string') {
    panel.textContent = text;
    return;
  }
  const scope = document.createElement('p');
  scope.id = 'scope';
  scope.textContent = text.scope;
  const headline = document.createElement('strong');
  headline.id = 'headline';
  headline.textContent = text.title;
  const details = document.createElement('ul');
  details.id = 'details';
  for (const [label, value] of text.entries) {
    const item = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = label;
    const data = document.createElement('b');
    data.textContent = value;
    item.append(name, data);
    details.append(item);
  }
  details.hidden = !details.childElementCount;
  panel.replaceChildren(scope, headline, details);
  ui('notice').textContent = text.note;
}
function finish(code, text) {
  if (ended) return;
  ended = true;
  clearTimeout(timer);
  snapshot = null;
  const waiting = !!abortExchange;
  abortExchange?.();
  if (port) {
    const connection = port;
    if (code !== 'done' && channel && !waiting) {
      // A disconnected port also revokes the outstanding native grant.
      channel.seal({ op: 'cancel' }).then(frame => connection.postMessage(frame))
        .catch(() => {}).finally(() => connection.disconnect());
    } else connection.disconnect();
    port = null;
    channel = null;
  }
  if (documentId && fields) {
    chrome.scripting.executeScript({
      target: { tabId, documentIds: [documentId] }, world: 'ISOLATED',
      func: key => globalThis.releaseView?.(key), args: [viewKey]
    }).catch(() => {});
  }
  ui('cancel').textContent = '关闭';
  ui('cancel').disabled = false;
  ui('notice').hidden = code !== 'done';
  render(code, text || messages[code]);
}
function fail(error) {
  finish(Object.hasOwn(messages, error.message) ? error.message : 'UNAVAILABLE');
}
async function validateTab() {
  const tab = await chrome.tabs.get(tabId);
  requireActive(tab.active && tab.url === url && !tab.pendingUrl && tab.status === 'complete');
}
async function inject(options) {
  await validateTab();
  const target = documentId ? { tabId, documentIds: [documentId] } : { tabId, frameIds: [0] };
  const out = await chrome.scripting.executeScript({ target, world: 'ISOLATED', ...options });
  requireActive(out.length === 1 && out[0].frameId === 0 && out[0].documentId &&
    (!documentId || documentId === out[0].documentId));
  documentId = out[0].documentId;
  return out[0].result;
}
async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const [origins, adapters] = await Promise.all(['origins', 'adapters'].map(async file =>
    (await fetch(chrome.runtime.getURL(file + '.json'))).json()));
  requireActive(!Object.hasOwn(origins, 'pilot') || typeof origins.pilot === 'boolean', 'SCOPE_DENIED');
  requireActive(!Object.hasOwn(origins, 'acceptance') || typeof origins.acceptance === 'boolean', 'SCOPE_DENIED');
  pilot = origins.pilot === true;
  const acceptance = origins.acceptance === true;
  site = ['ppm', 'erp'].find(key => /^http:\/\/127\.0\.0\.1:\d+$/.test(origins[key]) &&
    tab?.url === origins[key] + adapters[key].path);
  requireActive(!!site && (!pilot || origins.pilotSite === site), 'SCOPE_DENIED');
  adapter = adapters[site];
  // Only the lab's temporary origin file can opt into the offline exercise.
  requireActive(!Object.hasOwn(adapter, 'acceptance') && !Object.hasOwn(adapter, 'orders'), 'SCOPE_DENIED');
  requireActive(!(acceptance && pilot), 'SCOPE_DENIED');
  const review = origins.review;
  if (review !== undefined) {
    requireActive(!pilot && !acceptance && review?.site === site && typeof review.dated === 'boolean', 'SCOPE_DENIED');
    allowDate = review.dated;
    ui('date').disabled = !allowDate;
  }
  scoped = acceptance || ((pilot || !!review) && site === 'ppm');
  orders = (pilot || !!review) && site === 'erp';
  if (orders) {
    requireActive(typeof globalThis.SoduWorkSelection?.acceptsOrders === 'function', 'SCOPE_DENIED');
    adapter = { ...adapter, orders: true };
  }
  if (scoped) {
    requireActive(site === 'ppm' && adapter.path === '/ppm.html' &&
      typeof globalThis.SoduWorkSelection?.accepts === 'function', 'SCOPE_DENIED');
    adapter = { ...adapter, acceptance: true };
  }
  tabId = tab.id;
  url = tab.url;
  chrome.tabs.onUpdated.addListener((id, change) => {
    if (id === tabId && (change.url || change.status === 'loading')) finish('STALE_BINDING');
  });
  chrome.tabs.onRemoved.addListener(id => { if (id === tabId) finish('STALE_BINDING'); });
  chrome.tabs.onActivated.addListener(info => {
    if (info.windowId === tab.windowId && info.tabId !== tabId) finish('STALE_BINDING');
  });
  // Pin the top document before displaying the picker. No cell reads yet.
  const eligible = await inject({
    func: target => location.href === target && !document.querySelector(
      '[data-login], form, input, textarea, [autocomplete], [contenteditable], [role="textbox"]'),
    args: [url]
  });
  requireActive(eligible === true, 'AUTH_REQUIRED');
  ui('title').textContent = site.toUpperCase() + ' · ' + adapter.label;
  ui('origin').textContent = origins[site] + ' · 合成站点';
  ui('status').textContent = adapter.columns.status;
  ui('dateLabel').textContent = adapter.columns.date;
  if (scoped || orders) {
    ui('fieldNotice').textContent = '示例周为 2026 年 12 月 14 日至 20 日。编号用于本机去重和核对可见范围，标题和个人信息列不参与。';
    if (!pilot) ui('confirm').textContent = '本机汇总';
  }
  if (!allowDate) ui('fieldNotice').textContent = '此适配仅允许统计状态，不读取日期。编号用于本机核对。';
  if (pilot) ui('notice').textContent = pilotNotice;
  render('select', '');
}

async function read(initial = false) {
  const view = await inject({
    func: (recipe, columns, key, start) => globalThis.readView(recipe, columns, key, start),
    args: [adapter, fields, viewKey, initial]
  });
  requireActive(view?.ok === true, view?.code || 'UNAVAILABLE');
  if (scoped) {
    requireActive(globalThis.SoduWorkSelection.accepts(
      view.subject, view.selection, view.rows, view.partial, fields.length === 2
    ) === true, 'SCOPE_DENIED');
  }
  if (orders) requireActive(globalThis.SoduWorkSelection.acceptsOrders(
    view.subject, view.rows, view.partial, fields.length === 2
  ) === true, 'SCOPE_DENIED');
  return view;
}
async function unchanged() {
  const current = await read();
  requireActive(JSON.stringify(current) === JSON.stringify(snapshot));
}
function scopeText() {
  const note = snapshot.partial ? '仅含部分记录，另有分页' : '仅限所选记录';
  if (scoped) {
    const { product, filter, page } = snapshot.selection;
    const label = product === 'atlas' ? '星图' : '新星';
    const status = filter === 'all' ? '所有状态' : '待处理和处理中';
    return '合成账号 ' + snapshot.subject + '　产品 · ' + label + '　第 ' + page + ' 页\n状态 · ' + status +
      '\n本页 ' + snapshot.rows.length + ' 条 · ' + note;
  }
  return '合成账号 ' + snapshot.subject + ' · 本页 ' + snapshot.rows.length + ' 条\n' + note;
}
async function preview() {
  requireActive(allowDate || !ui('date').checked, 'SCOPE_DENIED');
  fields = ui('date').checked ? ['status', 'date'] : ['status'];
  render('busy', '正在本机核对可见字段…');
  await inject({ files: (scoped || orders) ? ['selection.js', 'reader.js'] : ['reader.js'] });
  const view = await read(true);
  requireActive(true);
  snapshot = view;
  const selected = fields.map(key => adapter.columns[key]).join('、');
  const localNotice = (scoped || orders)
    ? '编号用于本机去重和核对可见范围。仅在本机汇总，关闭即清除，不发送给模型。'
    : '编号仅用于本机去重。确认后由本机程序汇总，关闭即清除预览，不发送给模型。';
  render('preview', {
    scope: scopeText(), title: selected,
    entries: view.rows.map((row, i) => [row.date || '第 ' + (i + 1) + ' 条', row.status]),
    note: pilot ? pilotNotice : localNotice
  });
  ui('summary').focus();
}

function transport(frame) {
  requireActive(true);
  return new Promise((resolve, reject) => {
    const connection = port;
    function cleanup() {
      abortExchange = undefined;
      connection.onMessage.removeListener(reply);
      connection.onDisconnect.removeListener(disconnect);
    }
    function disconnect() {
      void chrome.runtime.lastError;
      cleanup();
      reject(new Error('UNAVAILABLE'));
    }
    function reply(message) {
      cleanup();
      resolve(message);
    }
    abortExchange = disconnect;
    connection.onDisconnect.addListener(disconnect);
    connection.onMessage.addListener(reply);
    try { connection.postMessage(frame); } catch { disconnect(); }
  });
}
async function exchange(request) {
  requireActive(true);
  const session = channel;
  const packet = await session.seal(request);
  // The account can change while WebCrypto prepares a frame. Verify again
  // before even the local native process receives the selected records.
  await unchanged();
  requireActive(true);
  if (request.op === 'deliver') {
    ui('cancel').disabled = true;
    ui('notice').textContent = '正在交给本机桌面端。你仍可在桌面端拒绝交给模型。';
  }
  const response = await session.open(await transport(packet));
  requireActive(response?.ok === true, response?.code || 'UNAVAILABLE');
  return response;
}
function checkedCounts(group, rows) {
  const counts = adapter.statuses.map(key => [key, rows.filter(r => r.status === key).length]).filter(([, n]) => n);
  requireActive(group.observedRows === rows.length && Object.keys(group.counts).length === counts.length &&
    counts.every(([key, n]) => group.counts[key] === n), 'RESULT_MISMATCH');
  return counts;
}
function summary(result) {
  requireActive(result?.coverage === 'selection' && result.partial === snapshot.partial &&
    result.observedRows === snapshot.rows.length && !!result.period === (fields.length === 2), 'RESULT_MISMATCH');
  const group = result.period || result;
  const rows = result.period
    ? snapshot.rows.filter(r => r.date >= '2026-12-14' && r.date < '2026-12-21') : snapshot.rows;
  requireActive(!result.period || (group.from === '2026-12-14' && group.until === '2026-12-21'), 'RESULT_MISMATCH');
  if (result.period) checkedCounts(result, snapshot.rows);
  const counts = checkedCounts(group, rows);
  const period = result.period ? '12 月 14 至 20 日' : '本次所选';
  if (site === 'ppm') {
    const active = (group.counts['待处理'] || 0) + (group.counts['处理中'] || 0);
    return {
      scope: scopeText(), title: (result.period ? '发现日期 ' : '') + period + ' · ' + rows.length + ' 条',
      entries: counts,
      note: '仅统计本次所选记录，其中待处理和处理中合计 ' + active + ' 条。'
    };
  }
  const pending = group.counts['待审批'] || 0;
  return {
    scope: scopeText(), title: period + ' · ' + rows.length + ' 条',
    entries: counts,
    note: '其中当前待审批 ' + pending + ' 条。仅统计本次共享的采购订单。'
  };
}
async function confirm() {
  render('sending', '正在核对账号与本轮授权…');
  clearTimeout(timer);
  deadline = Math.min(deadline, Date.now() + 15000);
  requireActive(true);
  timer = setTimeout(() => finish('REF_EXPIRED'), deadline - Date.now());
  await unchanged();
  requireActive(true);
  port = chrome.runtime.connectNative('com.soduwork.browser_p0');
  const session = await connectChannel('extension', pilot, transport);
  requireActive(true);
  channel = session;
  await unchanged();
  const { challenge } = await exchange({
    op: 'begin', site, origin: new URL(url).origin, documentId,
    subject: snapshot.subject, fields, stamp: snapshot.stamp,
    ...(scoped ? { selection: snapshot.selection } : {})
  });
  await unchanged();
  const { receipt } = await exchange({ op: 'prepare', challenge, view: snapshot });
  await unchanged();
  const { result, ticket } = await exchange({ op: 'commit', receipt });
  await unchanged();
  const display = summary(result);
  if (pilot) {
    requireActive(typeof ticket === 'string' && /^[\w-]{43}$/.test(ticket), 'RESULT_MISMATCH');
    await exchange({ op: 'deliver', ticket });
    display.note += ' 汇总已交给本机桌面端。交给当前对话模型前还需单独确认。';
  }
  finish('done', display);
}

ui('preview').onclick = e => { if (e.isTrusted && state() === 'select') preview().catch(fail); };
ui('confirm').onclick = e => { if (e.isTrusted && state() === 'preview') confirm().catch(fail); };
ui('cancel').onclick = e => {
  if (!e.isTrusted) return;
  if (ended) window.close();
  else finish('CANCELLED');
};
window.addEventListener('pagehide', () => finish('CANCELLED'), { once: true });
timer = setTimeout(() => finish('REF_EXPIRED'), 120000);
init().catch(fail);
