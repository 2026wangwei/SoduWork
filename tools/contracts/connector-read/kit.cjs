'use strict';

// The author and the host use the same bytes, schemas and projection rules.
// An author report is advisory. It is never an input to the installer or a grant.
const fs = require('node:fs');
const { dependency, sidecar } = require('../../../client/main/connector-platform/connection-reference.cjs');
const { preflight, parse } = require('../../../client/main/connector-platform/declaration.cjs');
const { compile, read: readFile, publish } = require('../../../client/main/connector-platform/author-connector.cjs');
const mcp = require('../../../client/main/connector-platform/local-mcp.cjs');
const { evidence } = require('./mcp-evidence.cjs');
const { replay } = require('./kit-replay.cjs');
const { compare } = require('../../../client/main/connector-platform/declaration-changes.cjs');

const outputFolder = 'outputs/connector-v1';
const commands = {
  'browser-draft': 'plan.json',
  'browser-check': 'connector.json',
  'browser-diff': 'previous.json next.json',
  'browser-replay': 'connector.json',
  generate: 'source.json plan.json',
  'managed-draft': 'catalog.json plan.json',
  'managed-prepare': 'catalog.json plan.json cases.json',
  'managed-check': 'connector.json catalog.json [candidate.json]',
  'managed-template': 'connector.json catalog.json',
  check: 'connector.json',
  doctor: 'connector.json [desktop|standalone|managed]',
  reference: 'connector.json slot tool',
  'reference-check': 'connector.json reference.json expected-slot expected-tool',
  replay: 'connector.json cases.json',
  verify: 'connector.json cases.json source.json plan.json [input=HeaderSuffix ...]',
  diff: 'previous.json next.json',
};
const fail = (code, stage, extra) => ({ ok: false, stage, code, ...extra });
const encode = value => Buffer.from(JSON.stringify(value));

class SourceError extends Error {}
function read(file) {
  try { return readFile(file); }
  catch (error) { throw new SourceError(error instanceof RangeError ? 'LIMIT_EXCEEDED' : 'INPUT_UNAVAILABLE'); }
}

function declaration(bytes, input) {
  const checked = preflight(bytes);
  const { report, spec } = checked;
  if (!report.valid) return { problem: { ok: false, input, ...report } };
  if (!['rest.http/1', 'mcp.http/1'].includes(spec.driver))
    return { problem: fail('DRIVER_UNSUPPORTED', 'preflight', { input }) };
  return checked;
}

function generate(source, plan) {
  const { spec, report } = compile(source, plan);
  if (!spec) return { problem: fail(report.code, 'generate') };
  return declaration(encode(spec), 'generated');
}

// Inject a fixed in-memory peer into the real MCP driver. A replay that fits
// the portable declaration may still violate the catalog's bounds or enums.
async function verifyMcp(checked, source, cases, names) {
  const tools = checked.spec.tools;
  const catalog = parse(source);
  const verified = new Map();
  const pins = new Map(tools.map(tool => [tool.name, []]));
  for (const name of names) {
    if (tools.length === 1) pins.get(tools[0].name).push(name);
    else {
      const separator = name.indexOf('.');
      const target = pins.get(name.slice(0, separator));
      if (separator < 1 || !target) return fail('UNEXPECTED_MIRRORS', 'catalog');
      target.push(name.slice(separator + 1));
    }
  }
  for (const [step, tool] of tools.entries()) {
    const remote = catalog.tools ? catalog.tools.find(entry => entry.name === tool.name) : catalog;
    const result = evidence(checked, encode(remote), pins.get(tool.name));
    if (!result.valid) return fail(result.code, 'catalog', tools.length === 1 ? {} : { step });
    const { protocolVersion, toolDigest, mirrors } = result.mcp;
    verified.set(tool.name, { tool, remote, result, info: { protocolVersion, toolDigest, mirrorCount: mirrors.length } });
  }
  for (const [step, item] of cases.steps.entries()) {
    const { tool, remote, result, info: { protocolVersion } } = verified.get(item.tool);
    const post = ({ request }) => {
      const body = { resultType: 'complete', ttlMs: 0, cacheScope: 'private' };
      switch (request.method) {
        case 'server/discover':
          body.supportedVersions = [protocolVersion];
          body.capabilities = { tools: {} };
          break;
        case 'tools/list':
          body.tools = [remote];
          break;
        case 'tools/call':
          body.structuredContent = item.response;
          break;
        default: throw Error('UNSUPPORTED');
      }
      return { jsonrpc: '2.0', id: request.id, result: body };
    };
    try { await mcp.execute({ tool, mcp: result.mcp, args: item.args, post }); }
    catch (error) {
      const code = ['INVALID_ARGUMENT', 'LIMIT_EXCEEDED', 'RESULT_MISMATCH', 'SCHEMA_CHANGED'].includes(error.code)
        ? error.code : 'CATALOG_MISMATCH';
      return fail(code, 'catalog', { step });
    }
  }
  const summaries = [...verified.values()].map(entry => entry.info);
  return { ok: true, catalog: summaries.length === 1 ? summaries[0] : { records: summaries } };
}

