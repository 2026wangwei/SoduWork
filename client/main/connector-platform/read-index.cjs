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
  'from', 'their', 'selected', 'details', 'each', 'only', 'status', 'query', 'return', 'current']);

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

function intent(original) {
  const text = query(original, 8192);
  if (!text || negative.test(text)) return;
  const selectors = new Set(hashtags(text));
  if (selectors.size || read.test(text)) return { text, selectors };
}

function select(bindings, owner, original, knownSlots = [], request = intent(original)) {
  if (!request) return [];
  const { text } = request;
  const selectors = new Set(request.selectors);
  // Bare slot names can also be ordinary words. Use them to disambiguate
  // a read request, never as the sole trigger for a new capability.
  for (const slot of knownSlots) if (includes(text, slot)) selectors.add(slot);
  const explicit = [], hits = [];
  for (const binding of bindings) {
    // An opt-in migration must not take over existing personal routing.
    if (binding.owner !== owner || (binding.explicitSlot && !request.selectors.has(binding.slot)) ||
        !binding.live()) continue;
    if (binding.explicitSlot && binding.acceptsIntent && !binding.acceptsIntent(text)) {
      return [{ blocked: true }];
    }
    if (selectors.has(binding.slot) || includes(text, normalize(binding.slot))) explicit.push(binding);
    else if (rank(binding.catalog, text).length) hits.push(binding);
  }
  // A missing explicit slot must not silently fall back to another account.
  if (selectors.size && (hits.length || explicit.length) &&
      [...selectors].some(slot => !explicit.some(binding => binding.slot === slot))) return null;
  return explicit.length ? explicit : hits;
}

module.exports = { index, query, select, search, intent, explicitSlots };
