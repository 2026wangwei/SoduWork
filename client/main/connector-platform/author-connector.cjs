'use strict';

// Installed as an offline Studio script. The host always re-reads the artifact
// and applies its own schema, identity, policy and consent checks.
const fs = require('node:fs');
const path = require('node:path');
const { byteLimit, parse, allowedKey, contentProblem, privateField } = require('./declaration-data.cjs');
const openapi = require('./author-openapi.cjs');
const mcp = require('./author-mcp.cjs');

const refusal = code => ({ ok: false, enabled: false, code });
const publicErrors = new Set(['AUTH_UNSUPPORTED', 'SOURCE_UNSUPPORTED', 'OPERATION_UNSUPPORTED',
  'INPUT_UNSUPPORTED', 'OUTPUT_UNSUPPORTED', 'LIMIT_EXCEEDED']);
const record = value => !!value && typeof value === 'object' && !Array.isArray(value);
const field = value => typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(value) && allowedKey(value);
const id = value => typeof value === 'string' && value.length <= 96 && /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/.test(value);
const version = value => typeof value === 'string' && value.length <= 48 &&
  /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(value);
const text = (value, limit) => typeof value === 'string' && value.length <= limit && /\S/.test(value);
const list = (values, limit, item) => Array.isArray(values) && values.length > 0 && values.length <= limit &&
  new Set(values).size === values.length && values.every(item);

const required = ['id', 'version', 'tool', 'capability', 'purpose', 'authNeeds', 'key', 'expose'];
function checkPlan(plan, rest) {
  const keys = rest ? [...required, 'terms', 'maxItemsFrom'] : [...required, 'terms'];
  if (!record(plan) || !Object.keys(plan).every(k => keys.includes(k))) return 'PLAN_INVALID';
  const { tool, capability, purpose, terms, authNeeds, key, expose, maxItemsFrom } = plan;
  if (!Array.isArray(authNeeds) || authNeeds.length !== 1 || authNeeds[0] !== 'personalKey') return 'AUTH_UNSUPPORTED';
  if (!id(plan.id) || !version(plan.version) || !field(tool) || !id(capability) || !text(purpose, 160) ||
      (terms !== undefined && !list(terms, 12, term => text(term, 48))) || !field(key) ||
      !list(expose, 32, field) || expose.includes(key) || (rest && !field(maxItemsFrom))) return 'PLAN_INVALID';
  return contentProblem(plan);
}

function compile(sourceBytes, planBytes) {
  let source, plan;
  try {
    source = parse(sourceBytes);
    plan = parse(planBytes);
  } catch (error) {
    return { report: refusal(error instanceof RangeError ? 'LIMIT_EXCEEDED' : 'INVALID_JSON') };
  }
  if (!record(source)) return { report: refusal('SOURCE_UNSUPPORTED') };
  const rest = Object.hasOwn(source, 'openapi');
  const toolSource = Object.hasOwn(source, 'name') || Object.hasOwn(source, 'tools');
  if (rest === toolSource) return { report: refusal('SOURCE_UNSUPPORTED') };
  if (record(plan) && Object.hasOwn(plan, 'operations')) return compileSelection(source, plan, rest);
  return compileOne(source, plan, rest);
}

// Only explicit, independent reads can share a personal draft. Never infer
// relationships, copy all operations or leave a partial file on failure.
function compileSelection(source, plan, rest) {
  const { id, version, authNeeds, operations } = plan;
  if (Object.keys(plan).sort().join(',') !== 'authNeeds,id,operations,version' ||
      !Array.isArray(operations) || operations.length < 2 || operations.length > 16)
    return { report: refusal('PLAN_INVALID') };
  const names = new Set();
  let merged;
  for (const [step, operation] of operations.entries()) {
    if (!record(operation) || ['id', 'version', 'authNeeds'].some(k => Object.hasOwn(operation, k)) ||
        names.has(operation.tool)) return { report: { ...refusal('PLAN_INVALID'), step } };
    const result = compileOne(source, { id, version, authNeeds, ...operation }, rest);
    if (!result.spec) return { report: { ...result.report, step } };
    names.add(operation.tool);
    if (!merged) merged = result;
    else {
      merged.spec.tools.push(result.spec.tools[0]);
      (merged.spec.capabilities[operation.capability] ??= []).push(operation.tool);
    }
  }
  if (Buffer.byteLength(JSON.stringify(merged.spec, null, 2) + '\n') > byteLimit)
    return { report: refusal('LIMIT_EXCEEDED') };
  return { spec: merged.spec, report: { ...merged.report, tools: names.size, requiresSeparateApproval: true } };
}