async function exercise(checked, paths) {
  let cases;
  const bytes = read(paths[1]);
  try { cases = parse(bytes); }
  catch (error) { return fail(error instanceof RangeError ? 'LIMIT_EXCEEDED' : 'INVALID_JSON', 'cases'); }
  const result = replay(checked.spec, cases);
  if (!result.ok) return { ...result, stage: 'replay' };
  if (paths.length === 2) return { ...result, scope: 'declaration' };

  const source = read(paths[2]);
  const managed = checked.spec.driver === 'mcp.http/1' && checked.spec.authNeeds.includes('organizationHeader');
  const plan = read(paths[3]);
  const regenerated = managed ? require('./kit-managed.cjs').check('managed-draft', [source, plan], cases)
    : generate(source, plan);
  if (regenerated.problem) return regenerated.problem;
  if (regenerated.report.definition !== checked.report.definition) return fail('DEFINITION_MISMATCH', 'source');
  const verified = { ...result, scope: 'source' };
  if (managed) {
    if (paths.length !== 4) return fail('UNEXPECTED_MIRRORS', 'source');
    return { ...verified, scope: 'managed-plan', catalog: regenerated.catalog };
  }
  if (checked.spec.driver === 'rest.http/1') {
    return paths.length === 4 ? verified : fail('UNEXPECTED_MIRRORS', 'source');
  }
  const remote = await verifyMcp(checked, source, cases, paths.slice(4));
  return remote.ok ? { ...verified, catalog: remote.catalog } : remote;
}

