'use strict';

const assert = require('node:assert/strict');
const dns = require('node:dns');
const https = require('node:https');
const tls = require('node:tls');
const { certificate } = require('../helpers/tls-fixture.cjs');
const { publicLookup } = require('../../main/package-media-request.cjs');
const payload = { orders: [{ id: 71, status: 'PAID', owner: 'not-visible' }] };

// Exercise a real TLS handshake and HTTP exchange. Simulate the public DNS
// answer and redirect only the already-checked socket to a private test server.
async function serve(t, respond, options = {}) {
  const material = certificate();
  const calls = [], sockets = new Set(), lookups = [];
  const server = https.createServer(material, (req, res) => {
    calls.push({ path: req.url, method: req.method, headers: req.headers, sni: req.socket.servername });
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (respond) respond(res, req);
    else res.end(JSON.stringify(payload));
  });
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    return new Promise(resolve => server.close(resolve));
  });
  t.mock.method(dns, 'lookup', (host, query, callback) => {
    lookups.push(host);
    assert.equal(query.all, true);
    options.beforeLookup?.();
    const records = [{ address: '8.8.8.8', family: 4 }, ...(options.extra || [])];
    queueMicrotask(() => callback(null, records));
  });
  const connect = tls.connect;
  t.mock.method(tls, 'connect', config => {
    assert.equal(config.lookup, publicLookup);
    assert.equal(config.rejectUnauthorized, true);
    assert.equal(config.port, 443);
    return connect({ ...config, port: server.address().port, ca: material.cert,
      lookup(host, opts, callback) {
        config.lookup(host, opts, (error, rows, family) => {
          if (error) return callback(error);
          assert.equal(opts.all ? rows[0].address : rows, '8.8.8.8');
          if (opts.all) callback(null, [{ address: '127.0.0.1', family: 4 }]);
          else callback(null, '127.0.0.1', family);
        });
      },
    });
  });
  return { calls, lookups };
}

module.exports = { serve, payload };
