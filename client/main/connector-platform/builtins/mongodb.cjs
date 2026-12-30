'use strict';

const { size, reader, record, list, reject } = require('./database.cjs');
const declaration = require('./mongodb.connector.json');

function unpack(result, limit) {
  record(result, ['collections', 'limit', 'has_more', 'notice']);
  if (result.limit !== limit || typeof result.has_more !== 'boolean' ||
      result.notice !== '有界目录，不提供跨调用游标；可使用 name_prefix 缩小范围。') reject();
  const names = list(result.collections, limit);
  if (result.has_more && names.length !== limit) reject();
  return { names, moreObserved: result.has_more };
}

module.exports = { declaration, provider: 'mongodb', slot: 'soduwork-mongodb-metadata-read',
  disclosure: '本机检查当前库可见集合目录，无逐集合筛选。Agent 不会收到集合名、字段或文档。',
  target: `MongoDB · 当前库前 ${size} 个可见集合，仅数量与截断标记，不代表总数`,
  ...reader('list_collections', size, unpack) };
