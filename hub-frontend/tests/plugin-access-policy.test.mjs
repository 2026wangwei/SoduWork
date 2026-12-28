import assert from 'node:assert/strict'
import test from 'node:test'
import { createComponentHarness } from './helpers/react-harness.mjs'
import { effectiveAccess } from '../src/screens/plugin-effective-access.js'

const source = new URL('../src/screens/PluginAccessPolicy.jsx', import.meta.url)
const clone = value => structuredClone(value)
const rule = (mode, userIds = [], orgUnitIds = []) => ({ mode, userIds, orgUnitIds })
const version = { id: 'v1', version: '1.0.0', visibility: 'users' }
const directory = (items, orgUnits = [], target = version) => ({
  versionId: target.id, version: target.version, visibility: target.visibility, orgUnits,
  items: items.map(item => ({ isCreator: false, isPluginManager: false, inVersionAudience: false, ...item })),
})
const dependencies = api => ({
  '../api.js': { api }, '../ui.jsx': { Icon() {}, SelectMenu() {}, toast() {} },
  './plugin-access-policy.css': {},
  './PluginAccessMatrix.jsx': { AccessMatrix: 'AccessMatrix', ReviewMatrix: 'ReviewMatrix' },
})
async function fixture(t, initial) {
  let saved = initial || { use: rule('inherit'), edit: rule('inherit'), updatedAt: 0 }
  const calls = [], pages = []
  const api = {
    pluginAccessPolicy: async () => clone(saved),
    pluginAccessCandidates: async () => directory([{ id: 'employee', name: 'Employee' }]),
    async updatePluginAccessPolicy(id, body) {
      calls.push({ id, body: clone(body) })
      assert.equal(body.expectedUpdatedAt, saved.updatedAt)
      saved = { use: clone(body.use), edit: clone(body.edit), updatedAt: saved.updatedAt + 1 }
      return clone(saved)
    },
  }
  t.after(() => pages.forEach(page => page.unmount()))
  async function open(onScopeChange) {
    const page = await createComponentHarness(source, { props: { pluginId: 'plugin', version, onScopeChange }, dependencies: dependencies(api) })
    pages.push(page); page.render(); await page.flush(); return page
  }
  return { api, calls, open }
}
const access = (page, kind) => page.nodes(node => node.props.kind === kind)[0]
const matrix = page => page.nodes(node => node.type === 'AccessMatrix')[0].props
function preview(page) {
  const { draft, candidates } = matrix(page)
  return effectiveAccess(draft, candidates)
}
const saveButton = page => page.nodes(node => node.type === 'button' && node.props.className === 'btn btn-primary')[0]

test('editing includes use without persisting implicit users or promoting use-only members', async t => {
  const f = await fixture(t, { use: rule('users', ['reader']), edit: rule('none'), updatedAt: 7 })
  const reader = { id: 'reader' }, editor = { id: 'editor' }
  f.api.pluginAccessCandidates = async () => directory([reader, editor])
  const page = await f.open()
  await page.flush()
  access(page, 'edit').props.onChange(rule('users'))
  assert.equal(saveButton(page).props.disabled, true)
  matrix(page).onToggle('edit', editor.id)
  assert.deepEqual(preview(page).members.map(row => [row.id, row.canUse, row.canEdit]), [
    ['reader', true, false], ['editor', true, true],
  ])
  assert.deepEqual(access(page, 'use').props.choice.selected, ['reader'])
  await saveButton(page).props.onClick()
  assert.deepEqual(f.calls[0].body, { use: rule('users', ['reader']), edit: rule('users', ['editor']), expectedUpdatedAt: 7 })
  const reopened = await f.open()
  await reopened.flush()
  assert.equal(preview(reopened).members[1].canUse, true)
  access(reopened, 'edit').props.onChange(rule('none'))
  assert.equal(preview(reopened).members[1].canUse, false)
  await saveButton(reopened).props.onClick()
  assert.deepEqual(f.calls[1].body, { use: rule('users', ['reader']), edit: rule('none'), expectedUpdatedAt: 8 })
})

