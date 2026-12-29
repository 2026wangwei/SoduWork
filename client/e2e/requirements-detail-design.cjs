'use strict';
// Visual/interaction regression: production detail renderer and the complete
// desktop stylesheet stack. No network or user data. Permission DTO behavior
// is covered separately by requirement-tags and requirements-maintenance.
const electron = require('electron');
if (typeof electron === 'string') {
  const env = {...process.env};
  for (const key of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'ELECTRON_NO_ATTACH_CONSOLE']) delete env[key];
  const result = require('node:child_process').spawnSync(electron, [__filename], {
    env, windowsHide: true, stdio: 'inherit', timeout: 150000,
  });
  if (result.error) console.error(result.error.message);
  process.exit(result.status ?? 1);
}
const {app, BrowserWindow} = electron;
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const {pathToFileURL} = require('node:url'), assert = require('node:assert/strict');
const client = path.resolve(__dirname, '..');
const output = path.resolve(client, '../outputs/requirements-detail-design-20261020');
fs.mkdirSync(output, {recursive: true});
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'soduwork-detail-design-')));
app.disableHardwareAcceleration();
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const report = {ok: false, layouts: [], checks: [], errors: [],
  boundary: 'Hidden native Electron, production renderer and all desktop CSS, fixture APIs, no network or business data'};
const styles = [...fs.readFileSync(path.join(client, 'desk.html'), 'utf8')
  .matchAll(/<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)/g)]
  .map(match => pathToFileURL(path.join(client, match[1])).href);
