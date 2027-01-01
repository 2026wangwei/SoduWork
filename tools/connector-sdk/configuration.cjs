'use strict';

const { types } = require('node:util');
const { ConnectorError } = require('../connector-runtime/index.cjs');
const definitions = require('./fields');

function describeConnection(driver) {
  if (typeof driver !== 'string' || !Object.hasOwn(definitions, driver)) throw new ConnectorError('INVALID_REQUEST');
  const fields = definitions[driver].map(field => {
    const { key, required, secret, pattern } = field;
    const type = field.type === 'boolean' || pattern === '^(true|false)$' ? 'boolean' : 'string';
    const result = { key, required, secret, type };
    if (pattern) result.pattern = pattern;
    if (!secret && Object.hasOwn(field, 'default')) result.default = field.default;
    return result;
  });
  return { driver, fields };
}

// Match the Python configuration boundary. Never coerce caller objects, trim
// credentials, probe SQLite paths, resolve hosts or return unrecognized keys.
function validValue(field, value) {
  if (typeof value !== 'string' || value.length > 32768 || !value.isWellFormed() ||
      [...value].length > 16384 || /[\x00-\x1f\x7f]/u.test(value)) return false;
  if (!value) return true;
  // Python and JS disagree about U+0085 and U+FEFF in \S. Match Python for
  // the username patterns. ASCII controls were already rejected above.
  if (field.pattern && !new RegExp(field.pattern.replaceAll('\\S', '\\P{White_Space}'), 'u').test(value)) return false;
  if (field.key.endsWith('_PORT')) return Number(value) >= 1 && Number(value) <= 65535;
  if (field.key.endsWith('_URL')) {
    const port = /:([0-9]+)$/.exec(value);
    return !port || (Number(port[1]) >= 1 && Number(port[1]) <= 65535);
  }
  return true;
}

function validateConfig(driver, env) {
  const { fields } = describeConnection(driver);
  if (!env || typeof env !== 'object' || types.isProxy(env) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(env))) throw new ConnectorError('INVALID_REQUEST');

  const missing = [], invalid = [], values = Object.create(null);
  const keys = new Set(fields.map(field => field.key));
  if (Reflect.ownKeys(env).some(key => !keys.has(key))) invalid.push({ field: null, code: 'UNKNOWN_FIELD' });
  for (const field of fields) {
    const property = Object.getOwnPropertyDescriptor(env, field.key);
    if (property && (!property.enumerable || !Object.hasOwn(property, 'value'))) {
      invalid.push({ field: field.key, code: 'INVALID_VALUE' });
      continue;
    }
    const value = property ? property.value : '';
    if (!validValue(field, value)) {
      invalid.push({ field: field.key, code: 'INVALID_VALUE' });
      continue;
    }
    values[field.key] = value || field.default || '';
    if (field.required && !values[field.key]) missing.push(field.key);
  }

  // Only ask for a paired credential after the caller chose that method.
  function needs(key, paired) {
    if (values[key] && values[paired] === '') missing.push(paired);
  }
  function conflict(...names) {
    for (const field of names) invalid.push({ field, code: 'CONFLICT' });
  }
  if (values.LOCAL_TLS === 'true' && values.DISABLE_TLS === 'true') conflict('LOCAL_TLS', 'DISABLE_TLS');
  if (driver === 'redis') needs('REDIS_USER', 'REDIS_PASSWORD');
  if (driver === 'mongodb') {
    needs('MONGO_USER', 'MONGO_PASSWORD');
    needs('MONGO_PASSWORD', 'MONGO_USER');
    if (values.MONGO_SRV === 'true' && values.MONGO_HOST && /^(?:localhost|::1|[0-9.]+)$/i.test(values.MONGO_HOST))
      invalid.push({ field: 'MONGO_HOST', code: 'INVALID_VALUE' });
    if (values.MONGO_SRV === 'true' && values.MONGO_PORT &&
        values.MONGO_PORT !== fields.find(field => field.key === 'MONGO_PORT').default)
      conflict('MONGO_SRV', 'MONGO_PORT');
  }
  if (driver === 'elasticsearch') {
    const basic = ['ES_USERNAME', 'ES_PASSWORD'].filter(key => values[key]);
    if (values.ES_API_KEY && basic.length) conflict('ES_API_KEY', ...basic);
    else needs('ES_PASSWORD', 'ES_USERNAME');
  }
  return { ok: !missing.length && !invalid.length, missing, invalid };
}

module.exports = { describeConnection, validateConfig };
