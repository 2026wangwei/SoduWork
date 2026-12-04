'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { inside } = require('../pi-session/attachments');

const runnerArchivePath = path.join('runner', 'data', 'local-runs');
async function runnerArchiveProfile(profile, physicalProfile, target) {
  const known = [profile, physicalProfile].find(base => base && inside(path.join(base, runnerArchivePath), target));
  if (known || !physicalProfile || process.platform !== 'win32') return known;
  // A historical path can use DOS short names even if today's profile does not.
  // Only examine a matching archive on the same volume with plausible alias components.
  const root = path.parse(physicalProfile).root;
  if (path.relative(root, path.parse(target).root)) return;
  const actual = path.relative(root, physicalProfile).split(path.sep);
  const parts = path.relative(root, target).split(path.sep);
  if (!actual.every((name, i) => parts[i]?.toLowerCase() === name.toLowerCase() ||
    /^[^~.\s]{1,6}~\d+(?:\.[^.\s]{1,3})?$/.test(parts[i] || ''))) return;
  const candidate = path.join(root, ...parts.slice(0, actual.length));
  if (!inside(path.join(candidate, runnerArchivePath), target)) return;
  const resolved = await fs.promises.realpath(candidate).catch(() => '');
  if (resolved && !path.relative(physicalProfile, resolved)) return candidate;
}

function inputParts(profile, target) {
  const parts = path.relative(path.join(profile, runnerArchivePath), target).split(path.sep);
  return parts.length === 3 && /^[\w-]+$/.test(parts[0]) && parts[1] === 'inputs' &&
    parts[2] && !parts[2].includes(':') ? parts : null;
}

module.exports = { runnerArchivePath, runnerArchiveProfile, inputParts };
