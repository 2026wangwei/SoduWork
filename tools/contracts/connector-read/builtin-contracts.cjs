'use strict';

// Read trusted, bundled metadata only. Never load a module named by a provider.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { provider } = require('../../../client/main/conversation/connector-provider.cjs');
const registry = require('../../../client/main/connector-platform/builtins/registry.cjs');
const runner = require('../../../skills/mcp-tools/connectors/validation.cjs');
const { probeName } = require('../../../skills/mcp-tools/connectors/health.cjs');
const { KINDS } = require('../../../skills/mcp-tools/connectors/cloud-connectors.cjs');

function executor(doc) {
  const kind = doc.runtimeKind;
  if (!kind) return 'HTTP';
  assert.equal(kind, doc.id);
  if (doc.setup?.kind === 'database') return 'DB';
  if (KINDS.has(kind)) return 'Cloud';
  assert.ok(['kling', 's3', 'tencent-meeting'].includes(kind), 'Review new executor ' + kind);
  return 'Special';
}

function inspect(id) {
  const doc = provider(id);
  assert.equal(doc?.id, id, 'Desktop rejected ' + id);
  const runtime = runner.provider(id);
  assert.deepEqual(doc.tools, runtime.tools);
  const family = executor(doc);
  const adapter = registry.byProvider(id);
  const bridge = adapter && {
    definition: adapter.definition, id: adapter.declaration.id, driver: adapter.declaration.driver,
    slot: adapter.slot, fields: Object.fromEntries(adapter.declaration.tools.map(t => [t.name, t.output.expose])),
  };
  return {
    id, family, bridge: bridge || null, probe: family === 'DB' ? 'database' : probeName(doc) || null,
    tools: doc.tools.map(tool => [tool.name, runner.readOnly(tool)]),
  };
}

const directory = path.resolve(__dirname, '../../../skills/mcp-tools/connectors/providers');
const entries = fs.readdirSync(directory).filter(f => f.endsWith('.json')).sort().map(f => inspect(f.slice(0, -5)));
const shipped = fs.readdirSync(path.resolve(__dirname, '../../../client/main/connector-platform/builtins'))
  .filter(f => f.endsWith('.connector.json')).sort();
assert.deepEqual(entries.filter(e => e.bridge).map(e => e.id + '.connector.json').sort(), shipped,
  'Every shipped adapter needs a matching reviewed provider and valid declaration');
process.stdout.write(JSON.stringify(entries));
