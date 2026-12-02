'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { assertNoLinks } = require('../plugin-resources');
const { previewPath } = require('../pi-session/attachment-contract');
const archive = require('./device-artifact-archive.cjs');
const { stamp } = require('./runtime-artifacts.cjs');
const { portablePath, excludedName, MAX_FILES, MAX_BYTES } = require('./portable-workspace');

const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function allowed(name) {
  try { portablePath(name); return !name.split('/').some(excludedName); }
  catch (_) { return false; }
}

function artifactFiles(profile, id, history) {
  const saved = archive.projection(profile, id, history);
  if (!saved) return [];
  const hashes = new Map(history.archive.files.map(file => [file.relative, file.sha256]));
  return [...saved.items, ...saved.resources].flatMap(({ metadata, stamp }) => {
    const relative = metadata.relative;
    // An evidence image may leave the reserved internal directory as a regular file.
    const name = relative.replace(/^\.soduwork\/evidence\/([^/.][^/]*\.(?:png|jpe?g|gif|webp))$/i, 'conversation-evidence/$1');
    if (!allowed(name) || metadata.size > MAX_BYTES || !/^[a-f0-9]{64}$/.test(hashes.get(relative))) return [];
    return [{ path: name, size: metadata.size, sourceRoot: saved.root, relative, stamp,
      artifactDigest: hashes.get(relative) }];
  });
}

async function inputFiles(workRoot, ref, snapshot, owner) {
  if (!workRoot || !path.isAbsolute(workRoot) || !/^[a-z0-9_-]{1,160}$/i.test(ref || '')) return [];
  const temp = path.join(workRoot, 'temp'), root = path.join(temp, ref, '.soduwork-inputs');
  const files = [], seen = new Set();
  for (const message of snapshot?.messages || []) {
    if (message.role !== 'user') continue;
    for (const item of message.attachments || []) {
      const token = previewPath(item?.previewRef);
      if (!token || files.length >= MAX_FILES) continue;
      const source = path.isAbsolute(token) ? token : owner?.row?.cwd && path.resolve(owner.row.cwd, token);
      if (!source || seen.has(source)) continue;
      const leaf = path.basename(source), dir = path.dirname(source), key = hash(item.previewRef);
      if (!allowed(leaf)) continue;
      // Relative or cross-ref materials need a receipt for this individual file.
      if (!path.isAbsolute(token) || dir !== root) {
        const stagingRef = path.basename(path.dirname(dir));
        if (!owner || owner.row.deviceTransferId || dir !== path.join(temp, stagingRef, '.soduwork-inputs') ||
            !require('../pi-session/paired-history-inputs.cjs').hasFileReceipt(owner.app, owner.row.id, stagingRef, leaf)) continue;
      }
      try {
        assertNoLinks(workRoot, source);
        const stat = await fs.lstat(source, { bigint: true });
        if (!stat.isFile() || stat.nlink !== 1n || Number(stat.size) !== item.size || Number(stat.size) > MAX_BYTES) continue;
        seen.add(source);
        files.push({ path: 'conversation-inputs/' + key.slice(0, 16) + '/' + leaf,
          size: item.size, sourceRoot: dir, relative: leaf, stamp: stamp(stat), attachmentKey: key });
      } catch (_) { /* An inaccessible or linked input is never offered. */ }
    }
  }
  return files;
}

module.exports = { artifactFiles, inputFiles };
