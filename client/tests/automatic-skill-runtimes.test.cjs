'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const capabilities = require('../main/conversation/capabilities');
const sessionSpec = require('../main/conversation/session-spec');
const catalog = require('../main/agent-runtime/runtime-catalog');
const { createRunnerRuntimeAdapter, runnerRefForDispatch } = require('../main/agent-runtime/runner-adapter');
const { createZip } = require('../main/conversation/zip-archive');

const descriptions = {
  'frontend-design': 'Design and build polished web pages.',
  'browser-use': 'Inspect web pages, interact with the browser and take screenshots.',
  'computer-use': 'Click controls in native desktop applications.',
  'studio-illustrator': 'Generate illustrations and images for ordinary chat requests.',
  'workflow-pack-a': 'Reconcile purchase orders against supplier invoices and report unmatched invoice lines.',
  'disabled-workflow': 'Reconcile purchase orders against supplier invoices.',
  'manual-workflow': 'Reconcile purchase orders against supplier invoices.',
  'unlisted-workflow': 'Reconcile purchase orders against supplier invoices.',
};
const marker = name => 'Instruction inside fixture guide [' + name + ']';
const turns = [
  ['帮我设计一个工作室网页', ['frontend-design']],
  ['请用浏览器打开刚才的网页，截图验证页面效果', ['browser-use']],
  ['请在本机桌面应用中点击保存按钮', ['computer-use']],
  ['创建工作室网页，然后用浏览器打开页面截图验证', ['frontend-design', 'browser-use']],
  ['生成一张风景图片', ['studio-illustrator']],
  ['Reconcile supplier invoices against purchase orders.', ['workflow-pack-a']],
  ['谢谢', []],
];

function installGuide(parent, name) {
  const dir = path.join(parent, name);
  fs.mkdirSync(dir, { recursive: true });
  const explicitOnly = name === 'manual-workflow' ? 'disable-model-invocation: true\n' : '';
  fs.writeFileSync(path.join(dir, 'SKILL.md'),
    '---\nname: ' + name + '\ndescription: ' + descriptions[name] + '\n' + explicitOnly + '---\n' + marker(name));
  return dir;
}

function skillBundle(dir, packages) {
  for (const { name } of packages) installGuide(path.join(dir, 'skills'), name);
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    schemaVersion: 1, skills: packages.map(row => ({ ...row, dir: row.name, version: 'v1' })),
  }));
  const data = createZip(dir).data;
  return { data, checksum: createHash('sha256').update(data).digest('hex') };
}

async function defaultSpec(root) {
  const userData = path.join(root, 'profile'), cwd = path.join(root, 'workspace');
  fs.mkdirSync(cwd); fs.mkdirSync(userData);
  const app = { getPath: () => userData };
  const packages = [
    { name: 'frontend-design', scope: 'company' },
    { name: 'workflow-pack-a', scope: 'personal', ownerClientId: 'fixture-user' },
  ];
  const archive = skillBundle(path.join(root, 'hub-package'), packages);
  // Another user's cached private package is absent from this user's catalog.
  const other = skillBundle(path.join(root, 'previous-package'), [
    { name: 'unlisted-workflow', scope: 'personal', ownerClientId: 'previous-user' },
  ]);
  require('../main/conversation/skill-cache').install(app, other.data, other.checksum);
  let fetched = false;
  const local = ['browser-use', 'computer-use', 'studio-illustrator', 'disabled-workflow', 'manual-workflow'];
  const dirs = local.map(key => installGuide(path.join(root, 'local'), key));
  const scripts = path.join(root, 'local/computer-use/scripts');
  fs.mkdirSync(scripts); fs.writeFileSync(path.join(scripts, 'screen.ps1'), '');
  const chrome = path.join(root, 'fixture-browser');
  fs.writeFileSync(chrome, '');
  const identity = { hub: 'http://hub.invalid', clientId: 'fixture-user', session: 'test-session' };
  const policy = {
    ok: true,
    skills: [...packages.map(row => ({ ...row, downloadable: true, checksum: 'v1' })),
      ...local.map(name => ({ name }))],
    enabled: ['frontend-design', 'studio-illustrator', 'workflow-pack-a', 'manual-workflow'],
  };
  const resolved = await capabilities.resolve({
    app, identity, skillDirs: dirs, policy,
    deviceGrants: ['browser', 'computer'],
    deps: { platform: 'win32', env: { SODUWORK_BROWSER: chrome }, run: () => ({ status: 0, stdout: process.version }) },
    fetchImpl: async (url, init) => {
      assert.equal(new URL(url).pathname, '/api/v1/skills/runtime');
      assert.deepEqual(JSON.parse(init.body).names.sort(), packages.map(row => row.name).sort());
      fetched = true;
      return new Response(archive.data, { headers: { 'x-soduwork-skill-sha256': archive.checksum } });
    },
  });
  const spec = sessionSpec.build({}, resolved, { cwd });
  assert.deepEqual(spec.capabilityIds, ['browser', 'computer']);
  assert.deepEqual(spec.selectedSkills, []);
  assert.equal(fetched, true);
  assert.deepEqual(spec.skillDirs.map(dir => path.basename(dir)).sort(),
    ['browser-use', 'computer-use', 'frontend-design', 'manual-workflow', 'studio-illustrator', 'workflow-pack-a']);
  return spec;
}