function compileOne(source, plan, rest) {
  const problem = checkPlan(plan, rest);
  if (problem) return { report: refusal(problem) };

  const { id, version, capability, tool: name, purpose, terms, authNeeds, key, expose } = plan;
  const driver = rest ? 'rest.http/1' : 'mcp.http/1';
  let projection;
  try {
    projection = (rest ? openapi : mcp).project(source, plan);
  } catch (error) {
    return { report: refusal(publicErrors.has(error.message) ? error.message : 'SOURCE_UNSUPPORTED') };
  }
  const { inputs, http, output } = projection;
  const { fields, items } = output;
  const columns = Object.keys(fields);
  if (!field(items) || columns.length > 48 || !columns.every(field) ||
      !Object.hasOwn(fields, key) || !fields[key].required || !['integer', 'string'].includes(fields[key].type) ||
      expose.some(column => !Object.hasOwn(fields, column))) return { report: refusal('OUTPUT_UNSUPPORTED') };
  const args = Object.keys(inputs);
  if (args.length > 16 || !args.every(field)) return { report: refusal('INPUT_UNSUPPORTED') };
  const identifiers = [id, capability, name, items, ...columns, ...args, ...(http?.path.split('/') || [])];
  if (identifiers.some(value => privateField(value.replace(/[.-]/g, '')))) return { report: refusal('PRIVATE_DATA') };
  const tool = { name, purpose, ...(terms ? { terms } : {}), access: 'read', inputs, ...(rest ? { http } : {}), output };
  const spec = { apiVersion: 'soduwork.connector/v1alpha1', kind: 'Connector', id, version, driver,
    authNeeds, capabilities: { [capability]: [name] }, tools: [tool] };
  // Never scan unbounded third-party prose or copy descriptions into the draft.
  const blocked = contentProblem(spec);
  if (blocked) return { report: refusal(blocked) };
  return { spec, report: { ok: true, enabled: false, stage: 'draft', driver,
    requires: ['hostPreflight', 'independentReview', 'consent'] } };
}

function read(file) {
  if (path.extname(file).toLowerCase() !== '.json') throw Error();
  const before = fs.lstatSync(file);
  if (!before.isFile() || before.nlink !== 1) throw Error();
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.dev !== before.dev || stat.ino !== before.ino) throw Error();
    if (stat.size > byteLimit) throw new RangeError();
    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const n = fs.readSync(fd, bytes, offset, bytes.length - offset);
      if (!n) break;
      offset += n;
    }
    if (offset !== stat.size || fs.fstatSync(fd).ctimeMs !== stat.ctimeMs) throw Error();
    return bytes.subarray(0, offset);
  } finally {
    fs.closeSync(fd);
  }
}

// A fresh directory prevents mixing an earlier legacy config and this draft.
// Never accept the output location from the document, plan or CLI arguments.
function publish(spec) {
  try { fs.mkdirSync('outputs', { mode: 0o700 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  if (!fs.lstatSync('outputs').isDirectory()) throw Error();
  const folder = path.join('outputs', 'connector-v1');
  fs.mkdirSync(folder, { mode: 0o700 });
  fs.writeFileSync(path.join(folder, 'connector.json'), JSON.stringify(spec, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
}

function run(args) {
  if (args.length === 1 && args[0] === '--help') return { ok: true, enabled: false,
    usage: 'author-connector.cjs [--check] source.json plan.json',
    required, optional: ['terms'], multiple: { shared: ['id', 'version', 'authNeeds'],
      operations: '2-16 independent plans without shared fields. No implicit links or grants.' }, openapiOnlyRequired: ['maxItemsFrom'], authNeeds: ['personalKey'],
    fields: { id: 'lowercase dotted id', version: 'major.minor.patch', capability: 'lowercase dotted id',
      tool: 'exact operationId or MCP tool name', purpose: '1-160 characters', terms: '1-12 search terms',
      key: 'required string or integer record key', expose: '1-32 visible columns excluding the key',
      maxItemsFrom: 'positive integer query parameter that limits the row count' },
    output: 'outputs/connector-v1/connector.json' };
  const check = args[0] === '--check';
  const paths = check ? args.slice(1) : args;
  if (paths.length !== 2) return refusal('USAGE');
  let source, plan;
  try {
    source = read(paths[0]);
    plan = read(paths[1]);
  } catch (error) {
    return refusal(error instanceof RangeError ? 'LIMIT_EXCEEDED' : 'INPUT_UNAVAILABLE');
  }
  const { spec, report } = compile(source, plan);
  if (spec && !check) {
    try { publish(spec); }
    catch { return refusal('OUTPUT_UNAVAILABLE'); }
  }
  return report;
}

if (require.main === module) {
  const report = run(process.argv.slice(2));
  process.stdout.write(JSON.stringify(report) + '\n');
  if (!report.ok) process.exitCode = 1;
}
module.exports = { compile, read, publish };
