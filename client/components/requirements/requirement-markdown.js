/* Markdown in the requirement drawer shares the desktop dialect, but not chat actions or media loading. */
(function (global) {
  'use strict';
  const escape = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

  function source(value) {
    const text = String(value ?? '');
    if (!text.includes('<!--')) return text;
    try {
      // Mark offsets before lexing. Identical comments in code examples and in
      // prose must not be confused, even in a quoted or indented Markdown block.
      const tagged = text.replace(/<!--/g, (_, offset) => '<!--' + offset + ' ');
      let result = '', cursor = 0;
      global.marked.walkTokens(global.marked.lexer(tagged), token => {
        if (token.type !== 'html') return;
        for (const match of token.raw.matchAll(/<!--(\d+) /g)) {
          const start = Number(match[1]);
          if (start < cursor) continue;
          const end = text.indexOf('-->', start + 4);
          if (end < 0) break;
          result += text.slice(cursor, start);
          cursor = end + 3;
        }
      });
      return result + text.slice(cursor);
    } catch { return text; }
  }

  function webLink(href, label) {
    if (!/^https?:\/\//i.test(href)) return label;
    try {
      const url = new URL(href);
      if (url.username || url.password) return label;
      const target = escape(url.href);
      return '<button type="button" data-rq-web="' + target + '" title="' + target + '">' + (label || target) + '</button>';
    } catch { return label; }
  }

  function render(value) {
    const text = String(value ?? '');
    if (!text) return '';
    try {
      // Keep the overrides local to this parse. No raw HTML, file references
      // or auto-loading image tags should reach the app DOM, even transiently.
      const renderer = new global.marked.Renderer();
      renderer.html = token => escape(token.text.replace(/<!--[\s\S]*?-->/g, ''));
      // Marked normally trusts text inside inline HTML (e.g. <code>).
      const renderText = renderer.text.bind(renderer);
      renderer.text = token => token.escaped ? escape(token.text) : renderText(token);
      let inLink = false;
      renderer.link = ({href, tokens}) => {
        inLink = true;
        const label = renderer.parser.parseInline(tokens);
        inLink = false;
        return webLink(href, label);
      };
      renderer.image = ({href, text}) => inLink ? escape(text) : webLink(href, escape(text));
      const html = global.marked.parse(text, {renderer, gfm:true, breaks:true});
      return global.DOMPurify.sanitize(html, {
        ALLOWED_TAGS: ['p','br','hr','h1','h2','h3','h4','h5','h6','ul','ol','li','input','strong','em','del',
          'pre','code','blockquote','table','thead','tbody','tr','th','td','button'],
        ALLOWED_ATTR: ['type','checked','disabled','start','align','data-rq-web','title'],
        ALLOW_DATA_ATTR:false, ALLOW_ARIA_ATTR:false,
      }).trim();
    } catch {
      return escape(source(text)).replace(/\r?\n/g, '<br>');
    }
  }

  function remainingCriteria(text, items) {
    if (!Array.isArray(items) || !items.length) return [];
    const listed = new Set();
    try {
      // A quote or code example is not the requirement's completion checklist.
      let criteriaSection = false;
      for (const token of global.marked.lexer(text)) {
        if (token.type === 'heading') {
          criteriaSection = /^(?:完成标准|验收标准|验收要点|验收条件|Acceptance criteria|Definition of done|完了条件|완료 기준)[:：]?$/i.test(token.text);
        }
        if (token.type === 'list') {
          for (const item of token.items) if (item.task || criteriaSection) listed.add(item.text.trim());
        }
      }
    } catch { /* Without the lexer, keep all structured criteria visible. */ }
    return items.map(item => String(item).trim().replace(/^(?:[-+*]|\d+[.)])\s+/, '').replace(/^\[[ xX]\]\s+/, ''))
      .filter(item => item && !listed.has(item));
  }
  global.RequirementMarkdown = {render, source, remainingCriteria};
})(window);
