'use strict';

// Offline author check only. No catalog writes, driver loading, policy or network.
const { createHash } = require('node:crypto');
const { check, inspect, preflight, byteLimit } = require('../../../client/main/connector-platform/declaration.cjs');

// Only synthetic, already canonical binding tuples from the test harness.
function bindingDigest(definition, binding) {
  return createHash('sha256').update(JSON.stringify(['binding-alpha1', definition, ...binding])).digest('hex');
}

async function main() {
  let length = 0;
  const chunks = [];
  for await (const chunk of process.stdin) {
    // Preserve one excess byte so the shared parser reports its usual limit error.
    chunks.push(chunk.subarray(0, byteLimit + 1 - length));
    length += chunk.length;
    if (length > byteLimit) break;
  }
  const { report } = preflight(Buffer.concat(chunks));
  console.log(JSON.stringify(report));
  if (!report.valid) process.exitCode = 1;
}

module.exports = { check, inspect, bindingDigest };
if (require.main === module) {
  main().catch(() => {
    // An I/O or internal failure is not a verdict on the supplied declaration.
    console.error('Unable to complete the offline connector check.');
    process.exitCode = 2;
  });
}
