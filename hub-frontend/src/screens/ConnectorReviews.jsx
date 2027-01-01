import React, { useEffect, useRef, useState } from 'react'
import { api } from '../api.js'
import { translateText as tx, useLocale } from '../i18n.js'
import { ErrorState, Icon, Loading, Modal, toast, useAsync } from '../ui.jsx'
import ListPager from '../ListPager.jsx'
import { FilterInput, FilterSelect } from '../FilterControls.jsx'
import './connector-reviews.css'

const PAGE_SIZE = 30
const webDriver = 'browser.read/1'
const isWeb = value => value?.driver === webDriver
const sourceLabel = row => isWeb(row) ? tx('网页适配') : 'MCP'
const webLimit = () => tx('仅发布合成站点的适配信息。不会访问真实网站、绑定账号或授权模型读取。')

// Keep deployment targets separate even if a stale client receives a mixed
// response. The Hub rechecks the selected evidence and expiry at publication.
function reviewTargets(row) {
  const targets = row?.targets || []
  if (!isWeb(row)) return targets.filter(target => !Object.hasOwn(target, 'replayDigest'))
  return targets.filter(target => target.environment === 'synthetic' && target.site === row.site &&
    target.provider === 'browser:' + row.site && typeof target.targetId === 'string' && !!target.targetId &&
    /^[a-f0-9]{64}$/.test(target.replayDigest) && Date.parse(target.expiresAt) > Date.now())
}

const statuses = () => ({
  pending: tx('待审核'), approved: tx('待上架'), published: tx('已上架'), offline: tx('已下架'),
  withdrawn: tx('已撤回'), rejected: tx('已退回'), revoked: tx('已撤销'), superseded: tx('已替换'),
})
const actions = () => ({
  withdraw: tx('撤回送审'), submit: tx('提交审核'), approve: tx('审核通过'), reject: tx('退回修改'), publish: tx('上架'),
  offline: tx('下架'), revoke: tx('紧急撤销'), supersede: tx('新版本替换'),
})

function Status({ value }) {
  return <span className={'crev-status crev-' + value}>{statuses()[value] || value}</span>
}

function Timestamp({ value }) {
  const locale = useLocale()
  const date = new Date(value)
  return <time dateTime={date.toISOString()}>{date.toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })}</time>
}

