function grants({ mode = 'inherit', userIds, orgUnitIds } = {}) {
  return {
    mode,
    users: new Set(mode === 'users' ? userIds : []),
    teams: new Set(mode === 'org_units' ? orgUnitIds : []),
  }
}

function teamTree(units, use, edit) {
  const byId = new Map(units.map(unit => [unit.id, {
    ...unit, depth: 0, count: 0, useInherited: false, editInherited: false,
  }]))
  const children = new Map()
  for (const team of byId.values()) {
    const parent = byId.get(team.parentId)
    if (!children.has(parent)) children.set(parent, [])
    children.get(parent).push(team)
  }
  const teams = []
  const stack = (children.get(undefined) || []).reverse()
  while (stack.length) {
    const team = stack.pop()
    teams.push(team)
    const parent = byId.get(team.parentId)
    team.useGrant = use.teams.has(team.id) ? team.id : parent?.useGrant
    team.editGrant = edit.teams.has(team.id) ? team.id : parent?.editGrant
    const rows = children.get(team) || []
    for (let index = rows.length - 1; index >= 0; index--) {
      const child = rows[index]
      child.depth = team.depth + 1
      child.useInherited = Boolean(team.useGrant)
      child.editInherited = Boolean(team.editGrant)
      stack.push(child)
    }
  }
  // Cycles have no root. Keep those rows editable without propagating
  // permissions through a malformed tree or claiming an accurate preview.
  const complete = teams.length === units.length
  if (!complete) {
    const seen = new Set(teams)
    for (const team of byId.values()) if (!seen.has(team)) teams.push(team)
  }
  return { teams, byId, complete }
}

function source(rule, member, team, inherited, fromParent) {
  if (rule.mode === 'organization') return 'organization'
  if (rule.mode === 'inherit' && inherited === true) return 'inherit'
  if (rule.users.has(member.id)) return 'users'
  if (team && (fromParent || rule.teams.has(team.id))) return 'org_units'
  return ''
}

// The Hub scopes the directory and supplies facts that cannot be inferred
// from a draft. Keep implied use separate from the saved use rule.
export function effectiveAccess(draft, candidates) {
  const use = grants(draft?.use)
  const edit = grants(draft?.edit)
  const { teams, byId, complete } = teamTree(candidates?.orgUnits || [], use, edit)
  const items = candidates?.items || []
  const ready = complete && Array.isArray(candidates?.items) &&
    (items.length > 0 || Object.hasOwn(candidates, 'versionId')) &&
    items.every(member => typeof member.isPluginManager === 'boolean' &&
      typeof member.isCreator === 'boolean' && typeof member.inVersionAudience === 'boolean')
  let editors = 0
  let onlyUse = 0
  const members = items.map(member => {
    const team = byId.get(member.orgId)
    if (team) team.count++
    const useSource = source(use, member, team, member.inVersionAudience, team?.useInherited)
    const editSource = member.isPluginManager === true
      ? 'manager' : source(edit, member, team, member.isCreator, team?.editInherited)
    const canEdit = Boolean(editSource)
    const canUse = canEdit || Boolean(useSource)
    if (canEdit) editors++
    else if (canUse) onlyUse++
    return { ...member, canUse, canEdit, useSource, editSource,
      useTeam: byId.get(team?.useGrant)?.name, editTeam: byId.get(team?.editGrant)?.name }
  })
  // Descendant totals roll up once per team, independent of directory size.
  for (let index = teams.length - 1; index >= 0; index--) {
    const team = teams[index]
    if (team.depth) byId.get(team.parentId).count += team.count
  }
  const total = members.length
  return { members, teams, total, onlyUse, editors, hidden: total - editors - onlyUse, ready }
}
