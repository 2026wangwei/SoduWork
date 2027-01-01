import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import React from 'react'
import { createComponentHarness } from './helpers/react-harness.mjs'
import { setLocale } from '../src/i18n.js'

const row = { id: 'review-1', connectorId: 'example.ppm', status: 'pending', version: '0.2.0', revision: 7,
  submittedBy: 'fixture', events: [], targets: [] }
const target = { targetId: 'reviewed-target', provider: 'example', active: false }
const web = { ...row, connectorId: 'example.ppm.browser', driver: 'browser.read/1', site: 'ppm' }
const replay = { targetId: 'reviewed-replay', site: 'ppm', provider: 'browser:ppm', environment: 'synthetic',
  active: false, expiresAt: '2099-01-01T00:00:00Z', replayDigest: 'e'.repeat(64) }
const adapter = site => JSON.parse(readFileSync(new URL(
  '../../docs/superpowers/plans/connector-platform/' + site + '.browser.json', import.meta.url), 'utf8'))
function text(item) {
  if (Array.isArray(item)) return item.map(text).join('')
  if (React.isValidElement(item)) return text(item.props.children)
  return String(item ?? '')
}

async function mount(t, component, props = {}, api = {}, data = null) {
  setLocale('zh-CN')
  const saved = []
  const ui = { Modal: 'Modal', Icon: 'Icon', Loading: 'Loading', ErrorState: 'ErrorState', useAsync: () => ({ data }) }
  const page = await createComponentHarness(new URL('../src/screens/ConnectorReviews.jsx', import.meta.url), {
    privateExports: [component], exportName: component, props: { row, onSaved: value => saved.push(value), ...props },
    dependencies: { '../api.js': { api }, '../ui.jsx': ui, '../ListPager.jsx': 'Pager',
      '../FilterControls.jsx': { FilterInput: 'FilterInput', FilterSelect: 'FilterSelect' },
      './connector-reviews.css': {} },
  })
  t.after(() => page.unmount())
  const buttons = () => page.nodes(n => n.type === 'button', page.render().props.foot)
  const last = () => buttons().at(-1).props
  const field = type => page.nodes(n => n.type === 'input' && n.props.type === type || n.type === type)[0]?.props
  const select = async file => {
    await field('file').onChange({ target: { files: [file] } })
    page.render()
  }
  return { page, saved, select, buttons, last, field }
}

test('server paging keeps the anchor, cancels stale reads and resets when filtering', async t => {
  const reads = []
  const f = await mount(t, 'ConnectorReviews', { me: { isSuper: true } }, {
    searchConnectorReviews: (params, signal) => new Promise(resolve => reads.push({ params, signal, resolve })),
  })
  const { page } = f
  const field = type => page.nodes(n => n.type === type)[0].props
  const respond = async (request, total, name) => {
    request.resolve({ page: request.params.page, anchor: 'latest', total, counts: { all: total, approved: 5 },
      items: [{ ...row, submittedAt: '2026-01-01T00:00:00Z', connectorId: name }] })
    await page.flush()
  }
  page.render()
  await respond(reads[0], 35, 'first.provider')
  assert.equal(field('Pager').pages, 2)
  assert.match(text(page.render()), /待上架5/)
  page.act(() => field('Pager').onChange(2))
  assert.deepEqual(reads[1].params, { limit: 30, page: 2, anchor: 'latest', source: '', status: 'all', q: '', labels: [] })
  await respond(reads[1], 35, 'second.provider')
  assert.match(text(page.render()), /second.provider/)
  const tab = page.nodes(n => n.type === 'button' && text(n) === '待上架5')[0]
  page.act(() => tab.props.onClick())
  assert.equal(reads[2].params.status, 'approved')
  assert.equal(reads[2].params.page, 1)
  assert.equal(reads[2].params.anchor, undefined)
  page.act(() => field('FilterSelect').onChange({ target: { value: web.driver } }))
  assert.ok(reads[2].signal.aborted)
  assert.equal(reads[3].params.source, web.driver)
  await respond(reads[3], 2, 'web.provider')
  await respond(reads[2], 70, 'stale.provider')
  assert.equal(field('Pager').total, 2)
  assert.doesNotMatch(text(page.render()), /stale.provider/)
  for (const value of ['网', ' 网页适配 ']) page.act(() => field('FilterInput').onChange({ target: { value } }))
  await new Promise(resolve => setTimeout(resolve, 250))
  assert.equal(reads.length, 5)
  assert.deepEqual(reads[4].params, { limit: 30, page: 1, source: web.driver, status: 'approved',
    q: '网页适配', labels: [web.driver] })
})

