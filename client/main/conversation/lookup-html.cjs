'use strict';

const { existsSync } = require('node:fs');
const { createRequire } = require('node:module');
const { Worker, parentPort, workerData } = require('node:worker_threads');

const skip = new Set(['script', 'style', 'nav', 'noscript', 'aside', 'footer', 'svg', 'template', 'iframe']);
const attr = (node, name) => node.attrs?.find(a => a.name === name)?.value;

function* visible(root) {
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (skip.has(node.tagName) || attr(node, 'hidden') !== undefined) continue;
    yield node;
    const children = node.childNodes;
    if (children) for (let i = children.length - 1; i >= 0; --i) stack.push(children[i]);
  }
}

function text(root, limit) {
  if (!root) return '';
  let result = '';
  for (const node of visible(root)) {
    if (node.nodeName !== '#text') continue;
    const value = node.value.replace(/\s+/g, ' ').trim();
    if (value) result += (result ? ' ' : '') + value;
    if (result.length >= limit) break;
  }
  return result.slice(0, limit);
}

function source(page) {
  let title, main, article, body;
  for (const node of visible(page)) {
    if (node.tagName === 'title' || node.tagName === 'h1') title ??= node;
    if (node.tagName === 'main' || attr(node, 'role') === 'main') main ??= node;
    if (node.tagName === 'article') article ??= node;
    if (node.tagName === 'body') body = node;
  }
  return { title: text(title, 160), text: text(main || article || body, 3000) };
}

function ancestor(node, tag) {
  for (let parent = node?.parentNode; parent; parent = parent.parentNode) {
    if (parent.tagName === tag) return parent;
  }
}

function results(page) {
  const links = [];
  let candidates = 0;
  for (const node of visible(page)) {
    if (node.tagName !== 'a') continue;
    const href = attr(node, 'href');
    if (href === undefined) continue;
    const item = ancestor(ancestor(node, 'h2'), 'li');
    if (!item || !attr(item, 'class')?.split(/\s+/).includes('b_algo')) continue;
    if (href.length <= 2048) links.push(href);
    if (++candidates === 12) break;
  }
  return links;
}

function extract(parser, html, mode) {
  // Bound the tree as it is built, including malformed input. One rejected
  // page must not discard the other publishers' snapshots.
  let depth = 0, elements = 0;
  const treeAdapter = {
    ...parser.defaultTreeAdapter,
    createElement(...args) {
      if (++elements > 32768) throw RangeError('Too many HTML elements');
      return parser.defaultTreeAdapter.createElement(...args);
    },
    onItemPush() { if (++depth > 256) throw RangeError('HTML nesting limit exceeded'); },
    onItemPop() { depth--; },
  };
  const page = parser.parse(html, { treeAdapter });
  return mode === 'search' ? results(page) : source(page);
}

if (workerData?.kind === 'parse-lookup-html') {
  const parser = createRequire(workerData.sdkEntry)('parse5');
  parentPort.postMessage(workerData.pages.map(html => {
    try { return extract(parser, html, workerData.mode); }
    catch { return null; }
  }));
}

// Use the bundled Pi dependencies in packaged builds. A single disposable
// worker per batch keeps parsing interruptible under the lookup deadline.
async function parseSnapshots(pages, mode, signal) {
  signal.throwIfAborted();
  const resources = require('../agent-runtime/process-context').current()?.resourcesPath || process.resourcesPath;
  const sdkEntry = require('../pi-session/session-helpers').entryCandidates({ isPackaged: Boolean(resources) })
    .find(existsSync);
  if (!sdkEntry) throw Error('HTML parser is unavailable');
  const worker = new Worker(__filename, {
    workerData: { kind: 'parse-lookup-html', sdkEntry, pages, mode },
    resourceLimits: { maxOldGenerationSizeMb: 128 },
  });
  const { promise, resolve, reject } = Promise.withResolvers();
  const abort = () => reject(signal.reason);
  worker.once('message', resolve);
  worker.once('error', reject);
  worker.once('exit', () => reject(Error('HTML parser exited without a result')));
  signal.addEventListener('abort', abort, { once: true });
  let rows;
  try {
    if (signal.aborted) abort();
    rows = await promise;
  } finally {
    signal.removeEventListener('abort', abort);
    await worker.terminate();
  }
  signal.throwIfAborted();
  return rows;
}

module.exports = { parseSnapshots };
