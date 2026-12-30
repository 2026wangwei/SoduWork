'use strict';

const credentials = require('../../core/creation-credentials');

// Only compile a single parameterized row change. No fragment of the user's
// SQL is executable here or on the Runner. The Runner resolves the actual
// primary key and enforces permissions inside the original write path.
const keywords = new Set((
  'insert into values update set delete from where and or not is null true false default as select with join on ' +
  'order by limit offset returning conflict replace ignore duplicate using only create alter drop table schema ' +
  'attach detach pragma begin commit rollback current_timestamp current_date current_time current_user ' +
  'distinct outer left right cross natural group having between like in lock procedure case when then else end ' +
  'all exists asc desc union intersect except for window over filter fetch collate'
).split(' '));
const unsafeNames = new Set([
  ...Object.getOwnPropertyNames(Object.prototype).map(name => name.toLowerCase()), 'prototype',
  'rowid', '_rowid', '_rowid_', 'oid', 'ctid', 'tableoid', 'xmin', 'xmax', 'cmin', 'cmax',
  'session_user', 'system_user', 'pass', 'auth',
]);
const system = /^(?:sqlite_|pg_|(?:mysql|sys|information_schema|performance_schema)$)/i;
// Match the credential field families in connector_model_policy._sensitive.
const privateField = /(?:password(?:hash|[123])?|passwd|pwd|apikey|secret|secretkey|privatekey|token|authorization|cookie|connectionstring|mcpkey|credentials?|jwt)$/i;

function scalar(value) {
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'string') return value.length <= 4096 &&
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u.test(value) &&
    !credentials.contains(value);
  return Number.isFinite(value) && !Object.is(value, -0) &&
    (!Number.isInteger(value) || Number.isSafeInteger(value));
}

function compileChange(provider, sql, params) {
  if (!['mysql', 'postgres', 'sqlite'].includes(provider) || typeof sql !== 'string' || sql.length > 4096 ||
      !Array.isArray(params) || !params.length || params.length > 32) return;
  // Retain every unrecognized character so comments, literals, operators and
  // malformed identifiers cannot disappear while tokenizing a statement.
  const tokens = sql.match(/[A-Za-z_][A-Za-z0-9_]*|"[^"]*"|`[^`]*`|[^ \r\n\t]/g) || [];
  const mark = provider === 'mysql' ? '`' : '"';
  const used = new Set();
  let index = 0, bound = 0;
  const invalid = new SyntaxError('Unsupported database change');
  function take(expected) {
    if (tokens[index]?.toLowerCase() !== expected) return false;
    index++;
    return true;
  }
  function expect(expected) {
    if (!take(expected)) throw invalid;
  }
  function identifier(target = false) {
    const token = tokens[index++];
    if (!token) throw invalid;
    const quoted = token.startsWith(mark);
    const name = quoted ? token.slice(1, -1) : token;
    // Check the original spelling before case folding (e.g. U+212A becomes k).
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(name)) throw invalid;
    const key = name.toLowerCase();
    if (!quoted && keywords.has(key) || unsafeNames.has(key) || privateField.test(key.replaceAll('_', ''))) throw invalid;
    if (target) {
      if (system.test(key)) throw invalid;
    } else {
      // An UPDATE must never assign a key used by its WHERE clause.
      if (used.has(key)) throw invalid;
      used.add(key);
    }
    return !quoted && provider === 'postgres' ? key : name;
  }
  function bind(key) {
    expect('?');
    if (!Object.hasOwn(params, bound)) throw invalid;
    const value = params[bound++];
    if (!scalar(value) || key && !(Number.isSafeInteger(value) ||
        typeof value === 'string' && value.trim())) throw invalid;
    return value;
  }
  function pairs(key) {
    const fields = {};
    do {
      const name = identifier();
      expect('=');
      fields[name] = bind(key);
    } while (take(key ? 'and' : ','));
    return fields;
  }

  try {
    const operation = tokens[index++]?.toLowerCase();
    if (operation === 'insert') expect('into');
    else if (operation === 'delete') expect('from');
    else if (operation !== 'update') return;
    const change = { operation, table: identifier(true) };
    if (provider === 'postgres' && take('.')) {
      change.schema = change.table;
      change.table = identifier(true);
    }
    if (operation === 'insert') {
      expect('(');
      const columns = [identifier()];
      while (take(',')) columns.push(identifier());
      expect(')');
      expect('values');
      expect('(');
      change.values = {};
      for (const [i, column] of columns.entries()) {
        if (i) expect(',');
        change.values[column] = bind(false);
      }
      expect(')');
    } else {
      if (operation === 'update') {
        expect('set');
        change.values = pairs(false);
      }
      expect('where');
      change.where = pairs(true);
    }
    take(';');
    if (index === tokens.length && bound === params.length && JSON.stringify(change, null, 2).length <= 16384)
      return change;
  } catch (error) {
    if (error !== invalid) throw error;
  }
}

module.exports = { compileChange };
