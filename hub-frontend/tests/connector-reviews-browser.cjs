// Run via hub-backend/test_connector_reviews.py --browser after the Vite build.
// Two isolated Electron sessions use real Hub auth, SQLite, and a sealed synthetic deployment.
const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: pause } = require('node:timers/promises')
const { origin, accounts, source, upgrade, browserSource } = JSON.parse(fs.readFileSync(0, 'utf8'))
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1')
const out = process.env.SODUWORK_TEST_SCREENSHOTS

async function main () {
  await app.whenReady()
  const w = new BrowserWindow({ show: false, width: 1360, height: 900, webPreferences: {
    sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
  } })
  let otherRequests = 0
  w.webContents.session.webRequest.onBeforeRequest((request, respond) => {
    const url = new URL(request.url)
    const cancel = /^https?:$/.test(url.protocol) && url.origin !== origin
    if (cancel) otherRequests++
    respond({ cancel })
  })
  const run = script => w.webContents.executeJavaScript(script)
  async function snap (name) {
    if (out) await pause(190)
    if (out) fs.writeFileSync(path.join(out, name + '.png'),
      (await w.capturePage()).resize({ width: w.getBounds().width }).toPNG())
  }
  async function wait (test, description) {
    for (let i = 0; i < 120; i++) {
      if (await run(test)) return
      await pause(75)
    }
    await snap('error')
    throw Error('Timeout waiting for ' + description)
  }
  async function login (account) {
    await w.loadURL(origin + '/soduwork.png')
    await run(`localStorage.clear(); sessionStorage.clear();
      localStorage.setItem('soduwork.locale','zh-CN')
      localStorage.setItem('soduwork_hub_admin_token',${JSON.stringify(accounts[account])})
      localStorage.setItem('soduwork_hub_admin_user',JSON.stringify({username:${JSON.stringify(account)},isSuper:${account === "admin"},permissions:['integration.manage']}))`)
    await w.loadURL(origin + '/#/connector-reviews')
    await wait("document.querySelector('.crev-page') !== null", 'catalog')
  }
  async function click (text) {
    const button = `[...document.querySelectorAll('button')].find(b=> b.innerText.trim()===${JSON.stringify(text)} && !b.disabled && b.getClientRects().length)`
    await wait(`!!(${button})`, text)
    await run(`(${button}).click()`)
  }
  const state = value => wait(`!!document.querySelector('.crev-row:first-child .crev-${value}') && !document.querySelector('.crev-modal')`, value)
  async function upload (first, declaration = source) {
    await wait("!!document.querySelector('.crev-modal input[type=file]')", 'file')
    await run(`(()=>{
      const input=document.querySelector('.crev-modal input[type=file]')
      const transfer=new DataTransfer()
      transfer.items.add(new File([${JSON.stringify(declaration)}],'ppm.connector.json',{type:'application/json'}))
      input.files=transfer.files
      input.dispatchEvent(new Event('change',{bubbles:true}))
    })()`)
    await wait("!!document.querySelector('.crev-modal .crev-positive')", 'report')
    if (declaration === browserSource) {
      const report = await run("document.querySelector('.crev-modal').innerText")
      for (const expected of ['view_summary', '发现日期', '仅更新目录信息', '仅汇总所选页']) assert.ok(report.includes(expected))
      assert.doesNotMatch(report, /bug_detail|企业策略上架|替换该 ID/)
      await snap('web-import')
    } else assert.ok(await run("document.querySelector('.crev-modal').innerText.includes('bug_detail')"))
    if (first) await run("document.querySelector('.crev-takeover input').click()")
    await click('提交审核')
    await state('pending')
  }
  async function decide (action, status, note) {
    await click('查看详情')
    await click(action)
    await wait("!!document.querySelector('.crev-modal textarea')", 'decision')
    if (note) await run(`(()=>{
      const t=document.querySelector('.crev-modal textarea')
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,${JSON.stringify(note)})
      t.dispatchEvent(new Event('input',{bubbles:true}))
    })()`)
    if (action === '上架') {
      assert.ok(await run("[...document.querySelectorAll('.crev-modal button')].some(b => b.disabled && b.innerText.trim() === '确认上架')"))
      const web = await run("!!document.querySelector('.crev-modal .crev-scope')")
      if (web) {
        const evidence = await run("document.querySelector('.crev-choice').innerText")
        assert.match(evidence, /合成站点 PPM/)
        assert.match(evidence, /e{64}/)
        assert.doesNotMatch(evidence, /已授权主体/)
      }
      await run("document.querySelector('.crev-modal input[type=radio]').click()")
      if (out) await pause(2650)
      await snap(web ? 'web-evidence' : 'policy')
    }
    await click('确认' + action)
    await state(status)
  }
  try {
    await login('author')
    await click('导入声明')
    await upload(true)
    await click('查看详情')
    await wait("!!document.querySelector('.crev-event')", 'audit')
    assert.ok(!(await run("document.querySelector('.crev-modal').innerText.includes('审核通过')")))
    await login('admin')
    if (process.env.SODUWORK_TEST_REFERENCE_UI) {
      for (const id of ['capabilities','plugins','connector-reviews']) {
        await run(`location.hash = '#/${id}'`)
        await pause(1200)
        await snap(id)
      }
    }
    await decide('退回修改', 'rejected', '请核实用途')
    await login('author')
    await click('查看详情')
    await click('重新提交')
    await upload()
    await login('admin')
    await decide('审核通过', 'approved')
    await decide('上架', 'published')
    if (out) await pause(2650)
    await snap('catalog')
    await decide('下架', 'offline', '临时维护')
    await decide('上架', 'published')
    await decide('紧急撤销', 'revoked', '测试撤权')
    await click('查看详情')
    await wait("document.querySelectorAll('.crev-event').length===6", 'six events')
    if (out) await pause(2650)
    await snap('details')
    await run("document.querySelector('.crev-history summary').click()")
    await snap('history')
    await run("document.querySelector('.crev-history summary').click()")
    assert.ok(!(await run("document.body.innerText.includes('fixture-subject')")))
    w.setSize(430, 820)
    await pause(250)
    await snap('narrow')
    assert.ok(await run('document.documentElement.scrollWidth <= innerWidth + 1'))
    await click('关闭')
    await wait("!document.querySelector('.crev-modal')", 'dismiss')
    await snap('mobile-catalog')
    assert.ok(await run('document.querySelector(".crev-page").scrollWidth <= innerWidth + 1'))
    w.setSize(1360, 900)
    await login('author')
    await click('导入声明')
    await upload(false, upgrade)
    await login('admin')
    await state('pending')
    await snap('versions')
    await click('查看详情')
    await wait("document.querySelector('.crev-modal')?.innerText.includes('申请范围扩大')", 'upgrade comparison')
    assert.ok(await run("document.querySelector('.crev-modal').innerText.includes('todo_list')"))
    await snap('diff')
    await click('关闭')
    await run("document.querySelector('.theme-toggle').click()")
    await wait("document.documentElement.dataset.theme === 'dark'", 'dark theme')
    await pause(350)
    await snap('dark')
    await click('查看详情')
    await wait("document.querySelector('.crev-modal')?.innerText.includes('todo_list')", 'dark review')
    await snap('dark-diff')
    assert.ok(await run(`(()=>{
      const style=getComputedStyle(document.querySelector('.crev-modal .btn-primary'))
      const luminance=color=>{
        const [r,g,b]=color.match(/\\d+/g).map(Number).map(v=>v/255).map(v=>v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4)
        return .2126*r+.7152*g+.0722*b
      }
      const fg=luminance(style.color), bg=luminance(style.backgroundColor)
      return (Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05)>=4.5
    })()`), 'review action contrast')
    assert.ok(await run('document.documentElement.scrollWidth <= innerWidth + 1'))
    console.log('PPM Hub review, rejection, resubmission, release, offline, republication and revocation passed')
    await login('author')
    await click('导入声明')
    await upload(true, browserSource)
    await click('查看详情')
    await wait("!!document.querySelector('.crev-scope')", 'web details')
    assert.ok(await run("!document.querySelector('.crev-replay')"), 'author sees no deployment evidence')
    await login('admin')
    await wait("document.querySelectorAll('.crev-row').length === 4", 'both sources')
    await run("document.querySelector('.crev-filters .select-menu-trigger').click()")
    await click('网页适配')
    await wait("document.querySelectorAll('.crev-row').length === 1", 'filtered catalog')
    assert.match(await run("document.querySelector('.crev-row').innerText"), /合成站点 PPM/)
    await decide('审核通过', 'approved')
    await decide('上架', 'published')
    if (out) await pause(2650)
    await snap('web-catalog')
    await click('查看详情')
    await wait("!!document.querySelector('.crev-replay')", 'active evidence')
    assert.match(await run("document.querySelector('.crev-modal').innerText"), /上架回放证据/)
    await snap('web-details')
    w.setSize(430, 820)
    await pause(250)
    await snap('web-narrow')
    assert.ok(await run("document.querySelector('.crev-modal .modal-body').scrollWidth <= document.querySelector('.crev-modal .modal-body').clientWidth + 1"))
    await click('关闭')
    await wait("!document.querySelector('.crev-modal')", 'web dismiss')
    await snap('web-narrow-catalog')
    assert.ok(await run('document.documentElement.scrollWidth <= innerWidth + 1'))
    w.setSize(1360, 900)
    await run("document.querySelector('.theme-toggle').click()")
    await wait("document.documentElement.dataset.theme === 'dark'", 'dark web catalog')
    await click('查看详情')
    await wait("!!document.querySelector('.crev-replay')", 'dark web evidence')
    await pause(300)
    await snap('web-dark')
    await click('关闭')
    await wait("!document.querySelector('.crev-modal')", 'dismiss dark web details')
    await decide('下架', 'offline', '暂停发布')
    await decide('紧急撤销', 'revoked', '结束验证')
    assert.equal(otherRequests, 0)
    console.log('Offline web adapter filter, scope, evidence, metadata listing, offline and revocation passed')
  } finally {
    w.destroy()
  }
}
main().then(() => app.exit(0), error => { console.error(error.message); app.exit(1) })
