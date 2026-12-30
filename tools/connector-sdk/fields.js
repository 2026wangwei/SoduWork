'use strict';

// Checkout only. The builder supplies ./fields.json from the standalone
// manifests. Neither mode accepts field descriptions from an application.
const registry = require('../connector-runtime/drivers.json');

module.exports = Object.fromEntries(Object.entries(registry).map(([driver, { fields }]) => {
  const source = require('../../skills/mcp-tools/connectors/providers/' + driver + '.json');
  return [driver, source.fields.filter(f => fields.includes(f.key))];
}));
