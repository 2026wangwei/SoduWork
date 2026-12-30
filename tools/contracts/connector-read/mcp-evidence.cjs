'use strict';

// Shared by the operator tool and the offline author kit. Only compare a
// preflighted declaration with an explicitly supplied record and mirror list.
const { parse } = require('../../../client/main/connector-platform/declaration.cjs');
const { checkCatalog, review, toolDigest } = require('../../../client/main/connector-platform/local-mcp.cjs');

const refused = code => ({ valid: false, enabled: false, code });
function evidence({ spec, report }, record, names) {
  if (!report.valid) return refused('DECLARATION_REJECTED');
  if (spec.driver !== 'mcp.http/1' || spec.authNeeds.length !== 1 || spec.authNeeds[0] !== 'personalKey')
    return refused('UNSUPPORTED');
  let remote;
  try { remote = parse(record); } catch { return refused('INVALID_CATALOG'); }
  const tool = spec.tools.find(item => item.name === remote?.name);
  if (!tool) return refused('TOOL_NOT_DECLARED');
  try {
    const mirrors = names.map(pair => {
      const [name, suffix, ...rest] = pair.split('=');
      if (rest.length || !Object.hasOwn(tool.inputs, name)) throw Error();
      return { path: [name], type: tool.inputs[name].type, suffix };
    });
    const mcp = review(tool, { protocolVersion: '2026-07-28', toolDigest: toolDigest(remote), mirrors });
    checkCatalog(tool, mcp, remote);
    return { valid: true, enabled: false, reviewRequired: true, definition: report.definition, tool: tool.name, mcp };
  } catch (error) {
    return refused(error?.code === 'SCHEMA_CHANGED' ? 'SCHEMA_CHANGED' : 'AUTH_POLICY_REQUIRED');
  }
}

module.exports = { evidence };
