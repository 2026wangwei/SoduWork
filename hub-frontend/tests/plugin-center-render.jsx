// Real UI, isolated fixture data. No backend or production mutation is permitted.
import React from 'react'
import { createRoot } from 'react-dom/client'
import { api, setUser } from '../src/api.js'
import { setLocale, getLocale, translateText as tx } from '../src/i18n.js'
import { catalogPlugin } from '../src/plugin-locales.js'
import '../src/styles.css'
import '../src/styles-bugloop.css'
import '../src/styles-devflow.css'
import '../src/design-system.css'
import '../src/page-layouts.css'
import '../src/landing.css'
import '../src/filter-controls.css'
import '../src/admin-controls.css'
import '../src/accessibility.css'
import '../src/responsive-pages.css'
import '../src/dialog-layout.css'
import '../src/screens/detail-layout.css'
import '../src/layout-safety.css'
import '../src/console-theme.css'
import '../src/admin-polish.css'
import './plugin-center-render.css'

const params = new URLSearchParams(location.search)
setLocale('zh-CN') // Chinese journeys must not inherit the headless browser's system language.
document.documentElement.dataset.theme = params.get('theme') || 'light'
setUser({ id: 'isolated-test-admin', isSuper: true })
const failures = [], checks = [], calls = []
let reviewFails = false
const composePlacements = new Map()
let recommendationFails = false, recommendationGate = null
window.addEventListener('error', (event) => failures.push(event.message))
window.addEventListener('unhandledrejection', (event) => failures.push(String(event.reason)))
window.fetch = async () => { throw new Error('Unexpected network request in isolated test') }
const rows = [
  ['prototype', '智能体产品设计', '将业务需求整理为目标、工具与协作流程，交付可以点击体验的 HTML 产品原型。', 'workflow', true],
  ['slides', '演示文稿工坊', '从主题和素材构建故事线，制作版式统一、可直接讲解的演示文稿。', 'skill', true],
  ['bugfix', 'SoduWork · 问题修复', '定位问题、修改代码并自测，提交独立分支。上线在独立发布流程中完成。', 'workflow', true],
  ['hr', '人事服务助手', '连接企业人事系统，查询制度、整理材料，并协助处理日常人事事项。', 'connector', true],
  ['contracts', '合同版本审核', '比较合同修订内容，标注关键条款变化，输出可追溯的审核意见。', 'skill', false],
  ['research', '行业研究简报', '围绕指定主题查找资料、交叉核对来源，形成精炼的研究结论与参考链接。', 'skill', true],
  ['release', 'SoduWork · 集中发布', '汇总已完成的修复与需求，检查待发布版本，完成发布、健康检查与回滚准备。', 'workflow', false],
  ['minutes', '会议纪要与行动项', '整理讨论结论、负责人和截止时间，生成可继续跟进的行动清单。', 'skill', true],
  ['data', '表格与数据分析', '清理数据、核对口径并分析趋势，交付工作簿、图表和结论。', 'skill', true],
]
const plugins = rows.map(([id, name, description, kind, ready], index) => {
  const version = {
    manifest: {}, reviewedEvaluations: { passed: 2, total: 3 },
    id: id + '-v1', version: '1.2.0', trustState: ready ? 'approved' : 'quarantined', enabled: ready,
    visibility: 'organization', createdAt: 1788314400000, provenance: { signatureState: id === 'contracts' ? 'unknown-key' : 'verified', publisherName: index % 2 ? '产品团队' : 'SoduWork 团队' },
    capabilities: { permissionSummary: { runtime: ['files'] }, hasWorkflow: kind === 'workflow', executionMode: kind === 'workflow' ? 'workflow' : 'direct', skills: kind === 'connector' ? [] : ['frontend-design', 'delivery-check'], mcpServers: kind === 'connector' ? ['hr-service'] : [], runtime: ['files'], agentKinds: ['local:codex'], entrypoints: { conversation: true, task: true, automation: kind === 'workflow' } },
    workflow: { nodes: kind === 'workflow' ? [{ key: 'understand', name: '明确需求', type: 'ai' }, { key: 'deliver', name: '完成交付', type: 'ai' }, { key: 'verify', name: '检查成果', type: 'ai_review' }] : [] },
  }
  return { id, activeInstallCount: 7, key: id, qualifiedKey: 'soduwork/' + id, name, description, orgId: index % 3 ? 'fixture-org' : null, sourceKind: index % 3 ? 'soduwork' : 'builtin', enabled: ready, updatedAt: 1788314400000 - index, latestVersion: version, versions: [version], bindings: [], catalogPolicy: { installation: 'available' } }
})
plugins.find((item) => item.id === 'contracts').latestVersion.manifest.setup = {
  title: '合同审核的安装偏好', description: '所选插件版本的配置定义。', preferences: [
    { key: 'enabled', label: '完成后通知', type: 'boolean', required: true, default: false },
    { key: 'retries', label: '重试次数', type: 'number', default: 0, minimum: 0, maximum: 3 },
    { key: 'language', label: '报告语言', type: 'select', default: 'zh-CN', options: [{ value: 'zh-CN', label: '中文报告' }, { value: 'en-US', label: 'English report' }] },
    { key: 'context', label: '合同审核的业务范围与补充说明', type: 'textarea', description: '完整展示长说明和字段值，不能依靠截断省略审核内容。', placeholder: '请填写团队审核规范', maxLength: 500 },
  ],
}
const appFixture = plugins.find(item => item.id === 'contracts')
appFixture.latestVersion.manifest.template = 'app'
appFixture.recommendationKind = 'app'
appFixture.recommendationCoverUrl = ''
function makeCoverImage() {
  const canvas = document.createElement('canvas')
  canvas.width = 1200
  canvas.height = 500
  const context = canvas.getContext('2d')
  context.fillStyle = '#eeeaf7'
  context.fillRect(0, 0, 1200, 500)
  context.translate(600, 250)
  context.rotate(-0.2)
  for (const [i, color] of ['#ccc3e6', '#b1a1da', '#8168b1'].entries()) {
    context.fillStyle = color
    context.beginPath()
    context.roundRect((i - 1) * 90 - 130, (i - 1) * 42 - 145, 260, 290, 24)
    context.fill()
  }
  context.fillStyle = '#ffffff'
  context.fillRect(140, -40, 74, 10)
  context.fillRect(140, 0, 112, 10)
  context.fillRect(140, 40, 112, 10)
  return canvas.toDataURL('image/webp')
}
const coverImage = makeCoverImage()
if (params.get('view') === 'featured-cover') {
  appFixture.catalogPolicy.coverImage = coverImage
  appFixture.catalogPolicy.featured = true
  appFixture.catalogPolicy.coverUrl = location.origin + '/soduwork.png'
}
if (params.get('view') === 'catalog-tabs') {
  appFixture.catalogPolicy.featured = true
  plugins.find(item => item.id === 'prototype').catalogPolicy.featured = true
}
appFixture.latestVersion.capabilities.mcpServers = ['fixture-app-service']
appFixture.versions.push({ ...structuredClone(appFixture.latestVersion), id: 'contracts-old', version: '1.1.0',
  manifest: {}, trustState: 'approved', enabled: true })
