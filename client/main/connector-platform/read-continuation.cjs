'use strict';

const { createHmac, randomBytes } = require('node:crypto');

// A single native Pi segment owns this memory. No page, rendered data,
// upstream key, Hub reference or ticket is retained between turns.
function create() {
  let active, secret;

  function observed(tool, args, item) {
    // A matching row may move between selected values. Remember only
    // an equality marker for checked, visible fields on this segment.
    const fields = [];
    for (const check of tool.output.checks || []) {
      if (check.scope !== 'row' || !Object.hasOwn(args, check.input)) continue;
      if (!Object.hasOwn(item.data, check.field)) return;
      fields.push([check.field, item.data[check.field]]);
    }
    if (!fields.length) return '';
    secret ??= randomBytes(32);
    return createHmac('sha256', secret).update(JSON.stringify([item.anchor, fields])).digest('hex');
  }

  function clear() {
    clearTimeout(active?.timer);
    active?.rows.clear();
    active = undefined;
  }

  function previous(native, sessionId, revision, predecessor, now) {
    if (!active || active.native !== native || active.nativeId !== native.sessionId ||
        active.sessionId !== sessionId || active.revision !== revision || now >= active.until) clear();
    if (!active?.rows.size) return;
    if (active.lifetime.aborted || active.turnId !== predecessor) {
      clear();
      return { blocked: true };
    }
    return active;
  }

  function start(native, sessionId, revision, turnId, previousTurn) {
    // Copy only the preceding turn. A query refresh can re-establish
    // identity, but cannot extend the validity of an old public alias.
    const prior = previousTurn?.blocked ? previousTurn : previousTurn && {
      rows: new Map(previousTurn.rows), lifetime: previousTurn.lifetime, until: previousTurn.until,
    };
    clear();
    const rows = new Map();
    return {
      prior,
      begin(binding, until, now) {
        const item = active = { native, nativeId: native.sessionId, sessionId, revision, turnId, rows, until, lifetime: binding.lifetime };
        item.timer = setTimeout(() => { if (item === active) clear(); }, Math.max(0, until - now())).unref();
        return {
          observed,
          find(ref) {
            if (item !== active || !prior || prior.lifetime !== binding.lifetime ||
                prior.lifetime.aborted || now() >= prior.until) return;
            return prior.rows.get(ref);
          },
          keep(ref, trace) {
            if (active === item && now() < until && !binding.lifetime.aborted) rows.set(ref, trace);
          },
          forget() { if (active === item) clear(); },
        };
      },
    };
  }

  return { previous, start, clear };
}

// Only a narrowly phrased follow-up can select a previous binding in
// the absence of a named service. Never take an ordinal as an object key.
function followUp(request, prior, now) {
  if (!prior || request.selectors.size) return;
  if (/^(?:(?:请|再|帮我|继续)*(?:打开|查看|查一下|查|看看)\s*(?:刚才的?|上面的?)?(?:第\s*[一二三四五六七八九十百0-9]+\s*[条个项]|这[条个项]|它)(?:的?详情)?|(?:open|show|read) (?:the )?(?:first|second|third|last|previous) (?:one|item|result))(?:[。.!！?？])?$/i.test(request.text))
    return prior.blocked || prior.lifetime.aborted || prior.until <= now ? { blocked: true } : prior;
}

module.exports = { create, followUp };
