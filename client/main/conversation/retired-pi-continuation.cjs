'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const segments = require('./runtime-segments');
const { unresolvedTools } = require('./tool-terminal-receipts.cjs');

function piSourcesInChat(record, row) {
  const parts = record ? [...record.segments, record.active] : [];
  const ids = new Set(parts.filter(part => part.adapterId === 'pi').map(part => part.sessionId));
  if ((record?.originAdapter || row.adapterId || 'pi') === 'pi') ids.add(row.id);
  return ids;
}

function sourcesFor(record, data, row) {
  const prior = record?.historyRecovery?.retiredPiSources || [];
  if (!Array.isArray(prior)) return null;
  if (data?.piDraftDigest) {
    const source = data.coverage?.sources?.at(-1);
    if (!data.transcriptAhead || data.transcriptConflict || data.pendingUserTail || data.unconfirmedUserTail ||
        data.coverage?.unresolvedTools?.length || unresolvedTools(data.snapshot).length ||
        source?.adapterId !== 'pi' || source.dormant || row.adapterId !== 'pi') return null;
    const candidate = { id: source.id, adapterId: 'pi', revision: source.revision,
      callIds: [], draftDigest: data.piDraftDigest };
    // Reopening an allocation that never sent anything must recover the
    // identical journal and draft previously frozen into its prefix.
    if (record?.active.started === false) {
      const saved = prior.find(item => item?.id === source.id);
      if (saved?.revision !== source.revision || saved?.draftDigest !== data.piDraftDigest) return null;
    } else if (source.id !== (record?.active.sessionId || row.id)) return null;
    return [candidate];
  }
  if (!data?.coverage?.complete || !Array.isArray(data.coverage.sources) ||
      data.pendingUserTail || data.unconfirmedUserTail) return null;
  const tools = unresolvedTools(data.snapshot);
  if (!tools.length || JSON.stringify(tools) !== JSON.stringify(data.coverage.unresolvedTools)) return null;
  const eligible = piSourcesInChat(record, row);
  if (prior.some(source => !source || !eligible.has(source.id) || !Array.isArray(source.callIds))) return null;
  const archived = new Map(prior.map(source => [source.id, source]));
  const known = new Map(archived);
  for (const source of data.coverage.sources) {
    if (source.adapterId !== 'pi' || !eligible.has(source.id)) continue;
    if (archived.has(source.id) && archived.get(source.id).revision !== source.revision) return null;
    known.set(source.id, source);
  }
  const candidates = [...known.values()];
  const calls = new Map();
  for (const tool of tools) {
    const matches = candidates.filter(source => typeof tool.id === 'string' && tool.id.startsWith(source.id + ':'));
    if (matches.length !== 1) return null;
    const [source] = matches;
    const callId = tool.id.slice(source.id.length + 1);
    // Legacy Pi projections omitted callId. The unambiguous original id is
    // still present after the native session namespace. Reused ids cannot
    // authenticate either invocation by themselves.
    if (!callId || tool.callId !== tool.id && tool.callId !== callId || source.adapterId !== 'pi' ||
        !/^[a-f0-9]{64}$/.test(source.revision) || archived.has(source.id) && !archived.get(source.id).callIds.includes(callId)) return null;
    if (!calls.has(source.id)) calls.set(source.id, new Set());
    if (calls.get(source.id).has(callId)) return null;
    calls.get(source.id).add(callId);
  }
  return [...calls].map(([id, ids]) => ({ id, adapterId: 'pi', revision: known.get(id).revision, callIds: [...ids] }));
}

