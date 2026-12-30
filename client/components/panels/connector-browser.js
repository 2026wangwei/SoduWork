/* A local-only guide to the two bundled examples. Approval stays in the
   extension and the native desktop dialog, never in this renderer. */
(function (global) {
  'use strict';

  const t = text => global.SoduWorkI18n?.translateText?.(text) || text;
  const examples = {
    ppm: {
      title: 'PPM 缺陷', fields: '状态，可选发现日期',
      question: '请用 #webppm 统计所选页的缺陷状态分布。',
    },
    erp: {
      title: 'ERP 采购', fields: '审批状态，可选申请日期',
      question: '请用 #weberp 统计所选页的采购单审批状态。',
    },
  };
  function valid(items) {
    return Array.isArray(items) && items.length === 2 && Object.keys(examples).every((site, index) => {
      const row = items[index];
      return row?.site === site && typeof row.configured === 'boolean' &&
        (row.subject === null ? !Object.hasOwn(row, 'ticket') :
          ['A', 'B'].includes(row.subject) && typeof row.ticket === 'string' && row.ticket.length === 36);
    });
  }

  function open(directory) {
    if (!directory.isCurrent() || !global.soduWorkAPI?.connectorBrowserEnabled) return;
    const ctx = directory.editorContext();
    const owner = ctx.api.taskStorageKey('ops');
    if (!owner) return;
    const layer = ctx.openModal(t('从网页连接'), t('仅限本机合成页面 · Pi 普通对话'),
      '<div class="connector-web">' +
        '<div class="connector-web-sites" role="group" aria-label="选择演示站点"></div>' +
        '<div data-web-info hidden>' +
          '<div class="connector-web-row"><span data-web-subject></span>' +
            '<button type="button" class="sw-btn" data-web-forget hidden>忘记绑定</button></div>' +
          '<div class="connector-web-row"><span>本机统计字段</span><b data-web-fields></b></div>' +
          '<section><b>在 Pi 普通对话中提问</b><p data-web-question></p>' +
            '<ol><li>在测试浏览器中选择合成账号，打开 SoduWork 扩展，核对所选页并确认。</li>' +
            '<li>回到桌面核对汇总和接收模型。每轮单独同意，可选择在本机加密记住账号。</li></ol></section>' +
          '<aside>仅共享汇总、分页和日期范围。云端模型可能接收结果，请勿输入真实凭据。</aside>' +
        '</div><div role="status" aria-live="polite" data-web-message></div>' +
      '</div>',
      '<button type="button" class="sw-btn" data-web-refresh>刷新状态</button>' +
      '<button type="button" class="sw-btn push" data-web-close>关闭</button>' +
      '<button type="button" class="sw-btn sw-btn-primary" data-web-copy disabled>复制提问</button>');
    const panel = layer.querySelector('.connector-web');
    const revision = ctx.viewRevision();
    const live = () => directory.isCurrent() && ctx.api.taskStorageKey('ops') === owner &&
      ctx.viewRevision() === revision && panel.isConnected && !layer.hidden;
    const info = panel.querySelector('[data-web-info]');
    const message = panel.querySelector('[data-web-message]');
    const forget = panel.querySelector('[data-web-forget]');
    const question = panel.querySelector('[data-web-question]');
    const sites = panel.querySelector('.connector-web-sites');
    const refresh = layer.querySelector('[data-web-refresh]');
    const copy = layer.querySelector('[data-web-copy]');
    const close = layer.querySelector('[data-web-close]');
    let rows, selected = 0, busy = false;

    function select(index) {
      if (!live() || busy || !rows) return;
      selected = index;
      const row = rows[index], example = examples[row.site];
      for (const [i, button] of [...sites.children].entries())
        button.setAttribute('aria-pressed', String(index === i));
      panel.querySelector('[data-web-subject]').textContent = row.subject ?
        t('本机已记住合成账号') + ' ' + row.subject : t('本机未记住账号');
      panel.querySelector('[data-web-fields]').textContent = t(example.fields);
      forget.hidden = !row.subject;
      question.textContent = example.question;
      copy.disabled = !row.configured;
      message.textContent = t(row.configured ? '发起时会再次核对当前模型和提供商。' :
        '此站点尚未配置允许的模型，请联系试点管理员。');
      info.hidden = false;
    }

    async function request(action, input = {}) {
      try { return await ctx.api.connectorDefinitions(action, input); }
      catch { return { ok: false }; }
    }

    async function load(remove) {
      if (busy || !live()) return;
      const ticket = remove && rows?.[selected]?.ticket;
      if (remove && !ticket) return;
      busy = refresh.disabled = forget.disabled = copy.disabled = true;
      sites.setAttribute('aria-busy', 'true');
      for (const button of sites.children) button.disabled = true;
      message.textContent = t(remove ? '等待本机确认…' : '正在核对本机绑定…');
      const result = remove && await request('browserForget', { ticket });
      if (!live()) return;
      const status = await request('browserStatus');
      if (!live()) return;
      busy = refresh.disabled = forget.disabled = false;
      sites.removeAttribute('aria-busy');
      sites.replaceChildren();
      rows = null;
      info.hidden = true;
      if (status?.ok !== true || !valid(status.items)) {
        panel.querySelector('[data-web-subject]').textContent = '';
        let failure = '无法核对网页连接，请刷新后重试。';
        if (status?.code === 'DISABLED') failure = '网页读取试点未开启，请检查桌面插件和只读开关。';
        if (status?.code === 'STORAGE_UNAVAILABLE') failure = '无法核对绑定，请解锁系统密钥库后刷新。';
        message.textContent = t(failure);
        return;
      }
      rows = status.items;
      rows.forEach(({ site, configured }, index) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'sw-btn';
        button.dataset.webSite = site;
        button.textContent = t(examples[site].title);
        const state = document.createElement('span');
        state.textContent = t(configured ? '已配置模型' : '待配置模型');
        button.append(state);
        button.onclick = () => select(index);
        sites.append(button);
      });
      select(selected);
      if (remove) {
        if (result?.ok === true && rows[selected].subject === null)
          message.textContent = t('已忘记本机绑定。已发送的聊天记录会保留。');
        else if (result?.code !== 'CANCELLED')
          message.textContent = t('绑定未能移除，请核对刷新后的状态。');
        (forget.hidden ? sites.children[selected] : forget).focus();
      }
    }

    layer.connectorDirectoryCleanup = () => {
      rows = null;
      refresh.onclick = close.onclick = copy.onclick = null;
      panel.replaceChildren();
    };
    close.onclick = () => ctx.closeModal();
    refresh.onclick = () => load(false);
    forget.onclick = () => load(true);
    copy.onclick = async () => {
      if (!live() || busy || !rows?.[selected]?.configured) return;
      const before = rows, index = selected;
      let copied = false;
      try { await navigator.clipboard.writeText(examples[rows[index].site].question); copied = true; }
      catch { /* The example remains selectable if clipboard access is blocked. */ }
      if (live() && rows === before && selected === index && !busy)
        message.textContent = t(copied ? '已复制。请粘贴到 Pi 普通对话中发送。' : '无法访问剪贴板，请手动选择并复制示例。');
    };
    void load(false);
  }

  function mount(actions, context) {
    if (global.soduWorkAPI?.connectorBrowserEnabled !== true ||
        global.soduWorkAPI.runtimeForm?.() !== 'local-code') return;
    const web = document.createElement('button');
    web.type = 'button';
    web.className = 'sw-btn';
    web.dataset.connectorBrowser = '';
    web.textContent = t('从网页连接');
    web.setAttribute('aria-haspopup', 'dialog');
    web.onclick = () => open(context());
    actions.querySelector('.cap-add-wrap')?.before(web);
  }
  global.SoduWorkConnectorBrowser = { mount };
})(window);
