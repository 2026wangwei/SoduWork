'use strict';

const plugins = require('../../main/personal-plugins');
const skills = require('../../main/conversation/personal-skills.cjs');
const { createEntriesSync } = require('../../main/conversation/zip-archive');

const sidecar = 'references/soduwork-connector.json';
const content = value => typeof value === 'string' ? value : JSON.stringify(value);
const instructions = 'Use the declared read-only connector to check the requested items.';

function installPlugin(app, dependency, patch = {}) {
  const resources = dependency ? [{ path: sidecar, kind: 'reference', encoding: 'utf8', content: content(dependency) }] : [];
  const { plugin } = plugins.create(app, { name: 'Read items', key: 'read-items', version: '1.0.0', template: 'method',
    description: 'Show approved items', instructions, resources, ...patch });
  return { kind: 'plugin', id: plugin.pluginId, checksum: plugin.checksum };
}

function installSkill(app, identity, dependency, extra = {}, previous = '') {
  const store = skills.create({ app, identity });
  const id = 'approved-items';
  const files = { 'SKILL.md': '---\nname: ' + id + '\ndescription: Show approved items\n---\n\n' + instructions + '\n',
    ...(dependency ? { [sidecar]: content(dependency) } : {}), ...extra };
  const bytes = createEntriesSync(Object.entries(files).map(([name, value]) => ({ name, bytes: Buffer.from(value) })));
  const { skill } = store.install(bytes, store.preflight(bytes).skill.checksum, previous);
  return { kind: 'skill', id, checksum: skill.checksum };
}

module.exports = { installPlugin, installSkill, sidecar };
