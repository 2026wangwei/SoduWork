'use strict';

// Definitions are dormant at session creation. Only this session's native
// wrappers may enter an approved turn, through the Pi beforeToolCall hook.
const definitionsByOwner = new WeakMap(), active = new WeakMap();
const contract = require('../connector-platform/agent-tools.cjs');
const denied = () => ({ ok: false, code: 'SCOPE_DENIED', action: 'stop' });
const reply = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }], details: value });

function isolated(resources) {
  // The desktop installs its own context hook even with extensions disabled.
  const extensions = resources?.resourceLoader?.getExtensions?.()?.extensions;
  return Array.isArray(extensions) && extensions.every(ext => ext?.path === '<inline:soduwork-tool-context>');
}

function definitions(ctx, policy, resources) {
  if (typeof ctx.opts.resolveAgentReader !== 'function' || !['standard', 'full'].includes(policy?.mode) ||
      !isolated(resources)) return [];
  return contract.descriptors().map(({ method, label, description, parameters }) => {
    const name = 'soduwork_connector_' + method;
    const definition = Object.freeze({
      name, label, description, defaultActive: false, exposure: 'model-only', executionMode: 'sequential',
      parameters,
      async execute(id, args, signal) {
        const turn = active.get(ctx.piSession), permit = turn?.permits.get(args);
        turn?.permits.delete(args);
        if (!permit || permit.id !== id || permit.definition !== definition || signal?.aborted ||
            !turn.current() || permit.input !== JSON.stringify(args)) return reply(denied());
        try {
          const value = await turn.reader[method](contract.input(method, args), signal);
          return reply(!signal?.aborted && turn.current() ? value : denied());
        } catch { return reply(denied()); }
      },
    });
    definitionsByOwner.set(definition, ctx);
    return definition;
  });
}

function admit(session, context) {
  const turn = active.get(session);
  const { name, id } = context.toolCall || {};
  if (!name?.startsWith?.('soduwork_connector_') || !definitionsByOwner.has(session.getToolDefinition?.(name)))
    return turn?.recipient ? false : undefined;
  const entry = turn?.entries.get(name);
  if (!entry || !id || !context.args || typeof context.args !== 'object' || !turn.current() ||
      session.getToolDefinition(name) !== entry.definition || !require('./tool-lifecycle').matchesExecution(entry.wrapper, entry.execute) ||
      session.agent.state.tools.find(tool => tool.name === name) !== entry.wrapper ||
      context.context?.tools?.find(tool => tool.name === name) !== entry.wrapper) return false;
  // Pi passes the exact validated argument object from this hook to execute.
  // A copied wrapper or a direct invocation has no such one-shot admission.
  const input = JSON.stringify(context.args);
  if (input !== JSON.stringify(context.toolCall.arguments)) return false;
  turn.permits.set(context.args, { id, definition: entry.definition, input });
  return true;
}

function ownedTools(ctx) {
  return contract.methods.map(method => 'soduwork_connector_' + method)
    .filter(name => definitionsByOwner.get(ctx.piSession.getToolDefinition?.(name)) === ctx);
}

function supportsRecipient(ctx) {
  return isolated(ctx.resources) && ownedTools(ctx).length === contract.methods.length &&
    ctx.prep.model?.capabilityProfile?.toolCalling?.state !== 'unsupported';
}

function prepare(ctx, reader, allowed, stopped, recipient) {
  if (recipient && !reader) return;
  if (!reader && typeof ctx.opts.resolveAgentReader !== 'function') return () => {};
  const session = ctx.piSession, names = ownedTools(ctx);
  const remove = () => {
    if (!names.length) return;
    const tools = session.getActiveToolNames();
    if (tools.some(name => names.includes(name))) session.setActiveToolsByName(tools.filter(name => !names.includes(name)));
  };
  // A resumed SDK session may have restored the last tool selection.
  if (!reader) { remove(); return () => {}; }
  if (!allowed || names.length !== contract.methods.length) { remove(); return; }
  const queue = ctx.turnQueue.active(), owner = ctx.handle.deliveryOwner, revision = ctx.accessPolicy?.revision;
  const entries = new Map();
  const previous = recipient && session.getActiveToolNames().filter(name => !names.includes(name));
  const recipients = require('./connector-recipient.cjs');
  const selected = () => recipients.selected(queue) === recipient && recipients.compatible(ctx.activePluginIds, recipient) &&
    (!recipient || !ctx.resources.skills?.length && ctx.resources.resourceLoader.getSkills?.()?.skills?.length === 0 &&
      (!entries.size || session.agent.state.tools.length === names.length &&
        session.agent.state.tools.every(tool => entries.get(tool.name)?.wrapper === tool)));
  const turn = { reader, recipient, entries, permits: new WeakMap(), current: () =>
    active.get(session) === turn && ctx.piSession === session && ctx.inFlight && !stopped() &&
    queue && ctx.turnQueue.active() === queue && !queue.stopRequested && !ctx.handle.taskRef &&
    !ctx.handle.taskIds?.length && selected() && ctx.handle.deliveryOwner === owner &&
    !ctx.handle.appPluginId && !ctx.handle.detached && isolated(ctx.resources) &&
    !ctx.liveAccess.changing() && !ctx.accessChanges.pending() && ctx.accessPolicy?.revision === revision &&
    ['standard', 'full'].includes(ctx.accessPolicy?.mode) };
  const end = () => {
    if (active.get(session) !== turn) return;
    active.delete(session);
    // A live standard-to-full upgrade keeps the SDK instance. A downgrade
    // replaces it, so never install the old tools on the new session.
    if (previous && ctx.piSession === session && (ctx.accessPolicy?.revision === revision || ctx.accessPolicy?.mode === 'full'))
      session.setActiveToolsByName(previous);
    else remove();
  };
  active.set(session, turn);
  try {
    if (!turn.current()) { end(); return; }
    session.setActiveToolsByName(recipient ? names : [...new Set([...session.getActiveToolNames(), ...names])]);
    for (const name of names) {
      const definition = session.getToolDefinition(name);
      const wrapper = session.agent.state.tools.find(tool => tool.name === name);
      if (definitionsByOwner.get(definition) !== ctx || !wrapper || wrapper.parameters !== definition.parameters) {
        end(); return;
      }
      entries.set(name, { definition, wrapper, execute: wrapper.execute });
    }
    if (!turn.current()) { end(); return; }
  } catch { end(); return; }
  return end;
}

module.exports = { definitions, prepare, admit, supportsRecipient };
