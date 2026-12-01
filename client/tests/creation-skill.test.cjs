'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const creation = require('../main/conversation/creation-skill.cjs');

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
  const guide = (text, rows, options) => creation.forTurn(text, rows, { readScope, ...options });
  assert.match(guide(request, [image]), /approved brush/);
  for (const rows of [[], [image, second], [{ ...image, disableModelInvocation: true }]]) {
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

test('ordinary Pi HTML and image turns receive the selected guide body on the model wire', async t => {
  const { root, skill } = fixture(t);
  const web = skill('frontend-design', 'Design user interfaces.', 'Use the fixture web palette.');
  const image = skill('art-studio', 'Generate illustrations from a brief.', 'Use the fixture brush.');
  const cwd = path.join(root, 'work'), agentDir = path.join(root, 'agent');
  fs.mkdirSync(cwd); fs.mkdirSync(agentDir);
  const received = [], system = [];
  const sdk = await import('@earendil-works/pi-coding-agent');
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const messages = JSON.parse(raw).messages;
    system.push(messages.filter(row => row.role === 'system' || row.role === 'developer'));
    received.push(messages.filter(row => row.role === 'user').at(-1).content);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const choice = { index: 0, delta: { role: 'assistant', content: 'Fixture response.' }, finish_reason: 'stop' };
    res.end('data: ' + JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', choices: [choice] }) + '\n\ndata: [DONE]\n\n');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const config = require('../main/pi-session/model-config');
  const model = { id: 'fixture', label: 'Fixture', contextWindow: 32000, input: ['text'], key: 'fixture',
    baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1' };
  config.noProxyFor(model.baseUrl);
  const modelsPath = config.writeModels(agentDir, model);
  const prepare = config.prepare, create = sdk.ModelRuntime.create;
  const key = process.env.SODUWORK_PROXY_KEY;
  process.env.SODUWORK_PROXY_KEY = 'fixture';
  config.prepare = async () => ({ ok: true, provider: 'soduwork', agentDir, model });
  sdk.ModelRuntime.create = () => create.call(sdk.ModelRuntime, { modelsPath,
    authPath: path.join(agentDir, 'auth.json'), modelsStorePath: path.join(agentDir, 'models.db') });
  let session;
  t.after(async () => {
    await session?.close();
    config.prepare = prepare; sdk.ModelRuntime.create = create;
    if (key === undefined) delete process.env.SODUWORK_PROXY_KEY; else process.env.SODUWORK_PROXY_KEY = key;
  });
  const opened = await require('../main/pi-session/session').open({ app: { isPackaged: false, getPath: () => root },
    identity: {}, cwd, ephemeral: true, skillDirs: [web.path, image.path] });
  assert.equal(opened.ok, true, opened.reason);
  session = opened.session;
  const requests = ['帮我做一个网页', '生成一张图片'];
  for (const request of requests) {
    const result = await session.submit(request).completion;
    assert.equal(result.ok, true, result.reason);
  }
  assert.equal(received.length, 2);
  assert.doesNotMatch(JSON.stringify(system), /fixture (?:web palette|brush)/);
  assert.match(JSON.stringify(received[0]), /fixture web palette/);
  assert.doesNotMatch(JSON.stringify(received[0]), /fixture brush/);
  assert.match(JSON.stringify(received[1]), /fixture brush/);
  assert.doesNotMatch(JSON.stringify(received[1]), /fixture web palette/);
  assert.deepEqual(session.snapshot().messages.filter(row => row.role === 'user').map(row => row.text), requests);
});
