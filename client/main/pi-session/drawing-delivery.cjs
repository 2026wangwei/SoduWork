'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const { MARKER, lastAssistantText } = require('./output-continuation');
const namedFiles = require('../../core/named-deliverables');
const { formatExclusions } = require('../conversation/delivery-selection');
const floorPlans = require('../../core/floor-plan-request');

const DRAW = /^(?:(?:请|帮我|给我|麻烦|再|能不能|可以)\s*)*(?:绘制|画(?!面|质|风|法|笔|师|家))|^(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:draw|paint|illustrate)\s+/i;
const MAKE_IMAGE = /^(?:(?:请|帮我|给我|麻烦|再|能不能|可以)\s*)*(?:生成|制作|创作|设计)[^。！？\n]{0,80}(?:图片|图像|插画|插图|海报|图(?=$|[，。！？\s]))|^(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:create|make|generate)\s+[^.!?\n]{0,80}\b(?:image|illustration|poster|drawing)\b/i;
const IMAGE_SOFTWARE = /(?:图片|图像|插画|海报)[^。！？的\n]{0,12}(?:工具|软件|平台|应用|系统|器)|\b(?:image|illustration|poster|drawing)[ -]+(?:(?:processing|editing|sharing|compression) )?(?:viewer|reader|editor|generator|tool|app|platform|library|software)\b/i;
const INLINE = /怎么|如何|提示词|教程|字符画|表情符号|(?:输出|提供|生成|给我|只要|只给)(?:源|示例|SVG\s*)?代码|(?:不要|无需)(?:生成|绘制|画)|(?:只要|只需)(?:文字|链接)|\b(?:ascii|emoji|mermaid|inline|tutorial|prompt for|code snippet|source code|draw (?:inspiration|a conclusion|the conclusion))\b/i;
const OTHER_FORMAT = /\b(?:bmp|avif|tiff?|ico|psd|heic|heif|apng|jxl|pdf|docx?|word|pptx?|powerpoint|markdown|md|xlsx?|excel)\b|幻灯片|演示文稿/i;
const FORMATS = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.svg': 'image/svg+xml' };
const RECOVERY = [
  MARKER,
  '本轮尚无工具写入图片的记录。请用当前会话已授权的工具创作用户要求的原图，并保存至本轮成果目录。可以使用可用的生图工具，也可以直接绘制本地图片。完成后给出真实文件的相对链接；无法完成时请说明原因。不要把下载或引用的素材当作原图。',
  '</soduwork-internal-output-continue>',
].join('\n');

// Select constraints once, before the turn. A drawing subject or a mention of
// an input format does not establish that a standalone image is required.
const pageName = /\b(?:html5?|htm|web\s*page)\b|网页/i;
const formatName = /\b(?:html5?|htm|web\s*page|png|jpe?g|gif|webp|svg)\b|网页/gi;
const separate = /分别|各一份|各一个|两个文件|\b(?:both|separately|two files)\b/i;
const joined = /^\s*(?:文件|files?)?\s*(?:和|与|及|、|and\b)\s*(?:an?\s+)?(?:[^\s,;]{1,80}\.)?$/i;
const exportAction = /(?:(?:导出|保存|输出|交付|另存)(?:为|成|在)?(?:一[个份张])?|\b(?:export|save|deliver)\b(?: as)?)\s*(?:an?\s+)?(?:[^\s,;]{1,80}\.)?$/i;