export default function ConnectorReviews({ me }) {
  const locale = useLocale()
  const [screen, setScreen] = useState(null)
  const [filter, setFilter] = useState('all')
  const [source, setSource] = useState('')
  const [paging, setPaging] = useState({ page: 1 })
  const [search, setSearch] = useState('')
  const [catalog, setCatalog] = useState(null)
  const [error, setError] = useState(null)
  const [refreshing, setRefreshing] = useState(true)
  const rows = error ? [] : catalog?.items || []
  const tabs = { all: tx('全部版本'), pending: tx('待审核'), approved: tx('待上架'), published: tx('已上架') }
  const query = search.trim()
  const filtered = !!(source || query || filter !== 'all')
  const pages = Math.max(1, Math.ceil((catalog?.total || 0) / PAGE_SIZE))

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setRefreshing(true)
    setError(null)
    const labels = query ? ['mcp.http/1', webDriver].filter(driver =>
      sourceLabel({ driver }).toLowerCase().includes(query.toLowerCase())) : []
    const load = () => api.searchConnectorReviews({
      ...paging, limit: PAGE_SIZE, source, status: filter, q: query, labels,
    }, signal).then(result => {
      if (!signal.aborted) { setCatalog(result); setRefreshing(false) }
    }).catch(e => {
      if (!signal.aborted) { setError(e); setRefreshing(false) }
    })
    const timer = query ? setTimeout(load, 200) : null
    if (timer === null) load()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [filter, source, query, paging, locale])

  function refresh() { setPaging({ page: 1 }) }
  function saved(row) {
    setScreen(null)
    setFilter('all')
    setSource('')
    setSearch('')
    toast(tx('已更新 {0} · {1}', [row.connectorId, statuses()[row.status]]))
    refresh()
  }

  if (!catalog) return error ? <ErrorState msg={error.message} onRetry={refresh} /> : <Loading />
  return <section className="crev-page" aria-label={tx('连接器管理')}>
    <header className="crev-bar">
      <div className="cap-admin-tabs crev-tabs" role="group" aria-label={tx('审核状态')}>
        {Object.entries(tabs).map(([key, label]) => <button key={key} aria-pressed={filter === key} onClick={() => { refresh(); setFilter(key) }}>
          {label}<span>{catalog.counts[key] || 0}</span>
        </button>)}
      </div>
      <div className="crev-line">
        <button className="btn btn-ghost" disabled={refreshing} onClick={refresh}><Icon name="refresh" />{tx('刷新')}</button>
        <button className="btn btn-primary" disabled={refreshing} onClick={() => setScreen({ importing: true })}>
          <Icon name="plus" />{tx('导入声明')}
        </button>
      </div>
    </header>
    <div className="crev-surface">
      <div className="crev-bar crev-toolbar">
        <div><h2>{tx('受管连接器')}</h2><p>{me?.isSuper
          ? tx('审核版本和权限变更。个人账号仍需在桌面端授权。')
          : tx('这里只显示你提交的版本。请由超级管理员审核。')}</p></div>
        <div className="crev-line crev-filters">
          <FilterSelect className="f-sel" aria-label={tx('连接器来源')} value={source} onChange={e => { refresh(); setSource(e.target.value) }}>
            <option value="">{tx('全部来源')}</option>
            <option value="mcp.http/1">MCP</option>
            <option value={webDriver}>{tx('网页适配')}</option>
          </FilterSelect>
          <FilterInput type="search" maxLength={128} placeholder={tx('搜索连接器、版本或提交人')} value={search}
            onChange={e => { refresh(); setSearch(e.target.value) }} />
        </div>
      </div>
      <div className="crev-list" aria-busy={refreshing}>
        {error && <ErrorState msg={error.message} onRetry={refresh} />}
        {!error && !rows.length && <div className="crev-empty">
          <Icon name={filtered ? 'search' : 'sitemap'} aria-hidden="true" />
          <b>{filtered ? tx('没有匹配的版本') : tx('还没有受管连接器')}</b>
          <p>{filtered ? tx('试试其他状态或搜索条件。') : tx('导入第三方提供的 JSON 声明，预检通过后即可送审。')}</p>
        </div>}
        {rows.map(row => <article key={row.id} className="crev-row">
          <div className="crev-identity">
            <Icon name={isWeb(row) ? 'monitor' : 'sitemap'} aria-hidden="true" />
            <div><b>{row.connectorId}</b><p>v{row.version} · {sourceLabel(row)}
              {isWeb(row) ? ' · ' + tx('合成站点 {0}', [row.site.toUpperCase()]) : row.provider && ' · ' + row.provider}
            </p></div>
          </div>
          <Status value={row.status} />
          <div className="crev-byline"><span>{tx('提交人')} · <bdi>{row.submittedBy}</bdi></span><p><Timestamp value={row.submittedAt} /></p></div>
          <button className="btn btn-ghost" disabled={refreshing} onClick={() => setScreen({ id: row.id })}>
            {tx('查看详情')}<Icon name="chevron" />
          </button>
        </article>)}
      </div>
    </div>
    <ListPager total={catalog.total} page={catalog.page} pages={pages} disabled={refreshing || !!error}
      onChange={page => setPaging({ page, anchor: catalog.anchor })} />
    {screen?.importing && <ImportDeclaration original={screen.original} onClose={() => setScreen(null)} onSaved={saved} />}
    {screen?.id && <ReviewDetail id={screen.id} onClose={() => setScreen(null)} onSaved={saved}
      onResubmit={original => setScreen({ importing: true, original })} onConflict={() => { setScreen(null); refresh() }} />}
  </section>
}

