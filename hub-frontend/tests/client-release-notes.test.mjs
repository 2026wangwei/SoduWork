import assert from 'node:assert/strict'
import test from 'node:test'
import { createComponentHarness } from './helpers/react-harness.mjs'
import { setLocale } from '../src/i18n.js'

test('six packages share one escaped release note and legacy empty releases stay compact', async t => {
  const notes = '修复与改进\n<img src=x onerror=alert(1)>'
  const releases = Array.from({ length: 6 }, (_, i) => ({ id: String(i), version: '2.0.0', channel: 'stable',
    platform: 'linux', arch: 'x64', artifactName: 'package-' + i, notes, enabled: true }))
  releases.push({ id: 'old', version: '1.0.0', channel: 'stable', platform: 'linux', notes: '' })
  const page = await createComponentHarness(new URL('../src/screens/ClientReleases.jsx', import.meta.url), {
    dependencies: { '../api.js': { can: () => false, api: {
      clientReleases: async () => ({ releases }), clientReleaseNotes: async () => ({ notes: [] }),
      clientUpdateAttempts: async () => ({ attempts: [], counts: {} }),
    } }, '../ui.jsx': { Icon: 'Icon', Loading: 'Loading' }, './client-releases.css': {} },
  })
  t.after(() => { page.unmount(); setLocale('zh-CN') })
  page.render()
  await page.flush()
  const details = page.nodes(node => node.type === 'details' && node.props.className === 'cr-notes')
  assert.equal(details.length, 1)
  const body = page.nodes(node => node.type === 'div' && node.props['data-user-content'])
  assert.equal(body.length, 1); assert.equal(body[0].props.children, notes)
  assert.equal(body[0].props.dangerouslySetInnerHTML, undefined)
  setLocale('en-US'); page.render({})
  assert.ok(page.nodes(node => node.type === 'summary' && node.props.children === 'Release notes').length)
  assert.equal(page.nodes(node => node.type === 'div' && node.props['data-user-content'])[0].props.children, notes)
})

test('a release notes outage leaves installer actions available and lets notes retry independently', async t => {
  let releaseReads = 0, notesReads = 0
  const version = '2.0.0'
  const content = () => page.nodes(node => node.props['data-user-content']).map(node => node.props.children)
  const page = await createComponentHarness(new URL('../src/screens/ClientReleases.jsx', import.meta.url), {
    dependencies: { '../api.js': { can: () => true, api: {
      clientReleases: async () => {
        releaseReads++
        return { releases: [{ id: 'installer', version, channel: 'stable', platform: 'linux',
          artifactName: 'soduwork.deb', notes: 'Notes stored with the installer' }] }
      },
      clientReleaseNotes: async () => {
        if (++notesReads === 1) throw Object.assign(new Error('Service unavailable'), { status: 503 })
        return { notes: [{ version, channel: 'stable', locales: {
          'en-US': { summary: 'Localized release notes', sections: [] },
        } }] }
      },
      clientUpdateAttempts: async () => ({ attempts: [], counts: {} }),
    } }, '../ui.jsx': { Icon: 'Icon', Loading: 'Loading' }, './client-releases.css': {} },
  })
  t.after(() => { page.unmount(); setLocale('zh-CN') })
  setLocale('en-US')
  page.render()
  await page.flush()
  assert.deepEqual(content(), ['Notes stored with the installer'])
  assert.ok(page.nodes(node => node.type === 'button' && node.props.children === 'Enable').length)
  const retry = page.nodes(node => node.type === 'button' && node.props.children === 'Retry')[0]
  assert.ok(retry)
  page.act(retry.props.onClick)
  await page.flush()
  assert.deepEqual(content(), ['Localized release notes'])
  assert.equal(releaseReads, 1)
  assert.equal(notesReads, 2)
})
