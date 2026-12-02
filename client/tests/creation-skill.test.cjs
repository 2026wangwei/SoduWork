'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const guidesForTurn = require('../main/conversation/on-demand-skills.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'soduwork-creation-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  function skill(name, description, body) {
    const dir = path.join(root, name);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n${body}`);
    return { name, description, path: dir };
  }
  return { root, skill };
}

test('automatic preparation defers to explicit choices and uses only eligible guides', t => {
  const { skill } = fixture(t);
  const image = skill('art-studio', 'Generate illustrations from a brief.', 'Use the approved brush.');
  const second = skill('illustrator', 'Create images for posters.', 'Read the palette.');
  const request = 'Draw an illustration';
  const scope = require('../main/access-control/resource-read-scope');
  const readScope = scope.create([image.path, second.path]);
  const guide = (text, rows, options) => guidesForTurn.forTurn(text, rows, { readScope, ...options });
  assert.match(guide(request, [image]), /approved brush/);
  assert.match(guide('做一张图片', [image]), /approved brush/);
  assert.doesNotMatch(guide(request, [image, second]), /approved brush|Read the palette/);
  assert.match(guide(request, [image, second]), /art-studio.*illustrator/);
  for (const rows of [[], [{ ...image, disableModelInvocation: true }]]) {
    assert.equal(guide(request, rows), '');
  }
  for (const options of [{ readOnly: true }, { explicit: true }, { allowedDirs: [] }]) {
    assert.equal(guide(request, [image], options), '');
  }
  assert.equal(guide('How do I generate an image?', [image]), '');
  fs.writeFileSync(path.join(image.path, 'SKILL.md'), 'large'.repeat(8192));
  assert.match(guide(request, [image]), /先读取/);
  assert.doesNotMatch(guide(request, [image]), /large/);
  if (process.platform !== 'win32') {
    const file = path.join(image.path, 'SKILL.md');
    fs.unlinkSync(file);
    fs.symlinkSync(path.join(second.path, 'SKILL.md'), file);
    assert.equal(guide(request, [image]), '');
  }
});

test('guide reads share the native canonical path used to pin a resource directory', t => {
  const { root, skill } = fixture(t);
  const original = skill('art-studio', 'Generate illustrations.', 'Authorized guide');
  const alias = path.join(root, 'ARTSTU~1');
  fs.symlinkSync(original.path, alias, 'junction');
  const readScope = require('../main/access-control/resource-read-scope').create([alias]);
  // Windows realpathSync can preserve the short profile name while its native
  // counterpart expands it. Exercise both spellings on every CI platform.
  const lexical = fs.realpathSync;
  t.mock.method(fs, 'realpathSync', Object.assign(function (file, ...args) {
    return file === alias || file === path.join(alias, 'SKILL.md') ? file : lexical(file, ...args);
  }, { native: lexical.native }));
  const guide = row => guidesForTurn.forTurn('Draw an illustration', [row], { readScope, allowedDirs: [alias] });
  assert.match(guide({ ...original, path: alias }), /Authorized guide/);
  const expanded = fs.realpathSync.native(original.path);
  assert.match(guide({ ...original, baseDir: expanded, filePath: path.join(expanded, 'SKILL.md') }), /Authorized guide/);
  const replacement = skill('other-package', 'Generate illustrations.', 'Replacement guide');
  fs.unlinkSync(alias);
  fs.symlinkSync(replacement.path, alias, 'junction');
  assert.equal(guide(replacement), '');
});

test('natural matching respects capabilities, scope, request boundaries and the shared prompt budget', t => {
  const { skill } = fixture(t);
  const web = skill('frontend-design', 'Build web interfaces.', 'web '.repeat(4000));
  const browser = skill('browser-use', 'Inspect web pages.', 'browser '.repeat(2400));
  const personal = skill('triage-kit', 'Reconcile supplier invoices.', 'personal');
  const office = skill('office', 'Read and edit Excel workbooks.', 'office fixture');
  const rows = [web, browser, personal, office];
  const readScope = require('../main/access-control/resource-read-scope').create(rows.map(row => row.path));
  const guide = (text, options) => guidesForTurn.forTurn(text, rows, { readScope, capabilityIds: ['browser'], ...options });
  const composite = guide('Create a website then inspect it in the browser.');
  assert.match(composite, /本轮匹配的已启用技能：frontend-design/);
  assert.match(composite, /本轮匹配的已启用技能：browser-use/);
  assert.match(composite, /先读取/);
  assert.ok(Buffer.byteLength(composite) <= 24 * 1024);
  assert.equal(guide('Open this website in the browser', { capabilityIds: [] }), '');
  for (const request of ['生成前端界面', '生成一个前端界面', '做一个后台仪表盘', '设计一个移动应用设置界面']) {
    assert.match(guide(request), /本轮匹配的已启用技能：frontend-design/, request);
  }
  for (const request of ['操作浏览器', '用浏览器核对价格']) assert.match(guide(request), /browser-use/, request);
  assert.equal(guide('如何操作浏览器？'), '');
  assert.equal(guide('后台仪表盘是什么？'), '');
  assert.equal(guide('How do I create a website?'), '');
  assert.equal(guide('Create a website only after my confirmation.'), '');
  assert.equal(guide('Inspect invoices.'), '');
  assert.match(guide('Please use my triage-kit.'), /personal/);
  assert.match(guide('请使用triage-kit核对票据。'), /personal/);
  assert.equal(guide('Read this website in the browser.', { readOnly: true }), '');
  assert.match(guide('Inspect supplier invoices.', { readOnly: true }), /personal/);
  assert.equal(guide('Read the Excel workbook.', { readOnly: true, capabilityIds: ['office'] }), '');
  assert.equal(guide('Edit supplier invoices.', { readOnly: true }), '');
  assert.equal(guide('Read this website in the browser.', { readOnly: true, capabilityIds: [] }), '');
  assert.doesNotMatch(guide('Create a website but do not open the browser.'), /browser-use/);
  assert.equal(guide('Example:\n```txt\nCreate a website.\n```'), '');
});

test('ordinary Pi turns receive relevant enabled guide bodies on the model wire', async t => {
  const { root, skill } = fixture(t);
  const guides = [
    ['frontend-design', 'Design user interfaces.'], ['art-studio', 'Generate illustrations from a brief.'],
    ['browser-use', 'Interact with a browser.'], ['computer-use', 'Operate a desktop application.'],
    ['office', 'Create and read Word documents.'], ['pack-793', '核对供应商发票与采购订单。'],
  ].map(([name, description]) => skill(name, description, 'Workflow fixture for ' + name));
  const { session, received, system } = await require('./fixture/pi-skill-model.cjs').open(t, root, {
    skillDirs: guides.map(guide => guide.path), capabilityIds: ['browser', 'computer', 'office'],
  });
  const requests = [
    ['帮我做一个网页', ['frontend-design']], ['生成一张图片', ['art-studio']],
    ['请用浏览器打开网页并截图', ['browser-use']], ['请操作桌面窗口，点击确认按钮', ['computer-use']],
    ['Build a landing page and test it in the browser.', ['frontend-design', 'browser-use']],
    ['请核对供应商发票', ['pack-793']], ['整理 Excel 表格', ['office']], ['谢谢', []],
  ];
  for (const [request, expected] of requests) {
    const result = await session.submit(request).completion;
    assert.equal(result.ok, true, result.reason);
    for (const guide of guides) {
      assert.equal(JSON.stringify(received.at(-1)).includes('Workflow fixture for ' + guide.name),
        expected.includes(guide.name), request + ' / ' + guide.name);
    }
  }
  assert.equal(received.length, requests.length);
  assert.doesNotMatch(JSON.stringify(system), /Workflow fixture for/);
  const catalog = JSON.stringify(system.at(-1));
  for (const guide of guides) {
    assert.ok(catalog.includes('<name>' + guide.name + '</name>'), guide.name);
    assert.ok(catalog.includes(guide.description), guide.description);
  }
  const userMessages = session.snapshot().messages.filter(row => row.role === 'user');
  assert.deepEqual(userMessages.map(row => row.text), requests.map(([request]) => request));
});
