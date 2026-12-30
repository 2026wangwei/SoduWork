'use strict';

// Inputs are preflighted v1alpha1 JSON. Match the host's definition identity:
// object order is immaterial, array order matters, and -0 serializes as 0.
function same(left, right) {
  if (left === right) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object' ||
      Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length &&
    keys.every(key => Object.hasOwn(right, key) && same(left[key], right[key]));
}

function newer(previous, proposed) {
  const a = previous.split('.').map(BigInt);
  const b = proposed.split('.').map(BigInt);
  for (let i = 0; i < a.length; i++) {
    if (b[i] !== a[i]) return b[i] > a[i];
  }
  return false;
}

function index(spec) {
  const owners = new Map();
  for (const [id, names] of Object.entries(spec.capabilities)) {
    for (const name of names) owners.set(name, id);
  }
  return new Map(spec.tools.map((tool, position) => [tool.name,
    { tool, position, capability: owners.get(tool.name) }]));
}

function toolChanges(previous, proposed, changes) {
  const a = previous.tool, b = proposed.tool;
  const left = a.output, right = b.output;
  const add = code => changes.push({ code, before: previous.position, after: proposed.position });
  if (previous.capability !== proposed.capability) add('CAPABILITY_REMAPPED');
  if (!same(a.inputs, b.inputs)) add('INPUTS_CHANGED');
  if (!same(a.http, b.http)) add('HTTP_CHANGED');
  if (left.items !== right.items || left.key !== right.key || !same(left.fields, right.fields)) add('OUTPUT_CHANGED');
  if (!same(left.expose, right.expose)) {
    const added = right.expose.some(key => !left.expose.includes(key));
    const removed = left.expose.some(key => !right.expose.includes(key));
    if (added) add('EXPOSURE_ADDED');
    if (removed) add('EXPOSURE_REMOVED');
    if (!added && !removed) add('EXPOSURE_REORDERED');
  }
  if (left.maxItemsFrom !== right.maxItemsFrom || !same(left.checks, right.checks)) add('CONSTRAINTS_CHANGED');
  if (!same(left.links, right.links)) add('LINKS_CHANGED');
  if (a.purpose !== b.purpose || !same(a.terms, b.terms)) add('DESCRIPTION_CHANGED');
}

// Report only fixed categories and zero-based tool positions. A rename removes
// one tool and adds another. Matching by position would conflate their grants.
function compare(before, after) {
  if (before.id !== after.id) return { ok: false, code: 'ID_MISMATCH' };
  if (same(before, after)) return { ok: true, changed: false, changes: [] };
  if (!newer(before.version, after.version)) return { ok: false, code: 'VERSION_NOT_INCREASED' };

  const changes = [{ code: 'VERSION_CHANGED' }];
  if (before.driver !== after.driver) changes.push({ code: 'DRIVER_CHANGED' });
  if (!same(before.authNeeds, after.authNeeds)) changes.push({ code: 'AUTH_CHANGED' });
  if (!same(before.capabilities, after.capabilities)) changes.push({ code: 'CAPABILITIES_CHANGED' });

  const old = index(before), current = index(after);
  const retained = (a, b) => [...a.keys()].filter(name => b.has(name));
  if (!same(retained(old, current), retained(current, old))) changes.push({ code: 'TOOL_ORDER_CHANGED' });
  for (const [name, previous] of old) {
    const proposed = current.get(name);
    if (proposed) toolChanges(previous, proposed, changes);
    else changes.push({ code: 'TOOL_REMOVED', before: previous.position });
  }
  for (const [name, proposed] of current) {
    if (!old.has(name)) changes.push({ code: 'TOOL_ADDED', after: proposed.position });
  }
  return { ok: true, changed: true, changes };
}

module.exports = { compare };
