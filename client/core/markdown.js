/* Shared Markdown dialect for desktop rendering, previews and speech. */
(function (global) {
  'use strict';
  const commonjs = typeof module !== 'undefined' && module.exports;
  const marked = commonjs ? require('../vendor/markdown/marked.umd.js') : global.marked;
  const nativeEmStrong = marked.Tokenizer.prototype.emStrong;
  const nativeUrl = marked.Tokenizer.prototype.url;
  const cjkCharacter = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
  const nonAscii = /[^\x00-\x7f]/u;
  const punctuation = /\p{P}/u;
  const cjkStrongEnd = /[^\x00-\x7f](?=\*{2}(?!\*)[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])/gu;
  function bareMediaObject(src, start) {
    const end = Math.min(src.length, start + 16384);
    let depth = 0, quoted = false;
    for (let index = start; index < end; index++) {
      const char = src[index];
      if (quoted && char === '\\') { index++; continue; }
      if (char === '"') quoted = !quoted;
      if (quoted) continue;
      if (char === '{') depth++;
      if (char !== '}') continue;
      depth--;
      if (depth) continue;
      const tail = /^[ \t]*(?:\n|$)/.exec(src.slice(index + 1));
      if (tail) return { raw: src.slice(0, index + 1 + tail[0].length), json: src.slice(start, index + 1) };
      return;
    }
  }
  function mediaDeclaration(src) {
    const start = /^ {0,3}(?=\{)/.exec(src);
    if (!start) return;
    const wrapped = /^ {0,3}\{soduwork-media\}[ \t]*(?:\n[ \t]*)?(\{[\s\S]{1,16382}?\})[ \t]*(?:\n[ \t]*)?\{\/soduwork-media\}[ \t]*(?:\n|$)/.exec(src);
    const entry = wrapped ? { raw: wrapped[0], json: wrapped[1] } : bareMediaObject(src, start[0].length);
    if (!entry) return;
    let data;
    try { data = JSON.parse(entry.json); } catch { return; }
    if (!['image', 'gallery', 'video'].includes(data?.type) || !Array.isArray(data.items) ||
        !data.items.length || data.items.length > 100 || (data.type !== 'gallery' && data.items.length !== 1) ||
        Object.keys(data).some(key => !['type', 'items'].includes(key))) return;
    if (!data.items.every(item => typeof item?.url === 'string' && Object.keys(item).every(key => ['url', 'title'].includes(key)))) return;
    const remote = data.items.every(item => /^https?:\/\//i.test(item.url));
    if (!remote && data.items.some(({ url }) => /[:\\?#\u0000-\u001f]/.test(url) ||
        url.replace(/^\.\//, '').split('/').some(part => !part || part === '.' || part === '..'))) return;
    const presentation = remote ? (wrapped ? 'remote' : 'reference') : 'local';
    return { type: 'mediaDeclaration', raw: entry.raw, text: entry.raw.trimEnd(), presentation };
  }
  marked.use({
    extensions: [{
      name: 'mediaDeclaration',
      level: 'block',
      start(src) {
        const marker = /\n {0,3}\{(?:soduwork-media\}|[ \t\n]*"(?:type|items)"[ \t]*:)/.exec(src);
        if (marker) return marker.index + 1;
      },
      tokenizer: mediaDeclaration,
      renderer(token) {
        // The conversation renderer decides how to display the literal after sanitization.
        const text = token.text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
        return '<p data-media-candidate="' + token.presentation + '">' + text + '</p>\n';
      },
    }],
    hooks: {
      emStrongMask(maskedSrc) {
        // Adjust delimiter classification only in Marked's masked scan. Code,
        // links and escapes stay masked; raw text and nested tokens use src.
        // Run once per inline scan, including when strong is nested in emphasis.
        return maskedSrc.replace(cjkStrongEnd, (char) => (
          punctuation.test(char) ? 'a'.repeat(char.length) : char
        ));
      },
    },
    tokenizer: {
      url(src) {
        // A JSON closing quote and its delimiters are outside the URL.
        const raw = /^https?:\/\/[^\s"<>\\]+(?="\s*[,}\]])/i.exec(src)?.[0];
        if (!raw) return false;
        const token = nativeUrl.call(this, raw);
        if (!token || token.raw === raw) return token;
        return { ...token, raw, href: raw, text: raw, tokens: [{ type: 'text', raw, text: raw }] };
      },
      emStrong(src, maskedSrc, prevChar) {
        if (!/^\*{2}(?!\*)/.test(src)) return false;
        const first = String.fromCodePoint(src.codePointAt(2) || 0);
        // Chinese quotation marks can also start a bold span next to CJK text.
        if (cjkCharacter.test(prevChar || '') && nonAscii.test(first) && punctuation.test(first)) {
          return nativeEmStrong.call(this, src, maskedSrc, ' ');
        }
        return false;
      },
      del(src) {
        // Single tildes commonly separate numeric ranges. Only explicit double
        // tildes delegate to GFM; returning undefined prevents single-tilde fallback.
        if (src.startsWith('~~')) return false;
      },
    },
  });
  if (commonjs) module.exports = marked;
})(globalThis);
