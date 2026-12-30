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

function connect(settings, options) {
  if (!settings || typeof settings !== 'object' || types.isProxy(settings))
    throw new database.ConnectorError('INVALID_REQUEST');
  const db = Object.hasOwn(settings, 'provider'), declared = Object.hasOwn(settings, 'declaration');
  if (db === declared || (declared && options !== undefined))
    throw new database.ConnectorError('INVALID_REQUEST');
  return db ? database.connect(settings, options) : network.connect(settings);
}

module.exports = Object.freeze({ drivers, describeConnection, validateConfig, connect });
