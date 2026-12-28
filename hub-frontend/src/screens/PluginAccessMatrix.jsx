import React, { useMemo, useState } from 'react'
import { translateText as tx } from '../i18n.js'
import { matchesOption } from '../org-options.js'
import { Icon, SelectMenu } from '../ui.jsx'
import { audienceText, editorText } from './plugin-distribution-state.js'
import { effectiveAccess } from './plugin-effective-access.js'

const pageSize = 50
const kinds = ['use', 'edit']
const personLabel = member => [member.name, member.username, member.orgPath || member.orgName].filter(Boolean).join(' · ')

function AccessBadge({ member }) {
  if (member.canEdit) return <span className="access-badge is-editor">{tx('可使用和编辑')}</span>
  if (member.canUse) return <span className="access-badge is-user">{tx('仅可使用')}</span>
  return <span className="access-badge">{tx('未授权')}</span>
}

function AccessSummary({ model, dirty }) {
  const { total, onlyUse, editors, hidden } = model
  if (!model.ready) return <p role="status">{tx('暂时无法预览实际权限，请检查 Hub 版本和组织信息。')}</p>
  return <div className="plugin-access-summary" aria-live="polite">
    <div className="access-row"><b>{dirty ? tx('保存后生效范围') : tx('生效范围')}</b><small>{tx('共 {0} 位成员', [total])}</small></div>
    <div className="access-row access-totals">
      <span>{tx('可使用')}<strong>{onlyUse + editors}</strong></span>
      <span>{tx('其中可编辑')}<strong>{editors}</strong></span>
    </div>
    <div className="access-bar" aria-hidden="true"><i style={{ flex: onlyUse }} /><i style={{ flex: editors }} /><i style={{ flex: hidden }} /></div>
    <div className="access-row access-key">
      <small>{tx('仅可使用')} {onlyUse}</small><small>{tx('可编辑')} {editors}</small><small>{tx('未授权')} {hidden}</small>
    </div>
  </div>
}

function previewHelp(member) {
  if (!member.canUse) return tx('该成员在客户端看不到此版本。')
  if (!member.canEdit) return tx('可使用，不能编辑或提交新版本。能否安装取决于上架状态和目录策略。')
  if (member.isPluginManager) return tx('插件管理员保留编辑和使用权限。')
  return member.useSource ? tx('撤销编辑后仍可使用。') : tx('使用权限来自编辑。撤销编辑后将同时失去使用权限。')
}

function MemberPreview({ members, member, onSelect }) {
  return <div className="plugin-access-preview">
    <b><Icon name="monitor" />{tx('客户端预览')}</b>
    <SelectMenu searchable value={member.id} aria-label={tx('预览成员')} searchPlaceholder={tx('搜索姓名、账号或部门')}
      emptyText={tx('没有匹配的人员或团队')} onChange={event => onSelect(event.target.value)}>
      {members.map(item => <option key={item.id} value={item.id}>{personLabel(item)}</option>)}
    </SelectMenu>
    <div aria-live="polite">
      <span className="access-row"><strong>{member.name}</strong><AccessBadge member={member} /></span>
      <p>{previewHelp(member)}</p>
    </div>
  </div>
}

function Grant({ kind, item, direct, inherited, viaEdit, disabled, onToggle }) {
  const included = !direct && (inherited || viaEdit)
  const locked = !direct && inherited
  const title = kind === 'use' ? tx('使用权限') : tx('编辑改进权限')
  let hint = ''
  if (locked) hint = tx('由上级部门授予')
  else if (included) hint = tx('编辑已含使用权限，可勾选以单独授权。')
  return <label className="access-check" title={hint || title}>
    <input type="checkbox" data-grant={kind} data-included={Boolean(included)} checked={Boolean(direct || included)}
      aria-label={[personLabel(item), title, hint].filter(Boolean).join(' · ')}
      disabled={disabled || locked} onChange={() => onToggle(kind, item.id)} />
    {included && <Icon name="lock" />}
  </label>
}

