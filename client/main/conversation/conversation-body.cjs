'use strict';

const { conversationTranscriptEntries, entriesDigest, piDisplayReply, harnessDisplayReply } = require('./conversation-transcript.cjs');

function assistantRun(messages, start) {
  const parts = [];
  let end = start;
  while (end < messages.length && messages[end].role === 'assistant') parts.push(messages[end++].text);
  return { end, text: parts.join('') };
}

// Python str.strip() also removes the four information separators and preserves a BOM.
const runnerWhitespace = /[\p{White_Space}\u001c-\u001f]/u;
function legacyRunnerText(value) {
  let start = 0, end = value.length;
  while (start < end && runnerWhitespace.test(value[start])) start++;
  while (end > start && runnerWhitespace.test(value[end - 1])) end--;
  return value.slice(start, end);
}

// Runner archives contain raw chunks. The 1.15.0 Harness renderer removes
// the exact startup diagnostic and bounds the accumulated stream. Accept only
// that same projection, never a search for arbitrary text in the archive.
function harnessReply(message, item, harnessSources, finalReply) {
  if (message?.sourceAgent?.agentId !== 'codex-harness' || message.taskId || message.taskOutputKey ||
      message.blocks?.length !== 1 || message.blocks[0]?.kind !== 'text') return null;
  const owner = item.id?.match(/^(.+?):\d+:\d+:(?:say|text):/);
  const source = owner && harnessSources.get(owner[1]);
  if (!source) return null;
  if (item.text.length > 50000) {
    const { current, prior } = source.boundedReplies?.[item.id] || {};
    const text = harnessDisplayReply(message, item.text, current);
    // Cancellation can close the final visible reply one delta before
    // the stop receipt. Only accept the exact preceding stream boundary.
    if (source.stoppedHarness && prior && finalReply?.role === 'assistant' && text !== finalReply.text &&
        harnessDisplayReply(message, item.text, prior) === finalReply.text)
      return { text: finalReply.text, window: prior };
    return text === null ? null : { text, window: current };
  }
  const { cleanStream } = require('../agent-runtime/assistant-text.cjs');
  const text = cleanStream(item.text, true);
  return text !== item.text ? { text } : null;
}

