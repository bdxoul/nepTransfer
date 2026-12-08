'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const WebSocket = require('ws');
const { createAppServer } = require('../server/server');

function listenServer(options) {
  const { server, signaling } = createAppServer(options);
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        signaling,
        port: addr.port,
        baseHttp: `http://127.0.0.1:${addr.port}`,
        baseWs: `ws://127.0.0.1:${addr.port}/ws`,
        close: () =>
          new Promise((res) => {
            signaling.close();
            server.close(() => res());
          })
      });
    });
    server.on('error', reject);
  });
}

function connectWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const queue = [];
    const waiters = [];

    ws.on('message', (data) => {
      const parsed = JSON.parse(data.toString());
      if (waiters.length > 0) {
        const w = waiters.shift();
        w(parsed);
      } else {
        queue.push(parsed);
      }
    });

    ws.nextMessage = (timeoutMs = 2000) => {
      if (queue.length > 0) {
        return Promise.resolve(queue.shift());
      }
      return new Promise((res, rej) => {
        const timer = setTimeout(() => {
          const idx = waiters.indexOf(onMsg);
          if (idx !== -1) waiters.splice(idx, 1);
          rej(new Error('Timed out waiting for WS message'));
        }, timeoutMs);
        function onMsg(msg) {
          clearTimeout(timer);
          res(msg);
        }
        waiters.push(onMsg);
      });
    };

    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function requestHttp(urlOrOpts, method = 'GET') {
  return new Promise((resolve, reject) => {
    const onRes = (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8')
        });
      });
    };
    const req = typeof urlOrOpts === 'string'
      ? http.request(urlOrOpts, { method }, onRes)
      : http.request(Object.assign({ method }, urlOrOpts), onRes);
    req.on('error', reject);
    req.end();
  });
}

test('HTTP routes, health, static assets, method restriction, and traversal rejection', async () => {
  const srv = await listenServer();
  try {
    const home = await requestHttp(`${srv.baseHttp}/`);
    assert.equal(home.status, 200);
    assert.match(home.body, /nepTransfer/);

    const health = await requestHttp(`${srv.baseHttp}/health`);
    assert.equal(health.status, 200);
    const healthJson = JSON.parse(health.body);
    assert.equal(healthJson.status, 'ok');
    assert.equal(healthJson.signaling, true);

    const jsRes = await requestHttp(`${srv.baseHttp}/js/app.js`);
    assert.equal(jsRes.status, 200);
    assert.match(jsRes.headers['content-type'], /javascript/);

    const headRes = await requestHttp(`${srv.baseHttp}/health`, 'HEAD');
    assert.equal(headRes.status, 200);
    assert.equal(headRes.body, '');

    const postRes = await requestHttp(`${srv.baseHttp}/health`, 'POST');
    assert.equal(postRes.status, 405);

    const travRes = await requestHttp({
      hostname: '127.0.0.1',
      port: srv.port,
      path: '/%2e%2e/package.json'
    });
    assert.equal(travRes.status, 400);

    const missRes = await requestHttp(`${srv.baseHttp}/does-not-exist.txt`);
    assert.equal(missRes.status, 404);
  } finally {
    await srv.close();
  }
});

test('WS room creation, join, peer notifications, targeted signal relay, and leave cleanup', async () => {
  const srv = await listenServer();
  let sender;
  let receiver;
  try {
    sender = await connectWs(srv.baseWs);
    sender.send(JSON.stringify({ type: 'createRoom', deviceName: 'Phone' }));
    const created = await sender.nextMessage();
    assert.equal(created.type, 'roomCreated');
    assert.match(created.room, /^[0-9a-f]{32}$/);
    assert.match(created.peerId, /^[0-9a-f]{32}$/);

    receiver = await connectWs(srv.baseWs);
    receiver.send(JSON.stringify({ type: 'join', room: created.room, deviceName: 'Laptop' }));

    const joined = await receiver.nextMessage();
    assert.equal(joined.type, 'joined');
    assert.equal(joined.room, created.room);
    assert.equal(joined.peers.length, 1);
    assert.equal(joined.peers[0].peerId, created.peerId);
    assert.equal(joined.peers[0].deviceName, 'Phone');

    const peerJoined = await sender.nextMessage();
    assert.equal(peerJoined.type, 'peerJoined');
    assert.equal(peerJoined.peer.peerId, joined.peerId);
    assert.equal(peerJoined.peer.deviceName, 'Laptop');
    assert.equal(peerJoined.peerCount, 2);

    // Relay signal from sender to receiver
    sender.send(JSON.stringify({
      type: 'signal',
      to: joined.peerId,
      data: { kind: 'offer', sdp: 'dummy' }
    }));
    const relayedAck = await sender.nextMessage();
    assert.equal(relayedAck.type, 'signalRelayed');
    assert.equal(relayedAck.to, joined.peerId);

    const receivedSig = await receiver.nextMessage();
    assert.equal(receivedSig.type, 'signal');
    assert.equal(receivedSig.from, created.peerId);
    assert.deepEqual(receivedSig.data, { kind: 'offer', sdp: 'dummy' });

    // Receiver leaves -> sender notified
    receiver.send(JSON.stringify({ type: 'leave' }));
    const leftAck = await receiver.nextMessage();
    assert.equal(leftAck.type, 'left');
    const peerLeft = await sender.nextMessage();
    assert.equal(peerLeft.type, 'peerLeft');
    assert.equal(peerLeft.peerId, joined.peerId);

    // Sender leaves -> room deleted immediately
    sender.send(JSON.stringify({ type: 'leave' }));
    await sender.nextMessage();
    assert.equal(srv.signaling.getStats().rooms, 0);
  } finally {
    if (sender) sender.close();
    if (receiver) receiver.close();
    await srv.close();
  }
});

