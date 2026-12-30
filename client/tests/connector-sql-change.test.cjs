'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { compileChange } = require('../main/conversation/connector-sql-change.cjs');
const { sqlPreview } = require('../main/conversation/connector-sql-preview.cjs');

const engines = ['sqlite', 'mysql', 'postgres'];
const update = 'UPDATE orders SET note = ? WHERE id = ?';
const remove = 'DELETE FROM orders WHERE id = ?';

function reject(sql, params, providers = engines) {
  for (const engine of providers) assert.equal(compileChange(engine, sql, params), undefined, engine + ': ' + String(sql).slice(0, 80));
}

test('single-row SQL produces only the structured change used by preview and dispatch', () => {
  for (const engine of engines) {
    const note = "O'Reilly; ? -- paid";
    const cases = [
      ['  InSerT INTO orders (id, note, amount, paid, extra)\nVALUES (?,?,?,?,?) ; ',
        [1, note, 1.5, true, null],
        { operation: 'insert', table: 'orders', values: { id: 1, note, amount: 1.5, paid: true, extra: null } }],
      ['UPDATE orders SET note = ?, paid = ?\r\n WHERE id = ? AND tenant_id = ?',
        [note, false, ' A01 ', 42],
        { operation: 'update', table: 'orders', values: { note, paid: false }, where: { id: ' A01 ', tenant_id: 42 } }],
      ['delete FROM orders WHERE tenant_id=? and id=?;', ['east', 0],
        { operation: 'delete', table: 'orders', where: { tenant_id: 'east', id: 0 } }],
    ];
    for (const [sql, params, expected] of cases) {
      const change = compileChange(engine, sql, Object.freeze(params));
      assert.deepEqual(change, expected);
      assert.deepEqual(JSON.parse(JSON.stringify(change)), expected);
      assert.equal(typeof sqlPreview(engine, 'database_change', change), 'string');
    }
  }
});

test('preserves quoted names, folds only unquoted PostgreSQL names and scopes schemas', () => {
  assert.deepEqual(compileChange('postgres', 'UPDATE Sales."Order" SET "Status"=? WHERE ID=?', ['done', 1]),
    { operation: 'update', schema: 'sales', table: 'Order', values: { Status: 'done' }, where: { id: 1 } });
  assert.deepEqual(compileChange('postgres', 'DELETE FROM "Client".Items WHERE "OrderID"=?', ['A']),
    { operation: 'delete', schema: 'Client', table: 'items', where: { OrderID: 'A' } });
  assert.deepEqual(compileChange('sqlite', 'DELETE FROM "Items" WHERE ID=?', ['A']),
    { operation: 'delete', table: 'Items', where: { ID: 'A' } });
  assert.deepEqual(compileChange('mysql', 'DELETE FROM `Order` WHERE ID=?', ['A']),
    { operation: 'delete', table: 'Order', where: { ID: 'A' } });
  reject('DELETE FROM public.orders WHERE id=?', [1], ['sqlite', 'mysql']);
  reject('DELETE FROM sales.public.orders WHERE id=?', [1]);
  reject('DELETE FROM "orders" WHERE id=?', [1], ['mysql']);
  reject('DELETE FROM `orders` WHERE id=?', [1], ['postgres', 'sqlite']);
  reject('DELETE FROM "a.b" WHERE id=?', [1]);
  for (const name of ['pg_catalog', 'PG_temp', 'information_schema'])
    reject('DELETE FROM "' + name + '".t WHERE id=?', [1], ['postgres']);
});

