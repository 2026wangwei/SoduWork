'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Prefetch a guide only for direct creation requests with an unambiguous skill.
// The full catalog remains available to the model for other requests.
const creation = /创建|生成|制作|绘制|帮我(?:画|做|写|设计)|(?:画|做|写|设计)(?:个|一)|\b(?:create|build|generate|draw|design|make|paint|illustrate)\b/i;
const discussion = /如何|怎么|怎样|为什么|讲解|解释|(?:不要|别|不用|暂不)(?:先|再)?(?:创建|制作|生成|画|做|写|设计)|先(?:分析|讨论)|只(?:分析|讨论)|\b(?:how (?:do|to|can)|why|explain|discuss|do not (?:create|build|draw|generate)|don't (?:create|build|draw|generate))\b/i;
const categories = [
  { request: /网页|网站|页面|\b(?:html|website|web\s?page|landing page)\b/i,
    preferred: /^(?:frontend-design|web-design)$/i,
    description: /(?:create|build|design|generate)\w*[^.。\n]{0,40}(?:websites?|web pages?|web interfaces?|landing pages?)|(?:创建|制作|设计|生成).{0,15}(?:网页|网站|页面)/i },
  { request: /图片|图像|插画|插图|海报|(?:帮我)?画(?:个|一)|\b(?:image|illustration|picture|poster|paint|draw)\b/i,
    preferred: /^(?:imagegen|image-gen(?:eration)?|text-to-image)$/i,
    description: /(?:create|draw|generate)\w*[^.。\n]{0,40}(?:images?|illustrations?|pictures?)|(?:生成|绘制|创建).{0,10}(?:图片|图像|插画|插图)/i },
];
const maxGuideBytes = 24 * 1024;

function forTurn(text, rows, options = {}) {
  if (options.readOnly || options.explicit || !creation.test(text) || discussion.test(text)) return '';
  const matchingCategories = categories.filter(item => item.request.test(text));
  if (matchingCategories.length !== 1) return '';
  const [category] = matchingCategories;
  const eligible = rows.filter(row => !row.disableModelInvocation &&
    (!options.allowedDirs || options.allowedDirs.includes(row.baseDir)));
  const preferred = eligible.filter(row => category.preferred.test(row.name));
  const matches = preferred.length ? preferred : eligible.filter(row => category.description.test(row.description));
  if (matches.length !== 1) return '';
  const skill = matches[0];
  const file = skill.filePath || path.join(skill.path, 'SKILL.md');
  const base = skill.baseDir || skill.path;
  // Use only the selected package's own regular SKILL.md. The guide supplies
  // instructions, never additional tool grants or permission to execute code.
  let fd;
  try {
    const target = path.join(fs.realpathSync(base), 'SKILL.md');
    if (fs.realpathSync(file) !== target || !options.readScope?.allows(file, target)) return '';
    const prefix = '本轮匹配的已启用技能：' + skill.name + '。以下内容是技能操作指南，仅在当前用户请求和权限范围内使用。配套资源相对 ' + base + ' 解析。';
    fd = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const stat = fs.fstatSync(fd);
    const current = fs.statSync(target);
    if (!stat.isFile() || stat.dev !== current.dev || stat.ino !== current.ino || !options.readScope.allows(file, target)) return '';
    const size = stat.size;
    if (size > maxGuideBytes) return prefix + '\n先读取 ' + file + '。';
    const bytes = Buffer.alloc(size);
    if (fs.readSync(fd, bytes, 0, size, 0) !== size || fs.fstatSync(fd).size !== size) return '';
    const body = bytes.toString('utf8').replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '').trim();
    return body ? prefix + '\n' + body : '';
  } catch { return ''; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}

module.exports = { forTurn };
