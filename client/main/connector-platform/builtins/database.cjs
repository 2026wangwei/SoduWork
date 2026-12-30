'use strict';

const { isProxy } = require('node:util').types;
const size = 20;

function reject(code = 'RESULT_MISMATCH') { throw Object.assign(Error(code), { code }); }

// Only the bundled providers' plain JSON envelopes are eligible. Missing
// lists, error envelopes and additional result fields must fail closed.
function dataField(value, key) {
  const field = Object.getOwnPropertyDescriptor(value, key);
  return field?.enumerable && Object.hasOwn(field, 'value');
}
function plain(value) {
  return value && typeof value === 'object' && !isProxy(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value));
}
function record(value, keys, code) {
  if (!plain(value) || Reflect.ownKeys(value).length !== keys.length ||
      !keys.every(key => dataField(value, key))) reject(code);
}
function list(value, max) {
  if (isProxy(value) || !Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) reject();
  if (value.length > max) reject('LIMIT_EXCEEDED');
  if (Reflect.ownKeys(value).length !== value.length + 1) reject();
  for (let i = 0; i < value.length; i++) if (!dataField(value, i)) reject();
  return value;
}

function reader(rootTool, wireLimit, unpack) {
  // Receipts bind the request cap as well as the published cap. Bump
  // revision when changing a provider's wire contract or projection.
  const profile = Object.freeze({ revision: 1, size, wireLimit });
  function authorize(request) {
    if (!plain(request) || !dataField(request, 'tool') || request.tool !== rootTool || !dataField(request, 'args') ||
        (Object.hasOwn(request, 'cursor') && (!dataField(request, 'cursor') || request.cursor !== undefined))) {
      reject('SCOPE_DENIED');
    }
    record(request.args, [], 'SCOPE_DENIED');
  }
  function command(request) {
    authorize(request);
    return { action: 'call', tool: rootTool, arguments: { limit: wireLimit } };
  }
  function project(request, result) {
    authorize(request);
    const { names, moreObserved } = unpack(result, wireLimit);
    for (const name of names) {
      if (typeof name !== 'string') reject();
      if (Buffer.byteLength(name) > 255) reject('LIMIT_EXCEEDED');
      if (!name.trim() || !name.isWellFormed() || /\p{Cc}/u.test(name)) reject();
    }
    if (new Set(names).size !== names.length) reject();
    // Never expose identifiers, database notices, rows, references or totals.
    return { coverage: 'first_batch', observedCount: Math.min(names.length, size), limit: size, moreObserved };
  }
  return { profile, rootTool, command, project };
}

module.exports = { size, reader, record, list, reject };
