'use strict';

// Authorization caches must observe bytes, not just file timestamps: Windows
// can report identical timestamps for consecutive, same-sized overwrites.
const fs = require('node:fs'), crypto = require('node:crypto');
const path = require('node:path');
const versions = require('./runtime-artifacts.cjs');
const { assertNoLinks } = require('../plugin-resources');
const MAX_BYTES = 2 * 1024 * 1024;
const identity = stat => [stat.dev, stat.ino, stat.size].join(':');
const stamp = stat => [identity(stat), stat.mtimeNs, stat.ctimeNs].join(':');
const changed = () => Object.assign(Error('Conversation metadata changed'), { code: 'CONVERSATION_METADATA_CHANGED' });

function read(root, file, { maxBytes = MAX_BYTES, prefix = false, maxFileBytes = maxBytes } = {}) {
  assertNoLinks(root, file);
  const before = fs.lstatSync(file, { bigint: true });
  if (!before.isFile() || before.isSymbolicLink() || before.size > BigInt(maxFileBytes))
    throw Error('Invalid conversation metadata');
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const opened = fs.fstatSync(fd, { bigint: true });
    if (!opened.isFile() || identity(opened) !== identity(before)) throw changed();
    const capacity = prefix ? Math.min(maxBytes, Number(opened.size)) : Number(opened.size) + 1;
    const buffer = Buffer.alloc(capacity); let size = 0;
    while (size < capacity) {
      const count = fs.readSync(fd, buffer, size, Math.min(64 * 1024, capacity - size), size);
      if (!count) break;
      size += count;
    }
    assertNoLinks(root, file);
    const after = fs.lstatSync(file, { bigint: true }), closed = fs.fstatSync(fd, { bigint: true });
    const expected = prefix ? capacity : Number(opened.size);
    if (size !== expected || !after.isFile() || after.isSymbolicLink() ||
        identity(after) !== identity(opened) || stamp(closed) !== stamp(opened))
      throw changed();
    const bytes = buffer.subarray(0, size);
    return { bytes, stat: after, revision: crypto.createHash('sha256').update(bytes).digest('hex') };
  } catch (error) {
    // A file already observed by lstat cannot become a legacy missing record
    // halfway through the same read.
    if (error.code === 'ENOENT') throw changed();
    throw error;
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}
function readRecorded(root, relative, expected, maxBytes) {
  require('./portable-workspace').portablePath(relative);
  const file = path.join(root, relative);
  const matches = stat => stat.isFile() && stat.nlink === 1n && versions.same(expected, versions.stamp(stat));
  const stat = fs.lstatSync(file, { bigint: true });
  if (!matches(stat)) throw Error('成果文件已改变');
  if (stat.size > BigInt(maxBytes)) throw Object.assign(Error('成果文件超过大小限制'), { code: 'PACKAGE_TOO_LARGE' });
  const verified = read(root, file, { maxBytes });
  if (!matches(verified.stat)) throw Error('成果文件已改变');
  return verified;
}

function digest(root, file, maxBytes = Infinity) {
  assertNoLinks(root, file);
  const before = fs.lstatSync(file, { bigint: true });
  if (!before.isFile() || before.isSymbolicLink() || Number(before.size) > maxBytes) throw Error('Invalid conversation metadata');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    if (!opened.isFile() || Number(opened.size) > maxBytes || identity(opened) !== identity(before)) throw Error('Conversation metadata changed');
    const hash = crypto.createHash('sha256'), buffer = Buffer.alloc(64 * 1024);
    const limit = Number(opened.size) + 1; let size = 0;
    while (size < limit) {
      const count = fs.readSync(fd, buffer, 0, Math.min(buffer.length, limit - size), size);
      if (!count) break;
      hash.update(buffer.subarray(0, count)); size += count;
    }
    assertNoLinks(root, file);
    const after = fs.lstatSync(file, { bigint: true }), closed = fs.fstatSync(fd, { bigint: true });
    if (size !== Number(opened.size) || !after.isFile() || after.isSymbolicLink() ||
        identity(after) !== identity(opened) || stamp(closed) !== stamp(opened))
      throw Error('Conversation metadata changed');
    return { stat: after, revision: hash.digest('hex') };
  } finally { fs.closeSync(fd); }
}

async function digestAsync(root, file, maxBytes) {
  assertNoLinks(root, file);
  const before = await fs.promises.lstat(file, { bigint: true });
  if (!before.isFile() || before.size > BigInt(maxBytes)) throw Error('Invalid conversation metadata');
  const expected = stamp(before);
  const handle = await fs.promises.open(file,
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
  try {
    if (stamp(await handle.stat({ bigint: true })) !== expected) throw Error('Conversation metadata changed');
    const hash = crypto.createHash('sha256');
    let size = 0;
    for await (const chunk of handle.createReadStream({ autoClose: false, end: Number(before.size) })) {
      size += chunk.length;
      hash.update(chunk);
    }
    assertNoLinks(root, file);
    const after = await fs.promises.lstat(file, { bigint: true });
    if (!after.isFile() || size !== Number(before.size) || stamp(after) !== expected ||
        stamp(await handle.stat({ bigint: true })) !== expected) throw Error('Conversation metadata changed');
    return { stat: after, revision: hash.digest('hex') };
  } finally { await handle.close(); }
}

module.exports = { read, readRecorded, digest, digestAsync, MAX_BYTES };
