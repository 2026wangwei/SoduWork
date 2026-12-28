import assert from 'node:assert/strict'
import test from 'node:test'
import { effectiveAccess } from '../src/screens/plugin-effective-access.js'

function member(id, orgId) {
  return {
    id, orgId, isPluginManager: id === 'admin', isCreator: id === 'author',
    inVersionAudience: ['buyer', 'reader'].includes(id),
  }
}

const directory = {
  versionId: 'v2',
  items: [
    member('admin', 'company'), member('author', 'ops'), member('buyer', 'sales'),
    member('reader', 'subteam'), member('writer', 'publishing'), member('other', ''),
  ],
  orgUnits: [
    { id: 'subteam', parentId: 'publishing' }, { id: 'ops', parentId: 'company' },
    { id: 'company', parentId: '' }, { id: 'publishing', parentId: 'ops' },
    { id: 'sales', parentId: 'company' },
  ],
}

// Leave inactive picks in each draft, as the scope selectors do until save.
const use = { userIds: ['writer', 'other'], orgUnitIds: ['ops'] }
const edit = { userIds: ['buyer', 'writer'], orgUnitIds: ['publishing'] }
const all = directory.items.map(row => row.id)
const usersByMode = {
  inherit: ['buyer', 'reader'], organization: all, users: use.userIds,
  org_units: ['author', 'reader', 'writer'], none: [],
}
const editorsByMode = {
  inherit: ['author'], organization: all, users: edit.userIds,
  org_units: ['reader', 'writer'], none: [],
}

for (const [useMode, users] of Object.entries(usersByMode)) {
  for (const [editMode, editors] of Object.entries(editorsByMode)) {
    test(`preview combines use=${useMode} with edit=${editMode}`, () => {
      const preview = effectiveAccess({
        use: { ...use, mode: useMode }, edit: { ...edit, mode: editMode },
      }, directory)
      const canEdit = new Set(['admin', ...editors])
      const canUse = new Set([...canEdit, ...users])
      assert.ok(preview.ready)
      assert.equal(preview.total, all.length)
      assert.equal(preview.editors, canEdit.size)
      assert.equal(preview.onlyUse, canUse.size - canEdit.size)
      assert.equal(preview.hidden, all.length - canUse.size)
      assert.deepEqual(preview.members.map(row => row.id), all)
      for (const row of preview.members) {
        assert.equal(row.canUse, canUse.has(row.id))
        assert.equal(row.canEdit, canEdit.has(row.id))
        assert.equal(row.useSource, users.includes(row.id) ? useMode : '')
        const editSource = editors.includes(row.id) ? editMode : ''
        assert.equal(row.editSource, row.id === 'admin' ? 'manager' : editSource)
      }
    })
  }
}

test('team counts include descendants once and separately selected children remain after revocation', () => {
  const draft = {
    use: { mode: 'org_units', orgUnitIds: ['subteam', 'ops'] },
    edit: { mode: 'org_units', orgUnitIds: ['ops', 'publishing'] },
  }
  const before = structuredClone({ draft, directory })
  const preview = effectiveAccess(draft, directory)
  assert.deepEqual(preview.teams.map(row =>
    [row.id, row.depth, row.count, row.useInherited, row.editInherited]), [
    ['company', 0, 5, false, false],
    ['ops', 1, 3, false, false],
    ['publishing', 2, 2, true, true],
    ['subteam', 3, 1, true, true],
    ['sales', 1, 1, false, false],
  ])
  assert.deepEqual({ draft, directory }, before)
  const next = effectiveAccess({
    use: { mode: 'org_units', orgUnitIds: ['subteam'] }, edit: { mode: 'none' },
  }, directory)
  assert.deepEqual(next.members.filter(row => row.canUse).map(row => row.id), ['admin', 'reader'])
  assert.equal(next.teams.some(row => row.useInherited || row.editInherited), false)
})

test('the source names the nearest granting department even for a member in a nested team', () => {
  const candidates = { ...directory, orgUnits: directory.orgUnits.map(team => ({ ...team, name: team.id })) }
  const preview = effectiveAccess({
    use: { mode: 'org_units', orgUnitIds: ['ops'] },
    edit: { mode: 'org_units', orgUnitIds: ['ops', 'publishing'] },
  }, candidates)
  const reader = preview.members.find(member => member.id === 'reader')
  assert.equal(reader.useTeam, 'ops')
  assert.equal(reader.editTeam, 'publishing')
})

test('stale IDs and an invalid tree cannot grant access through missing or cyclic parents', () => {
  const preview = effectiveAccess({
    use: { mode: 'org_units', orgUnitIds: ['missing', 'loop'] },
    edit: { mode: 'users', userIds: ['departed'] },
  }, {
    items: [member('reader', 'missing'), member('other', 'loop2'), member('writer', 'orphan')],
    orgUnits: [
      { id: 'loop', parentId: 'loop2' }, { id: 'loop2', parentId: 'loop' },
      { id: 'orphan', parentId: 'missing' },
    ],
  })
  assert.equal(preview.ready, false)
  assert.equal(preview.teams.length, 3)
  assert.equal(preview.hidden, 3)
})

test('legacy data keeps explicit edits usable without reporting a complete preview', () => {
  const preview = effectiveAccess({ edit: { mode: 'users', userIds: ['writer'] } }, {
    items: [{ id: 'writer' }, { id: 'reader', isPluginManager: 'false', inVersionAudience: 'false' }],
  })
  assert.equal(preview.ready, false)
  assert.ok(preview.members[0].canEdit && preview.members[0].canUse)
  assert.equal(preview.members[1].canUse, false)
  assert.equal(effectiveAccess({}, null).ready, false)
  assert.equal(effectiveAccess({}, { items: [] }).ready, false)
  assert.equal(effectiveAccess({}, { ...directory, items: [] }).ready, true)
})
