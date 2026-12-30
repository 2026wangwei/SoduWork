'use strict';

const { connectionScope } = require('../platform-connections/runtime.cjs');
const { cachedIdentity } = require('../conversation/requirement-context');
const { explicitSlots, intent } = require('./read-index.cjs');
const { validateSummary, openBrowserReader, summaryLabels } = require('./browser-reader.cjs');
const { limits } = require('./read-session.cjs');
const { create: createPins } = require('./browser-pins.cjs');

const service = 'soduWorkBrowserReads';
const sites = { webppm: 'ppm', weberp: 'erp' };
const denied = () => ({ code: 'SCOPE_DENIED' });
const fail = () => { throw Error('SCOPE_DENIED'); };
const enabled = () => process.env.SODUWORK_BROWSER_READS === '1';

// Explicit pilot tags never trigger a legacy credential resolver, including
// when the user's text is ineligible or the plugin is being replaced.
function request(text) {
  const tags = explicitSlots(text);
  const tag = tags.find(name => Object.hasOwn(sites, name));
  if (!tag) return;
  // The original chat prompt also goes to the model. Reject common login
  // fields after the same normalization used to recognize explicit slots.
  const input = intent(text)?.text;
  if (tags.length !== 1 || !input ||
      /(?:https?:\s*\/\/|账号|帐号|用户名|密码|口令|验证码|动态码|密钥|令牌|cookie|password|bearer|token|passcode|account|user[\s_-]*name|otp|mfa|2fa|verification[\s_-]*code)/.test(input))
    return denied();
  return { site: sites[tag] };
}

// A local pilot operator must explicitly enable each site. No receipt can
// grant a model access to individual records. Unknown policies fail closed.
function policies(site) {
  if (!enabled() || !['ppm', 'erp'].includes(site)) return [];
  try {
    const rules = JSON.parse(process.env.SODUWORK_BROWSER_MODEL_POLICY || '[]');
    const name = text => typeof text === 'string' && text.length <= 160 && !/[\p{C}]/u.test(text);
    if (Array.isArray(rules) && rules.length <= 32 && rules.every(rule =>
      rule && Object.keys(rule).sort().join(',') === 'model,provider,site' &&
      ['ppm', 'erp'].includes(rule.site) && name(rule.model) && rule.model.trim() && name(rule.provider)))
      return rules.filter(rule => rule.site === site);
  } catch { /* Invalid configuration denies all recipients. */ }
  return [];
}

function configured(site) {
  return policies(site).length > 0;
}

function permits(site, model, provider) {
  return policies(site).some(rule => rule.model === model && rule.provider === provider);
}

function review(site, subject, result, model, provider) {
  const group = result.period || result;
  const { statuses, date } = summaryLabels(site);
  const period = result.period ? date + ' 2026 年 12 月 14 至 20 日' : '本次所选';
  const paging = result.partial ? '仅含部分记录，另有分页' : '仅限所选记录，无法确认全量';
  return [
    site.toUpperCase() + ' · 合成账号 ' + subject + '（账号仅供本机核对）',
    period + ' · ' + group.observedRows + ' 条 · ' + paging,
    statuses.map(k => k + ' ' + (group.counts[k] || 0)).join('　'),
    '',
    '当前 Pi 对话模型 · ' + model + (provider ? '（' + provider + '）' : ''),
    '本轮提问会发送给模型。网页工具仅提供上述统计、日期范围和分页标记。模型可能由云端提供，结果可能进入历史记录和后续对话。',
    '网页工具不提供账号、页面地址、编号、原始记录或登录凭据。请勿在提问中填写这些信息。'
  ].join('\n');
}

