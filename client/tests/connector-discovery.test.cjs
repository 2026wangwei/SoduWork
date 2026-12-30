'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { index, select, query, search, intent } = require('../main/connector-platform/read-index.cjs');
const ppm = require('../../docs/superpowers/plans/connector-platform/ppm.connector.json');
const fields = Object.fromEntries(ppm.tools.map(t => [t.name, t.output.expose]));
const catalog = index(ppm, 'matrix', fields, fields);
const binding = { catalog, slot: 'matrix', owner: 'local', live: () => true };
const match = text => select([binding], 'local', text, ['matrix']);

test('ordinary questions about counts, comparisons and rankings can discover a relevant tool', () => {
  for (const text of ['上周 PPM 还有几条没关的缺陷？', '本周还剩几个缺陷？', '哪些产品积压的缺陷最多？',
    '对比这周和上周的缺陷数量', '统计缺陷，不要展示负责人', '帮我汇总缺陷，别用表格',
    '统计缺陷，排除已关闭的记录', 'How many defects are open?', 'Compare defects this week and last week',
    '查看自己名下未处理的 Bug']) {
    assert.deepEqual(match(text), [binding], text);
    assert.ok(search(catalog, query(text)).some(row => row.tool === 'bug_list'), text);
  }
});

test('format exclusions cannot select a second binding or override a source refusal', () => {
  const other = { ...binding, slot: 'table', catalog: new Map() };
  const request = '统计缺陷，别用表格';
  assert.equal(intent(request).text, query(request));
  assert.deepEqual(select([binding, other], 'local', request, ['matrix', 'table']), [binding]);
  for (const text of ['不要查询产品', '统计缺陷，别用 matrix', '查缺陷但不要用 #matrix', '统计缺陷，不要展示负责人，不使用 PPM',
    '不要查缺陷，别用表格', '不要显示缺陷', '排除 matrix 后统计缺陷', '不要用表格查询缺陷',
    '统计缺陷，别用表格里的账号', '不要访问 #matrix，统计缺陷', '别查缺陷', '请勿查询缺陷',
    '不查 #matrix，统计缺陷', '别从 #matrix 查询缺陷', 'Never query #matrix', 'Don’t read #matrix',
    '说说缺陷管理流程', '如何对比缺陷数量？', '用几个缺陷举例', '对比两种缺陷管理方法',
    '查缺陷 password fixture-123', '查缺陷，账号：小王']) assert.deepEqual(match(text), [], text);
});

test('new discovery phrases cannot revive a withdrawn approval or an explicit-only pilot', () => {
  const text = '本周还剩几个缺陷？';
  for (const change of [{ explicitSlot: true }, { owner: 'other' }, { live: () => false },
    { catalog: index(ppm, 'matrix', fields, { product_list: ['name'] }) }])
    assert.deepEqual(select([{ ...binding, ...change }], 'local', text), []);
  assert.deepEqual(match('本周还剩几个快递？'), []);
  assert.deepEqual(search(catalog, 'debugging'), []);
});
