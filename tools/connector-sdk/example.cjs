'use strict';

// This example only checks local configuration and discovery.
const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { connect, drivers, describeConnection, describeTools, validateConfig } = require('./index.cjs');

async function main() {
  const draft = { MYSQL_HOST: 'db.invalid', MYSQL_DATABASE: 'orders', MYSQL_USER: 'reader' };
  const check = validateConfig('mysql', draft);
  const missing = describeConnection('mysql').fields.filter(field => check.missing.includes(field.key));
  const examples = join(__dirname, '..', 'connector-network-runtime', 'examples');
  const load = name => readFileSync(join(examples, name + '.json'));
  const config = {
    declaration: load('observatory.connector'),
    target: 'https://schedule.invalid',
    credential: randomBytes(24).toString('hex'),
  };
  const service = connect(config);
  try {
    const capabilities = service.capabilities();
    const tools = await service.listTools();
    console.log(JSON.stringify({
      drivers: drivers().map(row => row.driver),
      databaseTools: describeTools('mysql').map(({ name, modes }) => ({ name, modes })),
      missing: missing.map(({ key, secret }) => ({ key, secret })),
      capabilities,
      tools: tools.map(t => t.name),
      verification: (await service.health()).verificationScope,
    }));
  } finally { await service.close(); }
}

if (require.main === module) main().catch(error => {
  console.error(error.code || 'FAILED');
  process.exitCode = 1;
});