// Pi appends tool declarations before asking the model for its final answer.
// A final SDK message from the same turn can establish that dispatch ended,
// even when the archived *result* of an earlier call remains unknown.
function ended(entries, callIds) {
  const requested = new Set(callIds), declared = new Set(), awaiting = new Set();
  const otherCalls = new Set(), taskTools = new Set();
  if (requested.size !== callIds.length) return false;
  const rows = entries.slice(1);
  const tree = entries[0]?.version >= 2 || rows.some(entry => entry && Object.hasOwn(entry, 'parentId'));
  const seen = new Set();
  let parentId = null, hasUser = false, terminal = false;
  for (const entry of rows) {
    // A sibling branch's final answer is never evidence for a tool on the
    // abandoned branch. Older linear formats have no parent pointers.
    if (!entry || tree && (!entry.id || seen.has(entry.id) || entry.parentId !== parentId)) return false;
    if (tree) { seen.add(entry.id); parentId = entry.id; }
    if (entry.type === 'custom' && entry.customType === 'soduwork.task.tool') {
      const event = entry.data?.event;
      if (!event?.toolCallId || requested.has(event.toolCallId)) return false;
      if (event.type === 'tool_execution_end') {
        taskTools.delete(event.toolCallId); otherCalls.delete(event.toolCallId);
      } else if (['tool_execution_start', 'tool_execution_update'].includes(event.type)) taskTools.add(event.toolCallId);
      else return false;
    }
    if (entry.type !== 'message') continue;
    const message = entry.message;
    if (!message) return false;
    if (message.role === 'user') {
      if (awaiting.size || otherCalls.size || taskTools.size) return false;
      hasUser = true; terminal = false;
    } else if (message.role === 'toolResult') {
      if (requested.has(message.toolCallId)) return false;
      otherCalls.delete(message.toolCallId); taskTools.delete(message.toolCallId);
      terminal = false;
    } else if (message.role === 'assistant') {
      const content = Array.isArray(message.content) ? message.content : [];
      const calls = content.filter(block => block?.type === 'toolCall');
      for (const call of calls) {
        const id = call.id || call.toolCallId;
        if (!requested.has(id)) {
          if (!['error', 'aborted', 'length'].includes(message.stopReason)) {
            if (!id || otherCalls.has(id)) return false;
            otherCalls.add(id);
          }
          continue;
        }
        if (!hasUser || declared.has(id) || message.stopReason !== 'toolUse' || message.taskId || message.taskOutputKey) return false;
        declared.add(id); awaiting.add(id);
      }
      terminal = hasUser && message.stopReason === 'stop' && !calls.length && !message.errorMessage &&
        !message.taskId && !message.taskOutputKey && message.model !== 'task-executor' &&
        content.some(block => block?.type === 'text' && typeof block.text === 'string' && block.text.trim());
      if (terminal) awaiting.clear();
    }
  }
  return terminal && !awaiting.size && !otherCalls.size && !taskTools.size && declared.size === requested.size;
}