test('only managers see fixed publication hints and an unavailable target never enables publish', async t => {
  for (const [targetIssue, hint] of [
    ['READS_DISABLED', /读取未启用/], ['DEPLOYMENT_UNAVAILABLE', /无法读取受管部署配置/],
    ['APPLICATION_UNAVAILABLE', /应用注册和凭据引用/], ['NO_MATCHING_MAPPING', /尚无匹配策略/],
    ['unexpected raw error', /尚无匹配策略/],
  ]) {
    const data = { ...row, targetIssue, status: 'approved' }
    const admin = await mount(t, 'ReviewDetail', {}, {}, { ...data, canManage: true })
    assert.equal(admin.last().disabled, true)
    assert.match(text(admin.page.render()), hint)
    assert.doesNotMatch(text(admin.page.render()), /unexpected raw error/)
    const author = await mount(t, 'ReviewDetail', {}, {}, data)
    assert.doesNotMatch(text(author.page.render()), hint)
  }
})

test('first submission requires explicit publication acknowledgement and submits the exact previewed source', async t => {
  const source = ' { "id":"example.ppm" }\n'
  const writes = []
  const f = await mount(t, 'ImportDeclaration', {}, {
    preflightConnectorReview: async value => {
      assert.equal(value, source)
      return { report: row, firstSubmission: true }
    },
    submitConnectorReview: async value => { writes.push(value); return row },
  })
  assert.equal(f.last().disabled, true)
  await f.select(new Blob([source]))
  assert.equal(f.last().disabled, true)
  assert.match(text(f.page.render()), /首次上架将替换/)
  f.page.act(() => f.field('checkbox').onChange({ target: { checked: true } }))
  assert.equal(f.last().disabled, false)
  await f.last().onClick()
  assert.deepEqual(writes, [source])
  assert.deepEqual(f.saved, [row])
})

test('choosing an invalid file after preflight removes the old submission and does not send invalid UTF-8', async t => {
  let reads = 0
  const f = await mount(t, 'ImportDeclaration', {}, {
    preflightConnectorReview: async () => { reads++; return { report: row, firstSubmission: false } },
  })
  await f.select(new Blob(['{}']))
  assert.equal(f.field('checkbox'), undefined, 'an existing ID does not require first submission confirmation')
  assert.equal(f.last().disabled, false)
  for (const file of [new Blob([Uint8Array.of(0xff)]), new Blob(['x'.repeat(65537)]), new Blob()]) {
    await f.select(file)
    assert.equal(f.last().disabled, true)
    assert.ok(f.page.nodes(n => n.props.role === 'alert').length)
  }
  assert.equal(reads, 1)
})

test('resubmission cannot silently replace the rejected connector with another ID', async t => {
  const f = await mount(t, 'ImportDeclaration', { original: row }, {
    preflightConnectorReview: async () => ({ report: { connectorId: 'example.other' }, firstSubmission: false }),
  })
  await f.select(new Blob(['{}']))
  assert.equal(f.last().disabled, true)
  assert.match(text(f.page.render()), /同一连接器/)
})