function create({ app, safeStorage, identityOf = cachedIdentity, dialog, collect,
  signal, allowed = permits, now = Date.now, audit }) {
  const pins = createPins({ app, safeStorage, identityOf });
  const active = new Set();
  const busy = new Set();
  let closed = false;

  async function open({ owner, site, model, provider = '', sessionId, turnId, window, current, signal: login }) {
    if (closed || busy.has(owner) || !window || !['ppm', 'erp'].includes(site) ||
        typeof model !== 'string' || !model.trim() || !(login instanceof AbortSignal) ||
        [model, provider].some(name => typeof name !== 'string' || name.length > 160 || /[\p{C}]/u.test(name)))
      return denied();
    const controller = new AbortController();
    const expires = now() + limits.turnMs;
    const lifetime = AbortSignal.any([signal, login, controller.signal, AbortSignal.timeout(limits.turnMs)]);
    const revoke = () => controller.abort();
    let prior, granted = false;
    function valid() {
      try {
        return !closed && !lifetime.aborted && now() < expires && !window.isDestroyed() &&
          allowed(site, model, provider) === true && current() === true && connectionScope(identityOf(app)) === owner;
      } catch { return false; }
    }
    function guard() { if (!valid()) fail(); }
    function pinned() {
      try { return valid() && pins.read(owner, site).generation === prior.generation; }
      catch { return false; }
    }
    // A late modal response cannot complete a cancelled or switched turn.
    async function wait(start) {
      guard();
      let abort;
      const cancelled = new Promise((_, reject) => {
        abort = () => reject(Error('SCOPE_DENIED'));
        lifetime.addEventListener('abort', abort, { once: true });
      });
      try {
        const value = await Promise.race([start(), cancelled]);
        guard();
        return value;
      } finally { lifetime.removeEventListener('abort', abort); }
    }
    const ask = options => wait(() => dialog.showMessageBox(window, {
      type: 'question', defaultId: 0, cancelId: 0, noLink: true, signal: lifetime, ...options
    }));
    busy.add(owner);
    active.add(revoke);
    // The turn may be stopped or detached without an account logout.
    const watch = setInterval(() => { if (!valid() || (prior && !pinned())) revoke(); }, 250);
    watch.unref();
    lifetime.addEventListener('abort', () => active.delete(revoke), { once: true });
    try {
      guard();
      prior = pins.read(owner, site);
      const label = site.toUpperCase();
      const initial = await ask({
        message: '打开 ' + label + ' 网页共享验证页？',
        detail: [
          '本次仅使用合成演示数据。请勿输入真实账号或密码。',
          '选择模拟账号后，请从浏览器扩展菜单打开 SoduWork，预览后确认。本轮限时两分钟，关闭测试浏览器可取消。',
          prior.subject ? '本机已绑定合成账号 ' + prior.subject + '。忘记绑定会结束本轮。' : '尚未记住账号。',
          '给模型的统计还需单独确认。'
        ].join('\n'),
        buttons: ['取消', '打开验证页', ...(prior.subject ? ['忘记绑定'] : [])],
      });
      if (initial.response === 2 && prior.subject) {
        pins.save(owner, site, null, prior, guard);
        return denied();
      }
      if (initial.response !== 1 || !pinned()) return denied();
      const delivery = await wait(() => collect({ site, signal: lifetime }));
      if (!delivery || Object.keys(delivery).sort().join(',') !== 'result,site,subject' ||
          delivery.site !== site || !['A', 'B'].includes(delivery.subject) || !pinned()) return denied();
      const subject = delivery.subject;
      if (prior.subject && prior.subject !== subject) {
        await ask({ type: 'warning', message: '账号与本机绑定不符，已停止共享。',
          detail: '请切回已绑定的账号。若需更换，请重新发起并选择「忘记绑定」。', buttons: ['关闭'] });
        return denied();
      }
      const result = validateSummary(site, delivery.result);
      const decision = await ask({
        message: '仅向本轮对话模型提供这份汇总？',
        detail: review(site, subject, result, model, provider),
        buttons: ['不发送', '仅本轮允许'],
        ...(!prior.subject ? { checkboxLabel: '在本机加密记住此账号，今后仍需逐轮确认', checkboxChecked: false } : {}),
      });
      if (decision.response !== 1 || !pinned()) return denied();
      if (!prior.subject && decision.checkboxChecked === true)
        prior = pins.save(owner, site, subject, prior, guard);
      if (!pinned()) return denied();
      const grant = openBrowserReader({ site, result, owner, sessionId, turnId, current: pinned,
        signal: lifetime, expires, now, audit });
      if (!grant.reader) return denied();
      granted = true;
      return { reader: grant.reader, cleanup() { revoke(); grant.cleanup(); } };
    } catch { return denied(); }
    finally {
      clearInterval(watch);
      busy.delete(owner);
      if (!granted) { active.delete(revoke); revoke(); }
    }
  }

  return { open, close() { closed = true; for (const stop of active) stop(); active.clear(); } };
}

function install(plugins, deps, readsEnabled) {
  if (!enabled() || deps.app.isPackaged || process.platform === 'win32') return;
  plugins.register({ id: 'connector-browser-reads', version: '1.0.0', apiVersion: 1,
    required: ['soduWorkConnectorReads'], enabledByDefault: true }, (ctx, _config, signal) => {
    const pilot = create({
      ...deps, signal,
      allowed: (site, model, provider) => readsEnabled() && permits(site, model, provider),
      async collect(input) {
        if (deps.browserCollect) return deps.browserCollect(input);
        // Only a source-tree pilot can launch the two bundled local fixtures.
        const lab = await import('../../../tools/contracts/browser-access/pilot.mjs');
        return lab.collect(input);
      }
    });
    ctx.on('dispose', () => pilot.close());
    ctx.provide(service);
    ctx.set(service, Object.freeze({ open: pilot.open }));
  });
}

module.exports = { create, install, request, permits, configured, service };
