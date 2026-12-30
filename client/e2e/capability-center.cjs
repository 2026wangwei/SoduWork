'use strict';

// Exercise live appearance changes in the real workspace, without a Hub or an account.
const electron = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { fileURLToPath } = require('node:url');

if (typeof electron === 'string') {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'soduwork-capability-'));
  try {
    const run = require('node:child_process').spawnSync(electron, [__filename, profile, process.argv[2] || profile],
      { env, stdio: 'inherit', timeout: 90000, windowsHide: true });
    process.exitCode = run.status ?? 1;
  } finally {
    fs.rmSync(profile, { recursive: true, force: true });
  }
} else {
  const { app, BrowserWindow, session, net } = electron;
  const out = process.argv[3], dir = path.join(__dirname, '..');
  const desk = path.join(dir, 'desk.html');
  const read = file => fs.readFileSync(path.join(dir, file), 'utf8');
  app.setPath('userData', process.argv[2]);
  app.disableHardwareAcceleration();
  app.dock?.hide();

  function populate(plugins) {
    const data = window.fixtureData;
    const offers = [
      ['深度研究', '检索多个来源，整理带引用的研究报告', 'research'],
      ['数据分析', '从表格中发现趋势和异常', 'office'],
      ['会议助手', '整理讨论结果和待办事项', 'office'],
      ['代码评审', '检查改动，定位潜在风险', 'dev'],
      ['文档翻译', '保留格式，翻译长文档', 'office'],
      ['竞品追踪', '汇总产品动态和定价变化', 'research'],
      ['测试助手', '生成测试用例和边界检查', 'dev'],
    ].map(([name, description, declaredCategory], i) => ({
      name, description, declaredCategory, installed: i === 2, marketPolicy: { featured: i === 0 },
      pluginId: 'example-' + i, scope: 'company', enabled: true, organizationWide: true, sourceKind: 'soduwork',
    }));
    // A local, muted WebP snapshot alongside a legacy URL-only recommendation.
    const cover = document.createElement('canvas');
    cover.width = 1200;
    cover.height = 500;
    const paint = cover.getContext('2d');
    const sky = paint.createLinearGradient(0, 0, 1200, 500);
    sky.addColorStop(0, '#edeaf8');
    sky.addColorStop(1, '#d7e6f1');
    paint.fillStyle = sky;
    paint.fillRect(0, 0, 1200, 500);
    [102, 160, 136, 224, 186, 302].forEach((height, i) => {
      paint.fillStyle = ['#988ac3', '#85a6b5'][i % 2];
      paint.beginPath();
      paint.roundRect(312 + i * 94, 364 - height, 64, height, 18);
      paint.fill();
    });
    offers[0].coverUrl = 'https://example.invalid/legacy.jpg';
    offers[1].marketPolicy = { featured: true, coverImage: cover.toDataURL('image/webp') };
    offers[3].marketPolicy = { featured: true };
    offers[2].marketPolicy = { featured: true, coverImage: 'data:image/webp;base64,AAAA' };
    data.pluginCatalog = { items: [...plugins, ...offers] };
    const skills = [
      ['会议纪要', '按负责人整理行动项和截止日期', 'personal'],
      ['前端设计', '生成界面和可复用组件', 'builtin'],
      ['文档排版', '统一长文档的标题和段落样式', 'builtin'],
      ['浏览器操作', '在网页上执行重复操作', 'local'],
      ['演示文稿', '把提纲转换为演示文稿', 'builtin'],
      ['测试驱动开发', '先写测试再完成实现', 'company'],
      ['系统化调试', '复现异常，逐步缩小问题范围', 'company'],
      ['销售复盘', '总结月度销售表现', 'personal'],
    ].map(([name, description, scope], i) => ({
      name, description, scope, enabled: i % 3 !== 1, portable: true, available: true,
      builtIn: scope === 'builtin', runtimeAvailable: true,
    }));
    data.capabilityCatalog.skills = skills;
    // More than seven entries make the connector library expandable.
    data.capabilityCatalog.mcpTemplates = [
      ['airtable', 'Airtable', '查看数据表和记录', '数据与表格'],
      ['asana', 'Asana', '查看项目和任务列表', '项目管理'],
      ['canva', 'Canva', '查看设计列表和导出状态', '设计'],
      ['figma', 'Figma', '读取设计文件和组件信息', '设计'],
      ['github', 'GitHub', '查询仓库、议题和合并请求', '研发'],
      ['gmail', 'Gmail', '检索邮件和会话', '办公'],
      ['notion', 'Notion', '搜索页面和数据库', '文档'],
      ['postgres', 'PostgreSQL', '查询数据表和视图', '数据库'],
      ['slack', 'Slack', '查看频道和消息', '协作'],
    ].map(([key, name, description, category]) => ({ key: 'connector-' + key, name, description, category, risk: 'read' }));
    data.capabilityCatalog.summary.mcpReady = true;
    data.refreshMySkills = data.capabilityCatalog;
    const connections = [
      ['figma', 'Figma', '设计', '产品组'],
      ['postgres', 'PostgreSQL', '财务', '生产库'],
      ['postgres', 'PostgreSQL', '财务', '测试库'],
      ['gmail', 'Gmail', '工作', '海外'],
      ['github', 'GitHub', '研发', '团队'],
    ];
    data.myMcpServers.personal = connections.map(([key, product, tag, alias], i) => ({
      name: product + ' · ' + alias, id: 'example-' + i, templateKey: 'connector-' + key, enabled: i !== 4,
      connectionState: i === 3 ? 'needs_auth' : 'verified', tags: [tag, alias], checkedAt: '2026-12-10T05:00:00Z',
    }));
    SoduWorkAPI.im = { catalog: async () => ({ available: false, connections: [] }) };
  }

  app.whenReady().then(async () => {
    fs.mkdirSync(out, { recursive: true });
    const plugins = require('../main/personal-plugins').catalog(app);
    const script = 'fixtureInstallApi();(' + populate.toString() + ')(' + JSON.stringify(plugins).replace(/</g, '\\u003c') + ');';
    const html = read('desk.html')
      .replace('<head>', '<head><script>' + read('e2e/fixtures/page-audit-api.js') + '</script>')
      .replace('<script src="desk-boot.js"></script>', '<script>' + script + '</script><script src="desk-boot.js"></script>');
    const profile = session.defaultSession;
    profile.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_request, next) => next({ cancel: true }));
    profile.protocol.handle('file', request => path.resolve(fileURLToPath(request.url)) === desk ?
      new Response(html, { headers: { 'Content-Type': 'text/html;charset=utf-8' } }) :
      net.fetch(request.url, { bypassCustomProtocolHandlers: true }));
    const win = new BrowserWindow({
      width: 1360, height: 940, useContentSize: true, frame: false, show: false,
      webPreferences: { offscreen: true, backgroundThrottling: false, contextIsolation: true, nodeIntegration: false },
    });
    const js = code => win.webContents.executeJavaScript(code, true);
    const delay = n => new Promise(resolve => setTimeout(resolve, n));
    const until = async (expr, attempts = 120) => {
      for (let i = 0; i < attempts; i++) {
        if (await js('Boolean(' + expr + ')')) return;
        await delay(40);
      }
      throw Error('Timeout: ' + expr + ' — ' + await js('document.querySelector("#capPanel")?.innerText.slice(0, 180)'));
    };
    const click = async selector => {
      const node = 'document.querySelector(' + JSON.stringify(selector) + ')';
      await until(node + '?.getClientRects().length');
      await js(node + '.click()');
    };
    const capture = async name => {
      await delay(220);
      fs.writeFileSync(path.join(out, name + '.png'), (await win.webContents.capturePage()).toPNG());
    };
    const skin = async id => {
      await js('applySkin(' + JSON.stringify(id) + ');void 0');
      await js(`Promise.all([...document.querySelectorAll('#capPanel,#capModalLayer')]
        .flatMap(root => root.getAnimations({ subtree:true }))
        .filter(a => a instanceof CSSTransition).map(a => a.finished.catch(() => {}))).then(() => true)`);
    };
    // A gradient has a transparent backgroundColor. Compare the rendered image
    // and foreground as well, using the workspace tokens outside the catalog.
    const checkAction = async (selector, id) => {
      const result = await js(`(() => {
        const button = document.querySelector(${JSON.stringify(selector)});
        const reference = document.createElement('span');
        reference.style.cssText = 'background:var(--action-primary,var(--accent)); color:var(--action-on-primary,white)';
        document.body.append(reference);
        const paint = e => {
          const s = getComputedStyle(e);
          return [s.backgroundColor,s.backgroundImage,s.color];
        };
        const result = { actual:paint(button), expected:paint(reference), visible:!!button.getClientRects().length };
        reference.remove();
        return result;
      })()`);
      assert.ok(result.visible, selector + '/' + id);
      assert.deepEqual(result.actual, result.expected, selector + '/' + id);
      if (id === 'box-biz') assert.match(result.actual[1], /linear-gradient/);
    };
    const checkRows = async selector => {
      assert.ok(await js(`(() => {
        const list = document.querySelector(${JSON.stringify(selector)});
        const rows = [...list.children].filter(row => !row.hidden);
        return getComputedStyle(list).borderTopWidth === '1px' && rows.length > 0 && rows.every(row => {
          const css = getComputedStyle(row);
          return css.borderWidth === '0px 0px 1px' && css.borderRadius === '0px' && css.boxShadow === 'none';
        });
      })()`), selector + ' should have only horizontal dividers');
      assert.ok(await js(`(() => {
        const list = document.querySelector(${JSON.stringify(selector)});
        const family = getComputedStyle(document.getElementById('capPanel')).fontFamily;
        const matches = (node, size, weight) => {
          const style = getComputedStyle(node);
          return style.fontFamily === family && style.fontSize === size + 'px' && style.fontWeight === weight &&
            style.letterSpacing === 'normal' && Math.abs(parseFloat(style.lineHeight) - size * 1.45) < 0.1;
        };
        return [...list.children].filter(row => !row.hidden).every(row => {
          const title = row.querySelector('.cap-skill-title b, .cap-plugin-title b, .cap-template-copy b, .cap-directory-copy > b > span[data-user-content]');
          const description = row.querySelector('.cap-skill-purpose, .cap-plugin-desc, .connector-library-description, .cap-directory-copy > span[data-user-content]');
          return matches(title, 16, '600') && matches(description, 14, '400');
        });
      })()`), selector + ' should match the default skill title and description typography');
    };
    const checkFilters = async () => {
      assert.equal(await js('document.querySelector("#capPluginFilters").getClientRects().length'), 0);
      await click('#capPluginFilter');
      assert.ok(await js(`(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect();
        const filters = ['#capPluginSource', '#capPluginCategory', '#capPluginStatus'].map(rect);
        const requests = rect('#capPluginSubmissions');
        const gap = requests.left - rect('#capPluginFilter').right;
        const panel = rect('#capPluginFilters');
        return gap >= 0 && gap <= 16 && filters.every((r,i) => r.width > 0 && r.left >= panel.left &&
          r.right <= panel.right && r.top >= panel.top && r.bottom <= panel.bottom && (!i || filters[i-1].bottom <= r.top)) &&
          Math.abs(rect('#capPluginLayout').right - rect('.cap-library-toolbar').right) < 2;
      })()`), 'the three original filters should open next to My requests without overlapping');
      await click('#capPluginFilter');
    };
    const activeBar = '.sw-rec-dot[aria-current=true]';
    const checkBars = async () => {
      assert.ok(await js(`(() => {
        const banner = document.querySelector('.cap-market-carousel').getBoundingClientRect();
        const group = document.querySelector('.sw-rec-bar');
        const bars = group.getBoundingClientRect();
        return Math.abs((bars.left + bars.right - banner.left - banner.right) / 2) < 1 &&
          banner.bottom - bars.bottom >= 0 && banner.bottom - bars.bottom < 16 &&
          group.firstElementChild.children.length === 4 && [...group.firstElementChild.children].every(button =>
            button.matches('.sw-rec-dot') && parseFloat(getComputedStyle(button.firstElementChild).height) <= 6);
      })()`), 'only small indicator bars at the bottom center of the banner');
    };
    const motion = value => win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',
      { features: [{ name: 'prefers-reduced-motion', value }] });
    const checkMarketHover = async (selector, skinId) => {
      const send = (method, params) => win.webContents.debugger.sendCommand(method, params);
      const { root } = await send('DOM.getDocument');
      const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector });
      // Hold hover steady so a shrinking hit area cannot clear it before the assertion.
      await send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['hover'] });
      try {
        assert.ok(await js(`(() => {
          const button = document.querySelector(${JSON.stringify(selector)});
          const card = button.closest('.cap-market-row').getBoundingClientRect();
          return document.elementFromPoint(card.left + card.width / 2, card.top + card.height / 3) === button;
        })()`), selector + ' must keep the cover clickable on hover');
        if (skinId === 'box-biz') await checkAction(selector, skinId);
      } finally {
        await send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] });
      }
    };
    await win.loadFile(desk, { query: { panel: 'workspace', view: 'create' } });
    await until('window.fixtureReady');
    win.webContents.debugger.attach('1.3');
    await win.webContents.debugger.sendCommand('DOM.enable');
    await win.webContents.debugger.sendCommand('CSS.enable');
    // Keep the offscreen document focused when another desktop window is active.
    await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    await motion('reduce');
    // Suppress only the transient "Skin changed" toast in the offscreen fixture.
    await js('window.petSay = () => {}; void 0');
    // Keep the real controller so we can request an idle poll without waiting for the timer.
    await js(`(() => {
      const create = SoduWorkPluginCatalogSync.create;
      SoduWorkPluginCatalogSync.create = options => (window.marketSync = create(options));
    })()`);
    await js("SoduWorkI18n.setLocale('zh-CN'); WorkspaceHost.open('skills', {}); void 0");
    await until('document.querySelector(".cap-library-pick")');
    const skins = await js('SkinRegistry.getSelectableSkins().map(s => s.id)');
    assert.equal(skins.length, 7);
    const targets = {
      plugins: '.cap-pin-art stop', connections: '.connector-tag', skills: '.cap-skill-card', market: '.cap-market-art stop',
    };
    for (const [tab, target] of Object.entries(targets)) {
      await click('[data-cap-tab="' + tab + '"]');
      await until('document.querySelector(' + JSON.stringify(target) + ')');
      await delay(200);
      await js('window.firstTab = document.querySelector(".cap-tab.on"); void 0');
      const layout = await js(`(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect();
        const panel = rect('#capPanel');
        const header = rect('.cap-toolbar-inner');
        const catalog = rect('.cap-hub-heading');
        const grid = document.querySelector('.cap-plugin-grid,.cap-market-list')?.getBoundingClientRect();
        return { gutter: header.left - panel.left, alignment: Math.abs(header.left - catalog.left),
          cards: grid ? Math.abs(grid.left - catalog.left) : 0 };
      })()`);
      assert.ok(layout.gutter >= 18 && layout.gutter <= 35 && layout.alignment < 2 && layout.cards < 2,
        tab + ' should match the Apps page gutters: ' + JSON.stringify(layout));
      const colors = new Set(), fills = new Set();
      for (const id of skins) {
        await skin(id);
        const result = await js(`(() => {
          const el = selector => document.querySelector(selector);
          const css = selector => getComputedStyle(el(selector));
          const probe = document.createElement('span');
          probe.style.color = 'var(--accent)';
          el('#capPanel').append(probe);
          const accent = getComputedStyle(probe).color;
          const nav = el('.cap-tab.on');
          probe.style.background = 'var(--ws-main-bg,var(--bg-1))';
          const surface = e => [getComputedStyle(e).backgroundColor, getComputedStyle(e).backgroundImage];
          const expected = surface(probe);
          probe.remove();
          return {
            same: nav === firstTab, accent, current: getComputedStyle(nav).color,
            surface:surface(el('.cap-hub')), expected, content:surface(el('#capContent')),
            fill: css(${JSON.stringify(target)}).stopColor,
            header: el('#capPanel > .ws-page-head').offsetHeight,
            overflow: el('#capContent').scrollWidth - el('#capContent').clientWidth,
          };
        })()`);
        const label = tab + '/' + id + ' ' + JSON.stringify(result);
        assert.ok(result.same && result.header === 60 && result.overflow < 2, label);
        assert.equal(result.current, result.accent, label);
        assert.deepEqual(result.surface, result.expected, label);
        assert.deepEqual(result.content, ['rgba(0, 0, 0, 0)', 'none'], label);
        await checkAction(tab === 'market' ? '.cap-market-hero .primary' : '#capAddButton', id);
        if (tab === 'market') await checkMarketHover('.cap-market-hero.sw-rec-current button.primary', id);
        if (tab === 'skills') {
          const track = await js(`(() => {
            const on = getComputedStyle(document.querySelector('.cap-skill-card .cap-dir-switch.on'));
            const off = getComputedStyle(document.querySelector('.cap-skill-card .cap-dir-switch:not(.on)'));
            return { color:on.backgroundColor, image:on.backgroundImage, off:off.backgroundImage };
          })()`);
          assert.equal(track.off, 'none', label);
          if (id === 'box-biz') {
            assert.match(track.image, /linear-gradient/, label);
            assert.equal(new Set(track.image.match(/rgb\([^)]+\)/g)).size, 4, 'four lid colors in the on track');
          } else assert.deepEqual([track.color, track.image], [result.accent, 'none'], label);
        }
        colors.add(result.accent);
        fills.add(result.fill);
        if (tab === 'plugins' || id === 'box-biz') await capture(tab + '-' + id);
      }
      assert.ok(colors.size >= 3, tab + ' should use distinct appearance colors');
      if (target.endsWith('stop')) assert.ok(fills.size >= 3, tab + ' illustration should change with the palette');
      await skin('soduwork-logo');
      await capture(tab);
      if (tab === 'plugins') {
        await checkFilters();
        await checkRows('.cap-plugin-grid');
        await click('#capPluginLayout');
        await checkRows('.cap-plugin-grid.is-list');
        await click('#capPluginLayout');
        await click('#capPluginFilter');
        await js(`const source = document.getElementById('capPluginSource');
          source.value = 'personal'; source.dispatchEvent(new Event('change'))`);
        await click('#capPluginClear');
        await click('#capPluginSubmissions');
        await until('document.getElementById("capRecordSearch")?.checkVisibility()');
        await click('#capModalClose');
      } else if (tab === 'connections') {
        await click('[data-library-expand]');
        await checkRows('.connector-library-grid:not(.compact)');
        await js('document.querySelector("#commonConnectorsHeading").scrollIntoView({ block: "start" })');
        await capture('connections-expanded');
        await click('[data-library-expand]');
        await until('document.querySelector(".connector-library-grid.compact")');
        await js('document.getElementById("capContent").scrollTop = 0');
        await click('[data-connection-choice]');
        await click('[data-connection-group=attention]');
        assert.match(await js('document.getElementById("capContent").innerText'), /Gmail/);
        await click('[data-connection-choice]');
        await click('[data-connection-group=all]');
        await click('[data-mine-expand]');
        await click('.connector-row-menu summary');
        await click('[data-edit-connection-tags]');
        for (const id of skins) {
          await skin(id);
          await checkAction('[data-tags-save]', id);
        }
        await skin('box-biz');
        await capture('tags');
        // Invalid tags disable Save without persisting anything in the fixture.
        await js(`(() => {
          const input = document.querySelector('[data-connection-tags]');
          input.value = 'x'.repeat(25);
          input.dispatchEvent(new Event('input', { bubbles:true }));
        })()`);
        await until(`document.querySelector('[data-tags-save]:disabled') &&
          getComputedStyle(document.querySelector('[data-tags-save]')).backgroundImage === 'none'`);
        await click('#capModalClose');
        assert.equal(await js('document.querySelector(".im-remote-open").getClientRects().length'), 0);
        // Existing robot settings can still launch this dialog programmatically.
        await js('document.querySelector(".im-remote-open").click()');
        await until('document.querySelector(".im-unavailable")?.getClientRects().length');
        await checkAction('.im-unavailable .primary', 'box-biz');
        assert.doesNotMatch(await js('document.querySelector("#capModalBody").innerText'), /IM_ENABLED|deployment.json/);
        await capture('mobile');
        await click('#capModalClose');
      } else if (tab === 'skills') {
        await checkRows('.cap-skill-list');
        assert.ok(await js(`(() => {
          const help = document.querySelector('[data-skill-enabled-only] + #capSkillHelp');
          return help && !help.textContent.trim() && help.title === '如何获得技能？' &&
            help.getBoundingClientRect().left >= help.previousElementSibling.getBoundingClientRect().right;
        })()`));
        await click('#capSkillHelp');
        assert.ok(await js('!document.querySelector("#capModalLayer").classList.contains("cap-hub-drawer")'));
        await until('document.querySelector("#capSkillSourcesClose")');
        assert.equal(await js('document.querySelectorAll("#capModalLayer [data-skill-source]").length'), 2);
        assert.ok(await js('!document.querySelector("#capSkillSourcesImport")'));
        await click('#capSkillSourcesClose');
        // Exercise the remaining menu entry without opening a native dialog on CI.
        await win.webContents.debugger.sendCommand('Page.setInterceptFileChooserDialog', { enabled: true });
        try {
          await click('#capAddMore');
          await click('#capAddMenu [data-cap-add=skill-import]');
          const picker = 'document.querySelector(\'input[type=file][accept*=".skill"]\')';
          await until(picker);
          await js(picker + '.dispatchEvent(new Event("cancel"))');
          assert.ok(await js('!' + picker));
        } finally {
          await win.webContents.debugger.sendCommand('Page.setInterceptFileChooserDialog', { enabled: false });
        }
        await click('.cap-skill-scope');
        await click('[data-skill-scope=personal]');
        await click('[data-skill-enabled-only]');
        assert.equal(await js('document.querySelectorAll(".cap-skill-card").length'), 1);
      } else if (tab === 'market') {
        await skin('box-biz');
        await click('[data-market-available]');
        assert.equal(await js('document.querySelector(".cap-market-list [data-cap-market-open=example-2]")'), null);
        assert.match(await js(`getComputedStyle(document.querySelector('[data-market-available] i')).backgroundImage`), /linear-gradient/);
        assert.match(await js(`getComputedStyle(document.querySelector('.cap-hub-filters [aria-pressed=true]')).backgroundImage`), /linear-gradient/);
        await click('[data-market-available]');
        await skin('soduwork-logo');
        await checkRows('.cap-market-list');
        const hero = 'document.querySelector(".cap-market-hero.sw-rec-current button").dataset.capMarketOpen';
        const progress = 'document.querySelector(".cap-market-carousel").getAnimations({ subtree: true })' +
          '.find(a => a.id === "recommendation-countdown")';
        assert.equal(await js(hero), 'example-0');
        await until(progress + '?.playState === "paused"');
        assert.ok(await js('!document.querySelector("#capMyPlugins,#capCatalogRefresh,.cap-market-nav")'));
        assert.equal(await js('document.querySelectorAll(".cap-market-hero:not([inert])").length'), 3);
        await checkBars();
        const arrow = key => js(`(() => {
          const bar = document.querySelector('${activeBar}');
          bar.focus();
          bar.dispatchEvent(new KeyboardEvent('keydown', { key: '${key}', bubbles: true }));
          return document.activeElement.matches('${activeBar}');
        })()`);
        assert.ok(await arrow('ArrowLeft'));
        assert.equal(await js(hero), 'example-3');
        await until('!document.querySelector(".sw-rec-current .cap-market-art img") && document.querySelector(".sw-rec-current .cap-market-art svg")');
        assert.ok(await arrow('ArrowRight'));
        assert.equal(await js(hero), 'example-0');
        await js('document.activeElement.blur()');
        await motion('no-preference');
        await until(progress);
        await until(progress + '?.playState === "paused"');
        await click('.sw-rec-next');
        assert.equal(await js(hero), 'example-1');
        await click('.sw-rec-prev');
        assert.equal(await js(hero), 'example-0');
        await click('.sw-rec-play');
        await until(progress + '?.playState === "running"');
        await js('document.querySelector(".cap-market-hero.sw-rec-current button").focus()');
        assert.ok(await js('document.activeElement.matches(".cap-market-hero.sw-rec-current button")'));
        await until(progress + '?.playState === "paused"');
        await js('document.activeElement.blur()');
        await until(hero + ' === "example-1"', 225);
        await until('document.querySelector(".sw-rec-current .cap-market-art img")?.naturalWidth === 1200');
        await click('.sw-rec-play');
        await capture('market-carousel');
        const grid = 'Array.from(document.querySelectorAll(".cap-market-list [data-cap-market-open]"), ' +
          'button => button.dataset.capMarketOpen)';
        await js('window.marketBanner = document.querySelector(".cap-market-carousel"); void 0');
        for (const [category, ids] of [
          ['dev', [3, 6]], ['office', [1, 2, 4]], ['research', [0, 5]], ['', [0, 1, 2, 3, 4, 5, 6]],
        ]) {
          await click('[data-cap-category="' + category + '"]');
          assert.ok(await js('window.marketBanner === document.querySelector(".cap-market-carousel")'));
          assert.equal(await js(hero), 'example-1');
          assert.deepEqual(await js(grid), ids.map(id => 'example-' + id));
          assert.equal(await js('document.activeElement.dataset.capCategory'), category);
          if (category === 'dev') await capture('market-category');
        }
        await click('.sw-rec-current button');
        await until('document.querySelector("#capModalTitle").textContent.includes("数据分析")');
        await click('#capModalClose');
        await click('.sw-rec-dot:nth-child(3)');
        assert.equal(await js(hero), 'example-2');
        // Replacing only a cover must invalidate the catalog revision and restart the clock.
        await js(`(() => {
          const offers = window.fixtureData.pluginCatalog.items;
          offers.find(x => x.pluginId === 'example-0').marketPolicy.coverImage =
            offers.find(x => x.pluginId === 'example-1').marketPolicy.coverImage;
        })()`);
        await js("window.dispatchEvent(new Event('soduwork-plugin-policy'));void 0");
        await until(hero + ' === "example-0"');
        await until('document.querySelector(".sw-rec-current .cap-market-art img")?.naturalWidth === 1200');
        await until(progress + '?.playState === "paused"');
        await click('.sw-rec-next');
        assert.equal(await js(hero), 'example-1');
        assert.ok(await js(`(async () => {
          const banner = document.querySelector('.cap-market-carousel');
          const updated = await window.marketSync.refresh({ quiet: true });
          return !!updated && banner === document.querySelector('.cap-market-carousel');
        })()`), 'an unchanged poll after a cover update must preserve the carousel');
        assert.equal(await js(hero), 'example-1');
        await click('.sw-rec-prev');
        await click('.sw-rec-play');
        await until(progress + '?.playState === "running"');
        await until(hero + ' === "example-1"', 225);
        await click('[data-market-available]');
        assert.equal(await js(hero), 'example-1');
        assert.ok(!(await js(grid)).includes('example-2'));
        await click('.sw-rec-dot:nth-child(3)');
        assert.equal(await js(hero), 'example-2');
        await click('[data-market-available]');
        await js("SoduWorkI18n.setLocale('en-US'); void 0");
        await until('document.querySelector(".sw-rec-play")?.title === "Pause slideshow"');
        await click('.sw-rec-play');
        await until('document.querySelector(".sw-rec-play")?.title === "Resume slideshow"');
        await js("SoduWorkI18n.setLocale('zh-CN'); void 0");
        const heading = 'document.querySelector(".cap-tab-market .cap-hub-heading h1")';
        for (const count of [0, 1, 2, 3, 4]) {
          await js(`window.fixtureData.pluginCatalog.items.filter(item => item.pluginId.startsWith('example-'))
            .forEach((item, index) => { item.marketPolicy.featured = index < ${count}; });
            window.dispatchEvent(new Event('soduwork-plugin-policy'));void 0`);
          if (!count) {
            await until('!document.querySelector(".cap-market-hero")');
            assert.ok(await js('!' + heading + '.getClientRects().length'));
            assert.ok(await js('!document.querySelector(".cap-market-static,.cap-market-carousel,.sw-rec")'));
            assert.ok(await js('document.querySelector(".cap-market .cap-hub-tools").getBoundingClientRect().top - ' +
              'document.querySelector("#capContent").getBoundingClientRect().top < 32'));
            assert.deepEqual(await js(grid), Array.from({ length: 7 }, (_, i) => 'example-' + i));
            await click('[data-market-available]');
            assert.ok((await js(grid)).includes('example-0'));
            await click('[data-market-available]');
            assert.ok(await js('!document.querySelector(".cap-market-hero")'));
            continue;
          }
          await until('document.querySelectorAll(".cap-market-hero.is-featured").length === ' + count);
          assert.ok(await js(heading + '.getClientRects().length'));
          assert.equal(await js(heading + '.textContent'), '推荐');
          if (count === 4) {
            await until('document.querySelectorAll(".sw-rec-dot").length === 4');
            continue;
          }
          await checkMarketHover('.cap-market-static button.primary');
          if (count === 1) {
            const name = await js('document.querySelector(".cap-market-static b").textContent');
            await click('.cap-market-static [data-cap-market-open="example-0"]');
            await until('document.querySelector("#capModalTitle")?.textContent.includes(' + JSON.stringify(name) + ')');
            await click('#capModalClose');
          }
          assert.ok(await js(`(() => {
            const grid = document.querySelector('.cap-market-static');
            const cards = [...grid.children];
            const bounds = grid.getBoundingClientRect();
            const gap = parseFloat(getComputedStyle(grid).columnGap);
            const width = (bounds.width - gap * 2) / 3;
            return cards.length === ${count} && !document.querySelector('.cap-market-carousel,.sw-rec') && cards.every((card, index) => {
              const box = card.getBoundingClientRect();
              const art = card.querySelector('.cap-market-art').getBoundingClientRect();
              const title = card.querySelector('b').getBoundingClientRect();
              const description = card.querySelector('.cap-directory-copy > span').getBoundingClientRect();
              const action = card.querySelector('button').getBoundingClientRect();
              return Math.abs(box.width-width)<1 && Math.abs(box.left-bounds.left-index*(width+gap))<1 &&
                Math.abs(box.top-bounds.top)<1 && box.right<=bounds.right+1 &&
                art.height>0 && art.width>=box.width-3 && art.bottom<=title.top && title.height>0 &&
                description.height>0 && description.right<=action.left && description.bottom<=box.bottom &&
                action.width>0 && action.bottom<=box.bottom && action.right<=box.right && art.bottom<=action.top;
            });
          })()`), 'static marketplace geometry at ' + count);
          await capture('market-static-' + count);
          if (count === 3) {
            for (const [width, columns] of [[880, 2], [480, 1], [1360, 3]]) {
              win.setContentSize(width, 940);
              await until('innerWidth === ' + width);
              await until('getComputedStyle(document.querySelector(".cap-market-static")).gridTemplateColumns.split(" ").length === ' + columns);
              assert.ok(await js(`[...document.querySelectorAll('.cap-market-static > div')].every(card => {
                const art = card.querySelector('.cap-market-art').getBoundingClientRect();
                return art.height > 0 && card.scrollWidth <= card.clientWidth + 1 &&
                  card.querySelector('button').getBoundingClientRect().bottom <= card.getBoundingClientRect().bottom;
              })`), 'static card overflow at ' + width);
            }
          }
        }
        await click('[data-cap-tab="plugins"]');
        await until('document.querySelector(".cap-tab.on").dataset.capTab === "plugins"');
      }
    }
    // Library shortcuts and the corresponding create buttons must select the same built-in.
    for (const kind of ['plugin', 'skill', 'connector']) {
      const id = await js('SoduWorkCreation.pluginId(' + JSON.stringify(kind) + ')');
      const creator = plugins.find(p => p.builtIn && p.pluginId === id);
      assert.ok(creator, id);
      await click('[data-plugin-use="' + id + '"]');
      await until('document.querySelector(".cp-box .nplugin-chip > span")?.textContent === ' + JSON.stringify(creator.name));
      assert.equal(await js('document.querySelector("#cpInput").value'), '');
      await click('.cp-box .nplugin-chip button');
      await js("WorkspaceHost.open('skills', {}); void 0");
      await until('document.querySelector(".cap-library-pick")?.checkVisibility()');
    }
    win.setContentSize(600, 810);
    for (const tab of Object.keys(targets)) {
      await click('[data-cap-tab="' + tab + '"]');
      if (tab === 'plugins') await checkFilters();
      if (tab === 'market') {
        await click('.sw-rec-dot:nth-child(2)');
        await checkBars();
        await until('document.querySelectorAll(".cap-market-hero:not([inert])").length === 1');
        assert.equal(await js('[...document.querySelectorAll(".cap-market-hero")].filter(card=>card.offsetWidth).length'), 3);
        await until('document.querySelector(".sw-rec-current .cap-market-art img")?.naturalWidth === 1200');
        assert.ok(await js('document.querySelector(".sw-rec-bar").getBoundingClientRect().left > ' +
          'document.querySelector(".cap-market-hero.sw-rec-current button").getBoundingClientRect().right || ' +
          'document.querySelector(".sw-rec-bar").getBoundingClientRect().top > ' +
          'document.querySelector(".cap-market-hero.sw-rec-current button").getBoundingClientRect().bottom'));
      }
      await capture(tab + '-narrow');
      assert.ok(await js('Array.from(document.querySelectorAll("#capContent,.cap-hub-heading,.cap-toolbar")).every(e => e.scrollWidth <= e.clientWidth + 1)'), tab);
    }
    await js(`document.getElementById('capSearch').value = 'previous account';
      window.dispatchEvent(new CustomEvent('soduwork-data-scope-changed')); void 0`);
    assert.ok(await js('!document.querySelector("#capSearch") && !document.querySelector("#capContent")'));
    console.log('Four workspace catalogs passed across', skins.length, 'appearances and a narrow window.');
    win.webContents.debugger.detach();
    win.destroy();
    app.exit(0);
  }).catch(error => { console.error(error); app.exit(1); });
}