test('WS message validation, binary rejection, and /ws?room=<id> connection counting', async () => {
  const srv = await listenServer();
  let ws;
  try {
    ws = await connectWs(srv.baseWs);

    ws.send('not json');
    assert.equal((await ws.nextMessage()).error, 'Invalid JSON');

    ws.send(JSON.stringify([1, 2, 3]));
    assert.equal((await ws.nextMessage()).error, 'Message must be a JSON object');

    ws.send(JSON.stringify({ type: 'unknownType' }));
    assert.equal((await ws.nextMessage()).error, 'Unknown message type');

    ws.send(JSON.stringify({ type: 'join', room: 'bad-id' }));
    assert.equal((await ws.nextMessage()).error, 'Invalid room id');

    ws.send(Buffer.from([1, 2, 3]), { binary: true });
    assert.equal((await ws.nextMessage()).error, 'Binary messages are not supported');

    ws.close();
    await new Promise((r) => setTimeout(r, 50));

    // Auto-join non-existent room should reject without corrupting connection count
    const badRoomId = 'a'.repeat(32);
    const badWs = new WebSocket(`${srv.baseWs}?room=${badRoomId}`);
    const msgs = [];
    await new Promise((resolve) => {
      badWs.on('message', (d) => msgs.push(JSON.parse(d.toString())));
      badWs.on('close', resolve);
    });
    assert.equal(msgs[0].type, 'error');
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(srv.signaling.getStats().connections, 0);
  } finally {
    if (ws) ws.close();
    await srv.close();
  }
});

test('Limits (maxPeersPerRoom, maxConnections) and unused room TTL expiry', async () => {
  const srv = await listenServer({
    ttl: 80,
    cleanupIntervalMs: 30,
    maxPeersPerRoom: 2,
    maxConnections: 3
  });
  const clients = [];
  try {
    const c1 = await connectWs(srv.baseWs);
    clients.push(c1);
    c1.send(JSON.stringify({ type: 'createRoom' }));
    const created = await c1.nextMessage();

    const c2 = await connectWs(srv.baseWs);
    clients.push(c2);
    c2.send(JSON.stringify({ type: 'join', room: created.room }));
    assert.equal((await c2.nextMessage()).type, 'joined');
    assert.equal((await c1.nextMessage()).type, 'peerJoined');

    // 3rd client hits maxPeersPerRoom
    const c3 = await connectWs(srv.baseWs);
    clients.push(c3);
    c3.send(JSON.stringify({ type: 'join', room: created.room }));
    assert.equal((await c3.nextMessage()).error, 'Room full');

    // 4th client hits maxConnections
    const c4 = new WebSocket(srv.baseWs);
    const c4Messages = [];
    await new Promise((resolve) => {
      c4.on('message', (d) => c4Messages.push(JSON.parse(d.toString())));
      c4.on('close', resolve);
    });
    assert.equal(c4Messages[0].error, 'Too many connections');

    // Unused/idle room expires after ttl
    const exp1 = await c1.nextMessage(1000);
    const exp2 = await c2.nextMessage(1000);
    assert.equal(exp1.type, 'roomExpired');
    assert.equal(exp2.type, 'roomExpired');
    assert.equal(srv.signaling.getStats().rooms, 0);
  } finally {
    for (const c of clients) {
      try { c.close(); } catch (e) { /* ignore */ }
    }
    await srv.close();
  }
});
