'use strict';

const { conversationTranscriptEntries } = require('./conversation-transcript.cjs');

function assistantRun(messages, start) {
  const parts = [];
  let end = start;
  while (end < messages.length && messages[end].role === 'assistant') parts.push(messages[end++].text);
  return { end, text: parts.join('') };
}

// The Runner writes first and subsequent user events with Python str.strip().
// Python includes four ASCII separators in addition to Unicode White_Space.
function runnerJournalInput(text) {
  const whitespace = /[\p{White_Space}\u001c-\u001f]/u;
  let start = 0, end = text.length;
  while (start < end && whitespace.test(text[start])) start++;
  while (end > start && whitespace.test(text[end - 1])) end--;
  return text.slice(start, end);
}

// Native archives and the UI can split the same answer at different stream boundaries.
function withTranscript(data, dialogue, originalRunnerInputs) {
  if (!dialogue.length) return data;
  const native = data?.snapshot?.messages || [];
  const visible = conversationTranscriptEntries(native, { includeMessageId: true, includeSourceIndex: Boolean(originalRunnerInputs) });
  const runnerIds = new Set((data?.coverage?.sources || []).filter(source =>
    typeof source?.id === 'string' && source.adapterId && source.adapterId !== 'pi')
    .map(source => source.id));
  let matched = 0, index = 0, consumed = 0, comparedUntil = 0;
  while (index < visible.length && matched < dialogue.length) {
    const item = visible[index], wanted = dialogue[matched];
    if (item.role !== wanted.role) break;
    // Only apply the journal writer's normalization at the corresponding Runner user event.
    if (item.role === 'user' && wanted.text.length > item.text.length &&
        runnerIds.has(item.id?.match(/^(.+):\d+$/)?.[1]) && runnerJournalInput(wanted.text) === item.text) {
      originalRunnerInputs?.set(item.sourceIndex, wanted.text);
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
        (item.text.startsWith(wanted.text.slice(consumed)) || wanted.done === false && data?.coverage?.complete)) return data;
    break;
  }
  if (matched === dialogue.length) return data;

  const extra = dialogue.slice(matched).map(({ role, text }) => ({ role, text }));
  const conflict = index < visible.length;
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
    coverage: { ...data?.coverage, complete: false }, ...(unconfirmedUserTail ? { unconfirmedUserTail: true } : {}) };
}
module.exports = { withTranscript };
