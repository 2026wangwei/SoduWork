'use strict';

// Run from the unpacked SDK. These fixture endpoints never receive a request.
// The server keeps settings private and passes only a business function to a caller.
const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { connect } = require('./index.cjs');

function observatory(windows, observations) {
  return {
    async status() {
      const schedule = await windows.call('find_sky_windows', { count: 1, hour: 20 });
      const latest = await observations.call('list_observations', { limit: 1 });
      return { available: schedule.rows[0]?.available ?? null, status: latest.rows[0]?.status ?? null };
    },
  };
}

async function main() {
  const load = name => readFileSync(join(__dirname, 'examples', name));
  const connections = [
    connect({ declaration: load('observatory.connector.json'), target: 'https://schedule.invalid',
      credential: randomBytes(24).toString('hex') }),
    connect({ declaration: load('observations.mcp.connector.json'), target: 'https://archive.invalid/mcp',
      credential: randomBytes(24).toString('hex'), catalog: load('observations.tool.example.json'),
      mirrors: { list_observations: { limit: 'Limit' } } }),
  ];
  try {
    for (const service of connections) {
      const names = (await service.listTools()).map(tool => tool.name);
      console.log(names.join(', '), (await service.health()).message);
    }
  } finally {
    for (const service of connections) service.close();
  }
}

if (require.main === module) main().catch(() => {
  console.error('Offline SDK example failed');
  process.exitCode = 1;
});
module.exports = { observatory };
