'use strict';

const { isProxy } = require('node:util').types;
const { contentProblem } = require('./declaration.cjs');

const maxDepth = 16;
const maxTextUnits = 1024;

function fail(code) {
  throw Object.assign(Error(code), { code });
}

function record(value) {
  if (!value || typeof value !== 'object' || isProxy(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

// Require plain JSON data. Do not invoke a getter, iterator or toJSON hook.
function property(value, name, error) {
  const field = Object.getOwnPropertyDescriptor(value, name);
  if (!field?.enumerable || !Object.hasOwn(field, 'value')) fail(error);
  return field.value;
}

function visible(output, fields) {
  if (!Array.isArray(fields)) fail('SCOPE_DENIED');
  const allowed = output.expose.filter(name => name !== output.key && fields.includes(name));
  if (!allowed.length) fail('SCOPE_DENIED');
  return allowed;
}

function schema(source, names) {
  const properties = {};
  const required = [];
  for (const name of names) {
    const { type, selection, minimum, maximum, required: mandatory } = source[name];
    if (mandatory) required.push(name);
    if (selection) {
      const oneOf = selection.values.map(({ value, label }) => ({ const: value, title: label }));
      properties[name] = { type: 'array', minItems: 1, maxItems: oneOf.length, uniqueItems: true, items: { oneOf } };
    } else if (type === 'numberOrString') {
      properties[name] = { anyOf: [{ type: 'number' }, { type: 'string' }] };
    } else {
      properties[name] = minimum === undefined ? { type } : { type, minimum, maximum };
    }
  }
  return { type: 'object', properties, required, additionalProperties: false };
}

// Only describe per-row business data. The host owns references and paging.
function describe({ inputs, output }, fields, links = []) {
  const names = Object.keys(inputs);
  const refInput = names.find(name => inputs[name].fromRef);
  return {
    inputSchema: schema(inputs, names.filter(name => name !== refInput)),
    outputSchema: schema(output.fields, visible(output, fields)),
    effect: 'read',
    ...(refInput ? { refInput } : {}),
    links: (output.links || []).filter(link =>
      links.some(item => item.tool === link.tool && item.parameter === link.parameter))
      .map(({ tool, parameter }) => ({ tool, parameter })),
  };
}

function scalar(type, value) {
  if (typeof value === 'string') return (type === 'string' || type === 'numberOrString') && value.isWellFormed();
  if (type === 'boolean') return typeof value === 'boolean';
  if (!Number.isFinite(value) || Object.is(value, -0)) return false;
  if (type === 'integer') return Number.isSafeInteger(value);
  return (type === 'number' || type === 'numberOrString') && (!Number.isInteger(value) || Number.isSafeInteger(value));
}

function objectId(value) {
  return typeof value === 'string' ? Boolean(value.trim()) : Number.isSafeInteger(value);
}

// Keep scans bounded even if a driver returns one giant text field. The driver
// must separately check reflection of the actual credentials it injected.
function screen(value, error, checked) {
  if (typeof value !== 'string') return;
  if (value.length > maxTextUnits) fail('LIMIT_EXCEEDED');
  if (contentProblem(value, checked)) fail(error);
}

function encode(selection, value, managed) {
  const invalid = 'INVALID_ARGUMENT';
  if (isProxy(value) || !Array.isArray(value) || !value.length || value.length > selection.values.length ||
      Reflect.ownKeys(value).length !== value.length + 1) fail(invalid);
  const values = new Set();
  for (let i = 0; i < value.length; i++) {
    const item = property(value, i, invalid);
    if (values.has(item) || !selection.values.some(choice => item === choice.value)) fail(invalid);
    values.add(item);
  }
  return managed ? Object.freeze([...values]) : [...values].join(',');
}

// Managed calls carry a separate opaque reference. Only the Hub can
// resolve the underlying object key and encode a selection for the wire.
function argumentsFor({ inputs }, args, objectKey, managed = false) {
  const invalid = 'INVALID_ARGUMENT';
  if (!record(args)) fail(invalid);
  const refInput = Object.keys(inputs).find(name => inputs[name].fromRef);
  if (refInput && objectKey === undefined) fail('REF_REQUIRED');
  if (refInput ? Object.hasOwn(args, refInput) : objectKey !== undefined) fail('REF_CONFLICT');
  if (Reflect.ownKeys(args).some(key => !Object.hasOwn(inputs, key))) fail(invalid);
  const result = {};
  for (const [name, field] of Object.entries(inputs)) {
    if (!field.fromRef && !Object.hasOwn(args, name)) {
      if (field.required) fail(invalid);
      continue;
    }
    if (managed && field.fromRef) continue;
    const value = field.fromRef ? objectKey : property(args, name, invalid);
    if (field.selection) {
      result[name] = encode(field.selection, value, managed);
      continue;
    }
    if (!scalar(field.type, value) || (field.fromRef && !objectId(value)) ||
        (field.minimum !== undefined && (value < field.minimum || value > field.maximum))) fail(invalid);
    screen(value, invalid);
    result[name] = value;
  }
  // The post-dispatch checks must use exactly the arguments that were sent.
  return Object.freeze(result);
}

// Bound the complete decoded document, including unprojected fields. Drivers
// must also cap wire bytes before parsing. Count compact UTF-8 JSON in place.
function checkSize(raw, budget) {
  const mismatch = 'RESULT_MISMATCH';
  function consume(size) {
    budget -= size;
    if (budget < 0) fail('LIMIT_EXCEEDED');
  }
  function visit(value, depth) {
    if (value === null || typeof value === 'boolean' || Number.isFinite(value) || typeof value === 'string') {
      if (typeof value === 'string' && value.length > budget) fail('LIMIT_EXCEEDED');
      return consume(Buffer.byteLength(JSON.stringify(value)));
    }
    if (isProxy(value) || (!Array.isArray(value) && !record(value))) fail(mismatch);
    if (depth >= maxDepth) fail('LIMIT_EXCEEDED');
    consume(2);
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype) fail(mismatch);
      consume(Math.max(0, value.length - 1));
      if (Reflect.ownKeys(value).length !== value.length + 1) fail(mismatch);
      for (let i = 0; i < value.length; i++) visit(property(value, i, mismatch), depth + 1);
    } else {
      const keys = Reflect.ownKeys(value);
      consume(Math.max(0, keys.length - 1));
      for (const key of keys) {
        if (typeof key !== 'string') fail(mismatch);
        visit(key, depth);
        consume(1);
        visit(property(value, key, mismatch), depth + 1);
      }
    }
  }
  visit(raw, 0);
}

function project({ output, http }, fields, upstreamArgs, raw, { maxRows = 100, maxBytes = 1048576 } = {}) {
  const allowed = visible(output, fields);
  const mismatch = 'RESULT_MISMATCH';
  const drift = http ? 'SCHEMA_CHANGED' : mismatch;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || !Number.isSafeInteger(maxRows) || maxRows < 1)
    fail('LIMIT_EXCEEDED');
  checkSize(raw, maxBytes);
  if (!record(raw) || (output.items && !Object.hasOwn(raw, output.items))) fail(drift);
  const rows = output.items ? raw[output.items] : [raw];
  if (!Array.isArray(rows)) fail(drift);
  if (rows.length > maxRows) fail('LIMIT_EXCEEDED');
  if (output.maxItemsFrom) {
    const limit = upstreamArgs[output.maxItemsFrom];
    if (!Number.isSafeInteger(limit) || limit < 1) fail(mismatch);
    if (rows.length > limit) fail('LIMIT_EXCEEDED');
  }

  const filters = [];
  for (const { scope, field, input } of output.checks || []) {
    if (scope === 'root') {
      if (!Object.hasOwn(raw, field) || raw[field] !== upstreamArgs[input]) fail(mismatch);
    } else if (Object.hasOwn(upstreamArgs, input)) {
      filters.push({ field, values: new Set(upstreamArgs[input].split(',')) });
    }
  }

  const seen = new Set();
  const checked = new Set();
  const declared = Object.entries(output.fields);
  const result = [];
  for (const row of rows) {
    if (!record(row)) fail(drift);
    for (const [name, field] of declared) {
      if (Object.hasOwn(row, name) ? !scalar(field.type, row[name]) : field.required) fail(drift);
    }
    for (const { field, values } of filters) {
      if (!Object.hasOwn(row, field) || !values.has(row[field])) fail(mismatch);
    }
    const data = {};
    for (const name of allowed) {
      if (!Object.hasOwn(row, name)) continue;
      screen(row[name], mismatch, checked);
      data[name] = row[name];
    }
    if (output.key) {
      const key = row[output.key];
      if (!objectId(key) || seen.has(key)) fail(mismatch);
      screen(key, mismatch, checked);
      seen.add(key);
      result.push({ data, key });
    } else {
      result.push({ data });
    }
  }
  return result;
}

