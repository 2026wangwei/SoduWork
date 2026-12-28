'use strict';

// This policy only narrows files already accepted by the workspace and turn
// checks. It cannot grant access, promote evidence, or override a manifest.
const path = require('node:path').posix;
const { namesFile, isIncidentalMention } = require('../../core/named-deliverables');
const { detectKinds } = require('./delivery-spec');

function conversationOnly(request) {
  if (/(?:只(?:需|要)?(?:用|在)?(?:纯?文字|文本|对话框?|聊天中?)(?:回复|回答|说明)|(?:不需要|不要|不用|请勿|无需|不必|不)(?:生成|输出|提供|创建|保存|交付|导出)?(?:任何)?文件(?:[，,。.!！\s]|$)|\b(?:text only|no files?(?: required| needed)?(?=\s*(?:$|[.!?,]))|(?:do not|don't) (?:create|generate|deliver|save|export) (?:any )?files?)\b)/i.test(request)) return true;
  const question = /(?:分析.{0,8}原因|原因是什么|为什么|怎么回事|代码审查|审查代码|排查问题|\b(?:why|explain why|review (?:the )?code|code review)\b)/i;
  const product = /(?:生成|交付|导出|保存|输出|制作|给我|写一|做一|整理成|\b(?:create|generate|deliver|export|save|produce|write|build|provide|give me)\b)/i;
  return question.test(request) && !product.test(request);
}

function requested(request, file) {
  const { name, base } = path.parse(file.relative);
  const text = request.replace(/[`*]/g, ' ').toLowerCase();
  const terms = [file.relative, base];
  // A short or generic stem (e.g. "a.md" or "input.csv") is also a
  // common word in the request. Require its extension for a positive match.
  if (name.length > 1 && !isWorkingFile(file) && !/^(?:file|document|report|output|final|报告|文件|成果)$/i.test(name))
    terms.push(name);
  return terms.some(value => {
    const key = value.toLowerCase();
    return (namesFile(text, key) || (/[\u3400-\u9fff]/u.test(key) && text.includes(key))) &&
      !isIncidentalMention(text, key);
  });
}

function isWorkingFile(file) {
  return /(?:^|\/)(?:research|notes|references|drafts|scratch|intermediate|inputs?|资料|笔记|草稿|中间文件)\//i.test(file.relative) ||
    /^(?:notes?|metrics|metadata|analysis|raw|refs?|intermediate|scratch|draft|debug|input|笔记|中间数据|原始数据|参考资料)(?:[-_. ]|$)/i.test(file.name);
}

const product = file => file.kind === 'pdf' ? 'document' : file.kind;

function requestedKinds(request) {
  const kinds = new Set(detectKinds({goal: request}));
  // "Summarize" may classify the whole turn as conversational even when
  // the same request explicitly asks for a workbook or slide deck.
  if (kinds.has('conversation')) {
    if (/表格|清单|xlsx?|excel|workbook/i.test(request)) kinds.add('spreadsheet');
    if (/幻灯片|演示文稿|pptx?|powerpoint/i.test(request)) kinds.add('presentation');
    if (/网页|网站|html|website/i.test(request)) kinds.add('website');
  }
  // A request for data analysis can be satisfied by a report alone.
  if (/数据分析/.test(request) && !/表格|清单|xlsx?|excel|workbook/i.test(request)) kinds.delete('spreadsheet');
  if (kinds.has('interactive')) kinds.add('website');
  if (/(?:画.{0,4}图|图片|海报|插画|\b(?:image|diagram|poster|illustration)\b)/i.test(request)) kinds.add('image');
  if (/(?:视频|\bvideo\b)/i.test(request)) kinds.add('video');
  if (/(?:报告|方案|纪要|总结|\b(?:plan|report|summary)\b)/i.test(request)) kinds.add('document');
  return kinds;
}

function formatsFor(request, policy) {
  const terms = request.toLowerCase().match(/(?<!\.)\b(?:json|csv|tsv|xlsx?|excel|pptx?|powerpoint|zip)\b/g) || [];
  const formats = new Set([...policy.formats, ...terms]);
  if (formats.has('excel')) formats.add('xlsx');
  if (formats.has('powerpoint')) formats.add('pptx');
  return file => formats.has(path.extname(file.relative).slice(1).toLowerCase());
}

// Supplement a named result only when another requested type has a single
// verified candidate. Never guess among several workbooks or documents.
function missingProducts(files, selected, request, policy) {
  const formatted = formatsFor(request, policy);
  const kinds = requestedKinds(request);
  for (const file of selected) kinds.delete(product(file));
  const missing = new Set();
  for (const kind of kinds) {
    const candidates = files.filter(file => product(file) === kind && !isWorkingFile(file));
    const matches = candidates.filter(formatted);
    if (matches.length === 1) missing.add(matches[0]);
    else if (candidates.length === 1) missing.add(candidates[0]);
  }
  return missing;
}

// Prefer descriptive output names within each requested product type.
function inferProducts(files, request, policy, namedResult, reportSite) {
  const kinds = requestedKinds(request);
  const category = file => kinds.has('document') && !kinds.has('website') && reportSite(file) ? 'document' : product(file);
  const formatted = formatsFor(request, policy);
  const explicit = new Set(files.filter(file => requested(request, file)));
  // An explicitly requested format can itself be the product (e.g. a CSV
  // export of the analysis). Prefer the result over its working data.
  const formats = files.filter(formatted);
  if (formats.length && !policy.keep) {
    const finished = formats.filter(file => !isWorkingFile(file));
    const represented = new Set(formats.map(category));
    files = files.filter(file => formatted(file) || kinds.has(category(file)) && !represented.has(category(file)));
    if (!finished.length) for (const file of formats) explicit.add(file);
  }
  const ordinary = files.filter(file => !explicit.has(file) && !isWorkingFile(file));
  const matching = ordinary.filter(file => kinds.has(category(file)) || formatted(file));
  const specific = ['document', 'image', 'video', 'website', 'spreadsheet', 'presentation'].some(kind => kinds.has(kind));
  const pool = matching.length || specific ? matching : ordinary;
  const preferred = pool.filter(file => namedResult(file) || file.kind === 'website' ||
    /(?:^|\/)(?:outputs|deliverables|exports)\//i.test(file.relative));
  const represented = new Set([...preferred, ...explicit].map(category));
  for (const file of pool) {
    if (!represented.has(category(file)) && (kinds.has(category(file)) || !represented.size)) preferred.push(file);
  }
  return [...explicit, ...preferred];
}

module.exports = { conversationOnly, requested, inferProducts, missingProducts };