test('edit coverage tracks parent teams without selecting them for independent use', async t => {
  const f = await fixture(t, { use: rule('users', ['employee']), edit: rule('org_units', [], ['root']), updatedAt: 2 })
  const employee = { id: 'employee', orgId: 'child' }
  const teams = [{ id: 'root' }, { id: 'child', parentId: 'root' }, { id: 'other' }]
  f.api.pluginAccessCandidates = async () => directory([employee], teams)
  const page = await f.open()
  await page.flush()
  assert.equal(preview(page).members[0].canEdit, true)
  access(page, 'use').props.onChange(rule('org_units'))
  matrix(page).onToggle('use', 'other')
  assert.equal(preview(page).members[0].useSource, '')
  assert.equal(preview(page).members[0].canUse, true)
  assert.equal(preview(page).teams.find(team => team.id === 'child').editInherited, true)
  await saveButton(page).props.onClick()
  assert.deepEqual(f.calls[0].body.use, rule('org_units', [], ['other']))
  access(page, 'edit').props.onChange(rule('users', ['employee']))
  assert.equal(preview(page).teams.find(team => team.id === 'child').editInherited, false)
})

test('company-wide editing broadens the saved summary without replacing the direct use rule', async t => {
  const f = await fixture(t, { use: rule('none'), edit: rule('inherit'), updatedAt: 1 })
  let scope
  const page = await f.open(value => { scope = value })
  access(page, 'edit').props.onChange(rule('organization'))
  assert.equal(scope.mode, 'none')
  assert.deepEqual(scope.rules, { use: rule('none'), edit: rule('inherit') })
  await saveButton(page).props.onClick()
  assert.equal(scope.mode, 'organization')
  assert.deepEqual(scope.rules, { use: rule('none'), edit: rule('organization') })
  assert.deepEqual(f.calls[0].body.use, rule('none'))
})

test('a separate grant survives an editor revocation and is the only use rule persisted', async t => {
  const f = await fixture(t, { use: rule('users', ['reader']), edit: rule('users', ['editor']), updatedAt: 1 })
  f.api.pluginAccessCandidates = async () => directory([{ id: 'reader' }, { id: 'editor' }])
  const page = await f.open()
  matrix(page).onToggle('use', 'editor')
  access(page, 'edit').props.onChange(rule('none'))
  assert.equal(preview(page).onlyUse, 2)
  await saveButton(page).props.onClick()
  assert.deepEqual(f.calls[0].body, {
    use: rule('users', ['reader', 'editor']), edit: rule('none'), expectedUpdatedAt: 1,
  })
})

test('admin stores separate use and edit rules and reopening reads the saved policy', async t => {
  const f = await fixture(t), page = await f.open()
  access(page, 'use').props.onChange(rule('organization'))
  page.act(() => access(page, 'edit').props.onChange(rule('users', ['employee'])))
  await page.flush()
  await saveButton(page).props.onClick(); await page.flush()
  assert.equal(f.calls.length, 1)
  assert.deepEqual(f.calls[0], { id: 'plugin', body: {
    use: rule('organization'), edit: rule('users', ['employee']), expectedUpdatedAt: 0,
  } })
  assert.equal(saveButton(page).props.disabled, true)
  const reopened = await f.open()
  assert.equal(access(reopened, 'use').props.value.mode, 'organization')
  assert.deepEqual(access(reopened, 'edit').props.value.userIds, ['employee'])
  assert.equal(saveButton(reopened).props.disabled, true)
})

test('admin removes both direct grants and the saved response survives reopening', async t => {
  const f = await fixture(t, { use: rule('organization'), edit: rule('organization'), updatedAt: 7 })
  const page = await f.open()
  for (const kind of ['use', 'edit']) access(page, kind).props.onChange(rule('none'))
  await saveButton(page).props.onClick(); await page.flush()
  assert.equal(f.calls[0].body.expectedUpdatedAt, 7)
  const reopened = await f.open()
  for (const kind of ['use', 'edit']) assert.equal(access(reopened, kind).props.value.mode, 'none')
})

