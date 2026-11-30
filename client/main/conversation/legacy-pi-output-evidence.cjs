'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const { portablePath, excludedName } = require('./portable-workspace');
const { epoch } = require('./message-time');
const metadata = require('./metadata-snapshot.cjs');
const versions = require('./runtime-artifacts.cjs');
const { declaredImages } = require('./kimi-history-images.cjs');

const fileType = /\.(?:png|jpe?g|webp|gif|xlsx?|docx?|pptx?|pdf|csv|od[stp])$/i;
const interpreter = /^(?:python(?:w|3(?:\.\d+)?)?|py|node|pwsh|powershell)(?:\.exe)?$/i;
const scriptType = /\.(?:py|m?js|cjs|ps1)$/i;
const limits = require('./file-change-journal').DEFAULTS;
const shell = name => ['bash', 'powershell', 'shell'].includes(name);

function relativeFile(cwd, value) {
  if (typeof value !== 'string' || !value || value.length > 1024 || value.split(/[\\/]/).includes('..')) return;
  try {
    const name = portablePath(path.relative(cwd, path.resolve(cwd, value)).split(path.sep).join('/'));
    if (name.split('/').every(part => !part.startsWith('.') && !excludedName(part))) return name;
  } catch (_) { /* External names cannot bind this workspace. */ }
}

function declarations(cwd, reply) {
  if (reply.length > 256 * 1024) return [];
  const markdown = require('../../core/markdown');
  const names = new Set(declaredImages(reply));
  markdown.walkTokens(markdown.lexer(reply), token => {
    if (token.type === 'codespan') names.add(token.text);
    if (['link', 'image'].includes(token.type) && !/^(?:[a-z][\w+.-]*:|\/\/|#)/i.test(token.href)) {
      try { names.add(decodeURIComponent(token.href)); } catch (_) { /* Invalid URI. */ }
    }
  });
  return [...new Set([...names].map(name => relativeFile(cwd, name)).filter(name => name && fileType.test(name)))];
}

// Interpret only a simple, direct script invocation. A mention in a compound
// command or an argument to a different program does not establish execution.
function invokedScript(cwd, command) {
  if (typeof command !== 'string' || command.length > 8192) return;
  const simple = command.trim().replace(/^&\s+/, '');
  if (/[;&|`$<>\r\n]/.test(simple)) return;
  const words = simple.match(/"[^"]*"|'[^']*'|[^\s'"]+/g)?.map(word => word.replace(/^(['"])(.*)\1$/, '$2'));
  if (!words?.length || !interpreter.test(path.basename(words.shift()))) return;
  while (words.length && /^(?:-3(?:\.\d+)?|-u|-B|-NoProfile|-NonInteractive|-File)$/i.test(words[0])) words.shift();
  if (scriptType.test(words[0] || '')) return relativeFile(cwd, words[0]);
}

// Some old turns verified an export with a standard digest command. Bind one
// successful, literal filename and its complete digest to the same turn. This
// remains usable even when the OS file clock disagrees with Pi's receipt time.
function checksum(cwd, command, content) {
  if (typeof command !== 'string' || command.length > 2048 || /[;&|`$<>\r\n]/.test(command) ||
      !Array.isArray(content) || content.length !== 1 || content[0]?.type !== 'text') return;
  const text = content[0].text;
  if (typeof text !== 'string' || text.length > 2048) return;
  const singlePath = /^(?:"([^"]+)"|'([^']+)'|([^\s"']+))$/;
  const cmd = command.trim();
  const unix = /^(?:sha256sum|shasum\s+-a\s+256)\s+(?:--\s+)?(.+)$/i.exec(cmd);
  const ps = /^\(Get-FileHash\s+-Algorithm\s+SHA256\s+-LiteralPath\s+(.+)\)\.Hash$/i.exec(cmd);
  const arg = singlePath.exec((unix || ps)?.[1] || '');
  const input = arg && (arg[1] || arg[2] || arg[3]);
  const relative = input && !input.startsWith('-') && relativeFile(cwd, input);
  if (!relative || !fileType.test(relative)) return;
  const line = text.replace(/\r?\n$/, '');
  if (ps && /^[a-f\d]{64}$/i.test(line)) return { relative, hash: line.toLowerCase() };
  const printed = /^([a-f\d]{64}) [ *](.+)$/i.exec(line);
  if (unix && printed && printed[2] === input) return { relative, hash: printed[1].toLowerCase() };
}