if (params.get('view') === 'locale-review') {
  appFixture.latestVersion.manifest.locales = {
    'zh-CN': { name: '运营应用', description: '管理运营工作' },
    'en-US': { name: 'Operations App', description: 'Manage operations', setup: { title: 'App preferences', preferences: { language: { label: 'Report language', options: { 'zh-CN': 'Chinese report', 'en-US': 'English report' } } } } },
    'ko-KR': { name: '운영 앱', description: '운영 관리' },
  }
  appFixture.versions[1].manifest.locales = {
    'zh-CN': { name: '旧运营插件', description: '旧版说明' },
    'en-US': { name: 'Old Operations Plugin', description: 'Old version' },
  }
}
const reviewDetail = 'Compare invoice totals <draft> & currency changes'
const queues = {
  review: [{ id: 'missing-identity', kind: 'review', pluginId: 'contracts', versionId: 'contracts-v1', target: 'versions', title: '核对发布身份', detail: reviewDetail }],
  runtime: [{ id: 'runtime', kind: 'runtime', pluginId: 'prototype', target: 'runs', title: '上次运行需要检查' }],
}
for (const key of Object.keys(api)) api[key] = async () => { failures.push('Unexpected API: ' + key); throw new Error('Unmocked API: ' + key) }
// HTTP responses are immutable snapshots, not shared references to server state.
api.pluginGovernance = async () => structuredClone({ items: plugins, queues })
api.plugins = async () => structuredClone({ items: plugins })
api.pluginDetail = async (id) => { calls.push(['detail', id]); return structuredClone(plugins.find((item) => item.id === id)) }
api.pluginRuns = async () => ({ items: [] })
api.pluginRecommendation = async (id) => {
  calls.push(['recommendation', id])
  if (recommendationFails) throw new Error('Simulated recommendation read failure')
  const echo = { composeRecommended: composePlacements.get(id) === true, sidebarRecommended: Boolean(plugins.find(item => item.id === id)?.catalogPolicy?.sidebarRecommended) }
  if (recommendationGate) await recommendationGate
  return echo
}
api.pluginRollout = async () => ({ items: [], summary: { active: 0, eligible: 0, breaking: 0, blocked: 0 } })
api.pluginEvaluations = async (id) => { calls.push(['evaluation', id]); return { items: [], gate: { caseCount: 0 } } }
api.projects = async () => []
api.pluginCategories = async () => ({ items: [{ key: 'general', name: '通用能力', enabled: true }] })
let latePreview, firstLinkPreview = true
api.previewPluginCover = async (id, body) => {
  calls.push(['cover-preview', id])
  if (body.coverUrl?.includes('__missing-cover')) throw Error('图片无法下载')
  if (body.coverUrl?.includes('__vivid-cover')) throw Error('图片颜色过于鲜艳')
  if (body.coverUrl?.includes('__slow-cover')) {
    await new Promise(resolve => { latePreview = resolve })
    throw Error('Outdated preview')
  }
  const coverDigest = !body.coverUrl ? undefined : firstLinkPreview ? 'changed' : 'current'
  if (body.coverUrl) firstLinkPreview = false
  return { coverImage, coverDigest, width: 1200, height: 500 }
}
api.updatePluginCatalogPolicy = async (id, patch) => {
  calls.push(['recommend', id, patch.coverUpload ? { ...patch, coverUpload: patch.coverUpload.split(',')[0] } : patch])
  const plugin=plugins.find(item=>item.id===id)
  const { composeRecommended, coverUpload, ...policy } = patch
  if (policy.featured && !coverUpload && !('coverUrl' in policy) && !plugin.catalogPolicy.coverImage) {
    policy.coverUrl = plugin.catalogPolicy.coverUrl || plugin.recommendationCoverUrl
  }
  if (policy.coverUrl?.includes('__invalid-cover')) throw Object.assign(Error('图片尺寸不符合要求'), { status: 422 })
  if (policy.coverDigest === 'changed') throw Error('链接中的图片已变化，请重新预览后保存')
  delete policy.coverDigest
  if (coverUpload) policy.coverUrl = ''
  if ('coverUrl' in policy) policy.coverImage = policy.coverUrl || coverUpload ? coverImage : ''
  if (policy.featured && !policy.coverImage && !plugin.catalogPolicy.coverImage) throw Error('Missing artwork')
  if (typeof composeRecommended === 'boolean') composePlacements.set(id, composeRecommended)
  plugin.catalogPolicy={...plugin.catalogPolicy,...policy}
  return structuredClone({ ...plugin.catalogPolicy, composeRecommended: composePlacements.get(id) === true })
}
api.pluginAccessPolicy = async () => ({ use: { mode: 'inherit' }, edit: { mode: 'inherit' }, updatedAt: 0 })
const departments = [
  { id: 'north', name: '华北', orgPath: '示例公司 / 华北' },
  { id: 'north-dev', parentId: 'north', name: '开发', orgPath: '示例公司 / 华北 / 开发' },
  { id: 'south', name: '华南', orgPath: '示例公司 / 华南' },
  { id: 'south-dev', parentId: 'south', name: '开发', orgPath: '示例公司 / 华南 / 开发' },
]
const employees = [
  ['reader', '陈晓', 'xiao.chen', 'north'], ['editor', '林思远', 'siyuan.lin', 'south-dev'],
  ['north-member', '张文', 'wen.zhang', 'north-dev'], ['south-member', '张文', 'wen.zhang2', 'south-dev'],
  ['author', '周宁', 'ning.zhou', 'north'], ['admin', '许安', 'an.xu', 'north'],
].map(([id, name, username, orgId]) => ({
  id, name, username, orgId, orgName: departments.find(team => team.id === orgId).name,
  orgPath: departments.find(team => team.id === orgId).orgPath,
  isCreator: id === 'author', isPluginManager: id === 'admin',
}))
api.pluginAccessCandidates = async (id, versionId) => {
  const version = plugins.find(item => item.id === id).versions.find(item => item.id === versionId)
  if (!version) throw new Error('Permission request must identify a version of the selected plugin')
  return structuredClone({
    versionId, version: version.version, visibility: version.visibility, orgUnits: departments,
    items: employees.map(person => ({ ...person, inVersionAudience: version.visibility === 'users'
      ? ['reader', 'north-member'].includes(person.id) : version.visibility === 'org_units'
        ? person.orgId === 'south-dev' : true })),
  })
}
api.pluginVersionAudience = async versionId => ({ items: versionId === 'contracts-old'
  ? [{ ...departments[2], type: 'org_unit', active: true }]
  : employees.filter(person => ['reader', 'north-member'].includes(person.id)).map(person => ({ ...person, active: true })) })
api.pluginActivity = async () => ({ items: [], total: 0, summary: {}, governance: { items: [], total: 0 } })
api.trustPluginVersion = async (id, enabled, _confirm, note) => {
  calls.push(['trust', id, enabled, note])
  if (reviewFails) throw new Error('Simulated review failure')
  const plugin = plugins.find((item) => item.latestVersion.id === id)
  const version = { ...plugin.latestVersion, trustState: enabled ? 'approved' : 'revoked', enabled }
  plugin.latestVersion = version; plugin.versions = [version]; plugin.enabled = enabled
  return { ok: true }
}
api.simulatePluginVersion = async () => ({ ok: true, checks: [], warnings: [], errors: [] })
const { default: PluginCenter } = await import('../src/screens/PluginCenter.jsx')
// Match the production content selectors without adding the navigation sidebar.
createRoot(document.getElementById('root')).render(<div className="app" style={{display:'contents'}}><main className="content fixture-shell"><header className="fixture-head"><div><small>SoduWork 管理端 / 能力配置</small><h1>插件与应用</h1><p>管理团队共享的工作方法与工具</p></div><span>隔离测试数据</span></header><PluginCenter /></main></div>)