test('review decisions are limited by status, authorship and administrative rights', async t => {
  for (const [context, labels] of [
    [{ canWithdraw: true, canManage: true }, ['关闭', '撤回送审']],
    [{ canReview: true, canManage: true }, ['关闭', '退回修改', '审核通过']],
    [{ status: 'approved', targets: [target] }, ['关闭']],
    [{ status: 'published' }, ['关闭']],
    [{ status: 'approved', canManage: true }, ['关闭', '紧急撤销', '上架']],
    [{ status: 'offline', canManage: true, targets: [target] }, ['关闭', '紧急撤销', '上架']],
    [{ status: 'published', canManage: true }, ['关闭', '紧急撤销', '下架']],
    [{ status: 'revoked', canManage: true }, ['关闭']],
    [{ status: 'superseded', canManage: true }, ['关闭']],
    [{ status: 'rejected' }, ['关闭', '重新提交']],
    [{ status: 'withdrawn' }, ['关闭', '重新提交']],
  ]) {
    const f = await mount(t, 'ReviewDetail', {}, {}, { ...row, ...context })
    assert.deepEqual(f.buttons().map(text), labels)
    if (labels.includes('上架')) assert.equal(f.last().disabled, !context.targets?.length)
    if (!context.canManage) assert.doesNotMatch(text(f.page.render()), /策略已失效|尚无匹配策略/)
  }
})

test('only explicit target selection can publish, and stale actions cannot be replayed from the dialog', async t => {
  const writes = []
  let refreshed = false
  const f = await mount(t, 'Decision', { row: { ...row, targets: [target] }, action: 'publish',
    onConflict: () => { refreshed = true } }, {
    decideConnectorReview: async (...args) => { writes.push(args); throw Object.assign(Error('deployment changed'), { status: 409 }) },
  })
  assert.equal(f.last().disabled, true)
  f.page.act(() => f.field('radio').onChange())
  assert.equal(f.last().disabled, false)
  await f.last().onClick()
  assert.deepEqual(writes, [[row.id, { action: 'publish', revision: 7, note: '', targetId: target.targetId }]])
  assert.match(text(f.page.render()), /deployment changed/)
  assert.deepEqual(f.buttons().map(text), ['返回列表'])
  f.last().onClick()
  assert.equal(refreshed, true)
  assert.deepEqual(f.saved, [])
})

for (const action of ['reject', 'offline', 'revoke']) {
  test(action + ' requires a nonempty reason and preserves the original revision', async t => {
    const writes = []
    const f = await mount(t, 'Decision', { action }, {
      decideConnectorReview: async (...args) => { writes.push(args); return row },
    })
    f.page.act(() => f.field('textarea').onChange({ target: { value: '   ' } }))
    assert.equal(f.last().disabled, true)
    f.page.act(() => f.field('textarea').onChange({ target: { value: ' Scope changed  ' } }))
    assert.equal(f.last().disabled, false)
    await f.last().onClick()
    assert.deepEqual(writes, [[row.id, { action, revision: row.revision, note: 'Scope changed' }]])
    assert.deepEqual(f.saved, [row])
  })
}

test('report shows access expansion, reordered tools and projected fields, and respects hidden comparisons', async t => {
  const declaration = { id: 'example.ppm', version: '0.2.0', driver: 'mcp.http/1', authNeeds: ['userOAuth'],
    tools: [{ name: 'product_list', purpose: 'List products', terms: ['List'], output: { expose: ['name'] } }] }
  const report = { previousVersion: '0.1.0', changedCapabilities: ['products.read'], scopeExpanded: true,
    addedFields: ['product_list.name'], toolOrderChanged: true }
  const f = await mount(t, 'Report', { declaration, report })
  const visible = text(f.page.render())
  for (const value of ['申请范围扩大', '工具顺序', 'products.read', 'product_list.name', 'List products']) {
    assert.ok(visible.includes(value))
  }
  const hidden = text(f.page.render({ declaration, report: { ...report, comparisonHidden: true } }))
  assert.doesNotMatch(hidden, /products.read|product_list.name|0\.1\.0/)
  assert.match(hidden, /仅超级管理员/)
})

