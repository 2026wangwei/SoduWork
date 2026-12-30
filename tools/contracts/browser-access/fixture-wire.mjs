import assert from 'node:assert/strict';

const publicKeys = new Set();

// Observe the test popup's actual native boundary, never the website's JS.
// Forward the original port and messages. Only race tests pause delivery.
export function observe() {
  const connect = chrome.runtime.connectNative.bind(chrome.runtime);
  const trace = globalThis.trace = { connections: [], sent: [], replies: [] };
  const wire = globalThis.wire = { sent: [], replies: [] };
  // Only the synthetic test popup has this observer. Inspect selected data
  // at the cipher boundary and compare it to the actual native envelopes.
  const parse = bytes => JSON.parse(new TextDecoder().decode(bytes));
  const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
  const decrypt = crypto.subtle.decrypt.bind(crypto.subtle);
  crypto.subtle.encrypt = (algorithm, key, data) => {
    if (algorithm.name === 'AES-GCM') trace.sent.push(parse(data));
    return encrypt(algorithm, key, data);
  };
  crypto.subtle.decrypt = async (...args) => {
    const data = await decrypt(...args);
    if (args[0].name === 'AES-GCM') trace.replies.push(parse(data));
    return data;
  };
  const send = chrome.runtime.sendNativeMessage.bind(chrome.runtime);
  chrome.runtime.sendNativeMessage = (...args) => {
    trace.connections.push('unexpected one-shot call');
    return send(...args);
  };
  const execute = chrome.scripting.executeScript.bind(chrome.scripting);
  chrome.scripting.executeScript = async options => {
    const result = await execute(options);
    const stamp = result[0]?.result?.stamp;
    if (stamp) globalThis.observedStamp = stamp;
    return result;
  };
  chrome.runtime.connectNative = name => {
    const port = connect(name);
    trace.connections.push(name);
    const post = port.postMessage.bind(port);
    port.postMessage = message => {
      wire.sent.push(structuredClone(message));
      post(message);
    };
    port.onMessage.addListener(message => wire.replies.push(message));
    globalThis.testPort = port;
    return port;
  };
}

export function checkFrames([hello, ...frames], plaintext) {
  assert.deepEqual(Object.keys(hello).sort(), ['key', 'v']);
  assert.equal(hello.v, 1);
  assert.match(hello.key, /^B[A-Za-z0-9+/]{86}=$/);
  assert.ok(!publicKeys.has(hello.key));
  publicKeys.add(hello.key);
  assert.equal(frames.length, plaintext.length);
  for (const [i, packet] of frames.entries()) {
    assert.deepEqual(Object.keys(packet).sort(), ['data', 'seq', 'v']);
    assert.equal(packet.v, 1);
    assert.equal(packet.seq, i + 1);
    const bytes = Buffer.from(packet.data, 'base64');
    assert.equal(bytes.toString('base64'), packet.data);
    assert.equal(bytes.length, Buffer.byteLength(JSON.stringify(plaintext[i])) + 16);
    assert.doesNotMatch(bytes.toString('utf8'), /"subject"|"origin"|"rows"|"stamp"|BUG-\d{3}|PO-\d{3}|2026-12-|HIDDEN-CANARY/);
  }
  return frames.length;
}
