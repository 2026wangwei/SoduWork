'use strict';

const { commandReceipt } = require('../../components/shared/execution-tool-args');
const optionalResults = new Map([
  ['SODUWORK_PROBE_NO_MATCH', 'no-match'],
  ['SODUWORK_PROBE_FILE_ABSENT', 'file-absent'],
  ['SODUWORK_PROBE_ENV_UNSET', 'env-unset'],
]);

function nativeReceipt(result, isError) {
  const native = result?.structuredContent;
  const exitCode = native?.exit_code ?? result?.details?.exitCode;
  const output = native?.output;
  const marker = exitCode === 0 && typeof output === 'string' && output.length < 100 ? output.trim() : '';
  return commandReceipt({ exitCode, outputTruncated: native?.truncated === true, isError,
    probeOutcome: optionalResults.get(marker) });
}

function preserve(result) {
  const receipt = nativeReceipt(result, result?.isError === true);
  // Pi persists tool result details, but omits structuredContent from its session archive.
  return receipt ? { ...result, details: { ...result.details, soduWorkCommandReceipt: receipt } } : result;
}

function forEvent(result, isError) {
  const saved = result?.details?.soduWorkCommandReceipt;
  return saved ? commandReceipt({ exitCode: saved.exitCode, outputTruncated: saved.outputTruncated,
    probeOutcome: saved.exitCode === 0 ? saved.probeOutcome : undefined, isError }) : nativeReceipt(result, isError);
}

module.exports = { preserve, forEvent };
