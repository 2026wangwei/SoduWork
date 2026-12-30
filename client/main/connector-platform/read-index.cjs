'use strict';

const credentials = require('../../core/creation-credentials');
const { negative, read } = require('../conversation/connector-intent.cjs');
const { hashtags } = require('../../core/connector-tags');

// Membership is granted per field. Only follow edges from a root the caller
// can actually invoke. A hidden intermediate operation also hides its children.
function index(spec, slot, review, consent) {
  const eligible = new Map();
  const capabilities = new Map();
  for (const [name, tools] of Object.entries(spec.capabilities)) {
    for (const tool of tools) capabilities.set(tool, name);
  }
  for (const tool of spec.tools) {
    const name = tool.name;
    if (!Object.hasOwn(review, name) || !Object.hasOwn(consent, name) ||
        !Array.isArray(review[name]) || !Array.isArray(consent[name])) continue;
    const fields = tool.output.expose.filter(field => review[name].includes(field) && consent[name].includes(field));
    if (!fields.length) continue;
    const summary = { slot, tool: name, capability: capabilities.get(name), purpose: tool.purpose };
    const terms = [name, summary.capability, ...(tool.terms || [])].map(normalize);
    const words = new Set(normalize(summary.purpose).match(/[a-z]{4,}/g) || []);
    // A conventional resource name such as bug_list can contribute a weak
    // search term. Never use an action suffix or a partial word as a match.
    const resource = /^([a-z]{3,})_(?:list|detail|summary|search)$/.exec(terms[0]);
    if (resource) words.add(resource[1]);
    eligible.set(name, { tool, fields, summary, terms, words });
  }
  const catalog = new Map();
  for (const [name, row] of eligible) {
    if (!Object.values(row.tool.inputs).some(input => input.fromRef)) catalog.set(name, row);
  }
  for (const row of catalog.values()) {
    row.links = (row.tool.output.links || []).filter(link => eligible.has(link.tool));
    for (const link of row.links) catalog.set(link.tool, eligible.get(link.tool));
  }
  return catalog;
}

function normalize(text) {
  return text.normalize('NFKC').trim().toLowerCase();
}

function query(input, limit = 1024) {
  if (typeof input !== 'string' || !input.trim() || input.length > limit) return '';
  const text = normalize(input);
  if (text.length > limit || credentials.contains(text) || credentials.privateDocument(text)) return '';
  return text;
}

function includes(text, term) {
  if (!term) return false;
  if (/[^\x00-\x7F]/.test(term)) return text.includes(term);
  // Do not treat a partial word as a service name or an account choice.
  let at = text.indexOf(term);
  while (at >= 0) {
    if (!/[a-z0-9_]/.test(text[at - 1] || '') && !/[a-z0-9_]/.test(text[at + term.length] || '')) return true;
    at = text.indexOf(term, at + 1);
  }
  return false;
}

const generic = new Set(['read', 'list', 'show', 'find', 'with', 'latest', 'approved', 'visible',
  'from', 'their', 'selected', 'details', 'each', 'only', 'status', 'query', 'return', 'current',
  'get', 'set', 'all', 'new', 'api', 'data', 'row', 'item']);

function rank(catalog, text) {
  const results = [];
  for (const row of catalog.values()) {
    let score = 0;
    for (const term of row.terms) if (includes(text, term)) score += 10;
    for (const word of row.words) if (!generic.has(word) && includes(text, word)) score++;
    if (score) results.push({ row, score });
  }
  return results.sort((a, b) => b.score - a.score);
}

function search(catalog, text) {
  const matches = rank(catalog, text).map(r => r.row);
  // A query naming the slot itself may enumerate its reachable operations.
  const rows = matches.length ? matches : [...catalog.values()].filter(row => includes(text, normalize(row.summary.slot)));
  return rows.slice(0, 16).map(row => ({ ...row.summary }));
}

// A filtered prompt cannot acquire a read. Its explicit slot still belongs
// to this account, even when the more permissive legacy parser accepts it.
function explicitSlots(original) {
  if (typeof original !== 'string') return [];
  const text = normalize(original);
  return text.includes('#') ? hashtags(text) : [];
}

// Only omit complete presentation or status clauses for routing. Unknown
// negatives still veto the request, including any explicit source refusal.
// Keep the original text for execution, pilot checks and follow-up context.
const outputClause = /^(?:(?:请)?(?:不要|不用|别)(?:展示|显示|列出|输出|包含)(?:负责人|姓名|邮箱|手机号|电话|明细|详情|编号|金额|备注)|(?:请)?(?:别用|不要用|不用)(?:表格|列表|图表|markdown)|(?:排除|不要查询|不要统计)(?:已关闭|已完成|已取消|已解决)(?:的)?(?:记录|项|工单|缺陷|订单)?)\s*[!?.。]*$/;
const refused = /请勿|禁止|无需|(?:别|不(?:许|准|可|得|必|再)?)\s*(?:查|读|从|访问|调用|使用|统计|连接)|\b(?:never|don’t|skip)\b/;
const analytical = /(?:还有|剩下?|共|一共|有|新增了?)\s*几(?:个|条|项|笔|封|人|份|单|张)|哪(?:些|个|一)[^,。\n]{0,48}(?:最多|最少|最高|最低|排名)|(?:对比|比较)[^,。\n]{0,64}(?:数量|总数|总额|金额|变化|差异|占比|趋势|同期|本周|上周|本月|上月)|\bhow many\b|\bcompare\b[^.\n]{0,60}\b(?:last|previous|this|today|yesterday|totals?|counts?)\b/;
const explanatory = /如何|怎么|教程|举例|举个例子|示例|解释|什么是|\b(?:example|tutorial|how to|explain)\b/;

function intent(original) {
  const text = query(original, 8192);
  if (!text || credentials.sensitiveSubmission(text) ||
      /(?:\b(?:password|passwd|pwd|token|api[_ -]?key)|密码|令牌|密钥)\s+\S*[\d_+/@#$%*!~-]/i.test(text)) return;
  const routing = text.split(/[,;；\n]/).map(s => s.trim()).filter(s => !outputClause.test(s)).join(',');
  if (!routing || negative.test(routing) || refused.test(routing)) return;
  const selectors = new Set(hashtags(text));
  if (selectors.size || read.test(routing) || analytical.test(routing) && !explanatory.test(routing))
    return { text, selectors, routing };
}

function select(bindings, owner, original, knownSlots = [], request = intent(original)) {
  if (!request) return [];
  const { text, routing = text } = request;
  const selectors = new Set(request.selectors);
  // Bare slot names can also be ordinary words. Use them to disambiguate
  // a read request, never as the sole trigger for a new capability.
  for (const slot of knownSlots) if (includes(routing, slot)) selectors.add(slot);
  const explicit = [], hits = [];
  for (const binding of bindings) {
    // An opt-in migration must not take over existing personal routing.
    if (binding.owner !== owner || (binding.explicitSlot && !request.selectors.has(binding.slot)) ||
        !binding.live()) continue;
    if (binding.explicitSlot && binding.acceptsIntent && !binding.acceptsIntent(text)) {
      return [{ blocked: true }];
    }
    if (selectors.has(binding.slot) || includes(routing, normalize(binding.slot))) explicit.push(binding);
    else if (rank(binding.catalog, routing).length) hits.push(binding);
  }
  // A missing explicit slot must not silently fall back to another account.
  if (selectors.size && (hits.length || explicit.length) &&
      [...selectors].some(slot => !explicit.some(binding => binding.slot === slot))) return null;
  return explicit.length ? explicit : hits;
}

module.exports = { index, query, select, search, intent, explicitSlots };
