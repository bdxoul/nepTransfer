'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const transfer = require('../public/js/transfer');

function makeFakeFile(name, bytes, type = 'application/octet-stream') {
  return {
    name,
    size: bytes.byteLength,
    type,
    slice(start, end) {
      const sub = bytes.subarray(start, end);
      return {
        async arrayBuffer() {
          return sub.buffer.slice(sub.byteOffset, sub.byteOffset + sub.byteLength);
        }
      };
    }
  };
}

function createChannelPair(options = {}) {
  const mk = () => ({
    readyState: 'open',
    bufferedAmount: 0,
    bufferedAmountLowThreshold: 0,
    listeners: {},
    peer: null,
    addEventListener(ev, fn) {
      this.listeners[ev] = this.listeners[ev] || [];
      this.listeners[ev].push(fn);
    },
    removeEventListener(ev, fn) {
      if (!this.listeners[ev]) return;
      this.listeners[ev] = this.listeners[ev].filter((f) => f !== fn);
    },
    emit(ev) {
      (this.listeners[ev] || []).forEach((fn) => fn());
    },
    send(data) {
      if (typeof data !== 'string' && options.corruptFirstBinary) {
        options.corruptFirstBinary = false;
        const copy = new Uint8Array(data.slice(0));
        copy[0] ^= 0xff;
        data = copy.buffer;
      }
      if (typeof data !== 'string' && options.simulateBackpressure) {
        this.bufferedAmount += data.byteLength;
        setTimeout(() => {
          this.bufferedAmount = Math.max(0, this.bufferedAmount - data.byteLength);
          if (this.bufferedAmount <= this.bufferedAmountLowThreshold) {
            this.emit('bufferedamountlow');
          }
        }, 5);
      }
      const target = this.peer;
      queueMicrotask(() => {
        if (!target || target.readyState !== 'open') return;
        if (typeof data === 'string') target.onControl(JSON.parse(data));
        else target.onBinary(data);
      });
    }
  });
  const a = mk();
  const b = mk();
  a.peer = b;
  b.peer = a;
  return { a, b };
}

test('Sha256 matches Node crypto across empty, boundary, and chunked updates', () => {
  const inputs = [
    Buffer.alloc(0),
    Buffer.from('abc'),
    Buffer.alloc(64, 0x61),
    Buffer.alloc(55, 0x42),
    Buffer.alloc(56, 0x43),
    crypto.randomBytes(200 * 1024 + 17)
  ];

  for (const buf of inputs) {
    const expected = crypto.createHash('sha256').update(buf).digest('hex');
    const hasher = new transfer.Sha256();
    for (let i = 0; i < buf.length; i += 777) {
      hasher.update(buf.subarray(i, Math.min(i + 777, buf.length)));
    }
    assert.equal(hasher.digestHex(), expected);
    // Non-destructive digest check
    assert.equal(hasher.digestHex(), expected);
  }
});

test('sanitizeFilename and clampChunkSize enforce safe defaults', () => {
  assert.equal(transfer.sanitizeFilename('../bad:file?.txt'), '.._bad_file_.txt');
  assert.equal(transfer.sanitizeFilename(''), 'download.bin');
  assert.equal(transfer.clampChunkSize(16384), 16384);
  assert.equal(transfer.clampChunkSize(999999), transfer.DEFAULT_CHUNK_SIZE);
});

test('End-to-end chunked binary transfer with backpressure and SHA-256 verification', async () => {
  const payload = crypto.randomBytes(180 * 1024 + 33);
  const emptyFilePayload = Buffer.alloc(0);
  const pair = createChannelPair({ simulateBackpressure: true });
  const receivedFiles = [];
  const senderHistory = [];
  const receiverHistory = [];
  let senderSnap = null;
  let receiverSnap = null;

  const sender = transfer.createTransferManager({
    getDataChannel: () => pair.a,
    sendControl: (m) => { pair.a.send(JSON.stringify(m)); return true; },
    getChunkSize: () => 16384,
    onStateChange: (s) => { senderSnap = s; },
    onHistoryEntry: (h) => senderHistory.push(h)
  });

  const receiver = transfer.createTransferManager({
    getDataChannel: () => pair.b,
    sendControl: (m) => { pair.b.send(JSON.stringify(m)); return true; },
    onStateChange: (s) => { receiverSnap = s; },
    onIncomingOffer: (offer) => receiver.acceptOffer(offer.transferId),
    onFileReady: (info) => receivedFiles.push(info),
    onHistoryEntry: (h) => receiverHistory.push(h)
  });

  pair.a.onControl = (m) => sender.handleControlMessage(m);
  pair.b.onControl = (m) => receiver.handleControlMessage(m);
  pair.b.onBinary = (d) => receiver.handleBinaryChunk(d);

  const res = sender.offerFiles([
    makeFakeFile('big.bin', payload),
    makeFakeFile('empty.txt', emptyFilePayload, 'text/plain')
  ]);
  assert.equal(res.ok, true);

  for (let i = 0; i < 60 && senderSnap?.status !== 'completed'; i++) {
    await new Promise((r) => setTimeout(r, 20));
  }

  assert.equal(senderSnap.status, 'completed');
  assert.equal(receiverSnap.status, 'completed');
  assert.equal(receivedFiles.length, 2);
  const gotBuf = Buffer.from(await receivedFiles[0].blob.arrayBuffer());
  assert.equal(Buffer.compare(gotBuf, payload), 0);
  assert.equal(receivedFiles[1].size, 0);
  assert.equal(senderHistory[0].status, 'completed');
  assert.equal(receiverHistory[0].status, 'completed');
});