// Native archives and the UI can split the same answer at different stream boundaries.
function withTranscript(data, dialogue, recoveredInputs, piDisplayRanges) {
  if (!dialogue.length) return data;
  const native = data?.snapshot?.messages || [];
  const visible = conversationTranscriptEntries(native, { includeNativeSource: true });
  const sources = data?.coverage?.sources || [];
  const piHistory = sources.length > 0 && sources.every(source => source?.adapterId === 'pi');
  const runnerIds = new Set(sources.filter(source =>
    typeof source?.id === 'string' && source.adapterId && source.adapterId !== 'pi')
    .map(source => source.id));
  const harnessSources = new Map(sources.filter(source => source?.adapterId === 'codex-harness' && !source.dormant)
    .map(source => [source.id, source]));
  let projected;
  const aligned = () => projected ? { ...data, snapshot: { ...data.snapshot, messages: projected } } : data;
  let matched = 0, index = 0, consumed = 0, comparedUntil = 0;
  while (index < visible.length) {
    const item = visible[index], wanted = dialogue[matched];
    if (harnessSources.size && !consumed && item.role === 'assistant' && item.text !== wanted?.text &&
        data.coverage.complete && !data.imported && !data.historyProtection && !data.nativeConflict) {
      const message = native[item.sourceIndex];
      const final = index === visible.length - 1 && matched === dialogue.length - 1;
      const display = harnessReply(message, item, harnessSources, final ? wanted : null);
      // A final chunk can reach the journal just after cancel closed the
      // visible stream. Apply the same final-prefix rule after cleaning.
      if (display && (!display.text || wanted?.role === 'assistant' && (wanted.text === display.text ||
          !display.window && matched === dialogue.length - 1 && display.text.startsWith(wanted.text)))) {
        const { text, window } = display;
        // Preserve tool positions and keep the full long reply in the prefix.
        projected ||= native.slice();
        projected[item.sourceIndex] = window ? { ...message, harnessDisplayWindow: window } :
          { ...message, text, blocks: [{ ...message.blocks[0], text }] };
        if (text) matched++;
        index++;
        continue;
      }
    }
    // A whitespace-only final reply is absent from the displayed dialogue.
    // Preserve that omission when the next handle checkpoints its first send.
    if (!wanted && !piDisplayRanges) break;
    if (piHistory && item.role === 'assistant' && !consumed &&
        (wanted?.role !== 'assistant' || item.text !== wanted.text)) {
      const start = item.sourceIndex;
      // Older checkpoints can keep the same continuation in separate rows.
      let display = piDisplayReply(native, start, start + 1);
      if ((native[start]?.continuation === true || native[start + 1]?.continuation === true) &&
          wanted?.role === 'assistant' && display?.text !== wanted.text) {
        const earliest = (visible[index - 1]?.sourceIndex ?? -1) + 1;
        const group = piDisplayReply(native, start, native.length, earliest);
        if (group?.text === wanted.text) display = group;
      }
      if (display && (!display.text || wanted?.role === 'assistant' && display.text === wanted.text)) {
        piDisplayRanges?.push([display.start, display.end]);
        if (display.text) matched++;
        do { index++; } while (index < visible.length && visible[index].sourceIndex < display.end);
        continue;
      }
    }
    if (!wanted || item.role !== wanted.role) break;
    // Older Runners trimmed the journal copy of the user input before recording it.
    // Keep both the original turn order and exact comparisons for untrimmed journals.
    if (item.role === 'user' && !item.userTextUntrimmed && wanted.text.length > item.text.length &&
        runnerIds.has(item.id?.match(/^(.+):\d+$/)?.[1]) && legacyRunnerText(wanted.text) === item.text) {
      recoveredInputs?.set(item.sourceIndex, wanted.text);
      matched++; index++; continue;
    }
    if (index >= comparedUntil && consumed === 0 && item.role === 'assistant' && item.text !== wanted.text &&
        (visible[index + 1]?.role === 'assistant' || dialogue[matched + 1]?.role === 'assistant')) {
      const archived = assistantRun(visible, index), displayed = assistantRun(dialogue, matched);
      comparedUntil = archived.end;
      if (archived.text === displayed.text) {
        matched = displayed.end; index = archived.end; continue;
      }
    }
    // The displayed text joins adjacent text blocks with a newline. Native
    // archives may instead store the same blocks as separate assistant messages.
    if (consumed && item.role === 'assistant' && wanted.text[consumed] === '\n' &&
        !wanted.text.startsWith(item.text, consumed) && wanted.text.startsWith(item.text, consumed + 1)) consumed++;
    if (wanted.text.startsWith(item.text, consumed)) {
      if (consumed + item.text.length === wanted.text.length) {
        matched++; index++; consumed = 0; continue;
      }
      if (wanted.role !== 'assistant') break;
      consumed += item.text.length; index++; continue;
    }
    if (wanted.role === 'assistant' && matched === dialogue.length - 1 &&
        (item.text.startsWith(wanted.text.slice(consumed)) || wanted.done === false && data?.coverage?.complete)) return aligned();
    break;
  }
  if (matched === dialogue.length) return aligned();

  const extra = dialogue.slice(matched).map(({ role, text }) => ({ role, text }));
  const conflict = index < visible.length;
  // Pi commits an assistant message at the end of the stream. SQLite can
  // already hold a single provisional reply after the last native receipt.
  // Keep coverage incomplete: only desktop admission can verify the old writer.
  const draft = piHistory && data.coverage.complete && !conflict && !consumed && matched > 0 &&
    extra.length === 1 && extra[0].role === 'assistant' && dialogue[matched].done === false &&
    extra[0].text.trim() && native.findLast(message => message.role === 'user')?.turnOutcome?.kind === 'interrupted';
  if (draft) {
    // Live handles render blocks, while passive history can also render text.
    extra[0].done = false;
    extra[0].blocks = [{ kind: 'text', text: extra[0].text, done: false }];
  }
  const unconfirmedUserTail = !conflict && !consumed && matched > 0 && extra.length === 1 &&
    extra[0].role === 'user' && extra[0].text.trim() && dialogue[matched - 1].role === 'assistant';
  if (conflict) {
    // Independent records that disagree stay visibly separate. Neither can
    // prove the order or execution state of the other version.
    extra[0].historyTranscriptBoundary = true;
  } else if (consumed) {
    // The existing native blocks already show the start of this answer.
    extra[0].text = extra[0].text.slice(consumed);
  }
  return { ...data, snapshot: { ...data?.snapshot, messages: [...native, ...extra], tools: data?.snapshot?.tools || [] },
    ...(conflict ? { transcriptConflict: true } : { transcriptAhead: matched > 0 || consumed > 0 }),
    ...(draft ? { piDraftDigest: entriesDigest(dialogue, true) } : {}),
    coverage: { ...data?.coverage, complete: false }, ...(unconfirmedUserTail ? { unconfirmedUserTail: true } : {}) };
}

function incompleteReason(data) {
  if (data?.nativeReadError?.code === 'TRANSCRIPT_CHECKSUM_MISMATCH')
    return '本机对话记录校验失败。请保留原会话，新建会话继续。';
  if (data?.unconfirmedUserTail || data?.pendingUserTail || data?.nativeReadError?.code === 'HISTORY_UNCONFIRMED_USER_TAIL')
    return '暂时无法确认最后一条消息是否已发送。请重新打开会话核对，避免重复发送。';
  if (data?.transcriptConflict || data?.nativeConflict || data?.nativeReadError?.code === 'NATIVE_HISTORY_DIVERGED')
    return '本机对话与执行记录不一致。请核对历史消息，或新建会话继续。';
  return '本机执行记录尚不完整。请稍后重新打开会话再试。';
}

module.exports = { withTranscript, incompleteReason };