test('synthetic web import uses catalog-only consent and cannot change site or driver on resubmission', async t => {
  const declaration = adapter('ppm')
  const f = await mount(t, 'ImportDeclaration', { original: web }, {
    preflightConnectorReview: async source => ({ report: web, declaration: JSON.parse(source), firstSubmission: true }),
  })
  await f.select(new Blob([JSON.stringify(declaration)]))
  assert.match(text(f.page.render()), /仅更新目录信息/)
  assert.doesNotMatch(text(f.page.render()), /替换该 ID/)
  assert.equal(f.last().disabled, true)
  f.page.act(() => f.field('checkbox').onChange({ target: { checked: true } }))
  assert.equal(f.last().disabled, false)
  for (const modified of [{ site: 'erp' }, { driver: 'mcp.http/1' }]) {
    await f.select(new Blob([JSON.stringify({ ...declaration, ...modified })]))
    assert.equal(f.last().disabled, true)
    assert.match(text(f.page.render()), /同一连接器/)
  }
})

test('web report distinguishes requested fields from page headers and shows scope changes only to reviewers', async t => {
  const report = { previousVersion: '0.1.0', scopeExpanded: true, addedFields: ['view_summary.date'],
    recipeDigest: 'a'.repeat(64), policyVersion: 1 }
  for (const site of ['ppm', 'erp']) {
    const declaration = adapter(site)
    const f = await mount(t, 'WebScope', { declaration, report })
    const summary = () => text(f.page.nodes(n => n.type === 'dl')[0])
    for (const label of [declaration.view.label, ...declaration.view.statuses, declaration.view.columns.date]) {
      assert.ok(summary().includes(label))
    }
    f.page.render({ declaration: { ...declaration, fields: ['status'] }, report })
    assert.ok(!summary().includes(declaration.view.columns.date))
    assert.ok(!summary().includes(declaration.view.columns.id))
    const g = await mount(t, 'Report', { declaration, report })
    assert.match(text(g.page.render()), /申请范围扩大.*view_summary\.date/)
    assert.doesNotMatch(text(g.page.render({ declaration, report: { ...report, comparisonHidden: true } })), /view_summary\.date/)
  }
})

test('missing, mismatched and expired replay evidence prevent publication without blocking revocation', async t => {
  for (const targets of [[], [target], [{ ...replay, site: 'erp' }], [{ ...replay, provider: 'browser:erp' }],
    [{ ...replay, environment: 'live' }], [{ ...replay, replayDigest: 'partial' }], [{ ...replay, expiresAt: '2000-01-01T00:00:00Z' }]]) {
    const f = await mount(t, 'ReviewDetail', {}, {}, { ...web, status: 'approved', canManage: true, targets })
    assert.equal(f.last().disabled, true)
    assert.match(text(f.page.render()), /缺少有效回放证据/)
    const g = await mount(t, 'ReviewDetail', {}, {}, { ...web, status: 'published', canManage: true, targets })
    assert.match(text(g.page.render()), /回放证据已失效/)
    assert.deepEqual(g.buttons().map(text), ['关闭', '紧急撤销', '下架'])
  }
  const author = await mount(t, 'ReviewDetail', {}, {}, { ...web, status: 'published' })
  assert.doesNotMatch(text(author.page.render()), /回放证据已失效/)
})

test('web release selects the replay target explicitly and never posts a digest, declaration or synthetic rows', async t => {
  const writes = []
  const f = await mount(t, 'Decision', { action: 'publish', row: { ...web, targets: [target, replay] } },
    { decideConnectorReview: async (...args) => { writes.push(args); return web } })
  assert.equal(f.last().disabled, true)
  assert.match(text(f.page.render()), /不会访问真实网站/)
  assert.doesNotMatch(text(f.page.render()), /企业策略/)
  assert.equal(f.field('radio').value, replay.targetId)
  f.page.act(() => f.field('radio').onChange())
  await f.last().onClick()
  assert.deepEqual(writes, [[web.id, { action: 'publish', revision: web.revision, note: '', targetId: replay.targetId }]])
  const mcp = await mount(t, 'Decision', { action: 'publish', row: { ...row, targets: [replay] } })
  assert.equal(mcp.field('radio'), undefined)
  assert.equal(mcp.last().disabled, true)
})
