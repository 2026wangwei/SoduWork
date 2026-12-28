import React, { useCallback, useEffect, useId, useRef, useState } from 'react'
import { translateText as tx, useLocale } from '../i18n.js'
import { api } from '../api.js'
import { matchesOption } from '../org-options.js'
import { Icon, SelectMenu, toast } from '../ui.jsx'
import './plugin-access-policy.css'

function rule(value) {
  return { mode: value?.mode || 'inherit', userIds: value?.userIds || [], orgUnitIds: value?.orgUnitIds || [] }
}
function policy(value) { return { use: rule(value?.use), edit: rule(value?.edit) } }
export function accessScope(pluginId, value) {
  if (!value) return null
  const { use, edit } = policy(value)
  const mode = edit.mode === 'organization' ? 'organization' : use.mode
  return { pluginId, mode, editMode: edit.mode, overridesAudience: use.mode !== 'inherit' }
}
function payload(value) {
  return Object.fromEntries(['use', 'edit'].map(key => [key, {
    mode: value[key].mode,
    userIds: value[key].mode === 'users' ? value[key].userIds : [],
    orgUnitIds: value[key].mode === 'org_units' ? value[key].orgUnitIds : [],
  }]))
}
function picker(value, candidates) {
  const people = value.mode === 'users'
  if (!people && value.mode !== 'org_units') return null
  const key = people ? 'userIds' : 'orgUnitIds'
  const rows = (people ? candidates?.items : candidates?.orgUnits) || []
  const selected = value[key]
  const ids = new Set(rows.map(item => item.id))
  return { key, rows, selected, unavailable: candidates ? selected.filter(id => !ids.has(id)) : [] }
}

// Show only grants that the directory can prove. The Hub also checks authorship
// and administrative roles. Never copy an implied grant into the saved use rule.
function includedByEdit(edit, candidates, use) {
  if (edit.mode === 'organization') return () => true
  if (edit.mode === 'users' && use.mode === 'users') {
    const editors = new Set(edit.userIds)
    return item => editors.has(item.id)
  }
  if (edit.mode !== 'org_units') return () => false
  const teams = new Set(edit.orgUnitIds)
  const parents = new Map((candidates?.orgUnits || []).map(team => [team.id, team.parentId]))
  return item => {
    let id = use.mode === 'users' ? item.orgId : item.id
    const visited = new Set()
    while (id && !visited.has(id)) {
      if (teams.has(id)) return true
      visited.add(id)
      id = parents.get(id)
    }
    return false
  }
}

