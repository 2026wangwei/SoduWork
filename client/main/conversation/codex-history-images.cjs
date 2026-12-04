'use strict';

const crypto = require('node:crypto');
const archive = require('./device-artifact-archive.cjs');
const { raster } = require('./screenshot-evidence');
const { same, recordedEvidence } = require('./runtime-artifacts.cjs');

function receipts(snapshot) {
  const byTurn = new Map();
  const owners = [];
  let owner;
  for (const [index, message] of (snapshot?.messages || []).entries()) {
    if (message.role === 'user') owner = { index, turnId: message.submissionId || '' };
    owners.push(owner);
  }
  for (const tool of snapshot?.tools || []) {
    const at = owners[tool.after];
    if (!Number.isSafeInteger(tool.after) || !at || tool.name !== 'Image generation' || tool.state !== 'done' || tool.isError ||
        typeof tool.callId !== 'string' || !tool.callId || tool.callId.length > 256 ||
        typeof tool.result !== 'string' || !tool.result.startsWith('Generated image: ')) continue;
    const relative = tool.result.slice('Generated image: '.length).trim().replace(/\\/g, '/');
    if (!byTurn.has(at.index)) byTurn.set(at.index, new Map());
    const calls = byTurn.get(at.index);
    calls.set(relative, calls.has(relative) ? null : { turnId: at.turnId, tool });
  }
  return byTurn;
}

async function matchesReceipt(profile, id, version, tool, guard) {
  if (tool.generatedImageSha256 !== undefined) return tool.generatedImageSha256 === version.sha256;
  // Older bridges encoded a fingerprint of the call ID and original bytes in this filename.
  const legacy = /^generated-image-([a-f0-9]{16})(?:-[1-9]\d?)?\.(png|gif)$/.exec(version.relative);
  if (!legacy || String(version.metadata.size) !== version.stamp?.[2] ||
      !Number.isSafeInteger(version.metadata.size) || version.metadata.size <= 0 || version.metadata.size > 32 * 1024 * 1024) return false;
  try {
    const root = archive.location(profile, id, { version: 1, generation: version.generation });
    if (!root) return false;
    const bytes = await archive.readVersion(root, version.relative, version.stamp);
    if (!bytes || !raster(bytes, '.' + legacy[2]) ||
        crypto.createHash('sha256').update(bytes).digest('hex') !== version.sha256) return false;
    return crypto.createHash('sha256').update(tool.callId).update('\0').update(bytes).digest('hex').slice(0, 16) === legacy[1];
  } catch { return false; }
  finally { guard(); }
}

async function recover(profile, id, snapshot, history, guard) {
  if (!history?.archive?.versions?.some(version => version.metadata?.kind === 'image' && !version.metadata.generatedImage)) return history;
  const byTurn = receipts(snapshot);
  if (!byTurn.size) return history;
  const versions = history.archive.versions.slice(), recovered = new Map();
  for (const [index, version] of versions.entries()) {
    const file = version.metadata, source = version.source;
    if (version.resource || file?.kind !== 'image' || file.generatedImage === true || recordedEvidence(file) ||
        version.relative !== file.relative || !/\.(png|gif)$/.test(version.relative) ||
        (file.role && file.role !== 'output') || source?.sessionId !== id ||
        !['codex', 'codex-harness'].includes(source.adapterId) || source.turnId !== version.turnId ||
        !/^[a-f0-9]{64}$/.test(version.sha256)) continue;
    const name = (source.deliveryWorkspaceKey ? '.soduwork-drafts/' + source.deliveryWorkspaceKey + '/' : '') + version.relative;
    const call = byTurn.get(source.userMessageIndex)?.get(name);
    if (!call || (call.turnId && call.turnId !== version.turnId) ||
        (call.tool.sourceAgent && call.tool.sourceAgent.agentId !== source.adapterId)) continue;
    guard();
    if (!await matchesReceipt(profile, id, version, call.tool, guard)) continue;
    const metadata = { ...file, primary: true, generatedImage: true };
    versions[index] = { ...version, metadata };
    recovered.set(JSON.stringify([version.turnId, version.relative]), versions[index]);
  }
  if (!recovered.size) return history;
  const current = new Map((history.archive.files || []).map(record => [record.relative, record]));
  const items = (history.items || []).map(item => {
    const version = recovered.get(JSON.stringify([item.source?.turnId, item.metadata.relative]));
    const record = current.get(item.metadata.relative);
    return version && item.source?.sessionId === id && !recordedEvidence(item.metadata) &&
      (!item.metadata.role || item.metadata.role === 'output') && record?.sha256 === version.sha256 &&
      same(item.stamp, record.sourceStamp) ? { ...item, metadata: { ...item.metadata, primary: true, generatedImage: true } } : item;
  });
  guard();
  return { ...history, items, archive: { ...history.archive, versions } };
}

module.exports = { recover };
