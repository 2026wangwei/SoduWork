'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const marked = require('../core/markdown');
const script = fs.readFileSync(path.join(__dirname, '../components/requirements/requirement-markdown.js'), 'utf8');

function setup(sanitize = html => html) {
  // Inspect the HTML handed to DOMPurify. It must not have fetched anything or
  // exposed application actions, even before the final allowlist is applied.
  const window = {marked, DOMPurify:{sanitize}};
  vm.runInNewContext(script, {window, URL});
  return window.RequirementMarkdown;
}

const marker = '<!-- soduwork-auto-delivery-20261209-batch2:3 -->';
test('requirement details show rendered checklists, CJK rich text and no dispatch comment', () => {
  const md = setup();
  const note = ['## 完成标准', '- [x] 补充**「自动接单」**路径', '- [ ] 仅改 `docs/issue-workflow.md`，`node scripts/verify.mjs` 通过。',
    '', '按 Issue 范围提交任务分支。', '', marker].join('\r\n');
  const html = md.render(note);
  assert.match(html, /<h2>完成标准<\/h2>/);
  assert.match(html, /<strong>「自动接单」<\/strong>/);
  assert.match(html, /<code>docs\/issue-workflow.md<\/code>，<code>node scripts\/verify.mjs<\/code>/);
  assert.match(html, /<input checked="" disabled="" type="checkbox">/);
  assert.match(html, /<input disabled="" type="checkbox">/);
  assert.match(html, /按 Issue 范围提交任务分支。/);
  assert.doesNotMatch(html, /soduwork-auto-delivery|\[ \]/);
  assert.equal(md.source(note), note.slice(0, -marker.length));
  assert.equal(md.render(marker), '');
});

test('comments outside code stay hidden without rewriting identical inline, indented or fenced examples', () => {
  const md = setup();
  const code = ['`' + marker + '`', '', '    ' + marker, '', '~~~html', marker, '~~~', ''].join('\n');
  const note = marker + '\n' + code + '\n前<!-- metadata -->后\n\n> ' + marker;
  assert.equal(md.source(note), '\n' + code + '\n前后\n\n> ');
  assert.equal((md.render(note).match(/soduwork-auto-delivery/g) || []).length, 3);
  assert.match(md.render(note), /前后/);
  assert.equal(md.source('保留尾空格  \r\n下一行'), '保留尾空格  \r\n下一行');
  assert.match(md.render('第一行\n第二行'), /第一行<br>第二行/);
  assert.match(md.render('|文件|状态|\n|---|---|\n|md|通过|'), /<table>[\s\S]*<td>通过<\/td>/);
});

test('only redundant checklist items are omitted from the separate structured criteria', () => {
  const md = setup();
  const note = ['- [x] 合并', '- [ ] 检查 `app.js`', '', '## 完成标准', '1. 已发布', '', '## 其他', '- 说明',
    '', '> - [x] 引文', '', '~~~', '- [ ] 示例', '~~~'].join('\n');
  const items = Object.freeze(['合并', '- [ ] 检查 `app.js`', '1. 已发布', '说明', '引文', '示例', '2. 单独标准', '- [x] 新标准']);
  assert.deepEqual([...md.remainingCriteria(note, items)], ['说明', '引文', '示例', '单独标准', '新标准']);
  assert.deepEqual([...md.remainingCriteria(note, undefined)], []);
});

test('links are explicit HTTP(S) actions, Markdown images cannot fetch or expose files and raw app markup stays inert', () => {
  let policy;
  const md = setup((html, config) => { policy = config; return html; });
  const note = [
    '[文档](https://example.test/docs?a=1&b=2) ![图](https://example.test/tracker.png)',
    '[本机](file:///tmp/secret) [脚本](javascript:alert) [私有](https://user:pass@example.test/) ![本地](./tmp.jpg)',
    '<button data-rq-approve>批准</button>', '', '<img src="https://example.test/raw.png" onerror="bad()">',
    '', '<style>main{display:none}</style>',
  ].join('\n');
  const html = md.render(note);
  assert.equal((html.match(/<button /g) || []).length, 2);
  assert.match(html, /data-rq-web="https:\/\/example.test\/docs\?a=1&amp;b=2"/);
  assert.match(html, /data-rq-web="https:\/\/example.test\/tracker.png"/);
  assert.doesNotMatch(html, /<(?:img|a|style|script)\b|<button[^>]*data-rq-approve|file:|javascript:|user:pass/);
  assert.equal(policy.ALLOW_DATA_ATTR, false);
  assert.ok(!policy.ALLOWED_ATTR.includes('style') && !policy.ALLOWED_TAGS.includes('img'));
  assert.match(marked.parse('![chat](image.png)'), /<img src="image.png"/);
  assert.doesNotMatch(md.render('[![图](https://example.test/img)](https://example.test/outer)'), /data-rq-web="https:\/\/example.test\/img"/);
});

test('a failed sanitizer never exposes the raw Markdown as markup', () => {
  const md = setup(() => { throw new Error('test'); });
  assert.equal(md.render('<script>bad()</script>\n' + marker), '&lt;script&gt;bad()&lt;/script&gt;<br>');
});