// Hub pages have already undergone resource checks. Never accept a raw
// business key, hidden field, extra relation or unreviewed row shape here.
function projected({ output }, fields, page, maxRows, linked, args) {
  const mismatch = 'RESULT_MISMATCH';
  const allowed = visible(output, fields);
  const keys = new Set();
  if (!record(page) || Object.keys(page).length !== 2 || !Array.isArray(page.rows) ||
      page.rows.length > maxRows || (!output.items && page.rows.length !== 1)) fail(mismatch);
  const anchored = linked && output.key;
  const anchors = new Set();
  const rowSize = 1 + (output.key ? 1 : 0) + (anchored ? 1 : 0);
  return page.rows.map(item => {
    if (!record(item) || Object.keys(item).length !== rowSize ||
        !record(item.data) || Object.keys(item.data).length !== allowed.length) fail(mismatch);
    if (output.key) {
      if (typeof item.ref !== 'string' || !/^[A-Za-z0-9_-]{24,128}$/.test(item.ref) || keys.has(item.ref)) fail(mismatch);
      keys.add(item.ref);
    }
    if (anchored) {
      if (typeof item.anchor !== 'string' || !/^[a-f0-9]{64}$/.test(item.anchor) || anchors.has(item.anchor)) fail(mismatch);
      anchors.add(item.anchor);
    }
    const data = {};
    for (const field of allowed) {
      const value = property(item.data, field, mismatch);
      if (!scalar(output.fields[field].type, value)) fail(mismatch);
      screen(value, mismatch);
      data[field] = value;
    }
    for (const check of output.checks || []) {
      if (check.scope === 'row' && Object.hasOwn(args, check.input) && Object.hasOwn(data, check.field) &&
          !args[check.input].includes(data[check.field])) fail(mismatch);
    }
    return { data, key: item.ref, anchor: item.anchor };
  });
}

module.exports = { describe, argumentsFor, project, projected };