function Identity({ declaration, definition, children }) {
  return <section className="crev-id">
    <div className="crev-bar">
      <div className="crev-line"><strong>{declaration.id}</strong><code>v{declaration.version}</code><code>{declaration.driver}</code></div>
      {children}
    </div>
    <div className="crev-bar">
      <p>{isWeb(declaration) ? tx('合成站点 {0}', [declaration.site.toUpperCase()]) : tx('凭据要求') + ' · ' + declaration.authNeeds.join(' + ')}</p>
      <details className="crev-digest">
        <summary>{tx('声明摘要')} · <code>{definition?.slice(0, 12)}…</code></summary>
        <code>{definition}</code>
      </details>
    </div>
    {isWeb(declaration) && <p className="crev-note">{webLimit()}</p>}
  </section>
}

function WebScope({ declaration, report }) {
  const { view, fields, tool } = declaration
  return <div className="crev-block">
    <div className="crev-bar">
      <h3>{tx('网页适配范围')}</h3>
      <span><code>{tool}</code> · {tx('仅汇总所选页')}</span>
    </div>
    <dl className="crev-scope">
      <div><dt>{tx('目标视图')}</dt><dd><bdi>{view.label}</bdi> · {view.role}</dd></div>
      <div><dt>{tx('申请字段')}</dt><dd>{fields.map(key => view.columns[key]).join(' · ')}</dd></div>
      <div><dt>{tx('允许的状态')}</dt><dd>{view.statuses.join(' · ')}</dd></div>
    </dl>
    <p>{tx('编号仅供本机核对记录。适配声明不允许翻页、跳转或写入。')}</p>
    <details className="crev-digest">
      <summary>{tx('适配摘要')} · <code>{report.recipeDigest.slice(0, 12)}…</code></summary>
      <code>{report.recipeDigest}</code>
      <p>{tx('策略版本')} · {report.policyVersion}</p>
    </details>
    <details><summary>{tx('查看完整声明')}</summary><pre>{JSON.stringify(declaration, null, 2)}</pre></details>
  </div>
}

function Report({ declaration, report, row }) {
  const changes = [
    [tx('新增工具'), report.addedTools], [tx('移除工具'), report.removedTools],
    [tx('变更工具'), report.changedTools], [tx('能力变更'), report.changedCapabilities],
    [tx('新增字段'), report.addedFields], [tx('移除字段'), report.removedFields],
    [tx('工具顺序'), report.toolOrderChanged ? declaration.tools?.map(t => t.name) : []],
    [tx('凭据顺序'), report.authOrderChanged ? declaration.authNeeds : []],
    [tx('新增授权要求'), report.addedAuth], [tx('移除授权要求'), report.removedAuth],
  ].filter(([, items]) => items?.length)
  return <>
    {!row && <Identity declaration={declaration} definition={report.definition} />}
    {report.comparisonHidden && <p>{tx('仅超级管理员可查看与已发布版本的差异。')}</p>}
    {!report.comparisonHidden && report.previousVersion && <div className="crev-block">
      <h3>{tx('对比已发布版本 {0}', [report.previousVersion])}</h3>
      {report.scopeExpanded && <strong className="crev-warning">{tx('申请范围扩大，请核对新增权限。')}</strong>}
      {changes.length ? changes.map(([label, items]) => <p key={label}>{label} · <code>{items.join(', ')}</code></p>)
        : <p>{tx('未发现工具或权限变更。')}</p>}
    </div>}
    {isWeb(declaration) ? <WebScope declaration={declaration} report={report} /> : <div className="crev-block">
      <h3>{tx('只读工具与可见字段')} · {declaration.tools.length}</h3>
      <div className="crev-tools">
        {declaration.tools.map(tool => <div key={tool.name} className="crev-tool">
          <div>
            <b><code>{tool.name}</code></b>
            <p><bdi>{tool.purpose}</bdi></p>
            {tool.terms?.length > 0 && <p className="crev-terms">{tx('检索词')} · <bdi>{tool.terms.join(' · ')}</bdi></p>}
          </div>
          <div className="crev-line">{tool.output.expose.map(name => <code key={name}>{name}</code>)}</div>
        </div>)}
      </div>
      <details><summary>{tx('查看完整声明')}</summary><pre>{JSON.stringify(declaration, null, 2)}</pre></details>
    </div>}
  </>
}