export default function PluginAccessPolicy({ pluginId, platform = false, disabled = false, onScopeChange }) {
  useLocale()
  const [current, setCurrent] = useState(null)
  const [draft, setDraft] = useState(null)
  const [candidates, setCandidates] = useState(null)
  const [error, setError] = useState('')
  const [candidateError, setCandidateError] = useState('')
  const [saving, setSaving] = useState(false)
  const [reload, setReload] = useState(0)
  const [retry, setRetry] = useState(0)
  const request = useRef(null)
  const applyPolicy = useCallback(value => {
    setCurrent(value)
    setDraft(value ? policy(value) : null)
    onScopeChange?.(accessScope(pluginId, value))
  }, [pluginId, onScopeChange])
  useEffect(() => {
    const token = {}
    request.current = token
    setError(''); applyPolicy(null); setSaving(false)
    api.pluginAccessPolicy(pluginId).then(value => {
      if (request.current === token) applyPolicy(value)
    }).catch(reason => { if (request.current === token) setError(reason.message || tx('权限加载失败')) })
    return () => { request.current = null }
  }, [pluginId, reload, applyPolicy])

  const pickers = draft && { use: picker(draft.use, candidates), edit: picker(draft.edit, candidates) }
  const needsDirectory = Boolean(pickers?.use || pickers?.edit)
  useEffect(() => {
    setCandidates(null); setCandidateError('')
    if (!needsDirectory) return
    let active = true
    api.pluginAccessCandidates(pluginId).then(value => {
      if (active) setCandidates(value)
    }).catch(reason => { if (active) setCandidateError(reason.message || tx('成员与团队加载失败')) })
    return () => { active = false }
  }, [pluginId, reload, needsDirectory, retry])

  const nextRules = draft && payload(draft)
  const savedRules = current && payload(policy(current))
  const changed = key => JSON.stringify(nextRules[key]) !== JSON.stringify(savedRules[key])
  const dirty = draft && ['use', 'edit'].some(changed)
  const canSave = dirty && !saving && !disabled && Object.entries(pickers).every(([key, choice]) => {
    if (!choice || !changed(key)) return true
    return Boolean(candidates) && choice.selected.length > 0 && !choice.unavailable.length
  })
  async function save() {
    if (!canSave) return
    const token = request.current
    setSaving(true); setError('')
    try {
      const next = await api.updatePluginAccessPolicy(pluginId, {
        ...nextRules, expectedUpdatedAt: current.updatedAt || 0,
      })
      if (request.current !== token) return
      applyPolicy(next)
      toast(tx('插件权限已生效'))
    } catch (reason) {
      if (request.current === token) setError(reason.message || tx('权限保存失败，修改内容已保留'))
    } finally { if (request.current === token) setSaving(false) }
  }
  return <section className="plugin-access-policy" aria-label={tx('插件权限')} aria-busy={!draft || saving}>
    <header><span className="plugin-access-mark"><Icon name="shield" /></span>
      <div><h3>{tx('使用与编辑权限')}</h3><p>{tx('编辑者自动获得使用权限。单独授予使用权限不会开放编辑。')}</p></div>
      <span className="plugin-access-live"><i />{tx('保存即生效')}</span>
    </header>
    {!draft && !error && <p role="status">{tx('正在加载权限…')}</p>}
    {error && <div className="plugin-access-error" role="alert"><span>{error}</span>
      <button type="button" disabled={saving} onClick={() => setReload(value => value + 1)}>{tx('重新加载')}</button>
    </div>}
    {draft && <>
      {needsDirectory && !candidates && !candidateError && <p role="status">{tx('加载中…')}</p>}
      {needsDirectory && candidateError && <div className="plugin-access-error" role="alert">
        <span>{candidateError}</span><button type="button" onClick={() => setRetry(value => value + 1)}>{tx('重试')}</button>
      </div>}
      <div className="plugin-access-rules">{['use', 'edit'].map(key => <AccessRule key={key} kind={key} platform={platform}
        value={draft[key]} choice={candidates && pickers[key]} disabled={disabled || saving}
        includesUse={key === 'use' && pickers.use ? includedByEdit(draft.edit, candidates, draft.use) : undefined}
        onChange={next => setDraft(old => ({ ...old, [key]: next }))} />)}</div>
      <footer><p>{tx('收回编辑权限后，成员仍可在单独授权的范围内使用。插件管理员保留编辑和使用权限。新版本仍需审核上架。')}</p>
        <div>{dirty && <button type="button" className="btn btn-ghost" disabled={saving || disabled}
          onClick={() => { setDraft(policy(current)); setError('') }}>{tx('撤销修改')}</button>}
          <button type="button" className="btn btn-primary" disabled={!canSave} onClick={save}>
            {saving ? tx('正在保存…') : dirty ? tx('保存权限') : tx('已保存')}
          </button></div>
      </footer>
    </>}
  </section>
}

function accessHelp(kind, mode, platform) {
  if (mode === 'inherit') return kind === 'use'
    ? tx('沿用插件版本的发布范围，编辑者也可使用。')
    : tx('仅原作者及插件管理员可以编辑改进。')
  if (mode === 'none') return kind === 'use' ? tx('仅编辑者可使用') : tx('仅插件管理员可以编辑改进。')
  if (mode === 'organization') return platform ? tx('对本 Hub 内所有企业的成员开放。') : tx('对当前插件所属企业的所有成员开放。')
  if (kind === 'use' && mode === 'users') return tx('勾选后单独授权。未勾选的编辑者也可使用。')
  if (kind === 'use') return tx('勾选后单独授权给团队及下级部门。编辑者也可使用。')
  if (mode === 'users') return tx('所选成员可以编辑和使用。')
  return tx('所选团队及其下级部门成员可以编辑和使用。')
}