function outputTurns(entries, cwd, turns) {
  const result = [];
  let turn, hasShell, producers, reads, scripts, calls, finished;
  let budget = limits.maxHashBytes;
  // A logical workspace move changes what a relative file means. This pass
  // never follows a historical path into a different allocation.
  if (entries.some(e => e.type === 'custom' && e.customType === 'soduwork.workspace.moved')) return result;
  function finish() {
    if (!turn || !hasShell || !finished) return;
    if (finished.length > 256 * 1024) return;
    const names = new Set(declarations(cwd, finished));
    // Writers often name the delivered file in plain prose. Match only an
    // entire name previously witnessed in a script or binary read.
    const witnesses = new Set([...reads.keys(), ...producers.keys()]);
    for (const name of witnesses) {
      if (budget < finished.length) break;
      budget -= finished.length;
      const index = finished.indexOf(name);
      if (index >= 0 && !/[a-z0-9_./\\-]/i.test(finished[index - 1] || ' ') &&
          !/[a-z0-9_/\\-]/i.test(finished[index + name.length] || ' ')) names.add(name);
    }
    const outputs = [...names];
    if (!outputs.length) return;
    const proofs = [];
    for (const relative of outputs) {
      if (reads.has(relative)) proofs.push({ relative, hash: reads.get(relative) });
      for (const producer of producers.get(relative) || []) {
        proofs.push({ relative, script: producer.script.path,
          scriptHash: producer.script.hash, start: producer.start, end: producer.end });
      }
    }
    result.push({ ...turn, outputs, proofs });
  }
  for (const entry of entries) {
    const msg = entry.type === 'message' && entry.message;
    if (!msg) continue;
    if (msg.role === 'user') {
      finish();
      turn = turns.get(entry);
      hasShell = false; finished = '';
      producers = new Map(); reads = new Map(); scripts = new Map(); calls = new Map();
      continue;
    }
    if (!turn) continue;
    const at = epoch(entry.timestamp) || epoch(msg.timestamp);
    if (msg.role === 'assistant') {
      finished = '';
      if (msg.stopReason === 'stop') {
        finished = (Array.isArray(msg.content) ? msg.content : []).filter(b => b?.type === 'text').map(b => b.text).join('\n');
      } else if (!['error', 'aborted', 'length'].includes(msg.stopReason)) {
        for (const b of Array.isArray(msg.content) ? msg.content : []) if (b?.type === 'toolCall' && b.id)
          calls.set(b.id, { name: b.name, args: b.arguments || {}, at });
      }
      continue;
    }
    if (msg.role !== 'toolResult') continue;
    finished = '';
    const call = calls.get(msg.toolCallId);
    calls.delete(msg.toolCallId);
    if (!call || msg.toolName !== call.name || msg.isError !== false || msg.details?.soduWorkAccessChange?.state === 'cancelled') continue;
    const relative = relativeFile(cwd, call.args.path);
    if (relative && scriptType.test(relative) && ['write', 'edit'].includes(call.name)) {
      scripts.delete(relative);
      const source = call.args.content;
      if (call.name !== 'write' || typeof source !== 'string') continue;
      const length = Buffer.byteLength(source);
      if (length > limits.maxTextBytes || length > budget) continue;
      budget -= length;
      const outputs = new Set();
      for (const literal of source.matchAll(/(["'])([^"'\r\n]{1,500})\1/g)) {
        if (!fileType.test(literal[2])) continue;
        const target = relativeFile(cwd, literal[2]);
        if (target) outputs.add(target);
        if (outputs.size >= 100) break;
      }
      if (outputs.size) scripts.set(relative, { path: relative, outputs, hash: crypto.createHash('sha256').update(source).digest('hex') });
    } else if (shell(call.name)) {
      hasShell = true;
      const digest = checksum(cwd, call.args.command, msg.content);
      if (digest && producers.has(digest.relative)) reads.set(digest.relative, digest.hash);
      const script = scripts.get(invokedScript(cwd, call.args.command));
      if (script && call.at && at >= call.at && at <= Date.now()) {
        for (const relative of script.outputs) {
          const times = producers.get(relative) || [];
          if (times.length < 64) times.push({ script, start: call.at, end: at });
          producers.set(relative, times);
        }
      }
    } else if (call.name === 'read' && relative && /\.(?:png|jpe?g|webp|gif)$/i.test(relative)) {
      const images = (Array.isArray(msg.content) ? msg.content : []).filter(b => b?.type === 'image');
      if (images.length === 1 && typeof images[0].data === 'string' && images[0].data.length <= budget) {
        // Resized SDK previews won't match the original, and cannot replace it.
        budget -= images[0].data.length;
        reads.set(relative, crypto.createHash('sha256').update(Buffer.from(images[0].data, 'base64')).digest('hex'));
      }
    }
  }
  finish();
  return result;
}

// Only checked native evidence invokes this for the exact application's
// temp/chat-* allocation. An answer or script string alone never authorizes a read.
function verifiedFiles(root, turns, stable, during) {
  const files = new Map(), scripts = new Map(), fileHashes = new Map();
  for (const turn of turns) for (const proof of turn.proofs) {
    const file = path.join(root, proof.relative), stat = stable(root, proof.relative);
    if (!stat || !stat.size || stat.size > BigInt(limits.maxHashBytes)) continue;
    try {
      if (proof.hash) {
        const key = JSON.stringify([proof.relative, versions.stamp(stat)]);
        if (!fileHashes.has(key)) fileHashes.set(key, metadata.readRecorded(root, proof.relative, versions.stamp(stat), limits.maxHashBytes).revision);
        if (fileHashes.get(key) !== proof.hash) continue;
      } else {
        // A read-only validator can mention an already existing input. Require
        // creation as well as last write inside the specific invocation.
        const born = Number(stat.birthtimeNs / 1000000n);
        if (born < proof.start || born > proof.end ||
            !during(stat, { start: proof.start, end: proof.end, inclusiveMillisecond: true })) continue;
        if (!scripts.has(proof.script)) {
          const script = metadata.read(root, path.join(root, proof.script), { maxBytes: limits.maxTextBytes });
          scripts.set(proof.script, script.stat.nlink === 1n && script.revision);
        }
        if (scripts.get(proof.script) !== proof.scriptHash) continue;
      }
      const old = files.get(proof.relative);
      if (old === null || old && old.owner.turnId !== turn.turnId) { files.set(proof.relative, null); continue; }
      files.set(proof.relative, { relative: proof.relative, path: file, name: path.basename(file),
        size: Number(stat.size), at: Math.round(Number(stat.mtimeNs) / 1e6), verifiedStamp: versions.stamp(stat), owner: turn });
    } catch (_) { /* Unavailable or replaced bytes remain unconfirmed. */ }
  }
  return [...files.values()].filter(Boolean);
}

module.exports = { outputTurns, verifiedFiles };
