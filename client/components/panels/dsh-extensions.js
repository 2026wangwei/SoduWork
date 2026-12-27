/* Mounted only by the desktop capability dialog. Package code, network access and
   install decisions stay in the main process. Never treat index data as UI. */
(function (global) {
  'use strict';
  const pageSize = 20;
  const defaultIndex = 'https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json';

  function indexUrl(input) {
    let url;
    try { url = new URL(input.trim()); } catch { return null; }
    if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search) return null;
    return url.href;
  }

  function mount(root, runtime, api, escape) {
    const layer = root.closest('#capModalLayer');
    const active = () => root.isConnected && !layer.hidden;
    const locale = () => global.SoduWorkI18n?.getLocale?.() || 'zh-CN';
    const value = text => '<bdi data-user-content>' + escape(String(text ?? '').replace(/[\u202a-\u202e\u2066-\u2069]/g, '')) + '</bdi>';
    let status, page, source = '', query = '', offset = 0, tab = 'installed', pending = false, removing = -1;
    const button = (action, label, variant = '', disabled = false, attrs = '') =>
      '<button type="button" class="sw-btn ' + variant + '" data-dsh="' + action + '"' +
      (disabled ? ' disabled' : '') + attrs + '>' + label + '</button>';
    const origin = source => source?.type === 'git'
      ? 'Git · ' + [source.url, source.commit, source.path].filter(Boolean).map(value).join(' · ')
      : 'npm · ' + (source?.registry ? value(source.registry) : '<span>pnpm 配置的默认源</span>');
    root.innerHTML = '<div class="dsh-bar"></div><div class="dsh-controls"></div>' +
      '<div class="dsh-feedback" aria-live="polite" role="status"></div><div class="dsh-scroll"></div><div class="dsh-pager"></div>';
    const bar = root.querySelector('.dsh-bar'), controls = root.querySelector('.dsh-controls');
    const feedback = root.querySelector('.dsh-feedback'), scroll = root.querySelector('.dsh-scroll');
    const pager = root.querySelector('.dsh-pager');

    function renderInstalled() {
      const rows = status.installed.map((item, i) => {
        const actions = removing === i
          ? '<span>确认卸载？</span>' + button('cancel', '取消') + button('remove', '确认卸载')
          : button('toggle', item.enabled ? '停用' : '启用', item.enabled ? '' : 'sw-btn-subtle', status.running) +
            button('review', '卸载', '', status.running);
        return '<article data-row="' + i + '"><div><b>' + value(item.name) + '</b><div class="dsh-meta">' +
          value(item.version) + ' · <span>' + (item.enabled ? '已启用' : '已停用') +
          '</span></div></div><div class="dsh-actions">' + actions + '</div></article>';
      }).join('');
      const tools = status.tools || [];
      const toolSummary = tools.length ? '<details><summary><span>已注册工具</span> · ' + tools.length + '</summary>' +
        tools.map(t => '<div class="dsh-meta">' + value(t.name) + ' ' + value(t.description) + '</div>').join('') + '</details>'
        : status.running ? '<div class="dsh-meta">扩展已运行，未提供兼容的会话工具。</div>' : '';
      scroll.innerHTML = toolSummary +
        (rows || '<div class="dsh-empty"><b>尚未安装 DSH 扩展</b><span>从市场选择可信扩展，安装后再启用。</span>' +
          button('discover', '浏览扩展', 'sw-btn-subtle') + '</div>');
    }

    function renderMarket() {
      controls.innerHTML = '<form data-form="source"><label for="dshSource">索引地址</label>' +
        '<input id="dshSource" type="url" required maxlength="2048" spellcheck="false" autocomplete="off">' +
        '<button class="sw-btn" type="submit">刷新索引</button></form>';
      controls.querySelector('#dshSource').value = source;
      if (!page) {
        scroll.innerHTML = '<div class="dsh-empty"><b>连接 DSH 市场</b>' +
          '<span>填写可信的 HTTPS 索引地址，点击刷新索引加载扩展。</span></div>';
        return;
      }
      controls.insertAdjacentHTML('beforeend', '<form data-form="search"><input id="dshQuery" type="search" ' +
        'aria-label="搜索扩展" placeholder="搜索扩展" maxlength="120" autocomplete="off">' +
        '<button type="submit" class="sw-btn sw-btn-subtle">搜索</button></form>');
      controls.querySelector('#dshQuery').value = query;
      const installed = new Map(status.installed.map(p => [p.name, p]));
      scroll.innerHTML = page.items.map((item, i) => {
        const current = installed.get(item.name);
        const change = current && current.version !== item.version;
        const action = current && !change ? button('installed', '已安装') :
          change && current.enabled ? button('installed', '先停用再更换') :
          button('install', !item.compatible ? '版本不兼容' : change ? '更换版本' : '安装',
            'sw-btn-subtle', !item.compatible || status.running);
        return '<article data-row="' + i + '"><div><b>' + value(item.title || item.name) + '</b>' +
          '<div class="dsh-meta">' + (item.title && item.title !== item.name ? value(item.name) + ' · ' : '') + value(item.version) +
          (item.engines?.dsh ? ' · DSH ' + value(item.engines.dsh) : '') +
          (change ? ' · <span>已安装</span> ' + value(current.version) : '') + '</div>' +
          (item.description ? '<p>' + value(item.description) + '</p>' : '') +
          '<div class="dsh-meta">' + origin(item.source) + '</div></div>' + action + '</article>';
      }).join('') || '<div class="dsh-empty">没有匹配的扩展</div>';
      pager.innerHTML = '<span class="dsh-meta">' + value(page.title) + '</span><span>' +
        (page.total ? offset + 1 + '–' + (offset + page.items.length) : '0') + ' / ' + page.total + '</span>' +
        button('previous', '上一页', '', offset === 0) +
        button('next', '下一页', '', offset + page.items.length >= page.total);
    }

    function render() {
      controls.replaceChildren(); pager.replaceChildren();
      scroll.hidden = pager.hidden = false;
      if (!status?.available) {
        bar.replaceChildren(); runtime.replaceChildren();
        scroll.innerHTML = '<div class="dsh-empty"><span>' + (status ? '请先在本机安装兼容版本的 DSH。' : '无法读取扩展状态。') +
          '</span>' + button('retry', '重试') + '</div>';
        return;
      }
      const selected = key => ' aria-pressed="' + (tab === key) + '"';
      bar.innerHTML = button('installed', '<span>已安装</span> · ' + status.installed.length, '', false, selected('installed')) +
        button('discover', '发现扩展', '', false, selected('discover')) +
        '<span class="dsh-meta">DSH ' + value(status.version) + '</span>' +
        (tab === 'installed' ? button('retry', '刷新状态') : '');
      if (tab === 'installed') renderInstalled(); else renderMarket();
      runtime.innerHTML = '<span>' + (status.running ? '运行中，请先停止再更改扩展。' :
        '仅运行可信扩展。原生代码可能访问本机文件和网络。') + '</span>' +
        (status.running ? button('stop', '停止运行') : button('start', '运行已启用的扩展', 'sw-btn-primary',
          !status.installed.some(p => p.enabled)));
    }

    async function request(action, payload = {}) {
      const result = await api.request(action, payload);
      if (!result?.ok) throw new Error(result?.error || '请求失败');
      return result.data;
    }

    async function search(text, start) {
      const result = await request('search', { query: text, offset: start, limit: pageSize, locale: locale() });
      if (result.source) source = result.source;
      page = result; query = text; offset = start;
    }

    async function run(action, index, input) {
      if (pending || !active()) return;
      pending = true;
      feedback.textContent = '';
      const top = scroll.scrollTop;
      const preserve = ['toggle', 'review', 'cancel', 'remove'].includes(action);
      const progress = ['start', 'stop', 'refresh', 'install', 'remove', 'retry', 'toggle'].includes(action);
      if (progress) feedback.textContent = action === 'refresh' ? '正在加载索引…' : '处理中…';
      root.setAttribute('aria-busy', 'true');
      let focus = action;
      try {
        if (action === 'retry') {
          status = await request('status');
          source = status.source || defaultIndex;
          tab = status.installed.length || status.running ? 'installed' : 'discover';
          page = null;
          if (tab === 'discover' && status.revision) await search('', 0);
        } else if (action === 'installed' || action === 'discover') {
          tab = action;
          if (tab === 'discover' && !page && status.revision) await search('', 0);
        } else if (action === 'refresh') {
          const url = indexUrl(input);
          if (!url) throw Error('请使用不含账号、密码、参数或片段的 HTTPS 索引地址。');
          page = null;
          source = url;
          page = await request('refresh', { source, locale: locale() });
          if (page.source) source = page.source;
          query = ''; offset = 0;
        } else if (action === 'search') {
          await search(input.trim(), 0);
        } else if (action === 'next' || action === 'previous') {
          await search(query, offset + (action === 'next' ? pageSize : -pageSize));
        } else if (action === 'review' || action === 'cancel') {
          focus = action === 'review' ? 'cancel' : 'review';
        } else {
          if (action === 'install') {
            const item = page.items[index];
            if (!item.compatible || status.running) return;
            // The native confirmation resolves the exact package from the pinned index.
            await request('install', { name: item.name, version: item.version, revision: page.revision });
            tab = 'installed'; focus = 'installed';
          } else if (action === 'toggle' || action === 'remove') {
            const item = status.installed[index];
            if (action === 'toggle') await request('enable', { name: item.name, enabled: !item.enabled });
            else if (removing === index) { await request('remove', { name: item.name }); focus = 'installed'; }
          } else if (action === 'start' || action === 'stop') {
            await request(action);
            focus = action === 'start' ? 'stop' : 'start';
          } else return;
          status = await request('status');
        }
        feedback.textContent = '';
      } catch (error) {
        feedback.textContent = error.message || '请求失败';
      } finally {
        pending = false;
        removing = action === 'review' ? index : -1;
        if (active()) {
          const restore = root.contains(document.activeElement) || runtime.contains(document.activeElement);
          root.removeAttribute('aria-busy');
          render();
          scroll.scrollTop = preserve ? top : 0;
          if (restore) {
            const target = action === 'search' ? controls.querySelector('#dshQuery') :
              action === 'refresh' ? controls.querySelector('#dshSource') :
                layer.querySelector((preserve && focus !== 'installed' ? '[data-row="' + index + '"] ' : '') +
                  '[data-dsh="' + focus + '"]:enabled');
            (target || bar.querySelector('[aria-pressed="true"]') || layer.querySelector('#capModalClose')).focus({ preventScroll: true });
          }
        }
      }
    }

    function click(event) {
      const el = event.target.closest('[data-dsh]');
      if (el && !el.disabled) run(el.dataset.dsh, Number(el.closest('[data-row]')?.dataset.row));
    }
    root.addEventListener('click', click);
    runtime.addEventListener('click', click);
    controls.addEventListener('submit', event => {
      event.preventDefault();
      run(event.target.dataset.form === 'source' ? 'refresh' : 'search', null, event.target.querySelector('input').value);
    });
    // Never leave install buttons bound to a different index than the visible URL.
    controls.addEventListener('input', event => {
      if (event.target.id !== 'dshSource') return;
      const dirty = event.target.value !== source;
      scroll.hidden = pager.hidden = dirty;
      const searchForm = controls.querySelector('[data-form="search"]');
      if (searchForm) searchForm.hidden = dirty;
    });
    return run('retry');
  }

  global.SoduWorkDshExtensions = { mount };
})(globalThis);
