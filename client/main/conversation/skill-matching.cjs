'use strict';

// Product vocabulary connects common bilingual requests to catalog metadata.
// Unfamiliar Hub and personal skills use the same catalog through the name and
// description matching below. None of these rules authorizes a tool or a path.
const make = /创建|生成|制作|绘制|开发|编写|改造|重做|帮我(?:画|做|写|设计)|(?:画|做|写|设计)(?:个|一)|\b(?:create|build|generate|draw|design|make|paint|illustrate|redesign|implement)\b/i;
const topics = [
  { names: ['frontend-design', 'web-design'], action: make,
    object: /网页|网站|页面|前端|界面|仪表[盘板]|落地页|\b(?:html|ui|website|web\s?page|landing page|interface|dashboard|front[ -]?end)\b/i,
    description: /(?:create|build|design|generate)\w*[^.。\n]{0,40}(?:websites?|web pages?|web interfaces?|landing pages?)|(?:创建|制作|设计|生成).{0,15}(?:网页|网站|页面)/i },
  { names: ['browser-use'], capability: 'browser',
    action: /读取|阅读|提取|操作|控制|核对|比较|打开|访问|浏览(?!器)|浏览器.{0,12}(?:截图|预览)|检查|验证|测试|截[屏图]|点击|\b(?:read|extract|operate|control|compare|open|visit|browse|navigate|inspect|test|verify|validate|screenshot|preview|click)\b/i,
    object: /浏览器|网页|网站|页面|网址|链接|https?:\/\/|\b(?:browser|website|webpage|web page|page|url)\b/i,
    description: /browser automation|(?:interact with|automate) (?:the |a )?browser|浏览器自动化/i },
  { names: ['computer-use'], capability: 'computer',
    action: /点击|双击|单击|操作|打开|键入|输入|查看|截[屏图]|控制|切换|\b(?:click|type|operate|control|inspect|open|switch|screenshot)\b/i,
    object: /电脑|桌面|鼠标|键盘|窗口|屏幕|\b(?:desktop|mouse|keyboard|window|screen)\b/i,
    description: /desktop automation|(?:control|operate) (?:the |a )?(?:desktop|mouse)|桌面自动化/i },
  { names: ['office', 'officecli'], capability: 'office',
    action: /制作|生成|创建|读取|整理|修改|编辑|校验|分析|导出|做(?:个|一)|\b(?:create|read|organize|edit|make|build|generate|analyze|export|update)\b/i,
    object: /表格|电子表|幻灯片|演示文稿|\b(?:word|excel|powerpoint|docx|xlsx|pptx|spreadsheet|workbook)\b/i,
    description: /office documents|电子表格|演示文稿/i },
  { names: ['imagegen', 'image-gen', 'image-generation', 'text-to-image'], action: make,
    object: /图片|图像|插画|插图|海报|(?:帮我)?画(?:个|一)|\b(?:image|illustration|picture|poster|paint|draw)\b/i,
    description: /(?:create|draw|generate)\w*[^.。\n]{0,40}(?:images?|illustrations?|pictures?)|(?:生成|绘制|创建).{0,10}(?:图片|图像|插画|插图)/i },
];
const foundation = new Map(topics.flatMap(topic => topic.capability ? topic.names.map(name => [name, topic.capability]) : []));
const builtins = new Set(topics.flatMap(topic => topic.names));
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const stop = new Set(('a an and as at by for from in into of on or that the them this to with you your ' +
  'are be been being but can could did does from had has have he how if is it its me may must no not on our out than then these they those through under was we were what which who will would your ' +
  'use using run create make build generate check help skill tool output file files for when should task user available project common normal current existing needed appropriate ' +
  '使用 需要 一个 创建 文件 用户 任务 帮我 处理 进行 检查 或者 根据 完成 技能 相关 内容 提供 是否 可以 支持 当前 现有 工具 工作 要求').split(/\s+/));