function TeamTable({ model, draft, disabled, onToggle }) {
  const [search, setSearch] = useState('')
  const [limit, setLimit] = useState(pageSize)
  const columns = kinds.filter(kind => draft[kind].mode === 'org_units')
  const rows = model.teams.filter(team => matchesOption(team.orgPath || team.name, search))
  const names = new Map()
  for (const team of model.teams) names.set(team.name, (names.get(team.name) || 0) + 1)
  const direct = kind => new Set(draft[kind].mode === 'org_units' ? draft[kind].orgUnitIds : [])
  const selected = { use: direct('use'), edit: direct('edit') }
  return <div className="plugin-access-teams access-grid">
    <div className="access-row"><b>{tx('团队与部门')}</b>
      <input type="search" aria-label={tx('搜索团队')} placeholder={tx('搜索团队 / 部门')} value={search}
        onChange={event => { setSearch(event.target.value); setLimit(pageSize) }} />
    </div>
    <div className="access-scroll"><table aria-label={tx('团队与部门')}>
      <thead><tr><th scope="col">{tx('组织架构')}</th><th scope="col">{tx('成员')}</th>
        {columns.map(kind => <th key={kind} scope="col">{kind === 'use' ? tx('使用') : tx('编辑')}</th>)}
      </tr></thead>
      <tbody>{rows.slice(0, limit).map(team => <tr key={team.id} data-team-id={team.id}>
        <th scope="row" title={team.orgPath}>
          <span className="access-team" style={{ '--team-depth': Math.min(team.depth, 5) }}>
            <Icon name={team.depth ? 'tree' : 'building'} /><span>{team.name}
              {team.orgPath && team.orgPath !== team.name && (search.trim() || names.get(team.name) > 1) &&
                <small>{team.orgPath}</small>}
            </span>
          </span>
        </th>
        <td>{team.count}</td>
        {columns.map(kind => <td key={kind}><Grant item={team} kind={kind} direct={selected[kind].has(team.id)}
          inherited={kind === 'use' ? team.useInherited : team.editInherited}
          viaEdit={kind === 'use' && (draft.edit.mode === 'organization' || team.editInherited || selected.edit.has(team.id))}
          disabled={disabled} onToggle={onToggle} /></td>)}
      </tr>)}</tbody>
    </table>
      <MoreRows total={rows.length} limit={limit} setLimit={setLimit} />
    </div>
    <p>{tx('下级部门继承上级授权。已单独勾选的部门保留独立权限。')}</p>
  </div>
}

function MoreRows({ total, limit, setLimit }) {
  if (!total) return <p>{tx('没有匹配的人员或团队')}</p>
  if (total <= limit) return null
  return <button className="btn btn-ghost" type="button" onClick={() => setLimit(n => n + pageSize)}>
    {tx('显示更多')} · {limit} / {total}
  </button>
}

function sourceName(member, kind, platform) {
  const use = kind === 'use'
  const source = use ? member.useSource : member.editSource
  if (source === 'manager') return tx('插件管理员')
  if (source === 'inherit') return use ? tx('版本发布范围') : tx('原作者')
  if (source === 'organization') return platform ? tx('Hub 内所有企业成员') : tx('全公司成员')
  if (source === 'org_units') return (use ? member.useTeam : member.editTeam) || tx('指定团队 / 部门')
  if (use && member.canEdit) return tx('随编辑获得')
  return '—'
}

function MemberTable({ model, draft, disabled, platform, activeId, onSelect, onToggle }) {
  const [query, setQuery] = useState('')
  const [department, setDepartment] = useState('')
  const [limit, setLimit] = useState(pageSize)
  const units = new Set([department])
  for (const team of model.teams) if (units.has(team.parentId)) units.add(team.id)
  const rows = model.members.filter(member => (!department || units.has(member.orgId)) && matchesOption(personLabel(member), query))
  const selected = { use: new Set(draft.use.userIds), edit: new Set(draft.edit.userIds) }
  function cell(member, kind) {
    const direct = selected[kind].has(member.id)
    const manager = kind === 'edit' && member.isPluginManager && !direct
    if (draft[kind].mode !== 'users' || manager) {
      if (!model.ready) return '—'
      return sourceName(member, kind, platform)
    }
    return <Grant item={member} kind={kind} direct={direct} viaEdit={kind === 'use' && member.canEdit}
      disabled={disabled} onToggle={onToggle} />
  }
  const people = kinds.some(kind => draft[kind].mode === 'users')
  return <div className="plugin-access-members access-grid">
    <div className="access-row">
      <b>{people ? tx('指定人员') : tx('成员权限')}</b>
      <input type="search" aria-label={tx('搜索人员')} placeholder={tx('搜索姓名、账号或部门')} value={query}
        onChange={event => { setQuery(event.target.value); setLimit(pageSize) }} />
      <SelectMenu searchable aria-label={tx('筛选部门')} value={department}
        onChange={event => { setDepartment(event.target.value); setLimit(pageSize) }}>
        <option value="">{tx('全部部门')}</option>
        {model.teams.map(team => <option key={team.id} value={team.id}>{team.orgPath || team.name}</option>)}
      </SelectMenu>
    </div>
    <div className="access-scroll"><table aria-label={tx('成员权限')}>
      <thead><tr><th scope="col">{tx('成员')}</th>
        <th scope="col">{draft.use.mode === 'users' ? tx('使用') : tx('使用来源')}</th>
        <th scope="col">{draft.edit.mode === 'users' ? tx('编辑') : tx('编辑来源')}</th>
        {model.ready && <th scope="col">{tx('实际权限')}</th>}
      </tr></thead>
      <tbody>{rows.slice(0, limit).map(member => <tr key={member.id} data-member-id={member.id}
        className={member.id === activeId ? 'is-active' : ''}>
        <th scope="row"><button type="button" data-preview-member={member.id} onClick={() => onSelect(member.id)}
          title={personLabel(member)} aria-pressed={member.id === activeId} disabled={!model.ready}>
          <b>{member.name}</b>
          {member.isCreator && <small>{tx('原作者')}</small>}
          <span>{[member.username, member.orgPath || member.orgName].filter(Boolean).join(' · ')}</span>
        </button></th>
        {kinds.map(kind => <td key={kind}>{cell(member, kind)}</td>)}
        {model.ready && <td><AccessBadge member={member} /></td>}
      </tr>)}</tbody>
    </table>
      <MoreRows total={rows.length} limit={limit} setLimit={setLimit} />
    </div>
    {draft.use.mode === 'users' && <p>{tx('带锁的使用权限随编辑获得。单独勾选后，撤销编辑仍能继续使用。')}</p>}
  </div>
}

