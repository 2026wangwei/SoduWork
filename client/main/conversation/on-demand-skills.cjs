'use strict';

const fs = require('node:fs');
const path = require('node:path');

const { match } = require('./skill-matching.cjs');
const MAX_PROMPT_BYTES = 24 * 1024;

function readGuide(skill, readScope, budget) {
  const file = skill.filePath || path.join(skill.path, 'SKILL.md');
  const base = skill.baseDir || skill.path;
  // Use only the selected package's own regular SKILL.md. The guide supplies
  // instructions, never additional tool grants or permission to execute code.
  let fd;
  try {
    // Use the same native resolver as the read scope. On Windows a lexical
    // realpath can retain an 8.3 alias for the user's temp or profile directory.
    const target = path.join(fs.realpathSync.native(base), 'SKILL.md');
    if (fs.realpathSync.native(file) !== target || !readScope?.allows(file, target)) return '';
    const prefix = '本轮匹配的已启用技能：' + skill.name + '。以下内容是技能操作指南，仅在当前用户请求和权限范围内使用。配套资源相对 ' + base + ' 解析。';
    fd = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const stat = fs.fstatSync(fd);
    const current = fs.statSync(target);
    if (!stat.isFile() || stat.dev !== current.dev || stat.ino !== current.ino || !readScope.allows(file, target)) return '';
    const size = stat.size;
    const pointer = prefix + '\n先读取 ' + file + '。';
    if (Buffer.byteLength(pointer) > budget) return '';
    if (size + Buffer.byteLength(prefix) + 1 > budget) return pointer;
    const bytes = Buffer.alloc(size);
    if (fs.readSync(fd, bytes, 0, size, 0) !== size || fs.fstatSync(fd).size !== size) return '';
    const body = bytes.toString('utf8').replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '').trim();
    return body ? prefix + '\n' + body : '';
  } catch { return ''; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}

function directoryFilter(dirs) {
  if (!dirs) return () => true;
  const sources = new Set(dirs);
  let targets;
  function key(dir) {
    try {
      const target = fs.realpathSync.native(dir);
      return process.platform === 'win32' ? target.toLowerCase() : target;
    } catch { return ''; }
  }
  return dir => {
    if (sources.has(dir)) return true;
    // The SDK and the policy can spell the same package differently. Directory
    // equivalence is a catalog filter; readGuide still checks the pinned scope.
    targets ??= new Set([...sources].map(key).filter(Boolean));
    return targets.has(key(dir));
  };
}

// The runtime still advertises its complete authorized catalog. Prefetch only
// confident matches, leaving genuine ambiguities to the model's catalog lookup.
function forTurn(text, rows, options = {}) {
  if (options.explicit || !text || !rows.length) return '';
  const allowed = directoryFilter(options.allowedDirs);
  const eligible = rows.filter(row => !row.disableModelInvocation && allowed(row.baseDir || row.path));
  const { selected, candidates } = match(text, eligible, options);
  const parts = [];
  if (candidates.length) {
    parts.push('其他可能适用的已启用技能（先核对目录说明，再选读正文）：' +
      candidates.map(row => row.name).join('、'));
  }
  let budget = MAX_PROMPT_BYTES - Buffer.byteLength(parts.join(''));
  for (const skill of selected) {
    const guide = readGuide(skill, options.readScope, budget - 2);
    if (guide) { parts.push(guide); budget -= Buffer.byteLength(guide) + 2; }
  }
  return parts.join('\n\n');
}

module.exports = { forTurn };
