'use strict';

// Exercise the extracted SDK's public entry point against a freshly generated
// managed declaration. A personal credential must never select another route.
const { throws } = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { connect } = require(process.cwd());

const declaration = readFileSync(process.argv[2]);
throws(() => connect({ declaration, target: 'https://managed.invalid', credential: randomBytes(24).toString('hex') }),
  { code: 'UNSUPPORTED' });
