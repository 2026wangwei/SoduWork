'use strict';

const fs = require('node:fs');
const { createRequire } = require('node:module');
const { pathToFileURL } = require('node:url');
const { Worker, parentPort, workerData } = require('node:worker_threads');
const MAX_BYTES = 32 * 1024 * 1024;
const maxPixels = 32_000_000;
const pngEnd = Buffer.from('0000000049454e44ae426082', 'hex');

function complete(bytes, type) {
  if (type === 'image/png') return bytes.length >= 45 && bytes.readUInt32BE(8) === 13 &&
    bytes.toString('ascii', 12, 16) === 'IHDR' && bytes.subarray(-12).equals(pngEnd);
  if (type === 'image/jpeg') return bytes.length > 4 && bytes.readUInt16BE(bytes.length - 2) === 0xffd9;
  return type === 'image/webp' && bytes.length >= 22 && bytes.readUInt32LE(4) === bytes.length - 8;
}

async function decode({ bytes, sdkEntry, type }) {
  // Use the same bundled decoders as the Pi SDK. Check the advertised size
  // before allocating decoded pixels, and keep decoding off the desktop loop.
  const fromSdk = createRequire(sdkEntry);
  const { getImageDimensions } = await import(pathToFileURL(fromSdk.resolve('@earendil-works/pi-tui')).href);
  const raw = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const header = type === 'image/jpeg' ? raw : raw.subarray(0, 32);
  const size = getImageDimensions(header.toString('base64'), type);
  if (!size || size.widthPx <= 0 || size.heightPx <= 0 || size.widthPx * size.heightPx > maxPixels) return false;
  const image = fromSdk('@silvia-odwyer/photon-node').PhotonImage.new_from_byteslice(bytes);
  try { return image.get_width() === size.widthPx && image.get_height() === size.heightPx; }
  finally { image.free(); }
}

if (workerData?.kind === 'validate-local-image') {
  decode(workerData).then(ok => parentPort.postMessage(ok), () => parentPort.postMessage(false));
}

async function validate(bytes, signal) {
  signal.throwIfAborted();
  if (!bytes.length || bytes.length > MAX_BYTES) throw Error('Invalid local image size');
  const media = require('./media-artifacts');
  const type = ['image/png', 'image/jpeg', 'image/webp'].find(mime => media._videoSignature(bytes.subarray(0, 16), mime));
  if (!complete(bytes, type)) throw Error('Invalid or incomplete local image');
  const sdkEntry = require('./session-helpers').entryCandidates({ isPackaged: Boolean(process.resourcesPath) }).find(fs.existsSync);
  if (!sdkEntry) throw Error('Image decoder is unavailable');
  const lifetime = AbortSignal.any([signal, AbortSignal.timeout(30000)]);
  const worker = new Worker(__filename, { workerData: { kind: 'validate-local-image', sdkEntry, type, bytes } });
  try {
    await new Promise((resolve, reject) => {
      const abort = () => reject(lifetime.reason);
      const settle = (ok) => {
        lifetime.removeEventListener('abort', abort);
        if (ok) resolve(); else reject(Error('Invalid local image pixels'));
      };
      lifetime.addEventListener('abort', abort, { once: true });
      worker.once('message', result => settle(result === true));
      worker.once('error', () => settle(false));
      worker.once('exit', () => settle(false));
      if (lifetime.aborted) abort();
    });
    return type;
  } finally { await worker.terminate(); }
}

module.exports = { validate, MAX_BYTES };
