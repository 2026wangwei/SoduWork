'use strict';

// One authenticated datagram per desktop request. The temporary test Chrome
// inherits a per-request key, never a website credential or a device key.
const { createCipheriv, createDecipheriv, randomBytes } = require('node:crypto');
const { createConnection } = require('node:net');

const maxFrame = 4096;
const aad = Buffer.from('soduwork.browser-pilot/1/summary');

function seal(key, summary) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(aad);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(summary)), cipher.final()]);
  const frame = Buffer.concat([nonce, cipher.getAuthTag(), encrypted]);
  if (frame.length > maxFrame) throw Error('LIMIT_EXCEEDED');
  return frame;
}

function open(key, frame) {
  if (frame.length < 29 || frame.length > maxFrame) throw Error('SCOPE_DENIED');
  const decipher = createDecipheriv('aes-256-gcm', key, frame.subarray(0, 12));
  decipher.setAAD(aad);
  decipher.setAuthTag(frame.subarray(12, 28));
  const body = Buffer.concat([decipher.update(frame.subarray(28)), decipher.final()]);
  try { return JSON.parse(body.toString('utf8')); }
  finally { body.fill(0); }
}

async function deliver(summary) {
  const { SW_BROWSER_PIPE: path, SW_BROWSER_HANDOFF: token } = process.env;
  if (process.env.SW_BROWSER_PILOT !== '1' || !path || !/^[a-zA-Z0-9_-]{43}$/.test(token || '')) return false;
  const key = Buffer.from(token, 'base64url');
  delete process.env.SW_BROWSER_HANDOFF;
  try {
    const frame = seal(key, summary);
    return await new Promise(resolve => {
      const socket = createConnection({ path });
      const finish = ok => { socket.destroy(); resolve(ok); };
      socket.setTimeout(2500, () => finish(false));
      socket.once('error', () => finish(false));
      socket.once('close', () => resolve(false));
      socket.once('connect', () => socket.end(frame));
      socket.once('data', reply => finish(reply.length === 1 && reply[0] === 1));
    });
  } catch { return false; }
  finally { key.fill(0); }
}

module.exports = { deliver, open, seal, maxFrame };