const defer = /先(?:不要|别)执行|等(?:我)?确认|确认后再|\b(?:wait for (?:my )?approval|only after (?:my )?confirmation)\b/i;
const discussion = /如何|怎么|怎样|为什么|是什么|只(?:分析|讨论|解释)|先(?:说方案|讨论)|不要|不用|暂不|别(?:打开|操作|生成|创建)|\b(?:how (?:do|does|to|can)|what (?:is|are)|why|explain|discuss|do not|don't)\b/i;

// In a read-only session prefetch guides for inspection. The runtime remains
// responsible for enforcing access policy for every operation the guide suggests.
const inspect = /读取|阅读|提取|查看|核对|检查|分析|比较|总结|概括|审核|统计|\b(?:read|extract|view|inspect|check|analyze|compare|summari[sz]e|audit|list|count|review)\b/i;
const writes = /保存|提交|发布|发送|删除|修改|编辑|写入|更新|点击|键入|导出|\b(?:save|submit|publish|send|delete|change|edit|write|update|click|type|export)\b/i;

function tokens(value) {
  return [...segmenter.segment(value)].filter(part => part.isWordLike).map(part => part.segment);
}

function words(value) {
  return tokens(value).filter(word => word.length > 1 && !stop.has(word)).map(word => word.replace(/^([a-z]{3,})s$/, '$1'));
}

function phrases(tokens) {
  return tokens.slice(1).map((word, index) => tokens[index] + ' ' + word);
}

function normalize(value) {
  return String(value || '').normalize('NFKC').toLowerCase().replace(/[-_]+/g, ' ');
}

function match(text, catalog, { capabilityIds = [], readOnly = false } = {}) {
  // Ignore quoted code and separate independent actions so a negated second
  // action cannot select a guide merely because its topic was mentioned.
  const request = normalize(String(text).slice(0, 16000).replace(/```[\s\S]*?(?:```|$)/g, ''));
  if (defer.test(request)) return { selected: [], candidates: [] };
  const clauses = request.split(/[。!！?？;；\n]|[，,](?!\d)|然后|随后|\b(?:and then|then|and|but)\b/)
    .filter(clause => clause.trim() && !discussion.test(clause) &&
      (!readOnly || inspect.test(clause) && !writes.test(clause) && !make.test(clause)));
  if (!clauses.length) return { selected: [], candidates: [] };
  // Both device drivers need a terminal. Read-only sessions expose file inspection tools.
  const available = new Set(capabilityIds.filter(id => !readOnly || (id !== 'browser' && id !== 'computer')));
  const eligible = catalog.filter(row => row?.name && !row.disableModelInvocation &&
    (!foundation.has(row.name) || available.has(foundation.get(row.name))));
  const selected = new Set(), possible = new Set();
  const requestPhrases = new Set(clauses.flatMap(clause => phrases(words(clause))));
  const clausesWithNames = clauses.map(clause => ({ text: clause, words: ' ' + tokens(clause).join(' ') + ' ' }));
  for (const row of eligible) {
    const name = normalize(row.name);
    const label = ' ' + tokens(name).join(' ') + ' ';
    if (clausesWithNames.some(clause => clause.words.includes(label) &&
        (name.includes(' ') || /\b(?:use|using|with)\s|使用|调用/.test(clause.text)))) selected.add(row);
  }
  for (const topic of topics) {
    if (topic.capability && !available.has(topic.capability)) continue;
    if (!clauses.some(clause => topic.object.test(clause) && topic.action.test(clause))) continue;
    const preferred = eligible.filter(row => topic.names.includes(row.name));
    const choices = preferred.length ? preferred : eligible.filter(row => !builtins.has(row.name) && topic.description.test(row.description));
    if (choices.length === 1) selected.add(choices[0]);
    else choices.forEach(row => possible.add(row));
  }
  // Match adjacent content words instead of a generic verb. If several skills
  // describe the same task, let the agent choose with the full catalog rather
  // than loading every competing workflow. Distinct topics can load together.
  const byPhrase = new Map();
  if (requestPhrases.size) for (const row of eligible) {
    if (builtins.has(row.name)) continue;
    for (const phrase of new Set(phrases(words(normalize(row.description).slice(0, 1024))))) {
      if (!requestPhrases.has(phrase)) continue;
      if (!byPhrase.has(phrase)) byPhrase.set(phrase, []);
      byPhrase.get(phrase).push(row);
    }
  }
  for (const matches of byPhrase.values()) {
    if (matches.length === 1) selected.add(matches[0]);
    else matches.forEach(row => possible.add(row));
  }
  return { selected: [...selected].slice(0, 4), candidates: [...possible].filter(row => !selected.has(row)).slice(0, 4) };
}

module.exports = { match };
