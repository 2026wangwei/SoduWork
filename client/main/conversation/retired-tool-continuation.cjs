'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const segments = require('./runtime-segments');
const { unresolvedTools } = require('./tool-terminal-receipts.cjs');
const { confirmedAbsent, historyPage, admissionStatus, readQuery } = require('../agent-runtime/runner-dispatch-absence.cjs');

// Only the local desktop can distinguish a lost historical tool receipt from
// an execution that still owns the workspace. Historical results stay unknown.
function sourcesFor(record, data) {
  const unresolved = unresolvedTools(data.snapshot);
  if (!unresolved.length || JSON.stringify(unresolved) !== JSON.stringify(data.coverage.unresolvedTools)) return null;
  const parts = [...record.segments, record.active];
  const prior = new Map((record.historyRecovery?.retiredRunnerSources || []).map(source => [source.id, source]));
  const belongs = (tool, part) => typeof tool.id === 'string' && part.adapterId !== 'pi' &&
    tool.id.startsWith(part.sessionId + ':' + part.sessionId + ':');
  // An Agent switch freezes live Runner IDs (ref:runner-seq) instead of
  // replay IDs (ref:ref:seq). Only an already verified, retired call can
  // supply that alias. Its full journal is still checked in idle().
  const frozen = (tool, part) => {
    if (part === record.active || part.adapterId !== 'codex-harness') return false;
    const stop = prior.get(part.sessionId)?.stoppedTurn;
    const index = stop?.callIds?.indexOf(tool.callId) ?? -1;
    if (index < 0 || !Number.isSafeInteger(stop.sequences?.[index])) return false;
    // Prepared tools retain the original call ID when they start.
    return tool.id === part.sessionId + ':runner-' + stop.sequences[index] || tool.id === part.sessionId + ':' + tool.callId;
  };
  if (!unresolved.every(tool => parts.some(part => belongs(tool, part) || frozen(tool, part)))) return null;
  const active = unresolved.filter(tool => belongs(tool, record.active));
  const current = data.coverage.sources.find(source => source.id === record.active.sessionId);
  const stopped = active.length && record.active.adapterId === 'codex-harness' && current?.stoppedHarness === true;
  if (active.length) {
    const last = data.snapshot.messages.at(-1);
    if (!['codex', 'codex-harness'].includes(record.active.adapterId) || data.unconfirmedUserTail || data.pendingUserTail ||
        !stopped && (last?.role !== 'assistant' || last.done !== true ||
          !last.blocks?.some(block => block.kind === 'text' && block.text?.trim()))) return null;
    const ids = new Set(active.map(tool => tool.callId));
    const matched = data.snapshot.tools.filter(tool => belongs(tool, record.active) && ids.has(tool.callId));
    const user = data.snapshot.messages.findLastIndex(message => message.role === 'user');
    if (ids.size !== active.length || ids.size > 128 || matched.length !== active.length ||
        matched.some(tool => !Number.isSafeInteger(tool.after) || tool.after >= data.snapshot.messages.length ||
          (stopped ? user < 0 || tool.after < user : tool.after === data.snapshot.messages.length - 1))) return null;
  }
  const sources = new Map([...prior, ...data.coverage.sources.map(source => [source.id, source])]);
  const result = [];
  for (const part of parts) {
    if (part.adapterId === 'pi') continue;
    const source = sources.get(part.sessionId);
    if (!source || source.adapterId !== part.adapterId || !/^\d+$/.test(source.revision)) return null;
    const stoppedTurn = prior.get(part.sessionId)?.stoppedTurn || (part === record.active && stopped
      ? { callIds: active.map(tool => tool.callId), sequences: active.map(tool => Number(tool.id.split(':').at(-1))),
        journalDigest: source.journalDigest } : null);
    const background = prior.get(part.sessionId)?.backgroundCommands ||
      (part === record.active && active.length && !stoppedTurn ? { callIds: active.map(tool => tool.callId) } : null);
    result.push({ id: part.sessionId, adapterId: part.adapterId, revision: source.revision,
      ...(stoppedTurn ? { stoppedTurn } : {}),
      ...(source.dormant ? { dormant: true } : {}), ...(background ? { backgroundCommands: background } : {}) });
  }
  return result;
}

