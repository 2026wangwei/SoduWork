import assert from 'node:assert/strict'
import test from 'node:test'

async function fixture(t) {
  const requests = []
  const writes = []
  for (const key of ['localStorage', 'window']) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key)
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    })
  }
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} }
  globalThis.window = { setTimeout, clearTimeout, addEventListener() {} }
  t.mock.method(globalThis, 'fetch', async (path, { method, headers }) => {
    requests.push({ method, path, auth: headers.Authorization })
    if (method === 'GET') return Response.json({ updatedAt: 42 })
    const write = Promise.withResolvers()
    writes.push(write)
    return write.promise
  })
  const { api, setToken } = await import('../src/api.js?policy-requests')
  setToken('first-session')
  return { api, setToken, requests, writes }
}

test('review reads fresh policy after the pending save without blocking other plugins', async t => {
  const { api, requests, writes } = await fixture(t)
  const save = api.updatePluginAccessPolicy('plugin/a', { expectedUpdatedAt: 40 })
  const review = api.pluginAccessPolicy('plugin/a')
  const other = api.pluginAccessPolicy('other')
  const beforeCommit = requests.map(row => [row.method, row.path])
  writes[0].resolve(Response.json({ updatedAt: 41 }))
  const [saved, reviewed] = await Promise.all([save, review, other])
  assert.deepEqual(beforeCommit, [
    ['PATCH', '/api/v1/admin/plugins/plugin%2Fa/access-policy'],
    ['GET', '/api/v1/admin/plugins/other/access-policy'],
  ])
  assert.equal(saved.updatedAt, 41)
  assert.equal(reviewed.updatedAt, 42)
  assert.equal(requests[2].method, 'GET')
  assert.equal(requests[2].path, requests[0].path)
})

test('a failed save is reported to the writer while review waits for all outstanding saves and reads the Hub', async t => {
  const { api, requests, writes } = await fixture(t)
  const first = api.updatePluginAccessPolicy('plugin', {})
  const second = api.updatePluginAccessPolicy('plugin', {})
  const review = api.pluginAccessPolicy('plugin')
  writes[1].resolve(Response.json({ detail: 'Concurrent update' }, { status: 409 }))
  await assert.rejects(second, { status: 409 })
  const beforeFinalWrite = requests.map(row => row.method)
  writes[0].resolve(Response.json({ detail: 'Invalid grant' }, { status: 422 }))
  await assert.rejects(first, { status: 422 })
  assert.equal((await review).updatedAt, 42)
  assert.deepEqual(beforeFinalWrite, ['PATCH', 'PATCH'])
  assert.deepEqual(requests.map(row => row.method), ['PATCH', 'PATCH', 'GET'])
})

test('a queued review cannot run with another login or block that login’s read', async t => {
  const { api, requests, writes, setToken } = await fixture(t)
  const save = api.updatePluginAccessPolicy('plugin', {})
  const review = api.pluginAccessPolicy('plugin')
  setToken('second-session')
  const current = api.pluginAccessPolicy('plugin')
  const beforeCommit = requests.map(row => row.auth)
  writes[0].resolve(Response.json({ updatedAt: 41 }))
  await Promise.all([save, review].map(request => assert.rejects(request, { code: 'AUTH_CONTEXT_CHANGED' })))
  assert.equal((await current).updatedAt, 42)
  assert.deepEqual(beforeCommit, ['Bearer first-session', 'Bearer second-session'])
  assert.equal(requests.length, 2)
})