const pause = () => new Promise((resolve) => setTimeout(resolve, 20))
async function until(test) { for (let i = 0; i < 100; i++) { if (test()) return; await pause() } throw new Error('Timeout: ' + test.toString()) }
function check(condition, label) { (condition ? checks : failures).push(label) }
const q = (selector) => document.querySelector(selector)
const all = (selector) => [...document.querySelectorAll(selector)]
const accessCounts = () => all('.plugin-access-summary .access-totals strong').map(node => node.textContent).join('/')
const button = (text, root = document) => [...root.querySelectorAll('button')].find((element) => element.textContent.trim() === text)
async function click(element) { if (!element) throw new Error('Missing control: ' + [...document.querySelectorAll('button')].map(node => node.textContent.trim()).join(' | ')); element.focus(); element.click(); await pause() }
async function select(label, optionText) {
  const trigger = q(`.select-menu-trigger[aria-label="${label}"]`)
  await click(trigger)
  const options = [...trigger.closest('.select-menu').querySelectorAll('[role="option"]')]
  await click(options.find((element) => element.textContent.trim() === optionText || element.textContent.trim().startsWith(optionText + '（')))
}
async function input(value) { const element = q('[aria-label="搜索插件"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(element, value); element.dispatchEvent(new Event('input', { bubbles: true })); await pause() }
async function escape() { document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await pause() }
async function open(id) {
  const plugin = plugins.find(item => item.id === id)
  const type = plugin.latestVersion.manifest.template === 'app' ? 'app' : 'plugin'
  if (q(`#plugin-catalog-tab-${type}`).getAttribute('aria-selected') !== 'true') await click(q(`#plugin-catalog-tab-${type}`))
  const name = catalogPlugin(plugin, getLocale()).name
  await click(q(`[aria-label="${tx('查看{0}详情', [name])}"]`)); await until(() => q('.plugin-title-copy h3'))
}
function readableType() {
  const selector = '.plugin-card *, .plugin-titlebar-v3 *, .plugin-version-history *, .plugin-description-section *, .plugin-preview-setup *'
  const small = all(selector).filter((element) => element.checkVisibility() &&
    [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim()) &&
    parseFloat(getComputedStyle(element).fontSize) < 12)
  check(small.length === 0, 'plugin metadata and version actions use at least 12px: ' +
    small.map((element) => element.className || element.tagName).join(', '))
}
function noOverflow() {
  // Headless virtual time advances timers separately from compositor animations.
  // Measure the resting layout, not a translated frame of the drawer entrance.
  for (const animation of document.getAnimations()) {
    if (animation.effect?.getComputedTiming().iterations !== Infinity) animation.finish()
  }
  readableType()
  if (params.has('width')) {
    const expected = Number(params.get('width'))
    check(innerWidth === expected,
      `viewport is the intended size (${innerWidth}px, requested ${expected}px)`)
  }
  check(document.documentElement.scrollWidth <= innerWidth + 1, 'page has no horizontal overflow')
  if (innerWidth <= 720) {
    const controls = all('.plugin-catalog-refine .select-menu-trigger')
    const count = q('#plugin-catalog-tab-app[aria-selected="true"]') ? 4 : 5
    check(controls.length === count && controls.every((element) => element.getBoundingClientRect().width >= 100), 'narrow-screen filters remain usable, at least 100px wide: '+controls.map(element=>element.getBoundingClientRect().width).join(','))
  }
  for (const element of all('.plugin-card, .plugin-detail-drawer, .plugin-description-facts, .plugin-review-callout, .plugin-catalog-controls, .plugin-preview-setup, .plugin-setup-field, .plugin-access-policy, .plugin-access-summary, .plugin-access-preview, .plugin-access-review')) {
    check(element.scrollWidth <= element.clientWidth + 2, 'content fits: ' + element.className + (element.scrollWidth > element.clientWidth + 2 ? ' ' + JSON.stringify([...element.querySelectorAll('*')].filter((child) => child.checkVisibility() && child.getBoundingClientRect().right > element.getBoundingClientRect().right + 2).map((child) => [child.className, child.getBoundingClientRect().width])) : ''))
    const rect = element.getBoundingClientRect()
    check(rect.left >= -1 && rect.right <= innerWidth + 1, 'element is not clipped by viewport: ' + element.className)
  }
  if (q('.plugin-title-copy')) check(q('.plugin-title-copy').getBoundingClientRect().width >= Math.min(240, innerWidth - 125), 'detail title has readable width')
  for (const scroller of all('.plugin-access-policy .access-scroll')) {
    const title = scroller.querySelector('table').getAttribute('aria-label')
    check(scroller.scrollWidth <= scroller.clientWidth + 1, title + ' shows both grant columns without horizontal scrolling')
  }
}
try {
  await until(() => all('.plugin-card').length === plugins.length - 1)
  check(!q('.plugin-catalog-hero') && !q('.plugin-governance-overview'), 'directory has no overview or stats hero')
  check(calls.length === 0, 'directory does not fetch invisible detail/evaluation')
  const evidence = q('.plugin-card-evidence').textContent
  for (const fact of [tx('本地文件读写'), tx('评测通过：{0}/{1}', [2, 3]), tx('当前安装：{0}', [7])]) {
    check(evidence.includes(fact), 'catalog shows version evidence before opening details: ' + fact)
  }
  const catalogWidth = q('.plugin-catalog').getBoundingClientRect().width
  const columns = getComputedStyle(q('.plugin-card-grid')).gridTemplateColumns.split(' ').length
  check(catalogWidth < 900 || columns === (catalogWidth >= 1240 ? 4 : 3), 'catalog columns adapt to the actual container width')
  check(all('.plugin-card-shell').every(card => getComputedStyle(card).borderTopWidth === '0px'), 'catalog cards have no border')
  check(all('.plugin-card-icon').every(icon => icon.getBoundingClientRect().width === 48), 'catalog artwork uses a consistent 48px size')
  check(!q('.plugin-card-shell .plugin-card-chip, .plugin-card-shell .plugin-app-tag'), 'catalog does not repeat app/category pills')
  check(!q('.plugin-card-shell [aria-label^="推荐 "], .plugin-card-shell [aria-label^="取消推荐 "]'), 'recommendation actions live only in details')
  const view = params.get('view') || 'test'
  if (view === 'test') {
    await click(q('#plugin-catalog-tab-app'))
    check(Boolean(q('.plugin-card-shell[data-catalog-kind="app"]')), 'application tab identifies application cards without a repeated tag')
    check(all('.plugin-card').length === 1, 'application tab excludes ordinary plugins')
    await input('合同'); check(all('.plugin-card').length === 1, 'search is live')
    await open('contracts'); const drawer = q('.plugin-detail-drawer')
    check(drawer.contains(document.activeElement), 'opening drawer moves focus inside')
    await click(button('审核与版本', drawer)); await pause()
    check(!q('.plugin-lifecycle'), 'enterprise review has no platform evaluation rail')
    check(Boolean(button('核对发布者')), 'unknown enterprise signing identity has recovery action')
    check(button('审核并上架', q('.plugin-review-callout')).disabled, 'unregistered signing identity cannot be approved')
    check(!calls.some(([kind]) => kind === 'evaluation'), 'enterprise review never fetches strict evaluations')
    await click(q('.plugin-contract-disclosure summary')); readableType(); noOverflow()
    await click(button('退回修改', drawer)); await until(() => q('.modal-mask'))
    check(drawer.inert, 'parent drawer is inert during confirmation')
    check(q('.modal').contains(document.activeElement), 'nested confirmation takes keyboard focus')
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }))
    check(q('.modal').contains(document.activeElement), 'nested confirmation traps keyboard focus')
    check(Number(getComputedStyle(q('.modal-mask')).zIndex) > Number(getComputedStyle(q('.plugin-detail-overlay')).zIndex), 'confirmation is above drawer')
    check(button('确认退回').disabled, 'rejection requires a reason')
    await escape(); check(!q('.modal-mask') && Boolean(q('.plugin-detail-drawer')), 'Escape closes nested confirmation only')
    await escape(); check(!q('.plugin-detail-drawer'), 'Escape closes detail')
    check(q('[aria-label="搜索插件"]').value === '合同' && all('.plugin-card').length === 1, 'closing detail retains filters')
    check(document.activeElement.matches('.plugin-card'), 'closing detail restores trigger focus')
    await open('contracts'); await click(button('审核与版本', q('.plugin-detail-drawer')))
    await click(button('退回修改')); await until(() => q('.modal-mask'))
    const note = q('.modal textarea')
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(note, '请补充用途和权限说明')
    note.dispatchEvent(new Event('input', { bubbles: true })); await pause()
    reviewFails = true; await click(button('确认退回')); await pause()
    check(Boolean(q('.modal-mask')) && q('.modal textarea').value === '请补充用途和权限说明', 'failed review preserves dialog and written feedback')
    reviewFails = false
    await escape()
    await until(() => button('放弃改动'))
    await click(button('放弃改动'))
    await until(() => !q('.modal-mask'))
    await escape()
    plugins.find((item) => item.id === 'contracts').latestVersion.provenance.signatureState = 'verified'
    await open('contracts'); await click(button('审核与版本', q('.plugin-detail-drawer')))
    await click(button('审核并上架', q('.plugin-review-callout'))); await pause()
    check(q('.plugin-title-state').textContent.includes('已上架'), 'enterprise approval updates detail in one action')
    check(!calls.some(([kind]) => kind === 'evaluation'), 'enterprise approval does not add evaluation steps')
    await escape()
    check(q('.plugin-card-shell').textContent.includes('已上架'), 'approval updates the matching catalog card')
    await click(q('.filter-clear[aria-label="清空搜索插件"]')); check(all('.plugin-card').length === 1, 'search clear retains the application tab')
    await click(q('#plugin-catalog-tab-plugin')); check(all('.plugin-card').length === 8, 'plugin tab excludes applications')
    await select('能力类型', '工作流'); check(all('.plugin-card').length === 3, 'type filter works immediately')
    await select('插件来源', '企业提交'); check(all('.plugin-card').length === 1, 'combined source filter works immediately')
    await click(q('.filter-clear[aria-label="恢复能力类型默认值"]')); check(all('.plugin-card').length === 5, 'clearing type retains the source filter')
    await click(q('.filter-clear[aria-label="恢复插件来源默认值"]')); check(all('.plugin-card').length === 8, 'clearing source restores directory')
    await select('插件状态', '待处理')
    check(all('.plugin-card').length === 1 && q('.state-published'), 'attention and publication are independent')
    await click(q('.filter-clear[aria-label="恢复插件状态默认值"]')); check(all('.plugin-card').length === 8, 'clearing status restores directory')
    await open('slides')
    await click(button('使用配置', q('.plugin-detail-drawer'))); await pause()
    check(Boolean(q('.plugin-settings-panel')), 'configuration remains available')
    await click(button('运行记录', q('.plugin-detail-drawer'))); check(q('.plugin-runs-panel').textContent.includes('还没有运行记录'), 'empty run state uses real data')
    plugins[0].latestVersion.capabilities.evaluationCases = [{ key: 'fresh', name: 'Fresh' }]
    await escape(); await open('prototype'); await click(button('审核与版本', q('.plugin-detail-drawer')))
    await until(() => calls.some(([kind]) => kind === 'evaluation') && q('.evaluation-case'))
    check(Boolean(q('.plugin-lifecycle')), 'platform review retains strict evaluation')
    check(Boolean(q('.evaluation-brief button') && q('.evaluation-actions .btn-primary')), 'super administrators may start system evaluations')
    const scopeNote = q('.plugin-access-scope-note')
    check(scopeNote.textContent.includes('“插件管理员”仅指超级管理员') && scopeNote.scrollHeight <= scopeNote.clientHeight + 1, 'system review explains the administrator role without truncation')
    await click(button('使用配置', q('.plugin-detail-drawer')))
    check(Boolean(q('.plugin-cover-actions') && q('.plugin-catalog-save')), 'super administrators retain system recommendations and catalog policy')
    const editRule = q('[data-access-kind="edit"]')
    await click(editRule.querySelector('.select-menu-trigger'))
    await click(button('Hub 内所有企业成员', editRule))
    check(editRule.textContent.includes('对本 Hub 内所有企业的成员开放'), 'system-wide edit grants warn about the cross-company scope')
    await escape()
    api.pluginAccessPolicy = async () => { throw new Error('Simulated permission read failure') }
    await open('release'); await click(button('审核与版本', q('.plugin-detail-drawer')))
    const meta = q('.plugin-title-meta').textContent
    check(meta.includes('权限加载失败') && !meta.includes('Hub 内所有企业成员'), 'failed review permission reads never imply Hub-wide use')
    await click(button('审核通过', q('.plugin-review-callout')))
    await until(() => q('.modal-mask'))
    check(q('.plugin-risk-list').textContent.includes('单独授予使用权限不会开放编辑'), 'platform approval explains edit access without promoting use-only members')
    await escape()
    await escape()
    setUser({ id: 'company-admin', permissions: ['plugin.read', 'plugin.manage'] })
    await open('prototype'); await click(button('审核与版本', q('.plugin-detail-drawer')))
    await until(() => q('.evaluation-case'))
    check(!q('.evaluation-brief button, .evaluation-actions button'), 'company administrators cannot start system evaluations or access advanced launch options')
    await escape()
    plugins.find(item => item.id === 'release').latestVersion.capabilities.evaluationCases = [{ key: 'live' }, { key: 'ready' }]
    api.pluginEvaluations = async () => ({ gate: { caseCount: 2 }, items: [
      { id: 'one', caseKey: 'live', state: 'running' },
      { id: 'two', caseKey: 'ready', state: 'completed', verdict: 'pending', result: { contract: { ok: true } } },
    ] })
    await open('release'); await click(button('审核与版本', q('.plugin-detail-drawer')))
    check(!q('.plugin-review-callout, .plugin-version-actions .primary'), 'company administrators cannot approve platform versions')
    await until(() => q('.evaluation-case'))
    check(Boolean(button('停止') && button('发现问题') && q('.plugin-rollout-panel')), 'company administrators retain evaluation cancel, review and rollout')
    await click(button('使用配置', q('.plugin-detail-drawer')))
    check(!q('.plugin-access-policy'), 'platform permissions are reserved for super administrators')
    check(!q('.plugin-cover-actions, .plugin-catalog-save') && Boolean(q('.binding-zone button')), 'system catalog controls stay read-only without removing local binding controls')
    setUser({ id: 'isolated-test-admin', isSuper: true })
    await escape(); await click(button('制作与上架说明')); await until(() => q('.modal-mask'))
    check(q('.modal-mask').textContent.includes('本机试用'), 'client-making and trial guide is accessible')
    await escape()
  } else if (view === 'permissions' || view === 'permissions-teams' || view === 'permissions-long') {
    const saved = new Map()
    const initial = { use: { mode: 'inherit' }, edit: { mode: 'inherit' }, updatedAt: 0 }
    Object.assign(appFixture.latestVersion, { visibility: 'users', audienceCount: 2 })
    api.pluginAccessPolicy = async id => structuredClone(saved.get(id) || initial)
    api.updatePluginAccessPolicy = async (id, body) => {
      check(body.expectedUpdatedAt === (saved.get(id)?.updatedAt || 0), 'save uses the loaded revision')
      saved.set(id, structuredClone({ use: body.use, edit: body.edit, updatedAt: body.expectedUpdatedAt + 1 }))
      return structuredClone(saved.get(id))
    }
    const member = id => q(`.plugin-access-members tr[data-member-id="${id}"]`)
    const grant = (id, kind) => member(id).querySelector(`input[data-grant="${kind}"]`)
    const teamGrant = (id, kind) => q(`.plugin-access-teams tr[data-team-id="${id}"] input[data-grant="${kind}"]`)
    const included = checkbox => checkbox.checked && checkbox.dataset.included === 'true'
    const direct = checkbox => checkbox.checked && checkbox.dataset.included !== 'true'
    const save = () => click(button('保存权限', q('.plugin-access-policy')))
    async function choose(kind, mode) {
      const rule = q(`[data-access-kind="${kind}"]`)
      await click(rule.querySelector('.select-menu-trigger'))
      await click(button(mode, rule))
    }
    async function settings() {
      await click(button('使用配置', q('.plugin-detail-drawer')))
      await until(() => member('reader') && q('.plugin-access-summary'))
    }
    async function preview(id) {
      await click(member(id).querySelector('button[data-preview-member]'))
      const panel = q('.plugin-access-preview')
      check(panel.textContent.includes(employees.find(item => item.id === id).name), 'selecting ' + id + ' updates the client preview')
      return panel.textContent
    }
    async function filterRows(table, text) {
      const search = q(table + ' input[type="search"]')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(search, text)
      search.dispatchEvent(new Event('input', { bubbles: true })); await pause()
    }
    async function openSearchMenu(section) {
      const trigger = q(section + ' .select-menu-input')
      trigger.scrollIntoView({ block: 'center' })
      await click(trigger)
      const menu = trigger.closest('.select-menu')
      const action = menu.querySelector('.select-menu-input-action').getBoundingClientRect()
      const field = trigger.getBoundingClientRect()
      check(action.top >= field.top - 1 && action.bottom <= field.bottom + 1, section + ' arrow fits inside the input')
      const popup = menu.querySelector('.select-menu-popover')
      const box = popup.getBoundingClientRect()
      check(box.width > 0 && box.left >= -1 && box.right <= innerWidth + 1 && box.top >= -1 && box.bottom <= innerHeight + 1, section + ' popup stays on screen')
      check(popup.scrollWidth <= popup.clientWidth + 1, section + ' handles long labels without horizontal clipping')
      return popup
    }
    if (view === 'permissions-long') {
      employees[1].username = 'design.operations.accessibility.review'
      employees[1].orgPath = '示例公司 / 华南 / 研发中心 / 企业应用 / 体验设计与多语言协作支持部'
      await open('contracts'); await settings()
      const filter = await openSearchMenu('.plugin-access-members')
      await click(button('示例公司 / 华南', filter))
      check(all('tr[data-member-id]').length === 2 && member('editor') && member('south-member'), 'a department filter includes descendants')
      setLocale('en-US'); await pause()
      const people = await openSearchMenu('.plugin-access-preview')
      await click([...people.querySelectorAll('[role="option"]')].find(option => option.textContent.includes('林思远')))
      check(member('editor').classList.contains('is-active'), 'preview selection highlights the matching directory row')
      await openSearchMenu('.plugin-access-preview')
    } else if (view === 'permissions-teams') {
      await open('contracts'); await settings()
      check(member('reader').textContent.includes('版本发布范围') && member('author').textContent.includes('原作者'), 'inheritance uses the immutable audience and original author')
      check(member('admin').textContent.includes('插件管理员') && member('editor').textContent.includes('未授权'), 'managers retain access outside the version audience')
      check(accessCounts() === '4/2', 'the inherited summary adds the author and administrator to two version recipients')
      await filterRows('.plugin-access-members', '张文 华南')
      check(all('tr[data-member-id]').length === 1 && member('south-member').textContent.includes('示例公司 / 华南 / 开发'), 'department path disambiguates members with the same name')
      await filterRows('.plugin-access-members', '')
      await choose('use', '指定人员')
      await click(grant('reader', 'use'))
      await choose('edit', '指定团队 / 部门')
      await filterRows('.plugin-access-teams', '开发')
      for (const [team, branch] of [['north-dev', '华北'], ['south-dev', '华南']]) {
        const field = teamGrant(team, 'edit')
        check(field.closest('tr').textContent.includes(branch) && field.getAttribute('aria-label').includes(branch),
          'duplicate department names retain their branch in search and the checkbox label')
      }
      await filterRows('.plugin-access-teams', '华南 开发')
      check(all('tr[data-team-id]').length === 1 && Boolean(teamGrant('south-dev', 'edit')), 'department path disambiguates teams with the same name')
      await filterRows('.plugin-access-teams', '')
      await click(teamGrant('south', 'edit'))
      check(included(teamGrant('south-dev', 'edit')) && teamGrant('south-dev', 'edit').disabled, 'a parent edit grant reaches its child department')
      check(included(grant('editor', 'use')) && !grant('north-member', 'use').checked, 'a team editor inherits use without granting the other branch')
      check(accessCounts() === '4/3', 'direct users and editors are counted once')
      await save()
      const mixed = saved.get('contracts')
      check(mixed.use.userIds.join() === 'reader' && mixed.edit.orgUnitIds.join() === 'south', 'mixed grants persist only the direct account and parent department')
      await choose('use', '指定团队 / 部门')
      await click(teamGrant('north-dev', 'use'))
      check(included(teamGrant('south', 'use')) && included(teamGrant('south-dev', 'use')), 'editors also have use in the team table')
      await save()
      check(saved.get('contracts').use.orgUnitIds.join() === 'north-dev' && !saved.get('contracts').use.userIds.length, 'switching modes clears inactive accounts without materializing implied teams')
      await preview('editor')
    } else {
      for (const id of ['slides', 'contracts']) {
        await open(id); await settings()
        await choose('use', '指定人员')
        await choose('edit', '指定人员')
        check(button('保存权限', q('.plugin-access-policy')).disabled, 'empty targeted grants block saving')
        await click(grant('reader', 'use'))
        await click(grant('editor', 'edit'))
        check(direct(grant('reader', 'use')) && !grant('reader', 'edit').checked, 'use alone never enables editing')
        check(included(grant('editor', 'use')), 'an edit grant is also shown in the use column')
        check(accessCounts() === '3/2', 'summary includes the reader, editor and administrator')
        check((await preview('reader')).includes('仅可使用'), 'a use-only client cannot edit')
        check((await preview('editor')).includes('可使用和编辑'), 'the editor preview includes use')
        if (id === 'slides') check(q('.plugin-title-meta').textContent.includes('使用权限 · 全公司成员'), 'drafts do not change the saved audience')
        await save()
        const policy = saved.get(id)
        check(policy.use.userIds.join() === 'reader' && policy.edit.userIds.join() === 'editor', id + ' stores independent grants')
        check(q('.plugin-release-channels').textContent.includes('使用权限 · 指定人员和编辑者'), 'distribution reflects saved rules')
        if (id === 'slides') {
          await click(grant('editor', 'use'))
          await click(grant('editor', 'edit'))
          check(direct(grant('editor', 'use')), 'separate use survives revoking edit')
          await click(grant('editor', 'edit'))
          await click(grant('editor', 'use'))
          check(included(grant('editor', 'use')), 'removing separate use restores the included checkmark')
          await click(grant('editor', 'edit'))
          check(!grant('editor', 'use').checked, 'edit revocation removes implied use')
          await click(grant('editor', 'edit'))
          await choose('use', '不单独授予使用权限')
          await save()
          check(q('.plugin-title-state').textContent.includes('仅编辑者可使用'), 'editors retain use without direct grants')
          check(q('.plugin-release-channels article').classList.contains('is-ready'), 'the listed version remains available to editors')
          check(q('.plugin-release-channels').textContent.includes('使用权限 · 仅编辑者可使用'), 'distribution respects implied access')
        }
        await escape()
      }
      await open('contracts')
      const savedPolicy = api.pluginAccessPolicy
      let finishReview
      api.pluginAccessPolicy = () => new Promise(resolve => { finishReview = resolve })
      await click(button('审核与版本', q('.plugin-detail-drawer')))
      await until(() => finishReview)
      api.pluginAccessPolicy = savedPolicy
      await settings()
      finishReview(initial); await pause()
      check(q('.plugin-title-meta').textContent.includes('使用权限 · 指定人员和编辑者'), 'a late review reply cannot override the reopened settings')
      check(direct(grant('reader', 'use')) && direct(grant('editor', 'edit')) && included(grant('editor', 'use')), 'reopening restores direct and included grants')
      await preview('editor')
    }
    if (view !== 'permissions-long') {
      document.activeElement.blur()
      const target = q(innerWidth > 720 ? '.plugin-access-policy' : view === 'permissions' ? '.plugin-access-preview' : '.plugin-access-teams')
      q('.plugin-detail-drawer-body').scrollTop += target.getBoundingClientRect().top - q('.plugin-detail-tabs').getBoundingClientRect().bottom - 12
    }
  } else if (view === 'catalog-tabs') {
    check(all('.plugin-card').length === 8 && !q('.plugin-app-tag'), 'default plugin tab excludes applications')
    await select('插件状态', '已推荐')
    check(all('.plugin-card').length === 1 && q('.plugin-card-name').textContent === '智能体产品设计', 'recommended plugin filter uses the existing featured flag')
    q('#plugin-catalog-tab-plugin').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); await pause()
    check(q('#plugin-catalog-tab-app').getAttribute('aria-selected') === 'true' && document.activeElement.id === 'plugin-catalog-tab-app', 'keyboard selects and focuses application tab')
    check(all('.plugin-card').length === 1 && q('.state-pending'), 'recommendation status survives tab switch and includes a pending recommended application')
    check(q('[aria-label="插件状态"]').textContent.includes('已推荐'), 'selected recommendation status stays visible')
    await input('合同'); await click(q('#plugin-catalog-tab-plugin'))
    check(all('.plugin-card').length === 0, 'tab switch retains the search query')
    await click(q('#plugin-catalog-tab-app'))
    check(all('.plugin-card').length === 1, 'application matches combined search and recommendation filters')
    await click(q('.plugin-catalog-result button'))
    check(q('[aria-label="搜索插件"]').value === '' && q('[aria-label="插件状态"]').textContent.includes('全部应用'), 'reset action clears search and status together')
    check(q('#plugin-catalog-tab-app').getAttribute('aria-selected') === 'true', 'reset action preserves the active application tab')
  } else if (view === 'simulation') {
    await open(plugins[0].id)
    await click(button('审核与版本'))
    const preflight = button('预检')
    await click(preflight.closest('details').querySelector('summary'))
    await click(preflight)
    let finish
    api.simulatePluginVersion = () => new Promise(resolve => { finish = resolve })
    await click(button('开始模拟'))
    await until(() => Boolean(finish))
    const modal = q('.plugin-page.modal')
    const close = button('关闭', modal)
    const mask = modal.closest('.modal-mask')
    check(close.disabled, 'Footer close is disabled during preflight')
    check(modal.querySelector('.mx').disabled, 'Header close is disabled during preflight')
    await click(close)
    check(modal.isConnected, 'The footer keeps the pending report open')
    await click(modal.querySelector('.mx'))
    mask.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    await click(mask)
    await escape()
    check(modal.isConnected, 'Header, backdrop and Escape retain the pending report')
    finish({ ok: true, checks: [], plan: [] })
    await until(() => q('.plugin-sim-verdict.ok'))
    await click(button('关闭', modal))
    check(!modal.isConnected, 'The finished report can be closed')
    await click(preflight)
    api.simulatePluginVersion = async () => { throw new Error('Fixture failure') }
    await click(button('开始模拟'))
    await until(() => button('开始模拟') && !button('开始模拟').disabled)
    await escape()
    check(!q('.plugin-sim-empty'), 'A failed preflight can be dismissed with Escape')
  } else if (view === 'bulk-import') {
    const files = ['正常包.zip', '待检查.zip'].map(name => new File(['样本文本'], name))
    let rejectSingle
    api.importPlugin = () => new Promise((resolve, reject) => { rejectSingle = reject })
    const nativeClick = HTMLInputElement.prototype.click
    try {
      HTMLInputElement.prototype.click = function () {
        if (this.type !== 'file') return nativeClick.call(this)
        const transfer = new DataTransfer()
        for (const file of files) transfer.items.add(file)
        this.files = transfer.files
        this.dispatchEvent(new Event('change', { bubbles: true }))
      }
      await click(button('导入并送审'))
      await until(() => Boolean(rejectSingle))
      await click(q('.plugin-admin-more summary'))
      await click(all('.plugin-admin-more button').find(item => item.textContent.includes('批量导入')))
    } finally {
      HTMLInputElement.prototype.click = nativeClick
    }
    let finishImport
    api.bulkImportPlugins = () => new Promise(resolve => { finishImport = resolve })
    await click(q('.plugin-bulk-rights input'))
    await click(button('提交 2 个包审核'))
    await until(() => Boolean(finishImport))
    rejectSingle(new Error('测试单包未通过校验'))
    await until(() => button('导入并送审'))
    check(Boolean(button('正在校验并导入…')), 'The bulk import still shows validation in progress after the single import finishes')
    const modal = q('.plugin-bulk-import').closest('.modal')
    const cancel = button('取消', modal)
    check(cancel.disabled && modal.querySelector('.mx').disabled, 'Both close buttons are disabled while importing')
    await click(cancel)
    await escape()
    const mask = modal.closest('.modal-mask')
    mask.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    await click(mask)
    check(modal.isConnected && !button('放弃改动'), 'A pending import retains its draft without offering to discard it')
    finishImport({ imported: 1, failed: 1, items: [
      { filename: files[0].name, ok: true }, { filename: files[1].name, ok: false, error: '样本未通过校验' },
    ] })
    await until(() => q('.plugin-bulk-result .bad'))
    check(q('.plugin-bulk-result .bad').textContent.includes('样本未通过校验'), 'The report retains the failed file and its validation error')
    check(q('.plugin-bulk-rights input').checked, 'The report keeps the authorization choice submitted with the batch')
    await click(button('关闭', q('.plugin-page .modal-foot')))
    check(!q('.plugin-bulk-import'), 'The completed report can be closed')
    await until(() => document.activeElement === q('.plugin-admin-more summary'))
  } else if (view === 'recommend') {
    const card=q('.plugin-card-shell')
    plugins[0].catalogPolicy.sidebarRecommended = true
    plugins[0].catalogPolicy.composeRecommended = true
    await open(plugins[0].id)
    await click(button('推荐',q('.plugin-detail-drawer')));await until(()=>q('.modal-mask'))
    check(!q('.modal [role="switch"]') && !!q('.modal input[type="file"]'), 'plugins expose only carousel artwork without app placements')
    check(!q('.modal .rec-section') && !calls.some(([kind])=>kind==='recommendation'), 'plugin settings do not request or hint at app placements')
    check(q('.modal .btn-primary').disabled, 'carousel requires artwork before saving')
    const input=q('.modal input[type="url"]')
    const coverUrl='https://assets.example.test/cover.webp'
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,location.origin+'/__missing-cover.png')
    input.dispatchEvent(new Event('input',{bubbles:true}));await pause()
    await until(()=>q('.modal .plugin-cover-preview[data-status="error"]'))
    check(input.value.endsWith('/__missing-cover.png'),'failed preview preserves the entered URL')
    check(q('.modal .btn-primary').disabled && !q('.modal img'), 'broken link is not displayed or submitted')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'https://assets.example.test/__vivid-cover.png')
    input.dispatchEvent(new Event('input',{bubbles:true}))
    await until(()=>q('.modal .plugin-cover-preview')?.textContent.includes('过于鲜艳'))
    check(q('.modal .btn-primary').disabled, 'excessively vivid artwork cannot be recommended')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'https://assets.example.test/__slow-cover.png')
    input.dispatchEvent(new Event('input',{bubbles:true}))
    await until(()=>latePreview)
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,coverUrl)
    input.dispatchEvent(new Event('input',{bubbles:true}));await pause()
    await until(()=>q('.modal .plugin-cover-preview[data-status="ready"]'))
    latePreview(); await pause()
    check(q('.modal .plugin-cover-preview img')?.naturalWidth===1200,'an outdated link error cannot replace the newer preview')
    await click(button('保存',q('.modal')))
    await until(()=>q('.modal .plugin-cover-preview')?.textContent.includes('已变化'))
    check(q('.modal .btn-primary').disabled, 'a changed link must be previewed again')
    await click(q('.modal [aria-label="重新预览"]'))
    await until(()=>q('.modal .plugin-cover-preview img')?.naturalWidth===1200)
    await click(button('保存',q('.modal')));await until(()=>!q('.modal-mask'))
    check(Boolean(card.querySelector('.plugin-card-recommended-mark')),'recommendation shows the colorful thumbs-up on its card')
    check(calls.some(([kind,id,patch])=>kind==='recommend'&&patch.featured&&patch.coverUrl===coverUrl&&patch.coverDigest==='current'),'cover is saved with the refreshed preview digest')
    await until(()=>q('.plugin-featured-cover .plugin-cover-preview[data-status="ready"]'))
    check(q('.plugin-featured-cover img').src===coverImage,'detail renders the validated snapshot without fetching the link')
    await click(button('编辑推荐',q('.plugin-detail-drawer')));await until(()=>q('.modal-mask'))
    await click(button('取消推荐',q('.modal')));await until(()=>!q('.modal-mask'))
    check(!card.querySelector('.plugin-card-recommended-mark'),'cancel recommendation removes the thumbs-up marker')
    check(!q('.plugin-featured-cover'),'cancel recommendation removes the featured cover section')
    const previewCount=()=>calls.filter(([kind])=>kind==='cover-preview').length
    const previousPreviews=previewCount()
    await click(q('.plugin-cover-actions [aria-label="推荐设置"]'));await until(()=>q('.modal-mask'))
    check(q('.modal input[type="url"]').value===coverUrl,'settings restore saved artwork')
    await escape()
    await click(button('推荐',q('.plugin-detail-drawer')));await until(()=>q('.plugin-featured-cover'))
    check(!q('.modal-mask') && previewCount()===previousPreviews,'saved URL recommends immediately using its existing snapshot')
    check(!('coverUrl' in calls.filter(([kind])=>kind==='recommend').at(-1)[2]), 'recommending again omits cover fields')
    check(calls.filter(([kind])=>kind==='recommend').every(([,id,patch])=>!('composeRecommended' in patch) && !('sidebarRecommended' in patch)), 'plugin save and cancellation never modify app placements')
    await escape(); await open('contracts')
    const drawer=q('.plugin-detail-drawer')
    check(Boolean(button('推荐',drawer)),'newly imported application exposes recommendation in its detail header')
    await click(button('推荐',drawer));await until(()=>q('.modal-mask'))
    check(drawer.inert,'recommendation suspends the parent detail drawer')
    check(q('.modal').textContent.includes('审核通过并上架'),'pending app recommendation explains its publication requirement')
    await escape()
    check(!q('.modal-mask')&&Boolean(q('.plugin-detail-drawer')),'Escape closes recommendation without closing application detail')
    await click(button('推荐',drawer));await until(()=>q('.modal-mask'))
    check(q('#optApp').textContent.includes('应用页') && !q('#optApp').textContent.includes('插件市场'), 'applications keep their own placements')
    await escape(); await escape()
    const uploaded = plugins.find(item=>item.id==='hr')
    await open(uploaded.id)
    const pluginDrawer=q('.plugin-detail-drawer')
    await click(button('推荐',pluginDrawer));await until(()=>q('.modal-mask'))
    const chooseFile = file => {
      const files = new DataTransfer()
      files.items.add(file)
      const input = q('.modal input[type="file"]')
      input.files = files.files
      input.dispatchEvent(new Event('change',{bubbles:true}))
    }
    chooseFile(new File([new Uint8Array(2097153)],'large.png',{type:'image/png'}))
    await until(()=>q('.modal .plugin-cover-preview[data-status="error"]'))
    check(q('.modal .btn-primary').disabled && previewCount()===previousPreviews, 'oversize upload is rejected before sending it to the server')
    const imageBytes=Uint8Array.from(atob(coverImage.split(',')[1]), c=>c.charCodeAt(0))
    chooseFile(new File([imageBytes],'cover.webp',{type:'image/webp'}))
    await until(()=>q('.modal .plugin-cover-preview img')?.naturalWidth===1200)
    await click(button('保存',q('.modal')));await until(()=>!q('.modal-mask'))
    const savedUpload = calls.filter(([kind])=>kind==='recommend').at(-1)[2]
    check(savedUpload.coverUpload==='data:image/webp;base64' && !('coverUrl' in savedUpload) && !('coverDigest' in savedUpload), 'upload saves independently from any link')
    await click(button('编辑推荐',pluginDrawer));await until(()=>q('.modal-mask'))
    await click(button('取消推荐',q('.modal')));await until(()=>!q('.modal-mask'))
    await click(button('推荐',pluginDrawer));await until(()=>q('.plugin-featured-cover'))
    check(!q('.modal-mask') && uploaded.catalogPolicy.coverImage===coverImage, 'saved upload recommends directly after cancelling')
    await click(button('编辑推荐',pluginDrawer));await until(()=>q('.modal .plugin-cover-preview img')?.naturalWidth===1200)
    check(q('.modal input[type="url"]').value==='' && !q('.modal .btn-primary').disabled,'existing upload needs no replacement URL')
    await escape(); await escape()
    const sample = plugins.find(item=>item.id==='slides')
    sample.recommendationCoverUrl='https://assets.example.test/__invalid-cover.png'
    sample.recommendationKind='plugin'
    sample.latestVersion.manifest.coverUrl='https://assets.example.test/__unapproved.png'
    sample.latestVersion.trustState='quarantined'
    sample.latestVersion.enabled=false
    await open(sample.id)
    await click(q('.plugin-cover-actions button'))
    await until(()=>q('.modal .plugin-cover-preview[data-status="error"]'))
    check(q('.modal .btn-primary').disabled && q('.modal .plugin-cover-preview').textContent.includes('尺寸'), 'invalid manifest artwork opens the editor for replacement')
    const replacement=q('.modal input[type="url"]')
    check(replacement.value===sample.recommendationCoverUrl && Object.keys(calls.filter(([kind])=>kind==='recommend').at(-1)[2]).join()==='featured', 'quick action lets the server resolve approved artwork only')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(replacement,coverUrl)
    replacement.dispatchEvent(new Event('input',{bubbles:true}))
    await until(()=>q('.modal .plugin-cover-preview img')?.naturalWidth===1200)
    check(q('.modal-title').textContent.includes('插件市场') && !q('.modal .btn-primary').disabled, 'new artwork can be saved after a rejected manifest link')
    const editor = q('.modal .plugin-cover-editor')
    check(editor.scrollWidth <= editor.clientWidth + 1, 'cover editor fits the viewport')
  } else if (view === 'recommend-policy') {
    const legacy = plugins.find(item => item.id === 'slides')
    legacy.catalogPolicy = { featured: true, installation: 'available', coverUrl: 'https://assets.example.test/__missing-cover.png' }
    setUser({ id: 'isolated-reader', permissions: ['plugin.read'] })
    await open(legacy.id)
    check(!q('.plugin-title-cover') && !q('.plugin-cover-preview'), 'read-only detail has no upload prompt for a missing private snapshot')
    await escape()
    setUser({ id: 'isolated-test-admin', isSuper: true })
    await open(legacy.id)
    await click(button('使用配置', q('.plugin-detail-drawer')))
    await until(() => q('.plugin-catalog-policy .plugin-cover-preview[data-status="error"]'))
    await click(q('.plugin-catalog-fields > label:nth-child(2) .select-menu-trigger'))
    await click(button('已下架', q('.plugin-catalog-fields')))
    check(!q('.plugin-catalog-save').disabled, 'failed legacy artwork leaves the installation policy editable')
    await click(q('.plugin-catalog-save'))
    await until(() => legacy.catalogPolicy.installation === 'not_available')
    const patch = calls.find(([kind]) => kind === 'recommend')[2]
    check(!('featured' in patch) && !('coverUrl' in patch) && !('coverUpload' in patch), 'installation changes leave the expired link and existing placement alone')
    await click(q('.plugin-catalog-featured button'))
    check(!!button('移除封面', q('.plugin-catalog-policy')), 'an editable policy cover can be removed after disabling the placement')
    await escape()
    const declared = plugins.find(item => item.id === 'hr')
    declared.recommendationCoverUrl = 'https://assets.example.test/declared.png'
    await open(declared.id)
    await click(button('使用配置', q('.plugin-detail-drawer')))
    await until(() => q('.plugin-catalog-policy .plugin-cover-link button'))
    const refresh = q('.plugin-catalog-policy .plugin-cover-link button')
    check(!refresh.disabled && !q('.plugin-catalog-policy .plugin-cover-preview'), 'refresh works before the first optional preview')
    check(!button('移除封面', q('.plugin-catalog-policy')), 'an immutable manifest link has no remove action')
    await click(refresh)
    await until(() => q('.plugin-catalog-policy .plugin-cover-preview img')?.naturalWidth === 1200)
    check(!q('.plugin-catalog-save').disabled, 'the approved manifest preview can be saved to the policy')
    q('.plugin-catalog-policy').scrollIntoView({ block: 'center' })
  } else if (view === 'recommend-state') {
    for (const [compose, featured] of [[true, false], [false, true], [true, true], [false, false]]) {
      composePlacements.set('contracts', compose)
      appFixture.catalogPolicy.featured = featured
      appFixture.catalogPolicy.coverUrl = featured ? 'https://assets.example.test/cover.webp' : ''
      appFixture.catalogPolicy.coverImage = featured ? coverImage : ''
      await open('contracts')
      await until(() => q('.plugin-cover-actions button') && !q('.plugin-cover-actions button').disabled)
      const label = compose || featured ? '编辑推荐' : '推荐'
      check(Boolean(button(label, q('.plugin-cover-actions'))), `saved placements (${compose}, ${featured}) show ${label} before opening settings`)
      check(Boolean(q('.plugin-recommend-status')) === (compose || featured), `saved placements (${compose}, ${featured}) show the correct recommendation status`)
      await click(q('.plugin-cover-actions button')); await until(() => q('.rec-modal'))
      check(q('#optCompose').getAttribute('aria-checked') === String(compose) && q('#optApp').getAttribute('aria-checked') === String(featured), 'settings echo saved app placements')
      await click(q('#optCompose')); await click(q('#optApp'))
      await click(button('关闭', q('.rec-modal')))
      await until(() => button('放弃改动'))
      await click(button('放弃改动'))
      await until(() => !q('.rec-modal'))
      check(Boolean(button(label, q('.plugin-cover-actions'))), 'closing unsaved changes preserves the saved recommendation label')
      await escape(); await open('contracts')
      await until(() => q('.plugin-cover-actions button') && !q('.plugin-cover-actions button').disabled)
      check(Boolean(button(label, q('.plugin-cover-actions'))), 'reopening detail preserves the saved recommendation label')
      await escape()
    }
    await open('contracts')
    await until(() => q('.plugin-cover-actions button') && !q('.plugin-cover-actions button').disabled)
    await click(button('推荐', q('.plugin-cover-actions'))); await until(() => q('.rec-modal'))
    check(q('.rec-modal .btn-primary').disabled, 'apps require an explicitly selected placement')
    await click(q('#optCompose')); await click(button('保存', q('.rec-modal')))
    await until(() => !q('.rec-modal'))
    check(Boolean(button('编辑推荐', q('.plugin-cover-actions'))) && Boolean(q('.plugin-recommend-status')), 'saving compose-only recommendation updates the status immediately')
    await escape(); await open('contracts')
    await until(() => q('.plugin-cover-actions button') && !q('.plugin-cover-actions button').disabled)
    check(Boolean(button('编辑推荐', q('.plugin-cover-actions'))), 'saved compose-only recommendation survives detail remount')
    await click(q('.plugin-cover-actions button')); await until(() => q('.rec-modal'))
    await click(button('取消推荐', q('.rec-modal'))); await until(() => !q('.rec-modal'))
    check(Boolean(button('推荐', q('.plugin-cover-actions'))) && !q('.plugin-recommend-status'), 'cancel removes the status immediately')
    await escape(); await open('contracts')
    await until(() => q('.plugin-cover-actions button') && !q('.plugin-cover-actions button').disabled)
    check(Boolean(button('推荐', q('.plugin-cover-actions'))) && !q('.plugin-recommend-status'), 'cancel remains effective after detail remount')
    await escape()
    appFixture.catalogPolicy.sidebarRecommended = true
    await open('contracts')
    await until(() => q('.plugin-cover-actions button') && !q('.plugin-cover-actions button').disabled)
    check(Boolean(button('编辑推荐', q('.plugin-cover-actions'))), 'sidebar-only recommendation is recognized before opening settings')
    await click(q('.plugin-cover-actions button')); await until(() => q('.rec-modal'))
    check(q('#optSidebar').getAttribute('aria-checked') === 'true', 'settings echo the saved sidebar placement')
    check(q('#optCompose').getAttribute('aria-checked') === 'false' && q('#optApp').getAttribute('aria-checked') === 'false', 'sidebar placement is independent of existing placements')
    await click(button('保存', q('.rec-modal'))); await until(() => !q('.rec-modal'))
    check(calls.filter(([kind]) => kind === 'recommend').at(-1)[2].sidebarRecommended === true, 'saving sends administrator sidebar placement')
    await click(q('.plugin-cover-actions button')); await until(() => q('.rec-modal'))
    await click(button('取消推荐', q('.rec-modal'))); await until(() => !q('.rec-modal'))
    check(appFixture.catalogPolicy.sidebarRecommended === false, 'cancel recommendation removes sidebar placement too')
    await escape()
    composePlacements.set('contracts', true)
    recommendationFails = true
    await open('contracts')
    await until(() => q('.plugin-cover-actions button') && !q('.plugin-cover-actions button').disabled)
    check(Boolean(button('推荐设置', q('.plugin-cover-actions'))) && !q('.plugin-recommend-status'), 'failed initial lookup does not claim the app is unrecommended')
    const writesBeforeRetry = calls.filter(([kind]) => kind === 'recommend').length
    await click(q('.plugin-cover-actions button'))
    check(!q('.rec-modal') && calls.filter(([kind]) => kind === 'recommend').length === writesBeforeRetry, 'failed settings lookup does not open an empty editable draft or write placements')
    recommendationFails = false
    await click(q('.plugin-cover-actions button')); await until(() => q('.rec-modal'))
    check(q('#optCompose').getAttribute('aria-checked') === 'true', 'retry recovers the saved compose placement')
    await escape()
    for (const [locale, status, edit] of [['en-US', 'Recommended', 'Edit']]) {
      setLocale(locale); await pause()
      check(q('.plugin-recommend-status')?.textContent === status && Boolean(button(edit, q('.plugin-cover-actions'))), 'recommendation state follows locale ' + locale)
      noOverflow()
    }
    setLocale('zh-CN'); await pause(); await escape()
    let releaseRecommendation
    recommendationGate = new Promise(resolve => { releaseRecommendation = resolve })
    await open('contracts')
    check(q('.plugin-cover-actions button').disabled && !button('推荐', q('.plugin-cover-actions')), 'pending lookup never offers an unconfirmed recommendation action')
    await escape(); await open('prototype')
    recommendationGate = null
    releaseRecommendation()
    await until(() => q('.plugin-cover-actions button') && !q('.plugin-cover-actions button').disabled)
    check(Boolean(button('推荐', q('.plugin-cover-actions'))) && !q('.plugin-recommend-status') && !q('.rec-modal'), 'late lookup from a closed app cannot change another plugin or reopen settings')
    await escape(); await open('contracts')
    await until(() => q('.plugin-cover-actions button') && !q('.plugin-cover-actions button').disabled)
    noOverflow()
  } else if (view === 'recommend-en') {
    setLocale('en-US'); await pause()
    function compactRecommendation(label) {
      noOverflow()
      const status = q('.plugin-recommend-status').getBoundingClientRect()
      const action = q('.plugin-cover-actions button').getBoundingClientRect()
      const group = q('.plugin-recommend-control').getBoundingClientRect()
      check(Math.abs((status.top + status.bottom) / 2 - (action.top + action.bottom) / 2) <= 2, label + ': status and action stay on one row')
      check(group.height <= 44, label + ': control does not grow into a tall box')
      check(q('.plugin-cover-actions button').textContent === 'Edit', label + ': visible action uses compact English copy')
      check(q('.plugin-cover-actions button').getAttribute('aria-label').startsWith('Edit recommendation '), label + ': accessible name preserves the full action')
    }
    for (const featured of [false, true]) {
      composePlacements.set('contracts', true)
      appFixture.catalogPolicy.featured = featured
      appFixture.catalogPolicy.coverUrl = featured ? 'https://assets.example.test/cover.webp' : ''
      appFixture.catalogPolicy.coverImage = featured ? coverImage : ''
      await open('contracts')
      await until(() => q('.plugin-cover-actions button') && !q('.plugin-cover-actions button').disabled)
      compactRecommendation(featured ? 'featured cover' : 'compose-only placement')
      q('.plugin-title-cover').style.width = '220px'
      compactRecommendation('constrained recommendation area')
      await click(q('.plugin-cover-actions button')); await until(() => q('.rec-modal'))
      if (!featured) await click(q('#optApp'))
      const cover = q('.rec-modal input[type="url"]')
      const draft = location.origin + '/soduwork.png?draft=1'
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(cover, draft)
      cover.dispatchEvent(new Event('input', { bubbles: true })); await pause()
      setLocale('zh-CN'); await pause()
      check(q('.rec-modal input[type="url"]').value === draft && q('#optCompose').getAttribute('aria-checked') === 'true', 'switching to Chinese preserves the recommendation draft')
      setLocale('en-US'); await pause()
      check(q('.rec-modal input[type="url"]').value === draft, 'switching back to English preserves the recommendation draft')
      await click(q('.rec-foot-danger')); await until(() => !q('.rec-modal'))
      check(Boolean(button('Recommend', q('.plugin-cover-actions'))) && !q('.plugin-recommend-status'), 'unrecommended English action says Recommend')
      setLocale('zh-CN'); await pause()
      check(Boolean(button('推荐', q('.plugin-cover-actions'))) && !q('.plugin-recommend-status'), 'unrecommended Chinese action remains 推荐')
      setLocale('en-US'); await pause(); await escape()
    }
    composePlacements.set('contracts', true)
    appFixture.catalogPolicy.featured = false
    await open('contracts')
    await until(() => q('.plugin-cover-actions button') && !q('.plugin-cover-actions button').disabled)
    compactRecommendation('final English detail')
  } else if (view === 'featured-cover') {
    await open('contracts')
    await until(()=>q('.plugin-featured-cover .plugin-cover-preview[data-status="ready"]'))
    check(q('.plugin-featured-cover img').naturalWidth>0,'existing recommended application shows its cover when detail opens')
    const cover = q('.plugin-featured-cover'), action = button('编辑推荐', cover)
    check(Boolean(cover.closest('.plugin-titlebar-v3')), 'cover belongs to the top plugin summary')
    check(Boolean(action), 'recommendation action remains beside the plugin summary')
    const bounds = cover.getBoundingClientRect(), actionBounds = action.getBoundingClientRect()
    check(actionBounds.left >= bounds.left && actionBounds.right <= bounds.right && actionBounds.top >= bounds.top && actionBounds.bottom <= bounds.bottom, 'recommendation action stays within cover bounds')
    if (innerWidth > 640) check(bounds.left >= q('.plugin-title-copy').getBoundingClientRect().right, 'wide layout places cover to the right of the summary')
    check(!q('.plugin-title-aside .plugin-card-quick-action'), 'status row keeps only the primary action')
    for (const locale of ['en-US', 'zh-CN']) {
      setLocale(locale); await pause()
      noOverflow()
      const previewBounds = cover.querySelector('.plugin-cover-preview').getBoundingClientRect()
      const controls = cover.querySelector('.plugin-cover-actions').getBoundingClientRect()
      const group = cover.querySelector('.plugin-recommend-control').getBoundingClientRect()
      check(controls.top >= previewBounds.bottom - 1 && controls.top <= previewBounds.bottom + 1, locale + ': the artwork and action footer form one continuous card')
      check(group.top >= previewBounds.bottom + 8, locale + ': recommendation controls keep visible spacing below the artwork')
      check(group.left >= previewBounds.left - 1 && group.right <= previewBounds.right + 1, locale + ': recommendation controls align within the artwork width')
      check(cover.getBoundingClientRect().width <= 242, locale + ': the cover card remains compact beside the summary')
    }
  } else if (view === 'locale-review') {
    await click(q('#plugin-catalog-tab-app'))
    check(q('.plugin-card-name').textContent === '运营应用', 'imported app catalog reads Chinese metadata')
    setLocale('en-US'); await pause()
    check(q('.plugin-card-name').textContent === 'Operations App', 'catalog updates metadata on locale switch')
    await open('contracts')
    check(q('.plugin-title-copy h3').textContent.includes('Operations App'), 'detail reads English from selected manifest')
    const languageReview = all('details').find(item => item.querySelector('summary')?.textContent.includes('Language variants'))
    await click(languageReview.querySelector('summary'))
    check(languageReview.textContent.includes('运营应用') && languageReview.textContent.includes('운영 앱'), 'review exposes every declared language')
    await click(button('Reviews and versions', q('.plugin-detail-drawer')))
    check(q('.plugin-preview-setup').textContent.includes('Report language'), 'installation contract uses translated field labels')
    const history = all('details').find(item => item.querySelector('summary')?.textContent.includes('Version history'))
    await click(history.querySelector('summary'))
    await click(all('.plugin-version-main').find(item => item.textContent.includes('v1.1.0')))
    check(q('.plugin-title-copy h3').textContent.includes('Old Operations Plugin'), 'old review never borrows latest version translations')
    setLocale('zh-CN'); await pause()
    check(q('.plugin-title-copy h3').textContent.includes('旧运营插件'), 'open version review switches back to Chinese')
    setLocale('en-US'); await pause()
    await click(all('.plugin-version-main').find(item => item.textContent.includes('v1.2.0')))
    await click(button(tx('退回修改'), q('.plugin-review-callout')))
    await until(() => q('.modal-mask'))
    check(q('.modal').textContent.includes('Operations App'), 'review confirmation uses the localized immutable version name')
    await escape()
    q('.plugin-detail-drawer-body').scrollTop = 0
  } else if (view === 'app-review') {
    api.pluginAccessPolicy = async () => ({ use: { mode: 'users', userIds: ['reader'] }, edit: { mode: 'org_units', orgUnitIds: ['south'] } })
    await open('contracts'); const drawer = q('.plugin-detail-drawer')
    check(q('.plugin-title-copy .plugin-app-tag')?.textContent === '应用', 'selected application version has a detail tag')
    await click(q('.plugin-issue-list').closest('details').querySelector('summary'))
    const reviewRow = q('.plugin-issue-list button')
    check(reviewRow.textContent.includes('核对发布身份') && reviewRow.textContent.includes(reviewDetail), 'review row shows the target and literal version summary')
    await click(reviewRow)
    check(q('.plugin-review-callout .plugin-app-tag')?.textContent === '应用', 'application review reuses the plugin review callout with a tag')
    const meta = q('.plugin-title-meta').textContent
    check(meta.includes('使用权限 · 指定人员和编辑者') && !meta.includes('全公司成员'), 'app review reads saved permissions before opening settings')
    check(meta.includes('编辑改进权限 · 指定团队及其下级部门和插件管理员'), 'app review separates team editors from individual readers')
    await until(() => q('.plugin-access-review .plugin-access-summary'))
    const review = q('.plugin-access-review')
    check(review.textContent.includes('已覆盖版本发布范围'), 'reviewers can tell when saved access overrides the original publication audience')
    check(!review.querySelector('input[data-grant]'), 'review shows saved access without exposing draft controls')
    const [users, editors] = all('.plugin-access-review .access-recipients')
    check(accessCounts() === '4/3' && users.textContent.includes('陈晓') && users.textContent.includes('林思远'), 'review includes the direct reader and team editors')
    check(!editors.textContent.includes('陈晓') && editors.textContent.includes('林思远') && editors.textContent.includes('许安'), 'review excludes the direct reader from editors and includes administrators')
    const disclosure = all('details').find(item => item.querySelector('summary')?.textContent.includes('版本记录与回退'))
    await click(disclosure.querySelector('summary'))
    const versionButtons = () => all('.plugin-version-main')
    await click(versionButtons().find(item => item.textContent.includes('v1.1.0')))
    check(!q('.plugin-title-copy .plugin-app-tag'), 'reviewing an older ordinary version does not borrow the latest app tag')
    await click(versionButtons().find(item => item.textContent.includes('v1.2.0')))
    check(Boolean(q('.plugin-title-copy .plugin-app-tag')), 'switching back restores the selected version app tag')
    await click(button('退回修改', q('.plugin-review-callout')))
    await until(() => q('.modal-mask'))
    check(q('.modal .plugin-app-tag')?.textContent === '应用', 'review confirmation identifies the application being reviewed')
    await escape()
    setLocale('en-US'); await pause()
    check(q('.plugin-title-copy .plugin-app-tag')?.textContent === 'App', 'application tag switches to English App')
    check(q('.plugin-review-callout').textContent.includes('Edit access includes use.'), 'review access guidance switches languages')
    const stateNote = q('.plugin-title-state > span')
    check(stateNote.getBoundingClientRect().width >= Math.min(180, innerWidth - 100), 'review status remains readable beside the application identity')
  } else if (view === 'catalog-en') {
    setLocale('en-US'); await pause()
    check(q('[aria-label="Search plugins"]') !== null, 'catalog switches to English')
  } else if (view === 'contract' || view === 'contract-en') {
    await open('contracts'); await click(button('审核与版本', q('.plugin-detail-drawer')))
    const contract = q('.plugin-preview-setup')
    check(Boolean(contract) && all('.plugin-setup-field').length === 4, 'selected version installation preferences are present')
    check(!contract.querySelector('input,textarea,select,form,button'), 'install contract is read-only')
    check(contract.textContent.includes('默认值否') && contract.textContent.includes('默认值0'), 'false and zero defaults are visible')
    setLocale('en-US'); await pause()
    check(contract.textContent.includes('Installation settings') && contract.textContent.includes('Default valueNo'), 'open contract switches to English')
    check(contract.textContent.includes('合同审核的安装偏好') && contract.textContent.includes('报告语言'), 'publisher text remains unchanged')
    setLocale('zh-CN'); await pause()
    check(contract.textContent.includes('安装设置清单') && contract.textContent.includes('默认值否'), 'open contract switches back to Chinese')
    if (view === 'contract-en') { setLocale('en-US'); await pause() }
    contract.scrollIntoView({ block: 'start' }); q('.plugin-detail-drawer-body').scrollTop -= 100
  } else if (view === 'detail' || view === 'mobile-detail') {
    await open('slides')
  } else if (view === 'review' || view === 'nested') {
    Object.assign(appFixture.latestVersion, { visibility: 'users', audienceCount: 2 })
    Object.assign(appFixture.versions[1], { visibility: 'org_units', audienceCount: 1 })
    if (view === 'review') appFixture.latestVersion.provenance.signatureState = 'verified'
    await open('contracts')
    await click(button('使用配置', q('.plugin-detail-drawer')))
    check(q('.plugin-audience-copy').textContent.includes('这是提交时的名单'), 'settings distinguish original recipients from live use grants')
    await click(button('审核与版本', q('.plugin-detail-drawer')))
    await until(() => q('.plugin-access-review .plugin-access-summary'))
    check(q('.plugin-access-review').textContent.includes('沿用插件版本的发布范围'), 'review identifies inherited grants')
    const history = q('.plugin-version-history').closest('details')
    await click(history.querySelector('summary'))
    await click(all('.plugin-version-main').find(item => item.textContent.includes('v1.1.0')))
    check(q('.plugin-title-meta').textContent.includes('指定 1 个团队（含下级部门）和编辑者'), 'inherited permissions follow the reviewed version, not a previous audience response')
    check(q('.plugin-access-review .access-recipients').textContent.includes('林思远'), 'older audience includes members of the selected department')
    await click(all('.plugin-version-main').find(item => item.textContent.includes('v1.2.0')))
    check(q('.plugin-title-meta').textContent.includes('指定 2 位成员和编辑者'), 'inherited use includes original members and editors')
    check(!q('.plugin-access-review .access-recipients').textContent.includes('林思远') && accessCounts() === '4/2', 'switching back restores the version-specific recipients')
    await click(history.querySelector('summary'))
    await click(button('调整权限', q('.plugin-access-review')))
    await until(() => q('.plugin-access-members'))
    check(Boolean(q('.plugin-settings-panel')), 'review opens the permission editor for the selected version')
    await click(button('审核与版本', q('.plugin-detail-drawer')))
    await until(() => q('.plugin-access-review .plugin-access-summary'))
    document.activeElement.blur()
    if (innerWidth <= 720) {
      const card = q('.plugin-access-review')
      q('.plugin-detail-drawer-body').scrollTop += card.getBoundingClientRect().top - q('.plugin-detail-tabs').getBoundingClientRect().bottom - 12
    } else q('.plugin-detail-drawer-body').scrollTop = 0
    if (view === 'nested') { await click(button('退回修改')); await until(() => q('.modal-mask')) }
  }
  await new Promise((resolve) => setTimeout(resolve, 350)); noOverflow()
} catch (error) { failures.push(error.stack || String(error)) }
document.getElementById('out').textContent = JSON.stringify({ passed: checks.length, failures, viewport: { width: innerWidth, clientWidth: document.documentElement.clientWidth }, calls }, null, 2)
document.documentElement.dataset.testComplete = failures.length ? 'failed' : 'passed'
