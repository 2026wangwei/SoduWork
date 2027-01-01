'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Use only the shipped command and sample files after extraction. The Hub
// receives the declaration alone and computes its own digest and review.
function author(python) {
  // Expand Windows 8.3 temp paths before the builder checks the resolved parent.
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'published-ppm-')));
  try {
    const build = path.resolve(__dirname, '../../../tools/contracts/connector-read/build_author_kit.py');
    const options = { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 20000,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: root, USERPROFILE: root,
        TMP: root, TEMP: root, TMPDIR: root, PYTHONUTF8: '1' } };
    const archive = path.join(root, 'kit.zip');
    const checksum = execFileSync(python, ['-I', '-B', build, archive], options).trim();
    assert.equal(checksum, createHash('sha256').update(fs.readFileSync(archive)).digest('hex'));
    execFileSync(python, ['-I', '-B', '-m', 'zipfile', '-e', archive, 'kit'], options);
    const cli = (...args) => {
      const report = JSON.parse(execFileSync(process.execPath, ['--no-global-search-paths', 'kit/connector.cjs', ...args], options));
      assert.equal(report.ok, true, report.code);
      assert.equal(report.enabled, false);
      assert.equal(report.reviewRequired, true);
      return report;
    };
    const catalog = 'kit/examples/ppm.tools.example.json', plan = 'kit/examples/ppm.managed.example.json';
    const file = 'outputs/connector-v1/connector.json';
    const draft = cli('managed-prepare', catalog, plan, 'kit/examples/ppm.extended.cases.example.json');
    assert.equal(draft.steps, 4);
    assert.equal(draft.catalog.candidateCompared, true);
    const doctor = cli('doctor', file, 'desktop');
    assert.equal(doctor.definition, draft.definition);
    assert.equal(doctor.targets.desktop.route, 'managed');
    assert.equal(doctor.targets.standalone.compatible, false);
    const verified = cli('verify', file, 'kit/examples/ppm.extended.cases.example.json', catalog, plan);
    assert.equal(verified.definition, draft.definition);
    assert.equal(verified.steps, 4);
    return { source: fs.readFileSync(path.join(root, file), 'utf8'), definition: draft.definition };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function install(desktop, draft, restricted) {
  const listing = await desktop.invoke('hubCatalog');
  assert.equal(listing.ok, true, listing.code);
  assert.equal(listing.items.length, 1);
  const { definition, revision } = listing.items[0];
  assert.equal(definition, draft.definition);
  const pin = { definition, revision };
  const review = await desktop.invoke('hubReview', pin);
  assert.equal(review.ok, true, review.code);
  assert.equal(review.summary.definition, definition);
  assert.deepEqual(review.summary.tools, ['product_list', 'bug_list', 'bug_detail', 'todo_list']);
  const saved = await desktop.invoke('install', { ticket: review.ticket });
  assert.equal(saved.ok, true, saved.code);
  assert.equal(saved.summary.enabled, false);
  assert.equal(saved.summary.binding, undefined);
  restricted.push(definition, revision, review.ticket);
  return saved.summary;
}

module.exports = { author, install };
