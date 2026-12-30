'use strict';

// Chrome Native Messaging uses a native-endian uint32 byte length and UTF-8.
// stdout carries protocol frames only. Never print an input or parser error.
const { endianness } = require('node:os');
const { connectChannel } = require('../extension/secure-channel.mjs');
const { createGrant, LIFETIME_MS } = require('./grant.cjs');

const MAX_BYTES = 16 * 1024;
const little = endianness() === 'LE';
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function encode(reply) {
  const body = Buffer.from(JSON.stringify(reply));
  if (body.length > MAX_BYTES) throw new Error('LIMIT_EXCEEDED');
  const header = Buffer.alloc(4);
  if (little) header.writeUInt32LE(body.length);
  else header.writeUInt32BE(body.length);
  return Buffer.concat([header, body]);
}

// Serial consumption also handles fragmented and coalesced frames. Only a
// bounded incomplete frame is carried over to the next input chunk.
async function* packets(input) {
  let buffer = Buffer.alloc(0);
  for await (const chunk of input) {
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
    while (buffer.length >= 4) {
      const size = little ? buffer.readUInt32LE() : buffer.readUInt32BE();
      if (!size || size > MAX_BYTES) return;
      if (buffer.length < 4 + size) break;
      const body = buffer.subarray(4, 4 + size);
      buffer = buffer.subarray(4 + size);
      yield JSON.parse(decoder.decode(body));
    }
  }
}

async function serve(grant, input, output) {
  let finished = false;
  const timeout = setTimeout(finish, LIFETIME_MS);
  function finish() {
    if (finished) return;
    finished = true;
    clearTimeout(timeout);
    grant.close();
    input.destroy();
    if (!output.destroyed) output.end();
  }
  output.once('error', finish);
  let channel;
  try {
    for await (const packet of packets(input)) {
      if (!channel) {
        let hello;
        channel = await connectChannel('host', grant.pilot, key => { hello = key; return packet; });
        if (!finished) output.write(encode(hello));
        continue;
      }
      let reply = grant.receive(await channel.open(packet));
      if (reply.delivery) {
        const delivered = await require('./delivery.cjs').deliver(reply.delivery);
        reply = delivered === true ? { ok: true } : { ok: false, code: 'UNAVAILABLE' };
      }
      const sealed = await channel.seal(reply);
      if (!finished) output.write(encode(sealed));
      if (grant.closed) break;
    }
  } catch {
    // Invalid framing, key exchange, authentication or delivery fails closed.
    // There is no plaintext error or fallback protocol on this port.
  } finally {
    finish();
  }
}

const grant = createGrant(process.argv[2], process.env);
if (!grant) process.exitCode = 1;
else void serve(grant, process.stdin, process.stdout);
