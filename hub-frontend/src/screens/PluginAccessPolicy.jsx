import React, { useCallback, useEffect, useId, useRef, useState } from 'react'
import { translateText as tx, useLocale } from '../i18n.js'
import { api } from '../api.js'
import { AccessMatrix, ReviewMatrix } from './PluginAccessMatrix.jsx'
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
  return { pluginId, rules: { use, edit }, mode, editMode: edit.mode, overridesAudience: use.mode !== 'inherit' }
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
  return { key, selected, limit: people ? 200 : 100, unavailable: candidates ? selected.filter(id => !ids.has(id)) : [] }
}

function useAccessDirectory(pluginId, versionId, reload = 0) {
  const [directory, setDirectory] = useState(null)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let active = true
    const target = { pluginId, versionId, reload, retry }
    api.pluginAccessCandidates(pluginId, versionId).then(value => {
      if (active) setDirectory({ ...target, value })
    }).catch(reason => {
      if (active) setDirectory({ ...target, error: reason.message || tx('成员与团队加载失败') })
    })
    return () => { active = false }
  }, [pluginId, versionId, reload, retry])
  const current = directory?.pluginId === pluginId && directory.versionId === versionId &&
    directory.reload === reload && directory.retry === retry ? directory : null
  let status = null
  if (!current) status = <p role="status">{tx('加载中…')}</p>
  if (current?.error) status = <div className="plugin-access-error" role="alert">
    <span>{current.error}</span><button type="button" onClick={() => setRetry(value => value + 1)}>{tx('重试')}</button>
  </div>
  return { candidates: current?.value, status }
}

export function PluginReviewAccess({ pluginId, version, platform, scope, onConfigure }) {
  useLocale()
  const { candidates, status } = useAccessDirectory(pluginId, version.id)
  return <section className="plugin-access-policy plugin-access-review">
    <header><span className="plugin-access-mark"><Icon name="shield" /></span>
      <div><h3>{tx('上架后生效的权限')}</h3>
        <p>{scope.overridesAudience ? tx('“使用配置”已覆盖版本发布范围。') : tx('沿用插件版本的发布范围，编辑者也可使用。')}</p>
      </div>
      <button type="button" className="btn btn-ghost" onClick={onConfigure}>{tx('调整权限')}</button>
    </header>
    {status}
    {candidates && <ReviewMatrix draft={scope.rules} version={version} platform={platform} candidates={candidates} />}
  </section>
}

export default function PluginAccessPolicy({ pluginId, version, platform = false, disabled = false, onScopeChange }) {
  useLocale()
  const [current, setCurrent] = useState(null)
  const [draft, setDraft] = useState(null)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [reload, setReload] = useState(0)
  const { candidates, status } = useAccessDirectory(pluginId, version?.id, reload)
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
  function toggle(kind, id) {
    const { key, selected } = pickers[kind]
    const next = selected.includes(id) ? selected.filter(value => value !== id) : [...selected, id]
    setDraft(old => ({ ...old, [kind]: { ...old[kind], [key]: next } }))
  }

  const nextRules = draft && payload(draft)
  const savedRules = current && payload(policy(current))
  const changed = key => JSON.stringify(nextRules[key]) !== JSON.stringify(savedRules[key])
  const dirty = draft && ['use', 'edit'].some(changed)
  const canSave = dirty && !saving && !disabled && Object.entries(pickers).every(([key, choice]) => {
    if (!choice || !changed(key)) return true
    return Boolean(candidates) && choice.selected.length > 0 && choice.selected.length <= choice.limit && !choice.unavailable.length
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
      <div className="plugin-access-rules">{['use', 'edit'].map(key => <AccessRule key={key} kind={key} platform={platform}
        value={draft[key]} choice={candidates && pickers[key]} disabled={disabled || saving}
        onToggle={id => toggle(key, id)} onChange={next => setDraft(old => ({ ...old, [key]: next }))} />)}</div>
      {status}
      {candidates && <AccessMatrix draft={draft} candidates={candidates} version={version} platform={platform}
        disabled={disabled || saving} dirty={dirty} onToggle={toggle} />}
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
  if (kind === 'use' && mode === 'users') return tx('按账号单独授权，公司内调岗仍然有效。')
  if (kind === 'use') return tx('勾选后单独授权给团队及下级部门。编辑者也可使用。')
  if (mode === 'users') return tx('所选成员可以编辑和使用。')
  return tx('所选团队及其下级部门成员可以编辑和使用。')
}

function requiredSelection(kind, people) {
  if (kind === 'use') return tx('请选择授权对象，或切换为“不单独授予使用权限”。')
  return people ? tx('至少选择一位成员后保存。') : tx('至少选择一个团队后保存。')
}

function AccessRule({ kind, value, choice, platform, disabled, onToggle, onChange }) {
  const id = useId()
  const title = kind === 'use' ? tx('使用权限') : tx('编辑改进权限')
  return <div className="plugin-access-rule" data-access-kind={kind}>
    <label id={id + '-label'} htmlFor={id + '-mode'}><Icon name={kind === 'use' ? 'send' : 'pencil'} />{title}</label>
    <SelectMenu id={id + '-mode'} aria-labelledby={id + '-label'} value={value.mode} disabled={disabled}
      onChange={event => onChange({ ...value, mode: event.target.value })}>
      <option value="inherit">{tx('沿用现有范围')}</option>
      <option value="organization">{platform ? tx('Hub 内所有企业成员') : tx('全公司成员')}</option>
      <option value="users">{tx('指定人员')}</option>
      <option value="org_units">{tx('指定团队 / 部门')}</option>
      <option value="none">{kind === 'use' ? tx('不单独授予使用权限') : tx('仅插件管理员可编辑')}</option>
    </SelectMenu>
    <p className="plugin-access-rule-help">{accessHelp(kind, value.mode, platform)}</p>
    {choice && <>
      <small>{tx('已选 {0} 项', [choice.selected.length])}</small>
      {!choice.selected.length && <p className="plugin-access-required">{requiredSelection(kind, value.mode === 'users')}</p>}
      {choice.selected.length > choice.limit && <p className="plugin-access-required" role="alert">{tx('最多选择 {0} 项', [choice.limit])}</p>}
      {choice.unavailable.length > 0 && <div className="plugin-access-unavailable">
        <p className="plugin-access-required" role="alert">{tx('请移除不可用的成员或团队，或更改权限范围。')}</p>
        {choice.unavailable.map(item => <label key={item}><input type="checkbox" checked disabled={disabled}
          onChange={() => onToggle(item)} />{tx('已选成员或团队暂不可用')} · {item}</label>)}
      </div>}
    </>}
  </div>
}
