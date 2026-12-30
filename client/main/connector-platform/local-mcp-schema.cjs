'use strict';

// The local reader accepts one flat input object and one named array of
// scalar records. Never compile a schema or follow a reference from a peer.
const identifier = name => typeof name === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name);
const sensitive = /password|passwd|privatekey|apikey|accesskey|secret|cookie|credential|authorization|token|sessionid|connectionstring|mcpkey|^jwt$|^pwd$/i;
const privateName = value => sensitive.test(value.replace(/[^A-Za-z0-9]/g, ''));
const validSuffix = suffix => typeof suffix === 'string' && suffix.length > 0 && suffix.length <= 128 &&
  !/[^!#$%&'*+.^_`|~0-9A-Za-z-]/.test(suffix) && !privateName(suffix);
const isScalar = type => ['string', 'integer', 'boolean'].includes(type);
const integer = value => Number.isSafeInteger(value) && !Object.is(value, -0);
const object = value => !!value && typeof value === 'object' && !Array.isArray(value);
const keys = (value, allowed) => object(value) && Object.keys(value).every(key => allowed.includes(key));
const same = (values, expected) => Array.isArray(values) && values.length === expected.length &&
  new Set(values).size === values.length && values.every(value => expected.includes(value));

function scalar(type, value) {
  if (type === 'integer') return integer(value);
  return type === 'string' ? typeof value === 'string' && value.isWellFormed() : type === 'boolean' && typeof value === 'boolean';
}

function base(schema, type, allowed, root = false) {
  return keys(schema, ['type', 'title', 'description', ...allowed, ...(root ? ['$schema'] : [])]) &&
    schema.type === type && (!Object.hasOwn(schema, '$schema') ||
      schema.$schema === 'https://json-schema.org/draft/2020-12/schema') &&
    ['title', 'description'].every(key => !Object.hasOwn(schema, key) || typeof schema[key] === 'string');
}

function bounds(schema, min, max, floor = 0) {
  const low = Object.hasOwn(schema, min) ? schema[min] : floor;
  const high = Object.hasOwn(schema, max) ? schema[max] : Number.MAX_SAFE_INTEGER;
  return integer(low) && integer(high) && floor <= low && low <= high;
}

function property(schema, type, suffix) {
  const allowed = ['enum'];
  if (type === 'integer') allowed.push('minimum', 'maximum');
  if (type === 'string') allowed.push('minLength', 'maxLength');
  if (suffix) allowed.push('x-mcp-header');
  if (!base(schema, type, allowed) || schema['x-mcp-header'] !== suffix) return false;
  if (Object.hasOwn(schema, 'enum')) {
    const choices = schema.enum;
    if (!Array.isArray(choices) || !choices.length || choices.length > 256 || new Set(choices).size !== choices.length ||
        !choices.every(choice => scalar(type, choice))) return false;
  }
  if (type === 'integer') return bounds(schema, 'minimum', 'maximum', Number.MIN_SAFE_INTEGER);
  return type === 'boolean' || bounds(schema, 'minLength', 'maxLength');
}

function shape(schema, fields, required, root) {
  if (!base(schema, 'object', ['properties', 'required', 'additionalProperties'], root) ||
      (Object.hasOwn(schema, 'additionalProperties') && schema.additionalProperties !== false)) return false;
  const props = Object.hasOwn(schema, 'properties') ? schema.properties : {};
  return object(props) && same(Object.keys(props), fields) &&
    same(Object.hasOwn(schema, 'required') ? schema.required : [], required);
}

function record(schema, fields, mirrors, root) {
  const names = Object.keys(fields);
  return shape(schema, names, names.filter(name => fields[name].required), root) &&
    names.every(name => property(schema.properties[name], fields[name].type, mirrors?.get(name)));
}

function matchesInput(inputs, inputSchema, mirrors) {
  const expected = new Map(mirrors.map(item => [item.path[0], item.suffix]));
  return record(inputSchema, inputs, expected, true);
}

function matchesOutput(output, outputSchema) {
  const name = output.items;
  if (!shape(outputSchema, [name], [name], true)) return false;
  const array = outputSchema.properties[name];
  return base(array, 'array', ['items', 'minItems', 'maxItems']) && bounds(array, 'minItems', 'maxItems') &&
    record(array.items, output.fields, undefined, false);
}

function matches({ inputs, output }, { inputSchema, outputSchema }, mirrors) {
  return matchesInput(inputs, inputSchema, mirrors) && matchesOutput(output, outputSchema);
}

function between(value, lower, upper) {
  return (lower === undefined || value >= lower) && (upper === undefined || value <= upper);
}

function accepts(schema, value) {
  if (!scalar(schema.type, value) || (schema.enum && !schema.enum.includes(value))) return false;
  if (schema.type === 'integer') return between(value, schema.minimum, schema.maximum);
  if (schema.type !== 'string') return true;
  // JSON Schema string bounds count Unicode code points.
  if (schema.minLength === undefined && schema.maxLength === undefined) return true;
  let length = 0;
  for (const _ of value) length++;
  return between(length, schema.minLength, schema.maxLength);
}

function validRecord(schema, data) {
  return object(data) && (schema.required || []).every(name => Object.hasOwn(data, name)) &&
    Object.entries(data).every(([name, value]) => Object.hasOwn(schema.properties, name) && accepts(schema.properties[name], value));
}

function validOutput(schema, name, data) {
  if (!object(data) || !Object.hasOwn(data, name) || Object.keys(data).length !== 1) return false;
  const array = schema.properties[name], rows = data[name];
  return Array.isArray(rows) && rows.length <= 100 && between(rows.length, array.minItems, array.maxItems) &&
    rows.every(row => validRecord(array.items, row));
}

module.exports = { identifier, privateName, validSuffix, isScalar, object, keys,
  matchesInput, matchesOutput, matches, validRecord, validOutput };
