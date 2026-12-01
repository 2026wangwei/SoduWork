'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const capabilities = require('../main/conversation/capabilities');
const { create } = require('../main/conversation/enabled-skill-catalog.cjs');

test('live catalog follows package ownership, revisions, revocation, device grants and account changes', async () => {
  const identity = { hub: 'fixture', clientId: 'device', session: 'first' };
  let current = identity, grants = [], scans = 0;
  let policy = { ok: true, skills: [{ name: 'personal', checksum: 'v1' }], enabled: ['personal'] };
  const catalog = async options => {
    scans++;
    return capabilities.resolve({ ...options, app: undefined, skillDirs: ['/skills/personal', '/skills/hub', '/skills/mcp-tools'],
      deps: { platform: 'linux', env: {}, run: () => ({ status: 1 }) } });
  };
  const opening = await catalog({ policy, deviceGrants: grants });
  const live = create({ identity, identityOf: async () => current, deviceGrants: () => grants,
    skillDirs: () => [], openingGrants: grants, opening, fetchPolicy: async () => policy, resolve: catalog });
  assert.deepEqual((await live.refresh()).skillDirs, ['/skills/personal']);
  assert.equal(scans, 1);
  policy = { ...policy, skills: [...policy.skills, { name: 'hub' }, { name: 'mcp-tools' }],
    enabled: ['hub', 'mcp-tools'] };
  assert.deepEqual((await live.refresh()).skillDirs, ['/skills/hub', '/skills/mcp-tools']);
  assert.equal(live.allowsConnectors(), true);
  policy = { ...policy, enabled: ['personal', 'hub'], revoked: ['hub'] };
  assert.deepEqual((await live.refresh()).skillDirs, ['/skills/personal']);
  assert.equal(live.allowsConnectors(), false);
  policy = { ...policy, skills: [{ name: 'personal', checksum: 'v2' }] };
  await live.refresh();
  grants = ['computer'];
  await live.refresh();
  assert.equal(scans, 5);
  policy = { ok: false, skills: [], enabled: [] };
  assert.deepEqual((await live.refresh()).skillDirs, []);
  current = { ...identity, session: 'second' };
  await assert.rejects(live.refresh, /账号/);
});
