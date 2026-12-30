'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const taxonomy = require('../core/connector-taxonomy');
const manifest = require('../../skills/mcp-tools/connectors/taxonomy.json');
const directory = path.join(__dirname, '../../skills/mcp-tools/connectors/providers');
function bundled(id) {
  const provider = JSON.parse(fs.readFileSync(path.join(directory, id + '.json'), 'utf8'));
  return { taxonomy: manifest.providers[id], ...provider };
}

test('bundled providers and tools have exact, independently reviewed display classifications', () => {
  const files = fs.readdirSync(directory).filter(name => name.endsWith('.json'));
  assert.equal(manifest.version, 1);
  for (const id of Object.keys(manifest.providers)) assert.ok(files.includes(id + '.json'), id);
  assert.equal(new Set(taxonomy.domains).size, 8);
  assert.equal(new Set(taxonomy.actions).size, 6);
  const seen = new Set();
  for (const file of files) {
    const item = bundled(file.slice(0, -5));
    const { id, tools, setup } = item;
    assert.equal(file, id + '.json');
    const row = taxonomy.describe(item);
    assert.ok(row, id);
    assert.ok(taxonomy.domains.includes(row.domain), id);
    assert.ok(taxonomy.accesses.includes(row.access), id);
    if (setup?.kind === 'database') assert.equal(row.domain, '数据库与分析', id);
    assert.deepEqual(Object.keys(row.tools).sort(), tools.map(tool => tool.name).sort(), id);
    assert.deepEqual(row.actions, [...new Set(Object.values(row.tools))], id);
    for (const tool of tools) {
      const action = row.tools[tool.name];
      assert.ok(taxonomy.actions.includes(action), id + '.' + tool.name);
      if (!tool.readOnly) assert.ok(!['查询检索', '汇总分析'].includes(action), id + '.' + tool.name);
      seen.add(action);
    }
  }
  assert.deepEqual(seen, new Set(taxonomy.actions));
});

test('upstream transport and operation semantics survive the shared stdio wrapper', () => {
  const product = id => taxonomy.describe(bundled(id));
  for (const [id, access] of Object.entries({
    postgres: '原生驱动', clickhouse: 'HTTP API', elasticsearch: 'REST API',
    shopify: 'GraphQL', linear: 'GraphQL / 远程 MCP（只读）',
  })) assert.equal(product(id).access, access, id);
  assert.equal(product('telegram').tools.get_updates, '业务动作');
  assert.equal(product('ga4').tools.run_report, '汇总分析');
  assert.equal(product('gmail').tools.get_message, '查询检索');
  assert.equal(product('gmail').tools.send_message, '导出交付');
  assert.equal(product('mysql').tools.insert_row, '新增修改');
  assert.equal(product('mysql').tools.database_change, '管理与高影响操作');
});

const example = {
  taxonomy: { domain: 'local', access: 'rest', tools: { lookup: 'query', dispatch: 'deliver' } },
  tools: [{ name: 'lookup', readOnly: true }, { name: 'dispatch', readOnly: false }],
};

test('a new vendor needs only declaration data and no desktop registration or name matching', () => {
  const row = taxonomy.describe(example);
  const name = 'v2.tickets-find';
  assert.deepEqual(taxonomy.describe({ tools: [{ name, readOnly: true }],
    taxonomy: { domain: 'business', access: 'rest', tools: { [name]: 'query' } } }).actions, ['查询检索']);
  assert.equal(row.domain, '本地和内网工具');
  assert.equal(row.access, 'REST API');
  assert.deepEqual(row.actions, ['查询检索', '导出交付']);
  assert.deepEqual({ ...row.tools }, { lookup: '查询检索', dispatch: '导出交付' });
  assert.deepEqual(taxonomy.describe({ ...example, key: 'connector-new-vendor', name: 'Sample' }), row);
  assert.equal(taxonomy.describe({ providerId: 'mysql', key: 'connector-mysql', tools: example.tools }), null);
  for (const value of [taxonomy, taxonomy.domains, taxonomy.accesses, taxonomy.actions,
    row, row.actions, row.tools]) assert.ok(Object.isFrozen(value));
  assert.deepEqual(Object.keys(row).sort(), ['access', 'actions', 'domain', 'tools']);
});

test('unknown, stale and misleading catalog data fall back without rendering arbitrary labels', () => {
  const { tools, taxonomy: meta } = example;
  for (const taxonomyValue of [null, [], { ...meta, authority: true }, { ...meta, domain: ['data'] }, { ...meta, access: 'prototype' },
    { ...meta, tools: { lookup: 'query' } }, { ...meta, tools: { ...meta.tools, extra: 'query' } },
    ...['query', 'analyze', 'constructor', '__proto__', 'other', ['edit']].map(dispatch =>
      ({ ...meta, tools: { ...meta.tools, dispatch } }))]) {
    assert.equal(taxonomy.describe({ tools, taxonomy: taxonomyValue }), null);
  }
  for (const actual of [null, [], [tools[0], tools[0]], [tools[0], null],
    [tools[0], { name: 'dispatch' }], [tools[0], { name: 'other', readOnly: false }]]) {
    assert.equal(taxonomy.describe({ tools: actual, taxonomy: meta }), null);
  }
});

test('both desktop entry points load the same offline classification before the directory', () => {
  const window = {};
  vm.runInNewContext(fs.readFileSync(require.resolve('../core/connector-taxonomy'), 'utf8'), { window });
  assert.equal(window.SoduWorkConnectorTaxonomy.describe(example).tools.dispatch, '导出交付');
  for (const file of ['index.html', 'desk.html']) {
    const page = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    const script = '<script src="core/connector-taxonomy.js"></script>';
    assert.equal(page.split(script).length, 2, file);
    assert.ok(page.indexOf(script) < page.indexOf('components/panels/connector-directory.js'), file);
  }
});