function ImportDeclaration({ original, onClose, onSaved }) {
  const input = useRef(null)
  const [preview, setPreview] = useState(null)
  const [accepted, setAccepted] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function select(event) {
    const file = event.target.files?.[0]
    if (!file || busy) return
    event.target.value = ''
    setPreview(null)
    setAccepted(false)
    setBusy(true)
    setError('')
    try {
      if (!file.size || file.size > 65536) throw Error(tx('请选择不超过 64 KiB 的非空声明。'))
      // Send original text so the Hub can reject duplicate JSON keys.
      let source
      try { source = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()) }
      catch { throw Error(tx('无法读取声明，请选择 UTF-8 文件。')) }
      const result = await api.preflightConnectorReview(source)
      if (original && (result.report.connectorId !== original.connectorId || isWeb(original) !== isWeb(result.declaration)
        || (isWeb(original) && result.declaration.site !== original.site))) throw Error(tx('请重新提交同一连接器的声明。'))
      setPreview({ ...result, source })
    } catch (e) { setError(e.message) }
    finally { setBusy(false) }
  }
  const needsConsent = preview && (preview.firstSubmission ?? !preview.report.previousVersion)
  const allowed = preview && (!needsConsent || accepted) && !busy
  async function submit() {
    if (!allowed) return
    setBusy(true)
    setError('')
    try { onSaved(await api.submitConnectorReview(preview.source)) }
    catch (e) {
      setError(e.message)
      if (e.status === 409) setPreview(null)
      setBusy(false)
    }
  }
  return <Modal wide className="crev-modal" title={original ? tx('重新提交') : tx('导入声明')} icon="sitemap"
    busy={busy} onClose={onClose} foot={dismiss => <>
      <button className="btn btn-ghost" disabled={busy} onClick={dismiss}>{tx('取消')}</button>
      <button className="btn btn-primary" disabled={!allowed} onClick={submit}>{busy ? tx('处理中…') : tx('提交审核')}</button>
    </>}>
    <div className="crev-block">
      {original && <p>{original.connectorId} · {original.note}</p>}
      <p>{tx('可导入受管 MCP 只读声明或合成站点的网页适配声明。请勿上传密钥、账号或企业策略。')}</p>
      <input hidden type="file" accept=".json,application/json" ref={input} disabled={busy} onChange={select} />
      <div className="crev-line">
        <button className="btn btn-ghost" disabled={busy} onClick={() => input.current.click()}>{tx('选择 JSON 文件')}</button>
        {preview && <b className="crev-positive">{tx('预检通过')}</b>}
      </div>
    </div>
    {preview && <Report declaration={preview.declaration} report={preview.report} />}
    {needsConsent && <label className="crev-choice crev-takeover">
      <input type="checkbox" checked={accepted} disabled={busy} onChange={e => setAccepted(e.target.checked)} />
      <span>{isWeb(preview.declaration) ? tx('我已核对适配范围，了解上架仅更新目录信息。')
        : tx('我了解送审不会授予新权限，首次上架将替换该 ID 原有的受管读取策略。')}</span>
    </label>}
    {error && <p className="crev-error" role="alert">{error}</p>}
  </Modal>
}

function decisionStyle(key) {
  if (key === 'revoke') return 'btn-danger'
  return ['approve', 'publish'].includes(key) ? 'btn-primary' : 'btn-ghost'
}

function deploymentHint(issue) {
  switch (issue) {
    case 'READS_DISABLED': return tx('受管读取未启用。请由运维核对连接器读取和 MCP 开关。')
    case 'DEPLOYMENT_UNAVAILABLE': return tx('无法读取受管部署配置。请由运维检查配置文件后重试。')
    case 'APPLICATION_UNAVAILABLE': return tx('已匹配策略，但应用配置不可用。请由运维核对应用注册和凭据引用。')
    default: return tx('尚无匹配策略。请先由运维部署已独立审核的受管映射。')
  }
}

