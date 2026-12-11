import assert from 'node:assert/strict'
import test from 'node:test'
import { createComponentHarness } from './helpers/react-harness.mjs'
import { setLocale } from '../src/i18n.js'

const source = new URL('../src/screens/ProjectIssueDelivery.jsx', import.meta.url)
const settings = {
  catalogId: 'fixture-repository',
  repoId: 'project-repository',
  issueSync: { enabled: true },
  autoRun: true,
  agentKind: 'codex',
  checks: { sync: { state: 'ready' } },
}

const button = (page, text) => page.nodes((node) => node.type === 'button' && node.props.children === text)[0]

test('project delivery serializes settings and manual synchronization through the same form', async (t) => {
  setLocale('zh-CN')
  const calls = []
  const pendingSave = Promise.withResolvers()
  const page = await createComponentHarness(source, {
    props: { project: { id: 'fixture-project', status: 'active' } },
    dependencies: {
      '../api.js': {
        can: () => true,
        api: {
          async projectIssueDelivery() { return settings },
          saveProjectIssueDelivery(id, body) {
            calls.push(['save', id, body])
            return pendingSave.promise
          },
          async runRepositoryIssueSync(id) {
            calls.push(['sync', id])
            return { ok: true, created: 2 }
          },
        },
      },
      '../ui.jsx': {
        ErrorState: () => null,
        Loading: () => null,
      },
      './project-issue-delivery.css': {},
    },
  })
  t.after(() => page.unmount())

  page.render()
  await page.flush()
  const save = button(page, '检查并保存').props.onClick
  const sync = button(page, '立即同步 Issue').props.onClick
  const saving = save()
  const duplicateSave = save()
  const overlappingSync = sync()
  try {
    assert.deepEqual(calls, [['save', 'fixture-project', {
      catalogId: 'fixture-repository',
      repoId: 'project-repository',
      issueSyncEnabled: true,
      autoRun: true,
      agentKind: 'codex',
      bindingId: '',
      fallbackToOwner: false,
    }]])
  } finally {
    pendingSave.resolve(settings)
    await Promise.all([saving, duplicateSave, overlappingSync])
  }
  await sync()
  assert.deepEqual(calls[1], ['sync', 'fixture-repository'])
  assert.match(JSON.stringify(page.render()), /本次已同步 2 条新需求/)
})
