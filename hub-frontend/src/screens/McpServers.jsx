import { translateText as tx, useLocale } from '../i18n.js'
import React, { useState, useEffect, useRef } from 'react'
import { api } from '../api.js'
import { ErrorState, Loading, Icon, Modal, Confirm, toast } from '../ui.jsx'
import { FilterInput } from '../FilterControls.jsx'
import ConnectorIcon from '../components/ConnectorIcon.jsx'
import { McpForm } from './McpConnectionForm.jsx'

/* ===== MCP servers =====
   External tool sources shared by the mcp-tools skill for AI execution and by platform integrations
   for importing work items and writing results back. Two transport types are supported:
   - stdio: start a subprocess with command and args through the mcp-tools/scripts/mcp.mjs bridge.
   - http: call Streamable HTTP integrations with static authentication headers and optional
     dynamic Keycloak bearer tokens.
   Store configuration in the backend, never in the repository. The API masks environment variables,
   authentication headers, and Keycloak passwords as bullets; the UI never receives plaintext.
   Saving an unchanged masked field preserves its stored value. */

const blank = () => ({ id: '', name: '', type: 'stdio', command: 'npx', args: [], env: {},
  url: '', headers: {}, keycloak: {}, description: '', enabled: true,
  startupTimeoutSeconds: 10, toolTimeoutSeconds: 60, enabledTools: [], disabledTools: [] })

// Older catalogs lack quality metadata. Keep their generation templates
// discoverable via search without treating them as default suggestions.
const legacyHidden = new Set(['connector-kling', 'connector-runway', 'connector-volcengine-ark', 'connector-elevenlabs'])

function templateQuality(item) {
  if (typeof item.key !== 'string' || !item.key.startsWith('connector-')) return { status: '', listed: true }
  const { status, listed, verifiedTools, pilotTools } = item.quality || {}
  const fallback = { status: 'pending', listed: typeof listed === 'boolean' ? listed : !legacyHidden.has(item.key) }
  if (status === 'disabled') return { ...fallback, status }
  if (!['verified', 'pilot'].includes(status) || typeof listed !== 'boolean' || !Array.isArray(item.tools)) return fallback
  // Account health and template trust are independent of business acceptance.
  // Connectivity checks do not establish business acceptance.
  const reads = new Set(item.tools.filter(t => t?.readOnly === true && t.name !== 'ping').map(t => t.name))
  const valid = tools => Array.isArray(tools) && new Set(tools).size === tools.length &&
    tools.every(name => typeof name === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(name) && reads.has(name))
  if (!valid(verifiedTools) || !valid(pilotTools) ||
      (status === 'verified' ? !verifiedTools.length : verifiedTools.length || !pilotTools.length)) return fallback
  return { status, listed, verifiedTools, pilotTools }
}

function templateAction(existing, disabled, risk) {
  if (existing) return tx("已接入 · 查看配置")
  if (disabled) return tx('暂停新增')
  let label = tx("模板含写操作")
  if (risk === 'read') label = tx("只读")
  if (risk === 'network') label = tx("需联网")
  return tx("{0} · 配置接入", [label])
}