test('requires exact, single-row parameterized grammar with no implicit clauses', () => {
  for (const sql of ['UPDATE orders SET note=?', 'UPDATE orders SET note=? WHERE id=42',
    'UPDATE orders SET note=now() WHERE id=?', 'UPDATE orders SET note=note+? WHERE id=?',
    'UPDATE orders SET note=? WHERE id=? OR tenant=?', 'UPDATE orders SET note=? WHERE id IN (?)',
    'DELETE FROM orders WHERE id=? LIMIT 1', 'DELETE FROM orders WHERE id IS NULL',
    'DELETE FROM orders WHERE id=? RETURNING id', 'DELETE FROM orders WHERE id=(SELECT id FROM t)',
    'INSERT orders (id) VALUES (?)', 'INSERT INTO orders VALUES (?)',
    'INSERT INTO orders (id) VALUES (?), (?)', 'INSERT INTO orders (id) SELECT ? FROM t',
    'INSERT INTO orders (id) VALUES (?) ON CONFLICT DO NOTHING',
    'INSERT OR REPLACE INTO orders (id) VALUES (?)', 'INSERT INTO orders (id) VALUES (?,?)',
    'INSERT INTO orders (id,amount) VALUES (?)', 'INSERT INTO orders (id) VALUES (NULL)',
    'INSERT INTO orders (id) VALUES (1)', 'DELETE FROM orders', 'TRUNCATE TABLE orders',
    'DELETE FROM orders WHERE id=:id', 'DELETE FROM orders WHERE id=?1',
    'DROP TABLE orders', 'SELECT id FROM orders', 'WITH x AS (SELECT 1) ' + remove,
    '/* explain */' + remove, 'BEGIN; ' + remove, remove + '; ' + remove, remove + ';;',
    remove + ' -- comment', remove + '# note', remove + '/* comment */', remove + '\x00',
    remove + '\u202e', remove.replace('FROM', 'FROM\u00a0'), 'DELETE FROM ord-ers WHERE id=?']) {
    reject(sql, Array.from(sql.matchAll(/\?/g), () => 1));
  }
});

test('rejects ambiguous names, modified keys, system targets and private fields', () => {
  for (const table of ['constructor', '__proto__', 'sqlite_sequence', 'PG_stat', 'information_schema',
    'performance_schema', 'orders$1', 'abc'.repeat(22), '2orders', '订单', '\u212a']) {
    reject(remove.replace('orders', table), [1]);
  }
  for (const name of ['__proto__', 'prototype', 'constructor', 'toString', 'hasOwnProperty', 'RowID',
    'ctid', '_rowid', '_rowid_', 'tableoid', 'pg_password', 'ApiKey', 'access_token', 'passwordHash',
    'password1', 'auth', 'pass', 'session_user',
    'set_cookie', 'connectionString', 'private_key', 'clientSecret', 'authorization', 'credentials', 'jwt']) {
    reject('UPDATE orders SET ' + name + '=? WHERE id=?', [1, 2]);
    reject('DELETE FROM orders WHERE ' + name + '=?', [2]);
    reject('INSERT INTO orders ("' + name + '") VALUES (?)', [2]);
  }
  reject('UPDATE orders SET ID=? WHERE id=?', [1, 2]);
  reject('UPDATE orders SET a=?,A=? WHERE id=?', [1, 2, 3]);
  reject('INSERT INTO orders (a,A) VALUES (?,?)', [1, 2]);
  reject('DELETE FROM orders WHERE id=? AND ID=?', [1, 2]);
});

test('rejects malformed bindings, unsafe scalar values and invisible controls', () => {
  for (const params of [null, undefined, {}, '[]', [], [1], ['ok', 1, 2], Array(2)]) reject(update, params);
  for (const value of [undefined, {}, [], NaN, Infinity, -Infinity, -0, 2 ** 53, 42n, Symbol('id'),
    '\x00', '\n', 'hidden\u200b', 'space\u2028', 'rtl\u202e', '\ud800', 'x'.repeat(4097),
    'password=fixture-text']) reject(update, [value, 1]);
  for (const value of [false, true, null, 0.5, '', '   ']) reject(remove, [value]);
  for (const engine of [null, 'postgresql', 'mongodb', 'clickhouse', 'constructor', {}])
    assert.equal(compileChange(engine, remove, [1]), undefined);
  for (const sql of [null, '', [], {}, true, 123]) reject(sql, [1]);
});

test('enforces bounded input and proposal sizes at the edge', () => {
  function insert(count) {
    const names = Array.from({ length: count }, (_, i) => 'a' + i).join(',');
    return 'INSERT INTO orders (' + names + ') VALUES (' + Array(count).fill('?').join(',') + ')';
  }
  for (const engine of engines) {
    assert.equal(compileChange(engine, remove.padEnd(4096), [1]).where.id, 1);
    const change = compileChange(engine, insert(32), Array.from({ length: 32 }, (_, i) => i));
    assert.equal(change.values.a31, 31);
  }
  reject(remove.padEnd(4097), [1]);
  reject(insert(33), Array(33).fill(1));
  reject(insert(4), Array(4).fill('x'.repeat(4096)));
});