test('a rejected admin save keeps the draft and exposes the error', async t => {
  const f = await fixture(t), page = await f.open()
  f.api.updatePluginAccessPolicy = async () => { throw Error('Concurrent update; reload required') }
  access(page, 'use').props.onChange(rule('none'))
  await saveButton(page).props.onClick(); await page.flush()
  assert.equal(access(page, 'use').props.value.mode, 'none')
  assert.equal(saveButton(page).props.disabled, false)
  const alert = page.nodes(node => node.props.role === 'alert')[0]
  assert.match(alert.props.children[0].props.children, /Concurrent update/)
})

test('a failed directory request preserves both drafts and allows retry or a non-targeted policy', async t => {
  const f = await fixture(t)
  const load = f.api.pluginAccessCandidates
  f.api.pluginAccessCandidates = async () => { throw Error('Unavailable') }
  const page = await f.open()
  access(page, 'edit').props.onChange(rule('none'))
  page.act(() => access(page, 'use').props.onChange(rule('users', ['employee'])))
  await page.flush()
  assert.equal(saveButton(page).props.disabled, true)
  assert.ok(!access(page, 'use').props.choice)
  assert.equal(page.nodes(node => node.type === 'AccessMatrix').length, 0)
  const alert = page.nodes(node => node.props.role === 'alert')[0]
  f.api.pluginAccessCandidates = load
  page.act(() => page.nodes(node => node.type === 'button', alert)[0].props.onClick())
  await page.flush()
  assert.equal(saveButton(page).props.disabled, false)
  assert.deepEqual(access(page, 'use').props.choice.selected, ['employee'])
  assert.deepEqual(access(page, 'edit').props.value, rule('none'))
  page.act(() => access(page, 'use').props.onChange(rule('users', ['employee', 'unavailable'])))
  assert.deepEqual(access(page, 'use').props.choice.unavailable, ['unavailable'])
  assert.equal(saveButton(page).props.disabled, true)
  page.act(() => access(page, 'use').props.onChange(rule('organization', ['employee', 'unavailable'])))
  assert.equal(saveButton(page).props.disabled, false)
  await saveButton(page).props.onClick()
  assert.deepEqual(f.calls[0].body, { use: rule('organization'), edit: rule('none'), expectedUpdatedAt: 0 })
})

test('directory failures do not prevent a switch to company access, inheritance or denial', async t => {
  const f = await fixture(t, { use: rule('users', ['employee']), edit: rule('org_units', [], ['group']), updatedAt: 4 })
  f.api.pluginAccessCandidates = async () => { throw Error('Unavailable') }
  const page = await f.open()
  await page.flush()
  assert.equal(page.nodes(node => node.props.role === 'alert').length, 1)
  access(page, 'use').props.onChange(rule('organization'))
  assert.equal(saveButton(page).props.disabled, false)
  await saveButton(page).props.onClick()
  assert.deepEqual(f.calls[0].body, {
    use: rule('organization'), edit: rule('org_units', [], ['group']), expectedUpdatedAt: 4,
  })
  for (const mode of ['organization', 'none', 'inherit']) {
    for (const kind of ['use', 'edit']) access(page, kind).props.onChange(rule(mode))
    assert.equal(saveButton(page).props.disabled, false)
    await saveButton(page).props.onClick()
    assert.deepEqual(f.calls.at(-1).body.use, rule(mode))
    assert.deepEqual(f.calls.at(-1).body.edit, rule(mode))
  }
})

test('a departed editor does not block revocation of the separate use permission', async t => {
  const saved = rule('users', ['departed'])
  const f = await fixture(t, { use: rule('organization'), edit: saved, updatedAt: 3 })
  const page = await f.open()
  await page.flush()
  assert.deepEqual(access(page, 'edit').props.choice.unavailable, ['departed'])
  access(page, 'use').props.onChange(rule('none'))
  assert.equal(saveButton(page).props.disabled, false)
  await saveButton(page).props.onClick()
  assert.deepEqual(f.calls[0].body, { use: rule('none'), edit: saved, expectedUpdatedAt: 3 })
})