function ReviewDetail({ id, onClose, onSaved, onResubmit, onConflict }) {
  const { data: row, error, loading, reload } = useAsync(() => api.connectorReview(id))
  const [action, setAction] = useState(null)
  const decisions = []
  if (row?.canWithdraw && row.status === 'pending') decisions.push('withdraw')
  if (row?.canReview && row.status === 'pending') decisions.push('reject', 'approve')
  const publishable = row?.canManage && ['approved', 'offline'].includes(row.status)
  if (publishable || (row?.canManage && row.status === 'published')) decisions.push('revoke', publishable ? 'publish' : 'offline')
  const targets = reviewTargets(row)
  const active = targets.find(target => target.active)
  const web = isWeb(row)
  return <Modal wide className="crev-modal" title={tx('版本详情')} icon={web ? 'monitor' : 'sitemap'} onClose={onClose} foot={dismiss => <>
    <button className="btn btn-ghost" onClick={dismiss}>{tx('关闭')}</button>
    {!error && ['rejected', 'withdrawn'].includes(row?.status) && <button className="btn btn-primary" onClick={() => onResubmit(row)}>{tx('重新提交')}</button>}
    {!error && decisions.map(key => <button key={key} disabled={key === 'publish' && !targets.length}
      className={'btn ' + decisionStyle(key)}
      onClick={() => setAction(key)}>{actions()[key]}</button>)}
  </>}>
    {loading && <Loading />}
    {!loading && error && <ErrorState msg={error.message} onRetry={reload} />}
    {!loading && !error && <>
      <Identity declaration={row.declaration} definition={row.definition}>
        <Status value={row.status} />
      </Identity>
      <div className="crev-line crev-byline">{tx('提交人')} · <bdi>{row.submittedBy}</bdi><Timestamp value={row.submittedAt} /></div>
      {row.status === 'pending' && !row.canReview && <p>{tx('需由提交人以外的超级管理员审核。')}</p>}
      {publishable && !targets.length && <p className="crev-warning">{web
        ? tx('缺少有效回放证据。请由运维核对站点、适配版本和回放摘要后再上架。')
        : deploymentHint(row.targetIssue)}</p>}
      {row.status === 'published' && row.canManage && !active && <p className="crev-warning">{web
        ? tx('已上架版本的回放证据已失效。请核对部署记录，必要时下架。')
        : row.targetIssue ? deploymentHint(row.targetIssue) : tx('当前上架策略已失效，请检查受管映射。')}</p>}
      {active && <div className="crev-block"><h3>{web ? tx('上架回放证据') : tx('当前企业策略')}</h3><Target target={active} /></div>}
      {web && row.canManage && !active && targets.length > 0 && (publishable || row.status === 'pending') &&
        <div className="crev-block"><h3>{tx('匹配的回放证据')}</h3>
          {targets.map(target => <Target key={target.targetId} target={target} />)}
        </div>}
      {row.note && <p className="crev-note"><bdi>{row.note}</bdi></p>}
      <details className="crev-history">
        <summary>{tx('审核记录')} · {row.events.length}</summary>
        {[...row.events].reverse().map((event, index) => <div className="crev-event" key={index}>
          <div className="crev-line"><b>{actions()[event.action] || event.action}</b>
            <bdi>{event.actor}{event.provider && ' · ' + event.provider}</bdi>
            <Timestamp value={event.at} />
          </div>
          {event.note && <p><bdi>{event.note}</bdi></p>}
        </div>)}
      </details>
      <Report declaration={row.declaration} report={row.report} row={row} />
      {action && <Decision action={action} row={row} onClose={() => setAction(null)} onSaved={onSaved}
        onConflict={onConflict} />}
    </>}
  </Modal>
}