function requiredSelection(kind, people) {
  if (kind === 'use') return tx('请选择授权对象，或切换为“不单独授予使用权限”。')
  return people ? tx('至少选择一位成员后保存。') : tx('至少选择一个团队后保存。')
}

function AccessRule({ kind, value, choice, platform, disabled, includesUse, onChange }) {
  const id = useId()
  const [query, setQuery] = useState('')
  const people = value.mode === 'users'
  const { key, rows, selected, unavailable } = choice || {}
  const selectedIds = new Set(selected)
  const matches = query.trim() ? rows?.filter(item =>
    matchesOption([item.name, item.username, item.orgPath || item.orgName].join(' '), query)) : rows
  const title = kind === 'use' ? tx('使用权限') : tx('编辑改进权限')
  function toggle(item) {
    onChange({ ...value, [key]: selectedIds.has(item) ? selected.filter(current => current !== item) : [...selected, item] })
  }
  return <div className="plugin-access-rule" data-access-kind={kind}>
    <label id={id + '-label'} htmlFor={id + '-mode'}><Icon name={kind === 'use' ? 'send' : 'pencil'} />{title}</label>
    <SelectMenu id={id + '-mode'} aria-labelledby={id + '-label'} value={value.mode} disabled={disabled}
      onChange={event => { setQuery(''); onChange({ ...value, mode: event.target.value }) }}>
      <option value="inherit">{tx('沿用现有范围')}</option>
      <option value="organization">{platform ? tx('Hub 内所有企业成员') : tx('全公司成员')}</option>
      <option value="users">{tx('指定人员')}</option>
      <option value="org_units">{tx('指定团队 / 部门')}</option>
      <option value="none">{kind === 'use' ? tx('不单独授予使用权限') : tx('仅插件管理员可编辑')}</option>
    </SelectMenu>
    <p className="plugin-access-rule-help">{accessHelp(kind, value.mode, platform)}</p>
    {choice && <div className="plugin-access-picker">
      <div className="plugin-access-picker-head"><input type="search" aria-label={people ? tx('搜索人员') : tx('搜索团队')}
        placeholder={people ? tx('搜索姓名、账号或部门') : tx('搜索团队 / 部门')} value={query} disabled={disabled}
        onChange={event => setQuery(event.target.value)} /><span>{tx('已选 {0} 项', [selected.length])}</span></div>
      {unavailable.length > 0 && <p className="plugin-access-required" role="alert">
        {tx('请移除不可用的成员或团队，或更改权限范围。')}
      </p>}
      <div className="plugin-access-options" role="group" aria-label={title}>
        {unavailable.map(item => <label key={item} className="plugin-access-unavailable"><input type="checkbox" checked disabled={disabled}
          onChange={() => toggle(item)} /><span>{tx('已选成员或团队暂不可用')}<small>{item}</small></span></label>)}
        {matches.map(item => {
          const path = item.orgPath || item.orgName
          return <label key={item.id}><input type="checkbox" checked={selectedIds.has(item.id)} disabled={disabled}
            onChange={() => toggle(item.id)} /><span><b>{item.name}
              {includesUse?.(item) && <small className="plugin-access-included">{tx('编辑已含使用权限')}</small>}</b>
              {item.username && <small>{item.username}</small>}
              {path && (people || path !== item.name) && <small>{path}</small>}
            </span></label>
        })}
        {!matches.length && !unavailable.length && <p>{tx('没有匹配的人员或团队')}</p>}
      </div>
      {!selected.length && <p className="plugin-access-required">{requiredSelection(kind, people)}</p>}
    </div>}
  </div>
}