// The prior desktop can no longer own this profile. This says nothing about
// the outcome of its last command. Leave it unknown and use a fresh segment.
function interruptedBeforeLaunch(archive, callIds, draft = false) {
  const { entries, before } = archive;
  const startup = Math.floor(performance.timeOrigin);
  if (!Number.isSafeInteger(startup) || entries[0]?.version !== 3 || (!callIds.length && !draft) || new Set(callIds).size !== callIds.length ||
      ![before.birthtimeNs, before.ctimeNs, before.mtimeNs].every(time =>
        typeof time === 'bigint' && time > 0n && time < BigInt(startup) * 1000000n)) return false;

  // A crash may leave several calls from the last assistant message in flight.
  // Reconcile the exact outstanding set, including any results already written.
  // An earlier unfinished batch, fork or task cannot establish a clean boundary.
  const seen = new Set(), calls = new Set(), pending = new Map();
  let parentId = null, hasUser = false, needsPrompt = false, retryErrorId = null;
  for (let index = 1; index < entries.length; index++) {
    const entry = entries[index];
    if (typeof entry?.id !== 'string' || !entry.id || seen.has(entry.id) || entry.parentId !== parentId) return false;
    seen.add(entry.id); parentId = entry.id;
    if (pending.size && (entry.type !== 'message' || entry.message?.role !== 'toolResult')) return false;
    // Pi retries a failed request by omitting the empty error from model
    // context. Verify the exact edit and the retry on the same linear branch.
    if (retryErrorId !== null) {
      const retry = entries[index + 1];
      if (entry.type !== 'context_edit' || entry.targetId !== retryErrorId || entry.replacement !== null ||
          retry?.type !== 'message' || retry.message?.role !== 'assistant') return false;
      retryErrorId = null;
      continue;
    }
    if (['model_change', 'thinking_level_change'].includes(entry.type) ||
        entry.type === 'custom' && ['soduwork.access.policy', 'soduwork.model.selection'].includes(entry.customType)) continue;
    const message = entry.message;
    if (entry.type !== 'message' || !message || message.taskId || message.taskOutputKey ||
        message.model === 'task-executor') return false;
    if (draft && hasUser && message.role === 'assistant' && message.stopReason === 'error' &&
        typeof message.errorMessage === 'string' && message.errorMessage &&
        Array.isArray(message.content) && message.content.length === 0) {
      // The last failed attempt has no context edit when Pi exhausts its
      // retries. Only a visible new user turn may follow that empty failure.
      // Process it normally below, including the parent and nonblank checks.
      const next = entries[index + 1];
      if (next?.type === 'message' && next.message?.role === 'user' &&
          require('../pi-session/event-stream').visibleUser(next.message.content)) {
        hasUser = false;
        needsPrompt = true;
      } else retryErrorId = entry.id;
      continue;
    }
    if (message.errorMessage) return false;
    // Pi can persist a system prompt and the tool catalog before the user.
    if (message.role === 'system' && !hasUser && typeof message.content === 'string') continue;
    if (message.role === 'toolResult') {
      if (!pending.has(message.toolCallId) || pending.get(message.toolCallId) !== message.toolName) return false;
      pending.delete(message.toolCallId);
      continue;
    }
    if (message.role === 'user') {
      if (needsPrompt && !(typeof message.content === 'string' ? message.content.trim() :
          Array.isArray(message.content) && message.content.some(block => block?.type === 'text' &&
            typeof block.text === 'string' && block.text.trim()))) return false;
      needsPrompt = false;
      hasUser = true;
      continue;
    }
    if (!hasUser || message.role !== 'assistant' || !Array.isArray(message.content)) return false;
    const tools = message.content.filter(block => block?.type === 'toolCall');
    // A reasoning/output limit can precede Pi's continuation prompt. It does
    // not settle a call or authorize dispatch. Require a new user message
    // before accepting the next batch, and never retire a truncated tool.
    if (message.stopReason === 'length' && message.content.length &&
        message.content.every(block => block?.type === 'text' || block?.type === 'thinking')) {
      needsPrompt = true;
      hasUser = false;
      continue;
    }
    if (message.stopReason === 'stop' && !tools.length) { hasUser = false; continue; }
    if (message.stopReason !== 'toolUse' || !tools.length) return false;
    for (const tool of tools) {
      if (typeof tool.id !== 'string' || !tool.id || calls.has(tool.id) ||
          (Object.hasOwn(tool, 'toolCallId') && tool.toolCallId !== tool.id) || typeof tool.name !== 'string' || !tool.name ||
          !tool.arguments || typeof tool.arguments !== 'object' || Array.isArray(tool.arguments)) return false;
      calls.add(tool.id); pending.set(tool.id, tool.name);
    }
  }
  // A displayed draft cannot settle a tool or replace a terminal answer.
  // It must follow a submitted prompt or the final result of a settled batch.
  if (draft) return hasUser && !pending.size && ['user', 'toolResult'].includes(entries.at(-1)?.message?.role);
  return pending.size === callIds.length && callIds.every(id => pending.has(id));
}

