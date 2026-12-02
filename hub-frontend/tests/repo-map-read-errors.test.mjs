import './helpers/chinese-locale.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createComponentHarness } from './helpers/react-harness.mjs'

test('mapping and pending reads expose their own retry without hiding successful data', async t => {
  let pendingRetries = 0, bindingRetries = 0
  const pending = { data: null, error: new Error('Pending request failed'), reload: () => { pendingRetries++ } }
  const bindings = { data: { items: [{ id: 'bind-1', integrationId: 'source', externalRepo: 'org/example' }] },
    reload: () => { bindingRetries++ } }
  const page = await createComponentHarness(new URL('../src/screens/RepoMap.jsx', import.meta.url), {
    dependencies: {
      '../api.js': { api: { repoMapPending: () => pending, repoBindings: () => bindings, integrations: () => ({ data: [] }) } },
      '../FilterControls.jsx': { FilterInput: 'input' }, './repositories.css': {},
      '../ui.jsx': { useAsync: request => request(), Icon: 'i', Confirm: 'dialog', LiveDot: 'span',
        Loading: 'loading', ErrorState: 'error-state' },
    },
  })
  t.after(() => page.unmount())
  const errors = () => page.nodes(node => node.type === 'error-state')
  const contains = text => page.nodes(node => node.props.children === text).length > 0
  assert.equal(errors()[0]?.props.msg, 'Pending request failed')
  errors()[0].props.onRetry()
  assert.equal(pendingRetries, 1)
  assert.ok(contains('org/example'))
  assert.equal(page.nodes(node => node.props.className === 'empty').length, 0)

  pending.error = null
  pending.data = { items: [], repos: [], total: 0 }
  bindings.error = new Error('Mapping refresh failed')
  page.render({})
  assert.equal(errors()[0]?.props.msg, 'Mapping refresh failed')
  errors()[0].props.onRetry()
  assert.equal(bindingRetries, 1)
  assert.ok(contains('org/example'))
  assert.equal(page.nodes(node => node.props.className === 'empty').length, 1)
})
