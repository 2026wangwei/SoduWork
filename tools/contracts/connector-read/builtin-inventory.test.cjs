'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const python = process.env.CONNECTOR_CONTRACT_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const script = path.join(__dirname, 'builtin_inventory.py');
const run = (...args) => execFileSync(python, ['-I', '-B', '-S', ...args], { encoding: 'utf8' });

test('inventory keeps host tools, non-reads, projected reads and live evidence distinct', () => {
  const result = run(script);
  const { version, providers } = JSON.parse(result);
  assert.equal(version, 1);
  assert.equal(providers.length, 59);
  assert.doesNotMatch(result, /https?:|baseUrl|officialDocs|passwordKey|inputSchema|fixedQuery/);
  const tools = providers.flatMap(p => p.tools);
  assert.equal(tools.length, 221);
  assert.equal(tools.filter(t => t.access === 'host').length, 24);
  assert.equal(tools.filter(t => t.access === 'nonread').length, 55);
  assert.equal(tools.filter(t => t.bridged).length, 10);
  for (const id of ['sqlite', 'mysql', 'postgres']) {
    const query = providers.find(p => p.id === id).tools.find(t => t.name === 'query_sql');
    assert.equal(query.access, 'read');
    assert.equal(query.bridged, false);
  }
  assert.equal(tools.some(t => t.bridged && t.access !== 'read'), false);
  assert.equal(providers.filter(p => p.bridge).length, 6);
  const studio = require('../../../skills/mcp-studio/references/connectors.json');
  for (const p of providers) assert.deepEqual(p.quality, studio.find(item => item.id === p.id).quality);
  for (const p of providers) {
    assert.equal(p.quality.status === 'verified', p.quality.verifiedTools.length > 0);
    if (p.quality.status !== 'disabled')
      assert.deepEqual(p.quality.pilotTools.sort(), p.tools.filter(t => t.bridged).map(t => t.name).sort());
  }
  assert.equal(providers.filter(p => !p.probe).length, 15);
  assert.equal(providers.filter(p => p.manualEvidence === 'declared-untested').length, 45);
  assert.ok(providers.every(p => ['unconfirmed', 'declared-untested'].includes(p.manualEvidence)));
  assert.equal(providers.find(p => p.id === 'hubspot').probe, null);
  assert.equal(providers.find(p => p.id === 'gmail').tools.find(t => t.name === 'list_labels').bridged, false);
});

test('inventory rejects access drift, unknown tools and projections beyond the host policy', () => {
  const output = run('-c', `
import runpy, sys
normalize = runpy.run_path(sys.argv[1])["normalize"]
doc = {"id": "example", "name": "Example", "auth": {"type": "none"},
       "tools": [{"name": "identity", "readOnly": True}, {"name": "save", "readOnly": False}]}
peer = {"id": "example", "tools": [["identity", True], ["save", False]],
        "family": "HTTP", "probe": None, "bridge": None}
def check(row):
    return normalize(doc, row, lambda spec, name: False)
if check(peer)["decision"] != "Blocked":
    raise ValueError("missing blocked state")
for patch in [{"tools": [["identity", False], ["save", False]]}] + [
    {"bridge": {"fields": {name: ["x"]}}} for name in ("identity", "save", "unknown")
]:
    try:
        check({**peer, **patch})
    except ValueError:
        continue
    raise ValueError("accepted policy drift")
print("ok")
`, script);
  assert.equal(output.trim(), 'ok');
});