function Target({ target }) {
  if (target.replayDigest) return <span className="crev-target crev-replay">
    <b>{tx('合成站点 {0}', [target.site.toUpperCase()])}</b>
    <span>{tx('有效期至')} <Timestamp value={target.expiresAt} /></span>
    <span>{tx('回放摘要')} · <code>{target.replayDigest}</code></span>
  </span>
  return <span className="crev-target">
    <b>{target.label} · {target.environment}</b>
    <span>{target.provider} · #{target.slot} · {tx('已授权主体 {0} 个', [target.subjectCount])}</span>
    <span>{tx('有效期至')} <Timestamp value={target.expiresAt} /></span>
    {Object.entries(target.fields).map(([name, fields]) => <code key={name}>{name} · {fields.join(', ')}</code>)}
  </span>
}

function Decision({ action, row, onClose, onSaved, onConflict }) {
  const [note, setNote] = useState('')
  const [targetId, setTargetId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const publishing = action === 'publish'
  const web = isWeb(row)
  const targets = reviewTargets(row)
  const required = ['reject', 'offline', 'revoke'].includes(action)
  const allowed = !busy && !error?.stale && (!required || note.trim()) && (!publishing || targets.some(t => t.targetId === targetId))
  const instructions = {
    withdraw: tx('撤回本次申请后，可修改声明并重新送审。'),
    approve: web ? tx('请核实来源、视图和字段范围。上架时仍需匹配独立回放证据。')
      : tx('请核实来源、用途和权限。审核通过后仍需选择企业策略上架。'),
    reject: tx('请指出需修改的内容，提交人可修订后重新送审。'),
    publish: web ? tx('请选择已核对的回放证据。上架将替换目录中的当前版本。')
      : tx('请选择已审核的企业策略。上架将替换当前发布版本，个人授权需另行核对。'),
    offline: web ? tx('下架将移除目录中的此版本，后续可重新上架。') : tx('下架将停用此版本的受管读取，后续可重新上架。'),
    revoke: tx('撤销后此版本将永久停用，无法重新上架。'),
  }
  async function confirm() {
    if (!allowed) return
    setBusy(true)
    setError(null)
    try {
      const body = { action, revision: row.revision, note: note.trim() }
      if (publishing) body.targetId = targetId
      onSaved(await api.decideConnectorReview(row.id, body))
    } catch (e) {
      setError({ stale: [403, 404, 409].includes(e.status), message: e.message })
      setBusy(false)
    }
  }
  return <Modal className="crev-modal" icon="shield" title={actions()[action]} busy={busy} dirty={!!note && !error?.stale}
    onClose={error?.stale ? onConflict : onClose} foot={dismiss => <>
      <button className="btn btn-ghost" disabled={busy} onClick={dismiss}>{error?.stale ? tx('返回列表') : tx('取消')}</button>
      {!error?.stale && <button className={'btn ' + (required ? 'btn-danger' : 'btn-primary')} disabled={!allowed} onClick={confirm}>
        {busy ? tx('处理中…') : tx('确认{0}', [actions()[action]])}
      </button>}
    </>}>
    <div className="crev-block">
      <b>{row.connectorId} · v{row.version}</b>
      {web && <p className="crev-note">{webLimit()}</p>}
      <p>{instructions[action]}</p>
      {publishing && <div role="radiogroup" aria-label={web ? tx('匹配的回放证据') : tx('企业策略')}>
        {targets.map(target => <label className="crev-choice" key={target.targetId}>
          <input type="radio" name="target" checked={targetId === target.targetId} value={target.targetId}
            onChange={() => setTargetId(target.targetId)} disabled={busy || error?.stale} />
          <Target target={target} />
        </label>)}
      </div>}
      <label>{required ? tx('原因（必填）') : tx('备注（选填）')}
        <textarea className="f-in" rows={3} maxLength={300} value={note} disabled={busy || error?.stale}
          placeholder={tx('最多 300 字，请勿填写密钥或个人信息。')} onChange={e => setNote(e.target.value)} />
      </label>
      {error && <p className="crev-error" role="alert">{error.message}</p>}
    </div>
  </Modal>
}