// Only a request for one local read travels with a plugin or skill. Reuse
// the installed-package parser, including its byte and content limits.
const referenceFolder = 'outputs/reference-v1';
const referenceOutput = referenceFolder + '/' + sidecar;
function reference(summary, spec, paths) {
  const create = summary.command === 'reference';
  if (spec.authNeeds.length !== 1 || spec.authNeeds[0] !== 'personalKey')
    return fail('RECIPIENT_UNSUPPORTED', 'reference');
  const bytes = create ? encode({ version: 1, slot: paths[1], tool: paths[2], definition: summary.definition }) : read(paths[1]);
  let request;
  try { request = dependency(bytes); }
  catch { return fail('INVALID_REFERENCE', 'reference'); }
  if (request.definition !== summary.definition) return fail('DEFINITION_MISMATCH', 'reference');
  if (!create && (request.slot !== paths[2] || request.tool !== paths[3]))
    return fail('REFERENCE_MISMATCH', 'reference');
  const tool = spec.tools.find(item => item.name === request.tool);
  if (!tool || tool.access !== 'read' || (spec.driver === 'mcp.http/1' && !mcp.supportsTool(tool)))
    return fail('TOOL_UNSUPPORTED', 'reference');
  if (create) {
    try {
      try { fs.mkdirSync('outputs', { mode: 0o700 }); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
      if (!fs.lstatSync('outputs').isDirectory()) throw Error();
      fs.mkdirSync(referenceFolder, { mode: 0o700 });
      fs.mkdirSync(referenceFolder + '/references', { mode: 0o700 });
      fs.writeFileSync(referenceOutput, bytes, { flag: 'wx', mode: 0o600 });
    } catch { return fail('OUTPUT_UNAVAILABLE', 'publish'); }
  }
  return { ...summary, ...(create ? { output: referenceOutput } : {}), bindingRequired: true };
}

// Describe declaration compatibility only. No policy file, key, network or
// environment flag is consulted by an authoring command.
function doctor(summary, spec, target) {
  const personal = spec.authNeeds.length === 1 && spec.authNeeds[0] === 'personalKey';
  const rpc = spec.driver === 'mcp.http/1';
  const unsupported = rpc ? spec.tools.findIndex(tool => !mcp.supportsTool(tool)) : -1;
  let localProblem;
  if (!personal) localProblem = { code: 'AUTH_UNSUPPORTED' };
  else if (unsupported >= 0) localProblem = { code: 'TOOL_UNSUPPORTED', toolIndex: unsupported };
  const managedProblem = require('./kit-managed.cjs').profileProblem(spec);
  const describe = (problem, route, requires) => problem
    ? { compatible: false, ...problem } : { compatible: true, route, requires };
  const direct = ['target', 'personalKey', ...(rpc ? ['catalog', 'mirrors'] : [])];
  const hub = ['catalog', 'deploymentMapping', 'publication', 'organizationHeader', 'userOAuth'];
  const targets = {
    desktop: personal
      ? describe(localProblem, 'local', [...direct, ...(rpc ? ['localMcpEnabled'] : []), 'localPolicy', 'binding'])
      : describe(managedProblem, 'managed', [...hub, 'binding']),
    standalone: describe(localProblem, 'direct', direct),
    managed: describe(managedProblem, 'managed', hub),
  };
  const details = { scope: 'declaration', targets };
  if (target && !targets[target].compatible)
    return fail(targets[target].code, 'doctor', { ...details, target });
  if (!Object.values(targets).some(item => item.compatible)) return fail('NO_COMPATIBLE_TARGET', 'doctor', details);
  return { ...summary, ...details, stage: 'doctor', ...(target ? { target } : {}) };
}

function acceptsCount(command, count) {
  if (command === 'managed-prepare') return count === 3;
  if (command === 'doctor') return count === 1 || count === 2;
  if (command === 'verify') return count >= 4 && count <= 20;
  if (command === 'managed-check') return count === 2 || count === 3;
  return count === ({ check: 1, reference: 3, 'reference-check': 4 }[command] ?? 2);
}

function publicReport(result) {
  return { ...result, format: 'soduwork.connector-check/v1alpha1', enabled: false, reviewRequired: true };
}

// Validate one immutable set of inputs. Save only the projected declaration,
// an unsealed comparison worksheet and a report without synthetic responses.
function prepareManaged(summary, checked, [catalog, , input]) {
  let cases;
  try { cases = parse(input); }
  catch (error) { return fail(error instanceof RangeError ? 'LIMIT_EXCEEDED' : 'INVALID_JSON', 'cases'); }
  const replayed = replay(checked.spec, cases);
  if (!replayed.ok) return { ...replayed, stage: 'replay' };
  const profile = doctor(summary, checked.spec, 'managed');
  if (!profile.ok) return profile;
  const declaration = encode(checked.spec);
  const managed = require('./kit-managed.cjs');
  const worksheet = managed.check('managed-template', [declaration, catalog], cases);
  if (worksheet.problem) return worksheet.problem;
  const candidate = encode(worksheet.candidate);
  const comparison = managed.check('managed-check', [declaration, catalog, candidate]);
  if (comparison.problem) return comparison.problem;
  const folder = outputFolder;
  const report = publicReport({ ...profile, ...replayed, stage: 'prepare', scope: 'managed-plan',
    catalog: comparison.catalog, output: folder + '/connector.json' });
  const created = [];
  let ownsFolder = false;
  try {
    try { fs.mkdirSync('outputs', { mode: 0o700 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    if (!fs.lstatSync('outputs').isDirectory()) throw Error();
    fs.mkdirSync(folder, { mode: 0o700 });
    ownsFolder = true;
    // Write the only importable document last. Never replace an earlier kit.
    for (const [name, data] of [['candidate.json', candidate], ['report.json', encode(report)],
      ['connector.json', declaration]]) {
      const file = folder + '/' + name;
      const fd = fs.openSync(file, 'wx', 0o600);
      created.push(file);
      try { fs.writeFileSync(fd, data); } finally { fs.closeSync(fd); }
    }
    return report;
  } catch {
    for (const file of created) {
      try { fs.unlinkSync(file); } catch { /* Leave unrelated entries untouched. */ }
    }
    if (ownsFolder) {
      try { fs.rmdirSync(folder); } catch { /* Never remove a nonempty directory. */ }
    }
    return fail('OUTPUT_UNAVAILABLE', 'publish');
  }
}

async function run([command, ...paths]) {
  if (command === '--help' && !paths.length) return {
    ok: true, commands, output: outputFolder + '/connector.json',
    managedPrepare: {
      submitToHub: outputFolder + '/connector.json',
      offlineDiagnostics: outputFolder + '/report.json',
      comparisonOnly: outputFolder + '/candidate.json',
    },
  };
  if (!Object.hasOwn(commands, command)) return fail('USAGE', 'arguments');
  const count = paths.length;
  if (command.startsWith('browser-')) {
    if (count !== (command === 'browser-diff' ? 2 : 1)) return fail('USAGE', 'arguments');
    return { command, ...await require('./kit-browser.cjs').run(command, paths.map(read)) };
  }
  if (!acceptsCount(command, count)) return fail('USAGE', 'arguments');
  if (command === 'doctor' && count === 2 && !['desktop', 'standalone', 'managed'].includes(paths[1]))
    return fail('USAGE', 'arguments');
  let checked;
  const inputs = command.startsWith('managed-') && paths.map(read);
  if (command === 'managed-prepare') checked = require('./kit-managed.cjs').check('managed-draft', inputs.slice(0, 2));
  else if (inputs) checked = require('./kit-managed.cjs').check(command, inputs);
  else if (command === 'generate') checked = generate(read(paths[0]), read(paths[1]));
  else checked = declaration(read(paths[0]), command === 'diff' ? 'previous' : 'connector');
  if (checked.problem) return checked.problem;
  const { report, configuration, spec } = checked;
  const summary = { ok: true, command, stage: report.stage, code: report.code, definition: report.definition,
    requiredCapability: report.requiredCapability, driver: spec.driver, configuration, tools: spec.tools.length };
  if (command === 'managed-prepare') return prepareManaged(summary, checked, inputs);
  if (command === 'doctor') return doctor(summary, spec, paths[1]);
  if (command === 'reference' || command === 'reference-check') return reference(summary, spec, paths);
  if (checked.catalog) summary.catalog = checked.catalog;
  if (command === 'managed-template') return { ...summary, candidate: checked.candidate };
  if (command === 'check' || command === 'managed-check') return summary;
  if (command === 'generate' || command === 'managed-draft') {
    try { publish(spec); }
    catch { return fail('OUTPUT_UNAVAILABLE', 'publish'); }
    return summary;
  }
  if (command === 'diff') {
    const next = declaration(read(paths[1]), 'next');
    if (next.problem) return next.problem;
    const diff = compare(spec, next.spec);
    if (!diff.ok) return { ...diff, stage: 'diff' };
    return { ...summary, ...diff, nextDefinition: next.report.definition, nextConfiguration: next.configuration,
      nextDriver: next.spec.driver, nextTools: next.spec.tools.length };
  }
  const result = await exercise(checked, paths);
  return result.ok ? { ...summary, ...result } : result;
}

async function main(args) {
  let result;
  try { result = await run(args); }
  catch (error) {
    result = error instanceof SourceError ? fail(error.message, 'input') : fail('CHECK_UNAVAILABLE', 'internal');
  }
  const report = publicReport(result);
  process.stdout.write(JSON.stringify(report) + '\n');
  if (!result.ok) process.exitCode = 1;
}

module.exports = { main };
if (require.main === module) main(process.argv.slice(2));