let win;
app.whenReady().then(async () => {
  try {
    console.log('detail design: creating window');
    win = new BrowserWindow({show: false, width: 1440, height: 960,
      webPreferences: {offscreen: true, contextIsolation: true, sandbox: true, backgroundThrottling: false}});
    win.webContents.session.webRequest.onBeforeRequest({urls: ['http://*/*', 'https://*/*']}, (_r, done) => done({cancel: true}));
    win.webContents.on('console-message', event => {if (event.level === 'error') report.errors.push(event.message);});
    const js = source => win.webContents.executeJavaScript(source, true);
    const pointAt = async (selector, click = false) => {
      const point = await js(`(async()=>{const n=[...document.querySelectorAll(${JSON.stringify(selector)})].find(n=>n.getClientRects().length&&!n.disabled);
        if(!n)throw Error('Unavailable '+${JSON.stringify(selector)});n.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
        await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
        const b=n.getBoundingClientRect(),x=Math.round(b.x+b.width/2),y=Math.round(b.y+b.height/2);
        if(!n.contains(document.elementFromPoint(x,y)))throw Error('Occluded '+${JSON.stringify(selector)});return{x,y}})()`);
      const zoom = win.webContents.getZoomFactor();
      for (const type of click ? ['mouseMove', 'mouseDown', 'mouseUp'] : ['mouseMove']) win.webContents.sendInputEvent({type,
        x: Math.round(point.x * zoom), y: Math.round(point.y * zoom),
        ...(type === 'mouseMove' ? {} : {button: 'left', clickCount: 1})});
      await wait(click ? 65 : 300);
    };
    const click = selector => pointAt(selector, true);
    const shot = async name => {
      await wait(60); fs.writeFileSync(path.join(output, name + '.png'), (await win.webContents.capturePage()).toPNG());
    };
    console.log('detail design: loading fixture');
    await win.loadFile(path.join(__dirname, 'fixtures/requirements-board.html'));
    await js(fs.readFileSync(path.join(client, 'components/panels/panels-forward-select.js'), 'utf8'));
    win.webContents.debugger.attach('1.3');
    await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', {enabled: true});
    console.log('detail design: loading full desktop CSS');
    await js(`Promise.all(${JSON.stringify(styles)}.map(href=>new Promise((resolve,reject)=>{
      const n=document.createElement('link');n.rel='stylesheet';n.href=href;
      const timer=setTimeout(()=>reject(Error('CSS timeout: '+href)),8000);
      n.onload=()=>{clearTimeout(timer);resolve()};n.onerror=()=>{clearTimeout(timer);reject(Error(href))};document.head.append(n)}))).then(()=>true)`);
    const note = [
      '## 需求背景', '',
      '交付手册目前只介绍了手动接单。需要补充**自动接单**的操作路径，让执行者知道何时会自动接单，以及如何处理已有的 Issue。', '',
      '## 修改范围', '',
      '- 在 `docs/issue-workflow.md` 的「接单流程」下新增「自动接单」小节。',
      '- 说明自动接单的触发条件、操作步骤及未触发时的处理方式。',
      '- 若已存在对应的 Issue，直接在原 Issue 下继续处理，避免重复创建。', '',
      '## 完成标准', '',
      '- [x] 手册中已包含自动接单路径和已有 Issue 的处理建议。',
      '- [ ] 本次变更仅涉及 `docs/issue-workflow.md`。',
      '- [ ] 运行 `node scripts/verify.mjs`，所有检查通过。', '',
      '<!-- soduwork-auto-delivery-20261209-batch2:3 -->',
    ].join('\n');
    win.webContents.setZoomFactor(1); win.setContentSize(1200, 940);
    await js(`document.documentElement.dataset.theme='vivid';
      const sample={...tasks.find(t=>t.id==='delivering-0'), id:'document', title:'在交付手册补上自动接单路径',
        ai:{name:'测试电脑 · Pi',state:'running'}, createdByName:'项目成员',note:${JSON.stringify(note)},
        tags:['网页','前端','需求待澄清'], createdAt:'2026-12-01T11:02:00',updatedAt:'2026-12-25T20:45:00',
        acceptanceCriteria:['运行 \`node scripts/verify.mjs\`，所有检查通过。']};
      tasks.push(sample);
      SoduWorkAPI.listAttachments=async()=>[
        {id:'m',role:'input',name:'接单流程说明.md',size:4200},
        {id:'p',role:'input',name:'自动接单流程图.png',size:190464},
        {id:'o',role:'output',name:'issue-workflow.md',size:8632}];
      RequirementsBoard.render(true);RequirementsDetail.open('document')`);
    const selectedTab = () => js(`document.querySelector('[data-rq-tab][aria-selected=true]').dataset.rqTab`);
    assert.equal(await selectedTab(), 'content');
    const documentState = await js(`(()=>{
      const drawer=document.querySelector('.rq-detail'), r=drawer.getBoundingClientRect();
      const read=drawer.querySelector('.rq-reading');
      return {edges:[r.top,innerWidth-r.right,innerHeight-r.bottom], clean:!read.textContent.includes('soduwork-auto-delivery'),
        headings:read.querySelectorAll('h2').length, boxes:read.querySelectorAll('input[type=checkbox]:disabled').length,
        checked:read.querySelectorAll('input:checked').length, code:read.querySelectorAll('code').length,
        duplicate:!!drawer.querySelector('.rq-detail-criteria'), shown:[...drawer.querySelectorAll('[data-rq-file]')].filter(n=>n.checkVisibility()).map(n=>n.dataset.rqFile)};
    })()`);
    assert.deepEqual(documentState, {edges:[0,0,0],clean:true,headings:3,boxes:3,checked:1,code:3,duplicate:false,shown:['m','p']});
    await shot('markdown-content');
    await click('[data-rq-source]');
    assert.equal(await js(`document.querySelector('.rq-raw').innerText.trim()`), note.split('<!--')[0].trim());
    await click('[data-rq-source]');
    const properties = await js(`(()=>{
      const info=document.querySelector('#rqProperties'), cells=[...info.querySelectorAll('dl>div')];
      const rect=i=>cells[i].getBoundingClientRect();
      return {visible:info.checkVisibility(),width:document.querySelector('.rq-detail').clientWidth,
        toggle:!!document.querySelector('[data-rq-properties]'), hint:!!document.querySelector('#rqVisibilityReadHint'),
        tags:[...cells[7].querySelectorAll('[data-rq-detail-tags]>:is(span,button)')].filter(n=>n.checkVisibility()).map(n=>n.textContent),
        lastColumn:rect(7).left===rect(3).left&&rect(7).top===rect(6).top};
    })()`);
    assert.deepEqual(properties,{visible:true,width:597,toggle:false,hint:false,tags:['网页','前端','+1'],lastColumn:true});
    await pointAt('.rq-detail-tags-more');
    await shot('tags-hover');
    assert.deepEqual(await js(`[...document.querySelectorAll('#rqAllTags:popover-open>span')].map(n=>n.textContent)`),
      ['网页','前端','需求待澄清']);
    await pointAt('[data-rq-expand]');
    assert.equal(await js(`document.querySelector('#rqAllTags').checkVisibility()`), false);
    await click('[data-rq-expand]');
    assert.equal(await js(`document.querySelector('.rq-detail').clientWidth===innerWidth`), true);
    assert.equal(await js(`document.querySelector('.rq-detail-tags-more').hidden && document.querySelectorAll('.rq-detail-tags>span:not([hidden])').length===3`), true);
    await click('[data-rq-expand]');
    assert.equal(await js(`document.querySelector('.rq-detail-tags-more').checkVisibility()`), true);
    await js(`document.querySelector('#rqPanel-content').focus()`);
    for (const type of ['keyDown','keyUp']) win.webContents.sendInputEvent({type,keyCode:'Tab'});
    await wait(300);
    assert.ok(await js(`document.activeElement.matches('.rq-detail-tags-more') && document.querySelector('#rqAllTags').matches(':popover-open')`));
    for (const type of ['keyDown','keyUp']) win.webContents.sendInputEvent({type,keyCode:'Escape'});
    await wait(60);
    assert.equal(await js(`document.querySelector('#rqAllTags').checkVisibility()`), false);
    await click('[data-rq-tab=content]');
    await js(`document.querySelector('[data-rq-tab=content]').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));void 0`);
    assert.equal(await selectedTab(), 'delivery');
    assert.equal(await js(`document.querySelector('#rqProperties').checkVisibility()`),false);
    assert.equal(await js(`document.querySelector('[data-rq-file=o]').checkVisibility() && !document.querySelector('[data-rq-file=m]').checkVisibility()`), true);
    await js(`Object.assign(sample,{status:'done',canReview:true,ai:{name:'测试电脑 · Pi',state:'done'}});
      RequirementsDetail.open('document')`);
    assert.equal(await selectedTab(), 'delivery');
    await shot('markdown-delivery');
    assert.equal(await js(`!!document.querySelector('[data-rq-approval-card] header, [data-tfd-open="inline-approval-form"]')`),false);
    assert.ok(await js(`document.querySelector('[data-tfd-rework-files]').checkVisibility()`));
    await click('[data-tfd-acceptance-mode][value=auto]');
    assert.equal(await js(`document.querySelector('[data-tfd-rework-files]').checkVisibility()`),false);
    assert.equal(await js(`document.querySelector('.tfd-inline-note>span').innerText.trim()`), '验收要求');
    await shot('markdown-auto');
    for (const type of ['keyDown','keyUp']) win.webContents.sendInputEvent({type,keyCode:'Left'});
    await wait(60);
    assert.ok(await js(`document.querySelector('[data-tfd-acceptance-mode][value=manual]').checked &&
      document.querySelector('.tfd-inline-note small').checkVisibility()`));
    await js(`document.querySelector('[data-tfd-approval-note]').value='review draft';void 0`);
    await click('[data-rq-tab=content]'); await click('[data-rq-tab=delivery]');
    assert.equal(await js(`document.querySelector('[data-tfd-approval-note]').value`), 'review draft');
    await js(`document.querySelector('[data-tfd-approval-note]').value='';void 0`);
    win.setContentSize(390, 800);
    for (const id of ['soduwork-logo','bear-vivid','diamond-ice','bear-ruby','jade-orb','soduwork-signature','box-biz','soduwork-logo']) {
      const layout = await js(`(async()=>{
        const skin=SkinRegistry.getSkin(${JSON.stringify(id)});
        Object.assign(document.documentElement.dataset,{theme:skin.palette,skin:skin.material,character:skin.character,tube:skin.tube});
        await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
        const pane=document.querySelector('.rq-detail-content'),action=pane.querySelector('[data-tfd-approval-action=approve]');
        return {fits:pane.scrollWidth<=pane.clientWidth+1, visible:action.checkVisibility(),
          closeInset:innerWidth-document.querySelector('[data-rq-dismiss]').getBoundingClientRect().right,
          gradient:getComputedStyle(action).backgroundImage.includes('gradient')};
      })()`);
      assert.ok(layout.fits && layout.visible && layout.closeInset<30, id + ' compact review');
      if(id==='box-biz'){
        assert.ok(layout.gradient);
        await shot('narrow-delivery');
      }
    }
    await js(`for (const key of ['skin','character','tube']) delete document.documentElement.dataset[key]`);
    await click('[data-rq-dismiss]');
    await js(`sample.tags=Array.from({length:20},(_,i)=>'LongUnbrokenRequirementTagName'+i);
      RequirementsDetail.open('document')`);
    await click('[data-rq-tab=content]');
    await pointAt('.rq-detail-tags-more');
    assert.ok(await js(`document.querySelector('.rq-detail-tags-more').textContent==='+20' &&
      document.querySelectorAll('#rqAllTags:popover-open>span').length===20 &&
      document.querySelector('#rqAllTags').scrollWidth<=document.querySelector('#rqAllTags').clientWidth`));
    await click('[data-rq-dismiss]');
    report.checks.push('Always visible properties and tag position, keyboard mode changes and compact review across seven skins');
    report.checks.push('Flush edges, readable Markdown, clean source, separate files, keyboard navigation and retained review draft');
    await js(`tasks=[{id:'detail-design',title:'完善客户服务流程与多底座协作插件的需求管理、验收和资料归档体验',
      note:'保留客户原始背景和验收依据。\\n'+Array.from({length:12},(_,i)=>'第 '+(i+1)+' 项背景：梳理业务参与者、处理流程和最终交付文件。').join('\\n'),
      tags:['客户体验','跨团队协作','超长标签CustomerExperienceAndRequirementManagementWithoutWhitespace','验收检查'],
      acceptanceCriteria:['提供可直接使用的交付内容','所有相关入口一致并且符合已有权限','已开始且未结束的流程不能被归档或删除'],
      status:'todo',triageStage:'intake',priority:'high',kind:'requirement',visibility:'organization',
      readOnly:false,canEditRequirement:true,canDeleteRequirement:true,canArchiveRequirement:true,
      maintenanceBlocked:false,canViewExecution:true,requirementVersion:1,myRoles:['creator'],
      assigneeName:'客户成功与产品体验团队',assigneeUserId:'member-1',due:'2026-10-25'}];
      SoduWorkAPI.listAttachments=async()=>Array.from({length:8},(_,i)=>({id:'file-'+i,name:'需求说明与交付检查记录-'+i+'.md',size:2048}));
      RequirementsBoard.render(true);void 0;`);
    await js(`tasks.push({id:'short-detail',title:'Short layout fixture',note:'Brief background',status:'doing',
      triageStage:'ready',myRoles:['creator'],canViewExecution:true,canEditRequirement:false});void 0;`);
    for (const [width, height, zoom] of [[2560, 1395, 1], [1440, 1000, 1.5]]) {
      win.webContents.setZoomFactor(zoom); win.setContentSize(width, height);
      await js(`RequirementsDetail.open('short-detail')`); await wait(100);
      const layout = await js(`(()=>{const drawer=document.querySelector('.rq-detail'),backdrop=drawer.parentElement,
        footer=drawer.querySelector('.rq-detail-footer'),content=drawer.querySelector('.rq-detail-content'),
        d=drawer.getBoundingClientRect(),b=backdrop.getBoundingClientRect(),f=footer.getBoundingClientRect(),
        c=content.getBoundingClientRect(),style=getComputedStyle(backdrop);
        return{width:d.width,gap:Math.abs(d.bottom-(b.bottom-parseFloat(style.paddingBottom))),
          topGap:Math.abs(d.top-(b.top+parseFloat(style.paddingTop))),
          footerGap:Math.abs(f.bottom-d.bottom),contentGap:Math.abs(c.bottom-f.top),
          visible:f.top>=0&&f.bottom<=innerHeight&&d.right<=innerWidth};})()`);
      assert.ok(layout.gap<=2 && layout.topGap<=2 && layout.footerGap<=2 && layout.contentGap<=2 && layout.visible,
        'Short content must fill the drawer and keep its footer at the available window edge: '+JSON.stringify(layout));
      assert.equal(layout.width, width===2560 ? 690 : 597);
      report.layouts.push({label:'short/'+width+'/'+zoom,...layout});
      await shot('short-full-height-'+width);
      await click('[data-rq-dismiss]');
    }
    for (const theme of ['azure', 'ruby', 'steady', 'warm', 'minimal']) {
      console.log('detail design: ' + theme);
      await js(`document.documentElement.dataset.theme=${JSON.stringify(theme)};void 0;`);
      for (const [width, zoom] of [[1440, 1], [820, 1.25], [480, 1]]) {
        const height = width === 820 ? 720 : 960;
        win.setSize(width, height); win.webContents.setZoomFactor(zoom); await wait(80);
        await js(`RequirementsDetail.open('detail-design')`); await wait(80);
        const inspect = async editing => {
          const value = await js(`(()=>{const drawer=document.querySelector('.rq-detail'),content=drawer.querySelector('.rq-detail-content'),
            footer=drawer.querySelector('.rq-detail-footer'),header=drawer.querySelector('.rq-detail-header'),r=n=>n.getBoundingClientRect();
            const d=r(drawer),f=r(footer),h=r(header),c=r(content);
            return{width:innerWidth,outerOverflow:document.documentElement.scrollWidth>innerWidth+1,
              drawerOverflow:drawer.scrollWidth>drawer.clientWidth+1,contentOverflow:content.scrollWidth>content.clientWidth+1,
              footerVisible:f.top>=h.bottom&&f.bottom<=innerHeight+1&&f.left>=0&&f.right<=innerWidth+1,
              contentBetween:c.top>=h.bottom-1&&c.bottom<=f.top+1,
              formOnly:!document.querySelector('#rqEditForm')||!content.querySelector('.rq-delivery,.rq-detail-materials'),
              tagsFit:[...content.querySelectorAll('[data-rq-detail-tags]')].some(row=>{
                const chips=row.querySelectorAll(':scope>span:not([hidden])'),more=row.querySelector('button');
                return more.checkVisibility()&&more.textContent==='+'+(4-chips.length)&&r(more).right<=r(row).right&&
                  [...chips].every(n=>Math.abs(r(n).top-r(more).top)<1);
              }),
              fields:[...content.querySelectorAll('input:not([type=hidden]),textarea,select,.rq-tag-editor')].filter(n=>n.getClientRects().length).filter(n=>{
                const b=r(n);return b.left<d.left||b.right>d.right+1}).map(n=>n.name||n.className)}})()`);
          const label = [theme, width, zoom, editing ? 'edit' : 'detail'].join('/');
          assert.equal(value.outerOverflow || value.drawerOverflow || value.contentOverflow, false, label + ': horizontal overflow');
          assert.equal(value.footerVisible && value.contentBetween, true, label + ': header/footer layout');
          assert.equal(value.formOnly, true, label + ': edit-only content');
          assert.deepEqual(value.fields, [], label + ': escaped form fields');
          if (!editing) assert.ok(value.tagsFit, label + ': single row with correct overflow count');
          report.layouts.push({label, ...value});
        };
        await inspect(false);
        await js(`document.querySelector('.rq-detail-content').scrollTop=0;void 0;`);
        if (width === 1440) await shot(theme + '-detail');
        await click('.rq-detail-more>summary');
        const menu = await js(`(()=>{const n=document.querySelector('.rq-detail-more-menu'),b=n.getBoundingClientRect();return{
          delete:!!n.querySelector('[data-rq-delete]:not([disabled])'),archive:!!n.querySelector('[data-rq-archive]:not([disabled])'),
          visible:b.left>=0&&b.right<=innerWidth+1&&b.top>=0&&b.bottom<=innerHeight+1}})()`);
        assert.deepEqual(menu, {delete: true, archive: true, visible: true});
        await click('.rq-detail-more>summary');
        await click('[data-rq-edit]'); await inspect(true);
        assert.equal(await js(`document.querySelector('[name="assigneeUserId"]').getClientRects().length`), 0,
          theme + ': only the searchable assignee control is visible');
        assert.equal(await js(`getComputedStyle(document.querySelector('#rqEditForm [name=title]')).outlineStyle`),
          'none', theme + ': input has one focus frame');
        await js(`document.querySelector('.rq-detail-content').scrollTop=0;void 0;`);
        if (width === 1440) await shot(theme + '-edit-top');
        const before = await js(`document.querySelector('.rq-detail-footer').getBoundingClientRect().top`);
        await click('#rqTagsInput');
        const after = await js(`document.querySelector('.rq-detail-footer').getBoundingClientRect().top`);
        assert.equal(after, before, theme + ': footer remains fixed while editing tags');
        if (theme === 'azure') await shot(theme + '-edit-tags-' + width);
        await click('[data-rq-edit-cancel]');
        assert.equal(await js(`!!document.querySelector('#rqEditForm')`), false);
        await click('[data-rq-dismiss]');
      }
    }
    report.checks.push('Single-line tags, all labels on hover, no horizontal overflow, fixed header/footer, native edit/cancel and menu actions in 30 layouts',
      'Full desktop CSS across five themes, narrow window and 125% zoom; long titles, tags, notes and materials');
    assert.deepEqual(await js('fixtureErrors'), []); assert.deepEqual(report.errors, []);
    report.ok = true;
  } catch (error) {
    report.error = String(error.stack || error);
    if (win) fs.writeFileSync(path.join(output, 'failure.png'), (await win.webContents.capturePage()).toPNG());
  } finally {
    fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ok: report.ok, layouts: report.layouts.length, checks: report.checks, error: report.error, errors: report.errors}));
    app.exit(report.ok ? 0 : 1);
  }
});