function outputText(positive) {
  return positive
    .replace(/(?:使用|内嵌|\busing)\s*[^\s,;]+\.(?:png|jpe?g|gif|webp|svg)\b/gi, '')
    .replace(/\b\w+\b\s*(?:作为|用作|仅供|仅作|作)\s*(?:参考|背景|素材)/gi, '')
    .replace(/(?:参考|根据|关于|\b(?:from|based on|about)\b).*?(?=生成|输出|导出|保存|制作|做成|\b(?:export|save|as)\b|[,;。!?\n]|$)/gi, '')
    .replace(/(?:不需要|无需|不用|不要|不是|(?<![\p{L}\d])别|如果|若|\b(?:without|not|no|if|don't)\b)[^,;。!?\n]*/giu, '');
}

function plan(text) {
  const raw = String(text || '').trim();
  if (!raw || raw.length > 2048) return;
  const draw = DRAW.test(raw);
  if (!draw && (!MAKE_IMAGE.test(raw) || IMAGE_SOFTWARE.test(raw))) return;
  const normalized = raw.normalize('NFKC');
  if (require('../conversation/delivery-intent.cjs').conversationOnly(normalized)) return;
  const { positive } = formatExclusions(normalized);
  const output = outputText(positive);
  const page = pageName.test(output) || output.includes('单页') && /\b(?:svg|canvas)\b/i.test(output);
  const request = page ? positive.replace(/\binline\s+svg\b/gi, ' ') : raw;
  if (INLINE.test(request) || OTHER_FORMAT.test(output) || /\bhtml5?\s*(?:源码|源?代码|code\b)/i.test(output)) return;

  // Bind an export to the next format and any coordinated formats. Using
  // HTML to render a PNG is different from exporting HTML and PNG together.
  const declared = new Set(), images = new Set();
  const multiple = separate.test(output);
  for (const clause of output.split(/[,;。!?\n]/)) {
    let previous, end = 0;
    for (const match of clause.matchAll(formatName)) {
      const type = FORMATS['.' + match[0].toLowerCase()] || 'html';
      const prefix = clause.slice(end, match.index);
      end = match.index + match[0].length;
      if (type !== 'html') images.add(type);
      const standalone = type !== 'html' && (clause.slice(end).trimStart().startsWith('格式') ||
        /\b(?:as|in|separate)\s+(?:an?\s+)?$/i.test(prefix));
      if (exportAction.test(prefix) || standalone) declared.add(type);
      else if (previous && joined.test(prefix) && (declared.has(previous) || multiple || prefix.endsWith('.'))) {
        declared.add(previous);
        declared.add(type);
      }
      previous = type;
    }
  }
  const needsPage = declared.delete('html');
  if (declared.size) return { kind: needsPage ? 'both' : 'image', types: declared };
  // An embedded vector is ordinary page content. Raster file formats
  // still describe an image export when HTML is just the drawing surface.
  if (page) images.delete(FORMATS['.svg']);
  if (page && (needsPage || !images.size)) return { kind: 'html' };
  if (images.size) return { kind: 'image', types: images };
  if (floorPlans.matches(output)) return { kind: 'html' };
  if (pageName.test(normalized) || /图片|图像|\bimage\b/i.test(output)) return { kind: 'image' };
  return { kind: 'drawing' };
}

function target(text) {
  return plan(text)?.kind || '';
}

function requested(text) {
  return ['image', 'drawing', 'both'].includes(target(text));
}

function needsFile(state, firstMessage, toolFrom = 0, outputRoot) {
  if (state.lastStopReason !== 'stop') return false;
  // A final question or a limitation cannot waive validation of a real
  // output. Only use prose to recognize a turn with no delivery attempt.
  if (state.tools?.slice(toolFrom).some(tool => tool.state === 'done' &&
      (tool.name === 'generate_image' || ['write', 'edit'].includes(tool.name) &&
        ['image', 'website'].includes(namedFiles.kindOf(tool.args?.path))))) return true;
  const answer = lastAssistantText({ state }, firstMessage);
  const prose = answer.slice(0, 32768)
    .replace(/```[\s\S]*?(?:```|$)|https?:\/\/[^\s)>"']+|\{[^\n]*\}/gi, ' ');
  const blocked = /(?:无法|不能|没法|未能|没有办法|尚未能)(?:实际|直接|为你|继续|在[^，。\n]{1,24})*(?:绘制|生成|创建|画|保存|写入|使用.{0,10}(?:工具|模型))|(?:生图|图片生成)(?:工具|模型)?(?:失败|不可用|未配置)|\b(?:unable to|cannot|can't|could not|couldn't) (?:generate|create|draw|paint|save|write)\b/i;

  const question = /(?:你(?:希望|想|喜欢|需要|偏好)|想要什么|请(?:先)?(?:告诉|确认|选择|提供)|需要.{0,8}确认)[^。！？?\n]{0,140}[?？]|\b(?:which|what|would you|do you|could you|can you)\b[^.!?\n]{0,180}\?/i.exec(prose);
  const limitation = blocked.test(prose);
  if (!limitation && !question) return true;
  if (outputRoot && answer.includes('](')) {
    const refs = require('../conversation/delivery-contract').replyReferences(outputRoot, answer);
    if (productLinks(outputRoot, refs).size) return true;
  }
  if (limitation) return false;
  // A question following a separate answer can be a request for feedback.
  const before = prose.slice(0, question.index);
  return /[。.!！]/.test(before) && !/参考|开始|先确认|为了|需要|可以画|\b(?:reference|before|clarif\w*|to (?:draw|create))\b/i.test(before);
}

const readOnly = new Set(['read', 'ls', 'grep', 'find']);
function canCorrect(ctx, tools) {
  const mode = ctx.accessPolicy?.mode || (ctx.opts.readOnly ? 'readonly' : '');
  return mode !== 'readonly' && tools.every(tool => readOnly.has(tool.name) && tool.state === 'done') &&
    ctx.piSession.getActiveToolNames().some(name => ['generate_image', 'write', 'bash'].includes(name));
}

function writesPath(tool, file, ctx) {
  if (!['write', 'edit'].includes(tool.name) || typeof tool.args?.path !== 'string') return false;
  const target = path.resolve(ctx.effectiveCwd, tool.args.path);
  if (!path.relative(target, file.path)) return true;
  const project = ctx.opts.deliveryWorkspace?.projectRoot;
  if (project) {
    // Journals use the verified project root; native tools may retain its original spelling.
    const relative = path.relative(project, file.path);
    if (relative && !path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..' &&
        !path.relative(target, path.join(ctx.effectiveCwd, relative))) return true;
  }
  return !path.relative(path.basename(target), file.name) && require('../conversation/file-change-journal')
    .matchesRoot(path.dirname(target), path.dirname(file.path));
}

function excludesDrawing(command, processEvidence = false) {
  // Recognize direct transfers, including common directory setup around
  // them. An image editor or rendering pipeline can still produce a drawing.
  const steps = command.trim().split(/\s*(?:&&|\|\||[;\n])\s*/).filter(Boolean);
  const transfer = /^(?:cp|copy|copy-item|curl(?:\.exe)?|wget|invoke-webrequest|iwr|start-bitstransfer)\s/i;
  const read = /^(?:cd|mkdir|new-item|ls|dir|echo|printf|stat|pwd|set-location|file|identify|cat|head|tail|test|md5sum|sha256sum|get-item|get-filehash)\b/i;
  if (steps.length && steps.every(step => transfer.test(step) || read.test(step)) &&
      (steps.some(step => transfer.test(step)) || !command.includes('>'))) return true;
  const copied = /\b(?:shutil\.(?:copy|copy2|copyfile)|urllib\.request\.urlretrieve|(?:fs\.)?copyFile(?:Sync)?)\s*\(/i.test(command);
  const writesBytes = /\b(?:write_bytes|writeFile(?:Sync)?|write|createWriteStream)\s*\(/i.test(command);
  const downloaded = writesBytes && /\b(?:requests\.get|urllib\.request\.urlopen|fetch)\s*\(/i.test(command);
  if (processEvidence) {
    // A script can draw one file and copy or re-save another. For reserved
    // previews reject ambiguous sources, but allow verification after saving.
    const opened = command.search(/\bImage\.open\s*\(/i);
    return copied || downloaded || steps.some(step => transfer.test(step)) ||
      writesBytes && /\b(?:read_bytes|readFile(?:Sync)?)\s*\(/i.test(command) ||
      opened >= 0 && /\.save\s*\(/i.test(command.slice(opened)) ||
      /(?:screenshot|screen_capture)\s*\(|\b(?:screencapture|ImageGrab|browser\.mjs)\b/i.test(command);
  }
  return (copied || downloaded) && !/(?:\b(?:ImageDraw|canvas|sharp|cairo|matplotlib|render|drawImage)\b|\.save\s*\()/i.test(command);
}

// In the screenshot directory a path mention alone may just describe a
// verification step. Require an actual drawing operation in the invoked code.
function drawsImage(code, names, result) {
  const draws = /\b(?:savefig|svg2png|drawImage)\s*\(/i.test(code) ||
    /\b(?:ImageDraw\.Draw|Image\.new|createCanvas)\s*\(/i.test(code) &&
    /\b(?:save|writeFile(?:Sync)?|createWriteStream)\s*\(/i.test(code);
  // Join literal pathlib components. A computed path must be reported by
  // this script's invocation, never by a separate inspection command.
  return draws && (names(code.replace(/['"]\s*\)?\s*\/\s*['"]/g, '/')) || names(result));
}

function associated(tool, file, ctx, tools) {
  const relative = file.relative;
  const staged = ctx.opts.deliveryWorkspace && '.soduwork-drafts/' + ctx.opts.deliveryWorkspace.key + '/' + relative;
  const paths = [relative, './' + relative, staged, staged && './' + staged, file.path].filter(Boolean);
  const names = text => paths.some(name => namedFiles.namesFile(String(text || '').replaceAll('\\', '/'), name.replaceAll('\\', '/')));
  const args = tool.args || {};
  if (!['bash', 'shell', 'exec_command'].includes(tool.name)) {
    if (file.processEvidence) return false;
    return tool.name === 'write' || tool.name === 'edit' ? writesPath(tool, file, ctx) : names(tool.result);
  }
  const command = String(args.command || args.cmd || '').replaceAll('\\', '/');
  if (excludesDrawing(command, file.processEvidence)) return false;
  // A shell may run a script written earlier in this turn. Bind both the
  // script invocation and its output filename, not an arbitrary shell call.
  const invoked = script => script.name === 'write' && typeof script.args?.path === 'string' &&
    namedFiles.namesFile(command, script.args.path.replaceAll('\\', '/'));
  if (file.processEvidence) {
    if (drawsImage(command, names, tool.result)) return true;
    const script = tools.slice(0, tools.indexOf(tool)).findLast(invoked);
    const code = script?.args.content;
    return typeof code === 'string' && !excludesDrawing(code, true) && drawsImage(code, names, tool.result);
  }
  return names(command) || names(tool.result) || tools.some(script => invoked(script) &&
    !excludesDrawing(String(script.args.content || '')) && names(script.args.content));
}

function stagedDrawing(file, digest, ctx, tools, journal) {
  if (!tools.some(tool => excludesDrawing(String(tool.args?.command || tool.args?.cmd || '')))) return false;
  return [journal, ctx.handle.fileChanges].some(source => source && !source.truncated && source.files.some(row => {
    if (row.after?.hash !== digest) return false;
    const original = { name: path.basename(row.path), relative: row.path, path: path.join(source.cwd, row.path) };
    return path.relative(original.path, file.path) && tools.some(tool => associated(tool, original, ctx, tools));
  }));
}

// Match the Runner's bounded standalone page check, including Windows
// writers that emit a UTF-16 BOM. An explicit page can use any drawing technique.
function isPage(bytes, requireDrawing) {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' :
    bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  const text = new TextDecoder(encoding).decode(bytes.subarray(0, 65536));
  if (!/<!doctype\s+html\b|<(?:html|body|main)\b/i.test(text)) return false;
  if (!requireDrawing) return true;
  // Ignore example markup in comments and scripts. This is a format check,
  // never an instruction to execute or render untrusted page content.
  const markup = text.replace(/<!--.*?(?:-->|$)|<(script|style)\b.*?(?:<\/\1\s*>|$)/gis, '');
  return /<(?:svg|canvas)(?=[\s/>])/i.test(markup);
}

function productLinks(root, refs) {
  const paths = new Set();
  for (const target of refs.linked) {
    if (refs.previews.has(target) || !['image', 'website'].includes(namedFiles.kindOf(target))) continue;
    const name = path.relative(root, target).split(path.sep).join('/');
    if (!namedFiles.isIncidentalMention(refs.context, name)) paths.add(target);
  }
  return paths;
}

// A declaration can identify a candidate, never prove its contents or origin.
// Restrict manifest entries to the same turn and the same candidate inventory.
function declarations(ctx, scanned, refs, root) {
  const targets = productLinks(ctx.outputRoot, refs);
  const journal = ctx.completedOutputJournal;
  if (scanned.delivery?.source === 'manifest' && journal?.changes && journal.changes === scanned.fileChanges) {
    const current = require('../conversation/delivery-contract').readTurnManifest(root, journal.startedAt, journal.changes);
    if (current && current.manifest.presentation !== 'summary') {
      const names = new Set(current.manifest.deliverables
        .filter(item => item && item.primary !== false && item.role !== 'supporting' && !namedFiles.processRoles.has(item.role))
        .map(item => item.path || item.entry));
      for (const item of scanned.delivery.items) {
        if (names.has(item.relative) && item.primary && !item.processEvidence) targets.add(item.path);
      }
    }
  }
  const kinds = new Set(Array.from(targets, namedFiles.kindOf));
  return { targets, kinds };
}

async function verify(ctx, toolFrom, firstMessage, userText, stopped, requirement = plan(userText)) {
  if (!requirement) return null;
  const { kind, types: expected } = requirement;
  const tools = ctx.acc.state.tools.slice(toolFrom).filter(tool => tool.state === 'done' && !readOnly.has(tool.name));
  if (!tools.length) return null;
  const scanned = await ctx.handle.outputSnapshotAsync();
  const outputRoot = ctx.outputRoot;
  const root = require('node:fs').realpathSync.native(outputRoot);
  const journal = scanned.fileChanges;
  const changes = new Map((journal && !journal.truncated ? journal.files : []).filter(row => row.after).map(row => [row.path, row.after.hash]));
  const answer = lastAssistantText(ctx.acc, firstMessage);
  // Some drawing scripts save the final raster beside verification shots.
  // Check only the bounded, previewable inventory for this workspace. Never
  // promote its files into ordinary deliveries or trust a reply as proof.
  const candidates = scanned.files.filter(file => !file.processEvidence);
  if (/\.soduwork[/\\]evidence[/\\]/.test(answer) && journal?.turnId && !journal.truncated &&
      require('../conversation/file-change-journal').matchesRoot(root, journal.cwd)) {
    const changed = new Set(journal.files.filter(row => ['created', 'modified'].includes(row.action) &&
      row.after?.exists && row.path === row.after.path).map(row => row.path));
    const evidence = require('../conversation/screenshot-evidence');
    const captures = evidence.toolPaths(ctx.effectiveCwd, tools);
    for (const file of evidence.collect(outputRoot, { since: scanned.since })) {
      const key = process.platform === 'win32' ? file.path.toLowerCase() : file.path;
      if (changed.has(file.relative) && !captures.has(key)) candidates.push(file);
    }
  }
  const contract = require('../conversation/delivery-contract');
  const refs = contract.replyReferences(outputRoot, answer, candidates);
  const declared = declarations(ctx, scanned, refs, root);
  const files = require('../conversation/device-history-artifacts.cjs');
  const storage = require('../conversation/device-artifact-archive.cjs');
  const validation = require('./local-image-validation.cjs');
  const versions = require('../conversation/runtime-artifacts.cjs');
  const signal = AbortSignal.timeout(30000);
  const pending = new Set(kind === 'both' ? ['html', 'image'] : [kind]);
  const links = [];
  for (const file of candidates) {
    const ext = path.extname(file.relative).toLowerCase();
    const page = /^\.html?$/.test(ext);
    const type = FORMATS[ext];
    const format = page ? 'html' : 'image';
    const slot = kind === 'drawing' ? kind : format;
    if (!pending.has(slot)) continue;
    const nominated = declared.targets.has(file.path);
    const constrained = kind === 'drawing' ? declared.targets.size > 0 : declared.kinds.has(page ? 'website' : 'image');
    if (!nominated && (constrained || refs.linked.has(file.path))) continue;
    if (page && kind === 'drawing' && (!nominated || namedFiles.isProcess(file))) continue;
    if (page ? file.processEvidence : !type || expected?.size && !expected.has(type)) continue;
    if (file.unverifiedTurnReceipt || !file.size || file.size > validation.MAX_BYTES) continue;
    if (stopped() || signal.aborted) break;
    let produced, write;
    if (file.processEvidence) {
      if (refs.previews.has(file.path) ||
          !(refs.linked.has(file.path) || refs.named.has(file.path) || refs.embedded.has(file.path))) continue;
    } else {
      if (namedFiles.inProcessDirectory(file.relative)) continue;
      produced = require('./image-generation-tool.cjs').fileStamp(ctx, file.relative);
      write = tools.findLast(tool => tool.name === 'write' && writesPath(tool, file, ctx));
    }
    const digest = changes.get(file.relative);
    const associatedChange = digest && (tools.some(tool => associated(tool, file, ctx, tools)) ||
      !file.processEvidence && stagedDrawing(file, digest, ctx, tools, journal));
    if (!produced && !associatedChange && !write) continue;
    try {
      const stat = files.stable(root, file.relative);
      if (!stat || Number(stat.size) !== file.size) continue;
      const stamp = versions.stamp(stat), generated = versions.same(produced, stamp);
      if (!generated && !associatedChange && !write) continue;
      const bytes = await storage.readVersion(root, file.relative, stamp);
      const written = bytes && typeof write?.args.content === 'string' && bytes.equals(Buffer.from(write.args.content));
      if (bytes && (generated || written || associatedChange && crypto.createHash('sha256').update(bytes).digest('hex') === digest) &&
          (page ? isPage(bytes, kind === 'drawing') : await validation.validate(bytes, signal, type) === type)) {
        const shown = refs.linked.has(path.resolve(file.path)) || scanned.delivery?.items?.some(item => item.path === file.path);
        const target = file.relative.split('/').map(encodeURIComponent).join('/').replace(/[()]/g, char =>
          '%' + char.charCodeAt(0).toString(16));
        if (!shown) links.push('[' + file.name.replace(/[\\[\]]/g, '\\$&') + '](' + target + ')');
        pending.delete(slot);
        if (!pending.size) return { link: links.join('\n') };
      }
    } catch (error) {
      if (signal.aborted || error.name === 'TimeoutError') throw error;
      // An invalid candidate cannot prove delivery. Check the remaining files.
    }
  }
  signal.throwIfAborted();
  if (kind === 'drawing' && declared.kinds.has('website') && !declared.kinds.has('image')) return { missing: 'html' };
  return kind === 'both' ? { missing: pending.has('html') ? 'html' : 'image' } : null;
}

module.exports = { plan, target, requested, needsFile, canCorrect, verify, RECOVERY };
