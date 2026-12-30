// One ephemeral channel per Chrome native port. The launcher and Chrome
// establish the peer boundary. Key exchange alone cannot identify a host.
const version = 1;
const curve = { name: 'ECDH', namedCurve: 'P-256' };
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const encode = data => btoa(String.fromCharCode(...new Uint8Array(data)));
const maxBody = 12000; // Base64 plus envelope must fit a 16 KiB native frame.

function check(ok) {
  if (!ok) throw new Error('SCOPE_DENIED');
}

function decode(text, limit) {
  check(typeof text === 'string' && text.length <= Math.ceil(limit / 3) * 4);
  const bytes = Uint8Array.from(atob(text), c => c.charCodeAt(0));
  check(bytes.length <= limit && encode(bytes) === text);
  return bytes;
}

function direction(key, label) {
  let next = 1;
  function params(seq) {
    check(seq === next && next <= 4);
    next++;
    // Distinct directional keys and non-repeating 96-bit IVs per key.
    const iv = new Uint8Array(12);
    new DataView(iv.buffer).setUint32(8, seq);
    return { name: 'AES-GCM', iv, tagLength: 128, additionalData: encoder.encode(label + '/' + seq) };
  }
  async function seal(message) {
    const seq = next;
    const body = encoder.encode(JSON.stringify(message));
    check(body.length <= maxBody);
    const data = await crypto.subtle.encrypt(params(seq), key, body);
    return { v: version, seq, data: encode(data) };
  }
  async function open(frame) {
    check(frame?.v === version && Object.keys(frame).length === 3);
    const body = await crypto.subtle.decrypt(params(frame.seq), key, decode(frame.data, maxBody + 16));
    return JSON.parse(decoder.decode(body));
  }
  return { seal, open };
}

// The only cleartext packets are two application-independent public keys.
// Bind the protocol, both public keys, mode and direction to the derived keys.
export async function connectChannel(side, pilot, exchangeKey) {
  const client = side === 'extension';
  check((client || side === 'host') && typeof pilot === 'boolean');
  const keys = await crypto.subtle.generateKey(curve, false, ['deriveBits']);
  const local = encode(await crypto.subtle.exportKey('raw', keys.publicKey));
  const peer = await exchangeKey({ v: version, key: local });
  check(peer?.v === version && Object.keys(peer).length === 2 && peer.key !== local);
  const bytes = decode(peer.key, 65);
  check(bytes.length === 65 && bytes[0] === 4);
  const publicKey = await crypto.subtle.importKey('raw', bytes, curve, false, []);
  const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: publicKey }, keys.privateKey, 256);
  const material = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  new Uint8Array(bits).fill(0);
  const salt = encoder.encode(client ? local + '.' + peer.key : peer.key + '.' + local);
  async function derive(path, usage) {
    const label = ['soduwork-native', version, pilot ? 'pilot' : 'demo', path].join('/');
    const key = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: encoder.encode(label) },
      material, { name: 'AES-GCM', length: 256 }, false, [usage]);
    return direction(key, label);
  }
  const outbound = await derive(client ? 'request' : 'reply', 'encrypt');
  const inbound = await derive(client ? 'reply' : 'request', 'decrypt');
  return { seal: outbound.seal, open: inbound.open };
}