async function idle({ app, session, row, record, sources, guard, runtime, transcriptDigest }) {
  if (!Array.isArray(sources) || !sources.length || !path.isAbsolute(row.cwd || '')) return false;
  const ids = [...new Set([row.id, ...sources.map(source => source.id), ...(record?.segments || []).map(part => part.sessionId),
    ...(record ? [record.active.sessionId] : [])])];
  const idleNow = () => session.historyExecutionsIdle?.(ids) === true;
  if (!idleNow()) return false;
  try {
    const cwd = await fs.realpath(row.cwd);
    if (!(await fs.stat(cwd)).isDirectory()) return false;
    const toCheck = new Map();
    const eligible = piSourcesInChat(record, row);
    for (const source of sources) {
      if (source?.adapterId !== 'pi' || !Array.isArray(source.callIds) ||
          (source.draftDigest ? source.callIds.length || !/^[a-f0-9]{64}$/.test(source.draftDigest) : !source.callIds.length) ||
          !eligible.has(source.id) || !/^[a-f0-9]{64}$/.test(source.revision) || toCheck.has(source.id)) return false;
      toCheck.set(source.id, source);
    }
    const checks = [];
    const parts = record ? [...record.segments, record.active] : [];
    for (const part of parts) {
      if (part.adapterId !== 'pi') {
        // Local handle absence cannot attest to a separate Runner process.
        // A newly allocated, never dispatched Runner can accept its first turn.
        if (part !== record.active || part.started !== false || !part.nativeDispatchId ||
            require('../agent-runtime/runner-adapter').runnerRefForDispatch(part.nativeDispatchId) !== part.sessionId) return false;
        checks.push(() => require('../agent-runtime/runner-dispatch-absence.cjs').confirmedAbsent(runtime || require('../runner-runtime'), part.sessionId));
      } else if (!toCheck.has(part.sessionId) && part.started === false) {
        checks.push(async () => {
          const found = await session.historyEntry(app, part.sessionId, { strict: true });
          guard(found?.entry);
          return !found?.ok && found?.notFound === true &&
            await require('./unstarted-pi-recovery.cjs').stillUnwritten(app, record, part);
        });
      } else if (!toCheck.has(part.sessionId)) {
        // A frozen prefix may have outstanding calls while a later Pi session
        // already ran. It also needs an actual closed turn and settled tools.
        const revision = part !== record.active && part.piInterruptedRevision;
        toCheck.set(part.sessionId, { id: part.sessionId, callIds: [],
          ...(revision ? { revision, interruptedReply: true } : {}) });
      }
    }
    let interrupted = false;
    for (const source of toCheck.values()) {
      const archive = await require('./device-history-native.cjs').readPiArchive(app, session, source.id, guard);
      const nativeCwd = archive.entries[0]?.cwd;
      if (archive.before.nlink !== 1n || source.revision && archive.revision !== source.revision ||
          !path.isAbsolute(archive.indexedCwd || '') || !path.isAbsolute(nativeCwd || '') ||
          path.relative(cwd, await fs.realpath(nativeCwd)) || path.relative(cwd, await fs.realpath(archive.indexedCwd))) return false;
      const draft = Boolean(source.draftDigest || source.interruptedReply);
      if (draft || !ended(archive.entries, source.callIds)) {
        if (app.hasSingleInstanceLock?.() !== true || !interruptedBeforeLaunch(archive, source.callIds, draft)) return false;
        interrupted = true;
      }
      checks.push(archive.unchanged);
    }
    const draft = sources.find(source => source.draftDigest);
    if (draft && await transcriptDigest?.(row.id) !== draft.draftDigest) return false;
    for (const check of checks) if (!await check()) return false;
    if (interrupted && app.hasSingleInstanceLock() !== true) return false;
  } catch (error) {
    guard();
    if (error.historyAccessFailure) throw error;
    return false;
  }
  guard();
  return segments.read(app, row.id) === record && idleNow();
}

module.exports = { sourcesFor, idle, ended };
