'use strict';

const { size, reader, record, list, reject } = require('./database.cjs');
const declaration = require('./mysql.connector.json');

// The provider has no has_more flag. Only the extra observation tells us
// whether the first batch was truncated, even when exactly 20 rows arrive.
function unpack(result, limit) {
  record(result, ['columns', 'rows', 'limit', 'offset', 'notice']);
  if (result.limit !== limit || !Object.is(result.offset, 0) ||
      result.notice !== '有界读取，非快照；分页需使用唯一排序字段，数据变动仍可能影响分页。' ||
      list(result.columns, 1)[0] !== 'table_name') reject();
  const names = list(result.rows, limit).map(row => {
    const name = list(row, 1)[0];
    if (typeof name === 'string' && (name.length > 128 || [...name].length > 64)) reject('LIMIT_EXCEEDED');
    return name;
  });
  return { names, moreObserved: names.length > size };
}

module.exports = { declaration, provider: 'mysql', slot: 'soduwork-mysql-metadata-read',
  disclosure: '本机最多读取 21 个目录名称以判断截断。Agent 不会收到名称、字段或业务行。',
  target: `MySQL · 当前库前 ${size} 个可见表或视图，仅数量与截断标记，不代表总数`,
  ...reader('list_tables', size + 1, unpack) };
