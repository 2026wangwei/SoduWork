'use strict';

// A single foreground recovery may request one inexpensive next step. Keep its
// wire policy outside the SDK session settings and the durable conversation.
const recoveries = new WeakMap();
const RECOVERY_TOKENS = 2048;

async function withReasoningRecovery(session, prompt, run) {
  const owner = session.sessionManager || session;
  recoveries.set(owner, prompt);
  try { return await run(); }
  finally { recoveries.delete(owner); }
}

function recoveryOptions(session, model, options) {
  const levels = session.getAvailableThinkingLevels?.() || [];
  const mandatory = model.reasoning && levels.length > 0 && !levels.includes('off');
  // Mandatory reasoning and the answer share a single output budget. A
  // smaller retry can exhaust it again before the model emits its first tool.
  const limit = Math.min(options?.maxTokens ?? Infinity, model.maxTokens ?? Infinity, mandatory ? Infinity : RECOVERY_TOKENS);
  const result = { ...options };
  if (Number.isFinite(limit)) result.maxTokens = limit;
  if (!model.reasoning || !options?.reasoning) return result;
  const format = model.compat?.thinkingFormat;
  const explicitOff = typeof model.thinkingLevelMap?.off === 'string' ||
    ['zai', 'deepseek', 'qwen', 'qwen-chat-template', 'openrouter', 'together', 'string-thinking'].includes(format);
  if (explicitOff && levels.includes('off')) result.reasoning = undefined;
  else if (model.compat?.supportsReasoningEffort && levels.includes('low') &&
      ['medium', 'high', 'xhigh', 'max'].includes(options.reasoning)) result.reasoning = 'low';
  return result;
}

// Observe only requests from this foreground agent. The SDK supplies the LLM
// context here after prepareRequest, transformContext and message conversion.
function subscribe(session, listener) {
  const agent = session.agent;
  const stream = agent?.streamFunction;
  if (typeof stream !== 'function') return session.subscribe(listener);
  let toolResultId, request;
  function streamRequest(model, context, options) {
    const last = context.messages.at(-1);
    const recovery = recoveries.get(session.sessionManager || session);
    if (recovery) {
      const index = context.messages.findLastIndex(message => message.role === 'user');
      const content = context.messages[index]?.content;
      if (content === recovery || Array.isArray(content) && content.some(block => block.type === 'text' && block.text === recovery)) {
        if (index === context.messages.length - 1) options = recoveryOptions(session, model, options);
        // Keep the failed attempt in the archive. Its empty answer also stays
        // out of subsequent tool requests within this recovery, while earlier
        // messages and every tool call and result keep their original order.
        const previous = context.messages[index - 1];
        if (previous?.role === 'assistant' && ['length', 'stop'].includes(previous.stopReason) &&
            Array.isArray(previous.content) && previous.content.every(block => block.type === 'thinking' ||
              block.type === 'text' && !block.text?.trim())) {
          context = { ...context, messages: [...context.messages.slice(0, index - 1), ...context.messages.slice(index)] };
        }
      }
    }
    request = null;
    if (!toolResultId || last?.role !== 'toolResult' || last.toolCallId !== toolResultId ||
        model.api !== 'openai-completions') return stream.call(this, model, context, options);
    const current = { confirmed: false, signal: options?.signal };
    request = current;
    const id = toolResultId;
    let firstPayload = true;
    return stream.call(this, model, context, { ...options, async onPayload(...args) {
      // Cache warming may reuse these options later. Only the original
      // request's final extension-transformed payload confirms its phase.
      const foreground = firstPayload;
      firstPayload = false;
      const transformed = await options?.onPayload?.(...args);
      const payload = transformed ?? args[0];
      const tail = Array.isArray(payload?.messages) ? payload.messages.at(-1) : null;
      if (foreground) current.confirmed = tail?.role === 'tool' && tail.tool_call_id === id;
      return transformed;
    } });
  }
  agent.streamFunction = streamRequest;
  const unsubscribe = session.subscribe(event => {
    if (event.type === 'message_end') {
      const message = event.message;
      if (message?.role === 'assistant' && message.stopReason === 'error' && request?.confirmed && !request.signal?.aborted) {
        event = { ...event, afterToolResult: true };
      }
      toolResultId = message?.role === 'toolResult' && !message.isError ? message.toolCallId : null;
      request = null;
    } else if (['agent_start', 'agent_end', 'agent_settled'].includes(event.type)) {
      toolResultId = null;
      request = null;
    }
    listener(event);
  });
  return () => {
    unsubscribe();
    if (agent.streamFunction === streamRequest) agent.streamFunction = stream;
  };
}

function isReasoningRecovery(manager, prompt) {
  return typeof prompt === 'string' && recoveries.get(manager) === prompt;
}

module.exports = { subscribe, withReasoningRecovery, isReasoningRecovery };
