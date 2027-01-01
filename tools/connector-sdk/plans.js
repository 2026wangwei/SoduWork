'use strict';

// Checkout only. The standalone kit resolves ./plans to the reviewed database
// manifests, with no imports from the host or from an application.
const registry = require('../connector-runtime/drivers.json');
const descriptions = require('../connector-runtime/tool-descriptions.json');

module.exports = Object.fromEntries(Object.entries(registry).map(([driver, { transactions }]) => {
  const source = require('../../skills/mcp-tools/connectors/providers/' + driver + '.json');
  const tools = source.tools.filter(tool => tool.readOnly || tool.name === 'database_change');
  return [driver, tools.map(({ name, inputSchema, readOnly }) => {
    let description = descriptions[name];
    if (name === 'database_change') description = description[transactions ? 'explicit' : 'native'];
    if (name === 'query_sql') description = description[driver === 'sqlite' ? 'sqlite' : 'network'];
    return { name, description, inputSchema, readOnly };
  })];
}));