test('Pause and resume mid-transfer preserves exact byte order and SHA-256', async () => {
  const payload = crypto.randomBytes(2000 * 1024);
  const pair = createChannelPair({ simulateBackpressure: true });
  const receivedFiles = [];
  let senderSnap = null;

  const sender = transfer.createTransferManager({
    getDataChannel: () => pair.a,
    sendControl: (m) => { pair.a.send(JSON.stringify(m)); return true; },
    getChunkSize: () => 16384,
    onStateChange: (s) => { senderSnap = s; }
  });

  const receiver = transfer.createTransferManager({
    getDataChannel: () => pair.b,
    sendControl: (m) => { pair.b.send(JSON.stringify(m)); return true; },
    onIncomingOffer: (offer) => receiver.acceptOffer(offer.transferId),
    onFileReady: (info) => receivedFiles.push(info)
  });

  pair.a.onControl = (m) => sender.handleControlMessage(m);
  pair.b.onControl = (m) => receiver.handleControlMessage(m);
  pair.b.onBinary = (d) => receiver.handleBinaryChunk(d);

  sender.offerFiles([makeFakeFile('paused.bin', payload)]);
  await new Promise((r) => setTimeout(r, 3));
  assert.equal(sender.pause(), true);

  for (let i = 0; i < 40 && senderSnap?.status !== 'paused'; i++) {
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.equal(senderSnap.status, 'paused');
  assert.ok(senderSnap.transferredBytes > 0 && senderSnap.transferredBytes < payload.byteLength);

  assert.equal(sender.resume(), true);
  for (let i = 0; i < 60 && senderSnap?.status !== 'completed'; i++) {
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(senderSnap.status, 'completed');
  assert.equal(receivedFiles.length, 1);
  assert.equal(Buffer.compare(Buffer.from(await receivedFiles[0].blob.arrayBuffer()), payload), 0);
});

test('Corrupted chunk triggers SHA-256 mismatch failure and blocks delivery', async () => {
  const payload = crypto.randomBytes(32 * 1024);
  const pair = createChannelPair({ corruptFirstBinary: true });
  const receivedFiles = [];
  let senderSnap = null;
  let receiverSnap = null;

  const sender = transfer.createTransferManager({
    getDataChannel: () => pair.a,
    sendControl: (m) => { pair.a.send(JSON.stringify(m)); return true; },
    getChunkSize: () => 16384,
    onStateChange: (s) => { senderSnap = s; }
  });

  const receiver = transfer.createTransferManager({
    getDataChannel: () => pair.b,
    sendControl: (m) => { pair.b.send(JSON.stringify(m)); return true; },
    onStateChange: (s) => { receiverSnap = s; },
    onIncomingOffer: (offer) => receiver.acceptOffer(offer.transferId),
    onFileReady: (info) => receivedFiles.push(info)
  });

  pair.a.onControl = (m) => sender.handleControlMessage(m);
  pair.b.onControl = (m) => receiver.handleControlMessage(m);
  pair.b.onBinary = (d) => receiver.handleBinaryChunk(d);

  sender.offerFiles([makeFakeFile('corrupt.bin', payload)]);
  for (let i = 0; i < 40 && receiverSnap?.status !== 'failed'; i++) {
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.equal(receiverSnap.status, 'failed');
  assert.match(receiverSnap.message, /SHA-256 mismatch/);
  assert.equal(senderSnap.status, 'failed');
  assert.equal(receivedFiles.length, 0);
});

test('Cancellation and interrupted DataChannel close clean up safely', async () => {
  const payload = crypto.randomBytes(1500 * 1024);
  const pair = createChannelPair({ simulateBackpressure: true });
  let senderSnap = null;
  let receiverSnap = null;

  const sender = transfer.createTransferManager({
    getDataChannel: () => pair.a,
    sendControl: (m) => { pair.a.send(JSON.stringify(m)); return true; },
    getChunkSize: () => 16384,
    onStateChange: (s) => { senderSnap = s; }
  });

  const receiver = transfer.createTransferManager({
    getDataChannel: () => pair.b,
    sendControl: (m) => { pair.b.send(JSON.stringify(m)); return true; },
    onStateChange: (s) => { receiverSnap = s; },
    onIncomingOffer: (offer) => receiver.acceptOffer(offer.transferId)
  });

  pair.a.onControl = (m) => sender.handleControlMessage(m);
  pair.b.onControl = (m) => receiver.handleControlMessage(m);
  pair.b.onBinary = (d) => receiver.handleBinaryChunk(d);

  sender.offerFiles([makeFakeFile('cancel.bin', payload)]);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sender.cancel(), true);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(senderSnap.status, 'cancelled');
  assert.equal(receiverSnap.status, 'cancelled');

  // Verify interrupted DataChannel close marks active transfer interrupted
  sender.offerFiles([makeFakeFile('drop.bin', payload)]);
  await new Promise((r) => setTimeout(r, 10));
  sender.handleChannelClosed();
  receiver.handleChannelClosed();
  assert.equal(senderSnap.status, 'interrupted');
  assert.equal(receiverSnap.status, 'interrupted');
});