function AccessNotice({ draft, version, platform }) {
  if (draft.edit.mode === 'organization') return <div className="access-notice is-warning">
    <Icon name="alert" />{tx('所有成员都能编辑。即使缩小使用范围，所有成员仍可使用。')}
  </div>
  if (draft.use.mode === 'none') return <div className="access-notice"><Icon name="lock" />{tx('仅编辑者可使用')}</div>
  if (draft.use.mode === 'organization') return <div className="access-notice">
    <Icon name="building" />{tx('新成员加入后自动获得使用权限。')}
  </div>
  if (draft.use.mode !== 'inherit' || !version?.visibility) return null
  return <div className="access-notice"><Icon name="users" />
    {[tx('版本发布范围'), version.version, audienceText(version, null, undefined, platform)].filter(Boolean).join(' · ')}
  </div>
}

export function AccessMatrix({ draft, candidates, version, platform, disabled, dirty, onToggle }) {
  const model = useMemo(() => effectiveAccess(draft, candidates), [draft, candidates])
  const [id, setId] = useState('')
  const member = model.members.find(row => row.id === id) || model.members[0]
  const teams = kinds.some(kind => draft[kind].mode === 'org_units')
  return <>
    <AccessNotice draft={draft} version={version} platform={platform} />
    <div className="access-overview">
      <AccessSummary model={model} dirty={dirty} />
      {model.ready && member && <MemberPreview members={model.members} member={member} onSelect={setId} />}
    </div>
    {teams && <TeamTable model={model} draft={draft} disabled={disabled} onToggle={onToggle} />}
    <MemberTable model={model} draft={draft} disabled={disabled} platform={platform} activeId={model.ready && member?.id}
      onSelect={setId} onToggle={onToggle} />
  </>
}

function Recipients({ title, members }) {
  const [limit, setLimit] = useState(8)
  return <div className="access-recipients">
    <b>{title} · {members.length}</b>
    <div>{members.slice(0, limit).map(person => <span key={person.id} title={personLabel(person)}>{person.name}
      {person.username && <small> · {person.username}</small>}
    </span>)}</div>
    {members.length > limit && <MoreRows total={members.length} limit={limit} setLimit={setLimit} />}
  </div>
}

export function ReviewMatrix({ draft, candidates, version, platform }) {
  const model = useMemo(() => effectiveAccess(draft, candidates), [draft, candidates])
  const useMode = draft.edit.mode === 'organization' ? 'organization' : draft.use.mode
  return <>
    <div className="access-overview">
      <div className="access-review-rules">
        <div><b>{tx('版本发布范围')}</b><span>{audienceText(version, null, undefined, platform)}</span></div>
        <div><b>{tx('使用权限')}</b><span>{audienceText(version, null, useMode, platform)}</span></div>
        <div><b>{tx('编辑改进权限')}</b><span>{editorText(draft.edit.mode, platform)}</span></div>
      </div>
      <AccessSummary model={model} />
    </div>
    {model.ready && <>
      <Recipients title={tx('可使用')} members={model.members.filter(item => item.canUse)} />
      <Recipients title={tx('其中可编辑')} members={model.members.filter(item => item.canEdit)} />
    </>}
  </>
}
