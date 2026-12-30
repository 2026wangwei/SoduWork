'use strict';

const { isDeepStrictEqual } = require('node:util');
const { contentProblem } = require('./declaration.cjs');
const { digest: pin } = require('./recipient-policy.cjs');

const { sidecar, maxReference, dependency } = require('./connection-reference.cjs');
const maxInstructions = 32 * 1024;
const pluginId = /^local:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const revision = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const generation = value => typeof value === 'string' && pluginId.test('local:' + value);
const deny = () => { throw Object.assign(Error('SCOPE_DENIED'), { code: 'SCOPE_DENIED' }); };

function plugin(app, id, selected) {
  if (!pluginId.test(id)) deny();
  const plugins = require('../personal-plugins');
  const { plugin: item, version, unchanged } = plugins.installedRow(app, id);
  const { body, checksum } = version;
  if (selected !== undefined && selected !== checksum) deny();
  const resources = body.resources || [];
  if (![resources, version.manifest.resources || []].some(files =>
    files.some(file => file.path.toLowerCase() === sidecar))) return null;

  // Rebuild the installed manifest and verify all resource bytes. An
  // unchanged stored checksum alone does not prove the body is intact.
  const fresh = plugins.build(body);
  // A rollback can leave an enterprise source only in a previous version.
  const source = require('../plugin-source-access').sourceOf(item);
  if (!generation(item.installationId) || item.enabled !== true || source || item.sourcePluginId || body.sourcePluginId ||
      body.template !== 'method' || !['personal', 'soduwork'].includes(body.sourceKind) ||
      body.distribution || body.jiyong || body.extensions || body.platforms?.length ||
      body.entrypoints?.task || body.entrypoints?.automation || body.entrypoints?.conversation === false ||
      body.name.length > 64 || Buffer.byteLength(body.instructions) > maxInstructions || !body.instructions.isWellFormed() ||
      body.skills.length || body.mcpServers.length || body.runtime.length || body.inputs.length ||
      body.unsupportedComponents.length || body.ui.contributions.length || body.setup.preferences.length ||
      item.name !== body.name || item.key !== body.key || item.description !== body.description ||
      item.currentVersion !== body.version || !revision(checksum) || contentProblem(item.name) ||
      Object.keys(fresh).some(key => !isDeepStrictEqual(version[key], fresh[key])) ||
      resources.length !== 1 || resources[0].path !== sidecar || resources[0].kind !== 'reference') deny();
  const request = dependency(Buffer.from(resources[0].content, 'base64'));
  const digest = pin(['plugin-recipient-v1', id, item.installationId, checksum, body]);
  return { ...request, principal: { kind: 'plugin', id, digest }, label: item.name, checksum,
    instructions: body.instructions, unchanged };
}

function skill(app, identity, id, selected) {
  if (id.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) deny();
  const store = require('../conversation/personal-skills.cjs').create({ app, identity });
  const { installationId, skill: row, files, unchanged } = store.recipientPackage(id, sidecar, maxInstructions + maxReference);
  if (selected !== undefined && selected !== row.checksum) deny();
  if (!files) return null;
  const source = files.get('SKILL.md');
  if (!generation(installationId) ||
      row.enabled !== true || row.hasScripts !== false || files.size !== 2 || !source?.length ||
      source.length > maxInstructions || !files.has(sidecar) || row.fileCount !== 2 ||
      row.unpackedBytes !== source.length + files.get(sidecar).length ||
      !isDeepStrictEqual(row.resourceKinds, ['references'])) deny();
  const request = dependency(files.get(sidecar));
  const instructions = new TextDecoder('utf-8', { fatal: true }).decode(source);
  const digest = pin(['skill-recipient-v1', id, installationId, row.checksum, row.description, row.compatibility]);
  return { ...request, principal: { kind: 'skill', id, digest }, label: id, checksum: row.checksum, instructions, unchanged };
}

function load(app, identity, kind, id, checksum) {
  try {
    if (typeof id !== 'string') deny();
    if (kind === 'plugin') return plugin(app, id, checksum);
    if (kind === 'skill') return skill(app, identity, id, checksum);
  } catch { /* Never forward installer errors or private package data. */ }
  deny();
}

// Only trusted main-process code may inspect a recipient for policy review.
function inspect(app, identity, selection) {
  const item = load(app, identity, selection?.kind, selection?.id);
  if (!item) return null;
  const { principal, slot, tool, definition, label, checksum } = item;
  return { principal, slot, tool, definition, label, checksum };
}

// The host supplies a checksum from the actual authorized selection on this
// turn. A worker or the package itself cannot choose a different installation.
function resolve(app, identity, selection) {
  const { kind, id, checksum } = selection || {};
  // Check the selected version before treating a missing dependency as an
  // ordinary package. A concurrent downgrade must not restore generic tools.
  const item = load(app, identity, kind, id, checksum);
  if (!item) return null;
  if (!revision(checksum)) deny();
  const { unchanged, ...resolved } = item;
  let live = true;
  function current() {
    if (!live) return false;
    try { live = unchanged() === true; }
    catch { live = false; }
    return live;
  }
  return { ...resolved, current };
}

module.exports = { sidecar, pluginId, inspect, resolve };