export default function McpServers({ templates = [] }) {
  useLocale();
  const [rows, setRows] = useState(null)
  const [templateQuery, setTemplateQuery] = useState('')
  const [qualityFilter, setQualityFilter] = useState('')
  const [edit, setEdit] = useState(null)      // Selected row, new-entry marker, or null.
  const [del, setDel] = useState(null)
  const [importPreview, setImportPreview] = useState(null)
  const [importBusy, setImportBusy] = useState(false)
  const importPicker = useRef(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const load = () => {
    setError(null)
    api.mcpServers().then((r) => setRows(r.servers || [])).catch(setError)
  }
  useEffect(() => { load() }, [])
  if (!rows && error) return <ErrorState msg={error.message} onRetry={load} />
  if (!rows) return <Loading />

  const needle = templateQuery.trim().toLowerCase()
  const labels = {
    verified: tx('已验证'), pilot: tx('试验中'), pending: tx('待验证'), disabled: tx('已停用'),
  }
  const matches = templates.map(item => ({ item, ...templateQuality(item) })).filter(
    ({ item, verifiedTools = [], pilotTools = [] }) => !needle ||
      [item.key, item.name, item.description, item.template?.name, ...verifiedTools, ...pilotTools]
        .some(value => typeof value === 'string' && value.toLowerCase().includes(needle)))
  const filters = [
    ['', needle ? tx('全部匹配') : tx('默认目录'), row => !!needle || row.listed],
    ...Object.entries(labels).map(([key, label]) => [key, label, row => row.status === key]),
    ['hidden', tx('已收起'), row => !row.listed],
  ]
  const [, , include] = filters.find(([key]) => key === qualityFilter)
  const visibleTemplates = matches.filter(include)
    .sort((a, b) => Number(b.status === 'verified') - Number(a.status === 'verified'))
  const editTemplate = templates.find(t => t.key === edit?.templateKey)

  async function persist(server, original, remove = false) {
    setBusy(true)
    try { const r = await (remove ? api.deleteMcpServer(original.id, original) : api.upsertMcpServer(server, original)); setRows(r.servers || []); toast(tx("已保存 · 下一次安排执行即生效")); return true }
    catch (e) {
      if (e.status === 409) {
        try {
          const latest = await api.mcpServers()
          setRows(latest.servers || [])
          toast(tx('此连接已被更新，当前填写内容已保留。关闭后重新打开可查看最新配置。'))
        } catch {
          toast(tx('此连接已被更新，但自动刷新失败。当前填写内容已保留，请稍后重试。'))
        }
      } else toast(tx("保存失败：") + e.message)
      return false
    }
    finally { setBusy(false) }
  }

  function openTemplate(item, existing, disabled) {
    const preset = item?.template || {}
    if (existing) { setEdit(existing); return }
    if (disabled) return
    setEdit({
      ...blank(), ...preset, id: '', templateKey: item.key || '',
      name: preset.name || item.name || '',
      description: preset.description || item.description || '',
      enabled: false,
    })
  }

  async function pickImport(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setImportBusy(true)
    try {
      const result = await api.preflightCapabilityMcp(file)
      setImportPreview({ file, ...result })
    } catch (error) {
      toast(tx("配置预检没有通过：") + error.message)
    }
    setImportBusy(false)
  }

  async function importConfig() {
    if (!importPreview?.file) return
    setImportBusy(true)
    try {
      const result = await api.importCapabilityMcp(importPreview.file)
      setRows(result.servers || rows)
      setImportPreview(null)
      toast(result.message || tx("连接器配置已导入"))
    } catch (error) {
      toast(tx("导入失败：") + error.message)
    }
    setImportBusy(false)
  }

  return (
    <div className="card mcp-card">
      <div className="mcp-toolbar">
        <span className="mcp-toolbar-copy">
          <b>{tx("连接器")}</b>
          <small>{tx("统一接入知识库、业务系统和本地工具；探测通过后才启用")}</small>
        </span>
        <span className="mcp-run-legend" aria-label={tx("连接器执行位置")}>
          <i><Icon name="grid" />{tx("HTTP 由 Hub 调用")}</i>
          <i><Icon name="monitor" />{tx("stdio 由在线 Runner 执行")}</i>
        </span>
        <span className="mcp-toolbar-actions">
          <input ref={importPicker} type="file" accept=".json,.toml,application/json"
            hidden onChange={pickImport} />
          <button className="btn btn-ghost btn-sm" disabled={importBusy}
            onClick={() => importPicker.current?.click()}>
            <Icon name="plug" />{importBusy ? tx("预检中…") : tx("导入")}
          </button>
          <button className="btn btn-primary btn-sm" onClick={() => setEdit('new')}><Icon name="plus" />{tx("新建连接")}</button>
        </span>
      </div>

      {templates.length > 0 && (
        <details className="cap-admin-templates" open>
          <summary className="cap-admin-section-title">
            <Icon name="chevron" aria-hidden="true" />
            <b>{tx("连接器模板")}</b>
            <em>{templates.length}{tx(" 项")}</em>
          </summary>
          <div className="cap-template-search">
            <span>{tx("连接探测不能替代业务验收。验证和试验仅覆盖卡片所列的只读工具。")}</span>
            <FilterInput type="search" placeholder={tx("搜索连接器模板")} value={templateQuery}
              onChange={event => setTemplateQuery(event.target.value)} />
          </div>
          <div className="cap-template-filters">
            <div className="cap-admin-access" role="group" aria-label={tx("业务验收状态")}>
              {filters.map(([key, label, include]) =>
                <button key={key} type="button" aria-pressed={qualityFilter === key}
                  onClick={() => setQualityFilter(key)}>{label}<span>{matches.filter(include).length}</span></button>)}
            </div>
          </div>
          <div className="cap-admin-template-grid" tabIndex={0} role="region" aria-label={tx("连接器模板")}>
            {!visibleTemplates.length && <span className="cap-result-count" role="status">{tx("没有匹配的结果")}</span>}
            {visibleTemplates.map(({ item, status, verifiedTools = [], pilotTools = [], listed }) => {
              const existing = rows.find(row => row.templateKey === item.key) ||
                rows.find(row => !row.templateKey && row.name === item.template?.name)
              const disabled = status === 'disabled' && !existing
              return (
                <button key={item.key} type="button" className="cap-admin-template" disabled={disabled}
                  onClick={() => openTemplate(item, existing, disabled)}
                  title={[...(item.permissions || []), ...(item.requires || [])].join(' · ')}>
                  <b><ConnectorIcon value={item} /><Icon name="plug" className="template-glyph" aria-hidden="true" />{item.name}
                    {status && <small className={'cap-template-grade ' + status}>{labels[status]}</small>}
                  </b>
                  <span>{item.description}</span>
                  {verifiedTools.length > 0 && <small className="cap-template-scope">{tx("验证范围")} · {verifiedTools.join(', ')}</small>}
                  {pilotTools.length > 0 && <small className="cap-template-scope">{tx("试验范围")} · {pilotTools.join(', ')}</small>}
                  <em>{!listed && tx('已收起') + ' · '}{templateAction(existing, disabled, item.risk)}</em>
                </button>
              )
            })}
          </div>
        </details>
      )}

      {rows.length === 0 ? (
        <div className="mcp-empty">
          <span className="mcp-empty-ico"><Icon name="plug" /></span>
          <b>{tx("还没有可用连接")}</b>
          <span>{tx("选择模板或新建 HTTP / stdio 连接。保存前可检查工具清单。")}</span>
        </div>
      ) : (
        <div className="mcp-list">
          {rows.map((s) => (
            <div key={s.id} className={'mcp-item' + (s.enabled ? '' : ' off')}>
              <span className="mcp-i-main">
                <span className="mcp-i-top"><ConnectorIcon value={s} /><b>{s.name}</b>
                  {s.type === 'http' && <em className="mcp-i-env">HTTP</em>}
                  {s.type !== 'http' && <em className="mcp-i-env">stdio</em>}
                  <em className={'mcp-i-place ' + (s.type === 'http' ? 'hub' : 'runner')}>{s.type === 'http' ? tx("Hub 调用") : tx("Runner 执行")}</em>
                  {!s.enabled && <em className="mcp-i-off">{tx("已停用")}</em>}
                  {Object.keys(s.env || {}).length > 0 &&
                    <em className="mcp-i-env" title={tx("环境变量：") + Object.keys(s.env).join('、')}>
                      {Object.keys(s.env).length}{tx(" 个环境变量")}</em>}
                  {Object.keys(s.headers || {}).length > 0 &&
                    <em className="mcp-i-env" title={tx("鉴权头：") + Object.keys(s.headers).join('、')}>
                      {Object.keys(s.headers).length}{tx(" 个鉴权头")}</em>}
                  {(s.keycloak || {}).tokenUrl &&
                    <em className="mcp-i-env" title={tx("配了 Keycloak 动态令牌")}>Keycloak</em>}
                  <em className="mcp-i-env" title={tx("启动 / 单次工具调用超时")}>
                    {s.startupTimeoutSeconds || 10}s / {s.toolTimeoutSeconds || 60}s</em>
                  {(s.enabledTools || []).length > 0 &&
                    <em className="mcp-i-env" title={tx("仅开放：") + s.enabledTools.join('、')}>{tx("限 ")}{s.enabledTools.length}{tx(" 个工具")}</em>}
                  {(s.disabledTools || []).length > 0 &&
                    <em className="mcp-i-env" title={tx("明确禁用：") + s.disabledTools.join('、')}>{tx("禁 ")}{s.disabledTools.length}{tx(" 个工具")}</em>}
                </span>
                {s.description && <span className="mcp-i-desc">{s.description}</span>}
                <code className="mcp-i-cmd">{s.type === 'http'
                  ? 'HTTP · ' + (s.url || '') : [s.command, ...(s.args || [])].join(' ')}</code>
              </span>
              <span className="mcp-i-ops admin-row-actions">
                <button className="admin-text-action" onClick={() => setEdit(s)}>{tx("编辑")}</button>
                <button className="admin-text-action danger" onClick={() => setDel(s)}>{tx("移除")}</button>
              </span>
            </div>
          ))}
        </div>
      )}

      <div className="mcp-foot">
        <Icon name="shield" />
        <span><b>{tx("凭据不会回显。")}</b>{tx("环境变量、鉴权头和客户端密钥由服务端保存，界面仅显示为 ••••，运行时按连接注入。")}</span>
      </div>

      {edit && <McpForm initial={edit === 'new' ? null : edit} busy={busy}
        template={editTemplate}
        onClose={() => setEdit(null)}
        onSave={async (v) => {
          if (!edit.id && editTemplate && templateQuality(editTemplate).status === 'disabled') {
            toast(tx('此模板已停用，不能新增连接。'))
            return
          }
          if (await persist(v, edit === 'new' || !edit.id ? null : edit)) setEdit(null)
        }} />}
      {del && <Confirm title={tx("移除连接器")} danger confirmText={tx("移除")}
        text={tx("确定移除「{0}」？AI 以后就调不到它的工具了；服务器本身不受影响。", [del.name])}
        onClose={() => setDel(null)}
        onConfirm={async () => { if (await persist(null, del, true)) setDel(null) }} />}
      {importPreview && <McpImportPreview value={importPreview} busy={importBusy}
        onClose={() => setImportPreview(null)} onImport={importConfig} />}
    </div>
  )
}

function McpImportPreview({ value, busy, onClose, onImport }) {
  useLocale();
  const summary = value.summary || {}
  const servers = value.servers || []
  return (
    <Modal wide title={tx("导入连接器配置")} icon="plug" busy={busy} onClose={onClose}
      foot={dismiss => <>
        <button className="btn btn-ghost" disabled={busy} onClick={dismiss}>{tx("取消")}</button>
        <span className="ml-auto" />
        <button className="btn btn-primary" disabled={busy || !summary.importable} onClick={onImport}>
          {busy ? tx("正在导入…") : tx("导入 ") + (summary.importable || 0) + tx(" 个连接")}
        </button>
      </>}>
      <div className="cap-mcp-import-head">
        <span><small>{tx("来源")}</small><b>{value.source || tx("连接器配置")}</b></span>
        <span><small>{tx("识别")}</small><b>{summary.total || 0}{tx(" 个")}</b></span>
        <span><small>{tx("可导入")}</small><b>{summary.importable || 0}{tx(" 个")}</b></span>
        <span><small>{tx("同名跳过")}</small><b>{summary.duplicates || 0}{tx(" 个")}</b></span>
      </div>
      <div className="int-hint cap-mcp-import-hint">{tx("导入只完成登记，")}<b>{tx("所有新连接默认停用")}</b>{tx("。密钥值不会出现在预览里；导入后请逐项检查、测一下，再决定是否启用。")}</div>
      <div className="cap-mcp-import-list">
        {servers.map((item, index) => (
          <div key={item.name + index} className={'cap-mcp-import-row' +
            (!item.valid ? ' bad' : item.duplicate ? ' duplicate' : '')}>
            <span className="cap-mcp-import-main">
              <span><b>{item.name}</b><em>{item.type === 'http' ? 'HTTP' : 'STDIO'}</em>
                {item.duplicate && <i>{tx("同名，跳过")}</i>}
                {!item.valid && <i>{tx("不可导入")}</i>}
              </span>
              <code>{item.target || tx("未填写连接目标")}</code>
              {(item.credentialKeys || []).length > 0 &&
                <small>{tx("含凭据字段：")}{item.credentialKeys.join('、')}{tx("（值不回显）")}</small>}
              {[...(item.errors || []), ...(item.warnings || [])].map((message, i) =>
                <small key={i} className={i < (item.errors || []).length ? 'error' : ''}>{message}</small>)}
            </span>
          </div>
        ))}
      </div>
    </Modal>
  )
}
