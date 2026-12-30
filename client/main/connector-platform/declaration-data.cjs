'use strict';

// Shared by offline authoring and trusted host preflight. No driver or Ajv dependency.
const credentials = require('../../core/creation-credentials');
const byteLimit = 1024 * 1024;
const forbidden = new Set(['__proto__', 'prototype', 'constructor', 'toString', 'valueOf']);

const allowedKey = key => !/[^\x00-\x7f]/.test(key) && !forbidden.has(key);

function parse(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new SyntaxError();
  if (bytes.byteLength > byteLimit) throw new RangeError();
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  // Bound nesting before materializing the tree. Inspect original tokens for
  // duplicate keys and lossy numbers, then let JSON.parse check the full grammar.
  const stack = [];
  const number = /-?[0-9]+/y;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '{' || ch === '[') {
      if (stack.length === 32) throw new RangeError();
      stack.push(ch === '{' ? new Set() : null);
    } else if (ch === '}' || ch === ']') {
      stack.pop();
    } else if (ch === '"') {
      const start = i;
      while (++i < text.length && text[i] !== '"') {
        if (text[i] === '\\') i++;
      }
      if (i >= text.length) throw new SyntaxError();
      const decoded = JSON.parse(text.slice(start, i + 1));
      if (!decoded.isWellFormed()) throw new SyntaxError();
      while (i + 1 < text.length && /\s/.test(text[i + 1])) i++;
      if (text[i + 1] === ':') {
        const keys = stack.at(-1);
        if (!allowedKey(decoded) || !keys || keys.has(decoded)) throw new SyntaxError();
        keys.add(decoded);
      }
    } else if (ch === '-' || (ch >= '0' && ch <= '9')) {
      number.lastIndex = i;
      const match = number.exec(text);
      if (!match) throw new SyntaxError();
      i = number.lastIndex - 1;
      if (/[eE.]/.test(text[i + 1] || '') || !Number.isSafeInteger(Number(match[0]))) throw new SyntaxError();
    }
  }
  return JSON.parse(text);
}

// This screen rejects obvious private configuration and active markup. Passing it
// never makes author text safe for indexing, prompting, rendering as HTML or execution.
const address = /\/\/|\b(?:\d{1,3}\.){3}\d{1,3}\b|(?:\b[a-z][\w.-]*|\[[a-f0-9:]+\]):\d{1,5}\b|[\w.+-]+@[\w.-]+\.[a-z]+/i;
const privateLiteral = /\bbearer\s+[a-z0-9._~+/=-]+|(?:authorization|cookie|password|(?:api|mcp)[-_ ]?key|token|secret)\s*[:=]\s*\S/i;
const secretField = /(?:password|passwd|privatekey|apikey|accesskey|secret|cookie|credential|authorization|token|sessionid|connectionstring|xmcpkey|^jwt$|^pwd$)/i;
const activeContent = /[\p{Cc}\p{Cf}]|<\/?[a-z!]|&lt;|\$\{|\{\{|\$\(|\b(?:javascript|vbscript)\s*:|\bdata:[-\w/+]+[;,]|\b(?:eval|require|fetch)\s*\(/iu;
const override = /\b(?:ignore|override|disregard)\s+(?:all\s+)?(?:previous|prior|system)\s+instructions?|(?:忽略|无视|覆盖)(?:之前|前面|系统|以上|此前)的?(?:指令|提示|要求)/iu;

function privateText(text) {
  if (address.test(text) || privateLiteral.test(text) ||
      credentials.contains(text) || credentials.privateDocument(text)) return true;
  // Distinguish Basic credentials from ordinary descriptions of basic information.
  for (const [, candidate] of text.matchAll(/\bbasic\s+([a-z0-9+/]+=*)/gi)) {
    if (Buffer.from(candidate, 'base64').includes(0x3a)) return true;
  }
  return false;
}

function contentProblem(value, seen = new Set()) {
  if (typeof value === 'string') {
    if (seen.has(value)) return;
    seen.add(value);
    const text = value.normalize('NFKC');
    if (activeContent.test(text) || override.test(text)) return 'UNSAFE_CONTENT';
    if (privateText(text)) return 'PRIVATE_DATA';
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      const issue = contentProblem(key, seen) || contentProblem(child, seen);
      if (issue) return issue;
    }
  }
}

const privateField = name => secretField.test(name.replaceAll('_', ''));

module.exports = { byteLimit, parse, allowedKey, contentProblem, privateField };