// The desktop can be stopped between tool dispatch and the result. A stop
// does not tell us what that tool did. Bind the unknown calls to the final
// local turn and recheck the original events, including before first send.
async function verifyStoppedTurn(app, runtime, source, run, guard) {
  const { callIds, sequences, journalDigest } = source.stoppedTurn;
  if (source.adapterId !== 'codex-harness' || run?.status !== 'stopped' || run.ref !== source.id ||
      run.cli !== source.adapterId || run.seq !== Number(source.revision) || run.eventDestination !== 'local' ||
      !/^chat-[\w-]{1,128}$/.test(run.taskId) ||
      require('../agent-runtime/runner-adapter').runnerRefForDispatch('chat:' + run.taskId + ':' + run.cli) !== run.ref ||
      run.taskGoal || run.failureKind || run.canStop !== false || run.detached !== false ||
      run.deviceTransfer?.quiescent !== true || run.turnCorrelationVersion !== 1 ||
      !Number.isSafeInteger(run.round) || run.round < 1 || !Number.isSafeInteger(run.admissionStartSeq) ||
      run.admissionStartSeq < 0 || run.admissionStartSeq >= run.seq ||
      !Array.isArray(callIds) || !callIds.length || callIds.length > 128 ||
      !Array.isArray(sequences) || sequences.length !== callIds.length ||
      !callIds.every(id => typeof id === 'string' && id) || new Set(callIds).size !== callIds.length ||
      !/^[a-f0-9]{64}$/.test(journalDigest)) return false;
  const first = run.admissionKey === 'dispatch:' + source.id;
  if (!first && !/^comment:[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(run.admissionKey)) return false;
  const native = require('./device-history-native.cjs');
  const pageLimit = await require('./oversized-runner-history.cjs').assertFits(app, source.id, source.adapterId, guard);
  const hash = require('node:crypto').createHash('sha256');
  const missing = new Map(callIds.map((id, index) => [id, sequences[index]])), seen = new Set();
  let cursor = 0, bytes = 0, user = 0;
  while (cursor < run.seq) {
    const page = await historyPage(runtime, { ref: source.id, since: cursor, limit: pageLimit(cursor) }, 15000);
    guard();
    const data = page?.data;
    if (!page?.ok || !data?.ok || data.deviceTransfer?.quiescent !== true ||
        !Array.isArray(data.items) || !data.items.length ||
        ['ref', 'cli', 'taskId', 'seq', 'status', 'round', 'admissionKey', 'admissionStartSeq', 'workDir', 'ended', 'eventDestination',
          'canStop', 'detached', 'turnCorrelationVersion', 'taskGoal', 'failureKind']
          .some(key => data[key] !== run[key])) return false;
    for (const event of data.items) {
      if (event?.seq !== ++cursor || cursor > run.seq) return false;
      const encoded = native.canonicalJson(event);
      bytes += Buffer.byteLength(encoded);
      if (bytes > native.MAX_BYTES) return false;
      hash.update(encoded).update('\n');
      if (event.kind === 'user') user = cursor;
      // 1.15.0 appends a follow-up user before advancing the admission
      // cursor. Only the events after it carry the new round and key.
      if (cursor <= run.admissionStartSeq) continue;
      if (event.admissionKey !== run.admissionKey || event.round !== run.round ||
          event.admissionStartSeq !== run.admissionStartSeq) return false;
      if (event.kind === 'turn-end' && cursor !== run.seq) return false;
      if (cursor === run.seq && (event.kind !== 'turn-end' || event.turnState !== 'stopped')) return false;
      if (missing.has(event.callId)) {
        if (event.kind === 'out' || event.kind === 'do' &&
            (seen.has(event.callId) || !user || missing.get(event.callId) !== cursor)) return false;
        if (event.kind === 'do') seen.add(event.callId);
      }
    }
  }
  return user > 0 && user === run.admissionStartSeq + (first ? 1 : 0) &&
    seen.size === missing.size && hash.digest('hex') === journalDigest;
}

async function idle(app, runtime, executionsIdle, record, sources, guard, expectedRecord = record) {
  if (!Array.isArray(sources) || !sources.length || !path.isAbsolute(record.cwd || '')) return false;
  const ids = [record.id, ...record.segments.map(part => part.sessionId), record.active.sessionId];
  if (!executionsIdle(ids)) return false;
  const cwd = await fs.realpath(record.cwd).catch(() => '');
  if (!cwd || !(await fs.stat(cwd).catch(() => null))?.isDirectory()) return false;
  runtime ||= require('../runner-runtime');
  let boot;
  const verified = [];
  for (const source of sources) {
    guard();
    let history, admission;
    try {
      if (source.dormant) {
        if (source.stoppedTurn || source.backgroundCommands || !await confirmedAbsent(runtime, source.id, undefined, { reportBusy: true })) return false;
        verified.push(source);
        continue;
      }
      history = await historyPage(runtime, { ref: source.id, since: Number(source.revision), limit: 1 }, 5000);
      if (source.stoppedTurn && (source.backgroundCommands ||
          !await verifyStoppedTurn(app, runtime, source, history?.data, guard))) return false;
      if (source.backgroundCommands) {
        const { callIds, binding } = source.backgroundCommands;
        const request = { ref: source.id, adapterId: source.adapterId, revision: Number(source.revision), callIds };
        const receipt = await readQuery(runtime, 'runtime.history.codexBackgroundCommands', request, 15000);
        guard();
        const proof = receipt?.data;
        if (history?.data?.status !== 'done' || !receipt?.ok || proof?.ref !== source.id || proof.revision !== request.revision ||
            !Array.isArray(proof.callIds) || proof.callIds.length !== callIds.length || !/^[a-f0-9]{64}$/.test(proof.binding) ||
            binding && binding !== proof.binding) return false;
        const confirmed = new Set(proof.callIds);
        if (confirmed.size !== callIds.length || !callIds.every(id => confirmed.has(id))) return false;
        verified.push({ ...source, backgroundCommands: { callIds, binding: proof.binding } });
      } else verified.push(source);
      admission = await admissionStatus(runtime, { ref: source.id }, 5000);
    } catch (error) {
      guard();
      if (error.code === 'RUNNER_HISTORY_BUSY') throw error;
      return false;
    }
    guard();
    const run = history?.data, queue = admission?.data;
    const workspace = path.isAbsolute(run?.workDir || '') && await fs.realpath(run.workDir).catch(() => '');
    if (!history?.ok || run?.ok !== true || run.ref !== source.id || run.cli !== source.adapterId ||
        run.seq !== Number(source.revision) || !Array.isArray(run.items) || run.items.length ||
        run.deviceTransfer?.schemaVersion !== 1 || run.deviceTransfer.quiescent !== true ||
        !['done', 'failed', 'stopped', 'interrupted'].includes(run.status) || !(run.ended > 0) ||
        !workspace || path.relative(cwd, workspace) ||
        !admission?.ok || queue?.inflight !== false || queue.localWorkPending !== false ||
        queue.localAdmissionsPending !== false || queue.admissionDurable !== true || !queue.bootId ||
        boot && queue.bootId !== boot) return false;
    boot = queue.bootId;
  }
  guard();
  return segments.read(app, record.id) === expectedRecord && executionsIdle(ids) && verified;
}

function savedSources(recovery) {
  return [...(recovery?.retiredRunnerSources || []), ...(recovery?.retiredPiSources || [])];
}

function requiresFreshSegment(source) {
  return source.adapterId === 'pi' || Boolean(source.backgroundCommands || source.stoppedTurn);
}

module.exports = { sourcesFor, idle, savedSources, requiresFreshSegment };