test('selection limits apply to direct grants, not the number of people with effective access', async t => {
  const f = await fixture(t)
  const users = Array.from({ length: 201 }, (_, index) => ({ id: 'user-' + index }))
  const teams = Array.from({ length: 101 }, (_, index) => ({ id: 'team-' + index }))
  f.api.pluginAccessCandidates = async () => directory(users, teams)
  const page = await f.open()
  access(page, 'edit').props.onChange(rule('organization'))
  access(page, 'use').props.onChange(rule('users', users.map(row => row.id)))
  assert.equal(saveButton(page).props.disabled, true)
  matrix(page).onToggle('use', 'user-200')
  assert.equal(preview(page).editors, 201)
  assert.equal(saveButton(page).props.disabled, false)
  access(page, 'edit').props.onChange(rule('org_units', [], teams.map(row => row.id)))
  assert.equal(saveButton(page).props.disabled, true)
  matrix(page).onToggle('edit', 'team-100')
  assert.equal(saveButton(page).props.disabled, false)
  await saveButton(page).props.onClick()
  assert.equal(f.calls[0].body.use.userIds.length, 200)
  assert.equal(f.calls[0].body.edit.orgUnitIds.length, 100)
})

test('a late save cannot replace the policy or directory of another plugin', async t => {
  const f = await fixture(t)
  const page = await f.open()
  let resolve
  f.api.updatePluginAccessPolicy = () => new Promise(done => { resolve = done })
  access(page, 'use').props.onChange(rule('organization'))
  const completion = saveButton(page).props.onClick()
  f.api.pluginAccessPolicy = async () => ({ use: rule('users', ['other']), edit: rule('none'), updatedAt: 7 })
  f.api.pluginAccessCandidates = async id => directory([{ id: 'other', name: id }])
  page.render({ pluginId: 'other-plugin', version })
  await page.flush(); await page.flush()
  resolve({ use: rule('organization'), edit: rule('inherit'), updatedAt: 1 })
  await completion
  assert.deepEqual(access(page, 'use').props.value, rule('users', ['other']))
  assert.equal(matrix(page).candidates.items[0].name, 'other-plugin')
  assert.deepEqual(access(page, 'edit').props.value, rule('none'))
  assert.equal(saveButton(page).props.disabled, true)
})

test('review requests the selected version and ignores late directory responses from a previous version', async t => {
  const requests = []
  const api = { pluginAccessCandidates: (pluginId, versionId) => new Promise(resolve => requests.push({ pluginId, versionId, resolve })) }
  const rules = { use: rule('inherit'), edit: rule('inherit') }
  const props = { pluginId: 'plugin', version, scope: { rules } }
  const page = await createComponentHarness(source, { exportName: 'PluginReviewAccess', props, dependencies: dependencies(api) })
  t.after(() => page.unmount())
  const review = () => page.nodes(node => node.type === 'ReviewMatrix')[0]?.props
  page.render()
  const newer = { id: 'v2', version: '2.0.0', visibility: 'org_units' }
  page.render({ ...props, version: newer })
  assert.deepEqual(requests.map(r => [r.pluginId, r.versionId]), [['plugin', 'v1'], ['plugin', 'v2']])
  assert.equal(review(), undefined)
  requests[1].resolve(directory([{ id: 'reader', inVersionAudience: true }, { id: 'owner', isCreator: true }], [], newer))
  await page.flush()
  assert.equal(review().candidates.versionId, 'v2')
  requests[0].resolve(directory([{ id: 'old-reader', inVersionAudience: true }]))
  await page.flush()
  assert.equal(review().version.id, 'v2')
  assert.deepEqual(effectiveAccess(review().draft, review().candidates).members.map(row => [row.id, row.canUse, row.canEdit]), [
    ['reader', true, false], ['owner', true, true],
  ])
})