test('ordinary chat sends applicable enabled guides through every Runner substrate', { timeout: 120000 }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'soduwork-auto-guides-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const spec = await defaultSpec(root);
  const runtimeSpecs = catalog.runtimes().filter(runtime => runtime.transport === 'runner');
  for (const runtimeSpec of runtimeSpecs) await t.test(runtimeSpec.id, async () => {
    const requests = [];
    const runnerRuntime = { async rpc(op, payload) {
      if (op === 'runtime.models') return { ok: true, data: { ok: true, catalogAvailable: false, nativeDefaultAvailable: true, models: [] } };
      if (op === 'job.dispatch') {
        requests.push(payload.task.note);
        return { ok: true, data: { ref: runnerRefForDispatch(payload.dispatchId) } };
      }
      if (op === 'job.comment') {
        requests.push(payload.promptText);
        return { ok: true, data: { ok: true } };
      }
      if (op === 'job.session') return { ok: true, data: {
        ok: true, status: 'done', round: requests.length,
        items: [{ seq: requests.length, kind: 'say', text: 'Done' }],
      } };
      if (op === 'job.stop') return { ok: true, data: { ok: true } };
      throw new Error('Unexpected Runner RPC: ' + op);
    } };
    const adapter = createRunnerRuntimeAdapter({ runtimeSpec, runnerRuntime,
      modelConfig: { fetchModel: async () => ({ ok: true, model: { id: 'fixture', key: 'test', baseUrl: 'http://model.invalid' } }) } });
    let enabled = spec;
    const session = await adapter.createSession({ runtimeId: runtimeSpec.id, identity: { clientId: 'fixture-user' },
      native: { runner: { openOptions: { ...spec, resolveEnabledSkills: async () => enabled, ref: 'skill-test-' + runtimeSpec.id } } } });
    try {
      const followups = [
        ['Reconcile supplier invoices against purchase orders.', []],
        ['Reconcile supplier invoices against purchase orders.', ['workflow-pack-a']],
      ];
      for (const [index, [text, expected]] of [...turns, ...followups].entries()) {
        if (index === turns.length) enabled = { ...spec,
          skillDirs: spec.skillDirs.filter(dir => path.basename(dir) !== 'workflow-pack-a') };
        if (index === turns.length + 1) enabled = spec;
        const turn = session.send({ text });
        assert.notEqual(turn.ok, false, turn.reason);
        const result = await turn.completion;
        assert.equal(result.ok, true, result.reason);
        assert.equal(requests.length, index + 1);
        for (const name of Object.keys(descriptions)) {
          assert.equal(requests[index].includes(marker(name)), expected.includes(name), text + ' · ' + name);
        }
      }
    } finally {
      await session.dispose();
    }
  });
});
