'use strict';

// Both implementations are bundled. A declaration cannot name code, change
// transports or trigger fallback to an account from another execution domain.
const { types } = require('node:util');
const database = require('../connector-runtime/index.cjs');
const network = require('../connector-network-runtime/index.cjs');
const registry = require('../connector-runtime/drivers.json');
const { describeConnection, validateConfig } = require('./configuration.cjs');

function drivers() {
  const databases = Object.entries(registry).map(([driver, { transactions, querySql, fields }]) => ({
    driver, transactions, querySql, fields: [...fields], writes: transactions ? 'explicit' : 'native',
  }));
  return databases.concat(['rest.http/1', 'mcp.http/1'].map(driver => ({
    driver, transactions: false, querySql: false, writes: 'none',
    fields: ['declaration', 'target', 'credential', ...(driver === 'mcp.http/1' ? ['catalog', 'mirrors'] : [])],
  })));
}

// A planning hint describes the driver, never the caller's account. Network
// tools belong to individual declarations, not to a transport-wide catalog.
function describeTools(driver) {
  if (typeof driver !== 'string' || !Object.hasOwn(registry, driver))
    throw new database.ConnectorError('INVALID_REQUEST');
  const { transactions } = registry[driver];
  const tools = require('./plans')[driver];
  return tools.map(({ name, description, readOnly, inputSchema }) => {
    const tool = { name, description, annotations: { readOnlyHint: readOnly },
      inputSchema: structuredClone(inputSchema), modes: ['call'] };
    if (name === 'database_change') {
      if (transactions) tool.modes = ['autocommit', 'transaction'];
      tool.operationModes = Object.fromEntries(inputSchema.properties.operation.enum.map(op => {
        const modes = transactions && !['insert', 'update', 'delete'].includes(op) ? ['autocommit'] : [...tool.modes];
        return [op, modes];
      }));
    } else if (transactions && ['query_sql', 'read_rows'].includes(name)) tool.modes.push('transaction');
    return tool;
  });
}

function connect(settings, options) {
  if (!settings || typeof settings !== 'object' || types.isProxy(settings))
    throw new database.ConnectorError('INVALID_REQUEST');
  const db = Object.hasOwn(settings, 'provider'), declared = Object.hasOwn(settings, 'declaration');
  if (db === declared || (declared && options !== undefined))
    throw new database.ConnectorError('INVALID_REQUEST');
  return db ? database.connect(settings, options) : network.connect(settings);
}

module.exports = Object.freeze({ drivers, describeConnection, describeTools, validateConfig, connect });
