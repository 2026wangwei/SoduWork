'use strict';

// Only the host makes requests. Bind public DNS answers to HTTPS sockets
// and parse snapshots without navigation, page scripts or subresources.
const fs = require('node:fs/promises');
const path = require('node:path');
const https = require('node:https');
const { parseSnapshots } = require('./lookup-html.cjs');
const { publicLookup } = require('../package-media-request.cjs');
const { publicUrl } = require('../personal-connectors/oauth-transport.cjs');
const { vendorFor, allowedQuery } = require('./provider-search.cjs');

const MODEL_CATALOGS = new Map([
  ['OpenAI', 'https://help.openai.com/en/articles/9624314-model-release-notes'],
  ['Anthropic Claude', 'https://www.anthropic.com/news'],
  ['Google Gemini', 'https://ai.google.dev/gemini-api/docs/changelog'],
  ['DeepSeek', 'https://api-docs.deepseek.com/updates/'],
  ['智谱 GLM', 'https://docs.bigmodel.cn/cn/update/new-releases'],
  ['Qwen', 'https://help.aliyun.com/zh/model-studio/models'],
]);
const SOFTWARE_RELEASES = new Map([
  ['Python latest stable release', 'https://www.python.org/downloads/'],
  ['Node.js latest stable release', 'https://nodejs.org/en/about/previous-releases'],
]);
const MAX_BYTES = 1024 * 1024;

function failure(error, signal) {
  if (signal.aborted) return signal.reason?.name === 'TimeoutError' ? 'timeout' : 'blocked';
  return error?.name === 'TimeoutError' || error?.code === 'ETIMEDOUT' ? 'timeout' : 'error';
}

async function read(url, signal, search = false) {
  signal.throwIfAborted();
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(6000)]);
  let response;
  try {
    response = await new Promise((resolve, reject) => {
      https.get(url, {
        lookup: publicLookup, agent: false, signal: deadline,
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SoduWork/1.0; +https://github.com/mdiri-ai/SoduWork)',
          Accept: 'text/html', 'Accept-Encoding': 'identity' },
      }, resolve).once('error', reject);
    });
    const headers = response.headers;
    // Bing may send a regional redirect. Rebuild the known URL rather than
    // following a server-supplied path, parameters or other redirects.
    if (search && response.statusCode === 302 && headers.location?.startsWith('https://cn.bing.com/search?')) {
      return read(url.replace('https://www.bing.com/', 'https://cn.bing.com/'), signal);
    }
    if ([401, 403].includes(response.statusCode)) return { status: 'blocked' };
    if ([408, 504].includes(response.statusCode)) return { status: 'timeout' };
    if (response.statusCode !== 200 || !/^text\/html(?:;|$)/i.test(headers['content-type']) ||
        (headers['content-encoding'] && headers['content-encoding'] !== 'identity') ||
        Number(headers['content-length']) > MAX_BYTES) return { status: 'error' };
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response) {
      if ((bytes += chunk.length) > MAX_BYTES) return { status: 'error' };
      chunks.push(chunk);
    }
    return { url, data: Buffer.concat(chunks).toString('utf8') };
  } catch (error) {
    return { status: failure(error, deadline) };
  } finally { response?.destroy(); }
}

function resultUrls(links) {
  const sites = new Map();
  for (let link of links) {
    try {
      const target = new URL(link);
      if (target.hostname.endsWith('.bing.com') && target.pathname === '/ck/a') {
        const u = target.searchParams.get('u') || '';
        if (!u.startsWith('a1')) continue;
        link = Buffer.from(u.slice(2), 'base64url').toString('utf8');
      }
      const url = publicUrl(link.split('#')[0]);
      if (url.hostname.endsWith('.bing.com') || sites.has(url.hostname)) continue;
      sites.set(url.hostname, url.href);
      if (sites.size >= 4) break;
    } catch { /* Ignore private, insecure or malformed links. */ }
  }
  return [...sites.values()];
}

async function lookup({ skillDir, query, topic, signal, exclude = [], catalogOnly = false }) {
  if (typeof skillDir !== 'string' || !path.isAbsolute(skillDir)) return { status: 'unavailable', rows: [] };
  if (signal?.aborted || !allowedQuery(query, exclude)) return { status: 'blocked', rows: [] };
  // A device-configured model may read fixed release pages with Browser Use.
  // Never transmit a search query or follow search results in that mode.
  const catalog = MODEL_CATALOGS.get(query.match(/^(.+) latest models$/)?.[1]);
  if (catalogOnly && !catalog && topic !== 'models') return { status: 'catalogOnly', rows: [] };
  const timeout = AbortSignal.timeout(20000);
  const bounded = signal ? AbortSignal.any([signal, timeout]) : timeout;
  // Keep the Browser Use installation and grant checks even though
  // processing a response no longer requires a browser subprocess.
  try {
    const scripts = path.join(await fs.realpath(path.dirname(skillDir)), path.basename(skillDir), 'scripts');
    for (const name of ['browser.mjs', 'browser-session.mjs']) {
      const file = path.join(scripts, name);
      if (path.relative(file, await fs.realpath(file)) || !(await fs.stat(file)).isFile())
        return { status: 'blocked', rows: [] };
    }
  } catch { return { status: 'unavailable', rows: [] }; }
  try {
    const direct = catalog || (!catalogOnly && SOFTWARE_RELEASES.get(query));
    let urls = direct ? [direct] : [...MODEL_CATALOGS.values()];
    if (topic !== 'models' && !direct) {
      const results = await read('https://www.bing.com/search?q=' + encodeURIComponent(query), bounded, true);
      if (!results.data) return { status: results.status || 'empty', rows: [] };
      const [links] = await parseSnapshots([results.data], 'search', bounded);
      if (!links) return { status: 'error', rows: [] };
      urls = resultUrls(links);
    }
    // The caller can also skip catalogs already covered by a partial provider response.
    urls = urls.filter(url => !exclude.includes(vendorFor(url)));
    const loaded = await Promise.all(urls.map(url => read(url, bounded)));
    bounded.throwIfAborted();
    const pages = loaded.filter(row => row.data);
    if (!pages.length) {
      const status = ['timeout', 'error', 'blocked'].find(key => loaded.some(row => row.status === key));
      return { status: status || 'empty', rows: [] };
    }
    const parsed = await parseSnapshots(pages.map(row => row.data), 'sources', bounded);
    if (parsed.every(row => !row)) return { status: 'error', rows: [] };
    const rows = parsed.map((row, index) => ({...row, url: pages[index].url}))
      .filter(row => row.title && row.text.length > 100 &&
        !/captcha|access denied|verify you are human|just a moment|page not found|^40[034]|验证码|安全验证/i.test(row.title));
    if (!rows.length) return { status: 'empty', rows: [] };
    // A single page can complete a provider's partial lookup. Only count
    // the catalogs still requested from this adapter.
    return { status: rows.length < urls.length ? 'partial' : 'ok', rows };
  } catch (error) {
    return { status: failure(error, bounded), rows: [] };
  }
}

module.exports = { lookup, modelCatalogs: () => [...MODEL_CATALOGS] };
