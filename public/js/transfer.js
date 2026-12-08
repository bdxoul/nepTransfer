'use strict';

(function (global) {
  'use strict';

  var DEFAULT_CHUNK_SIZE = 64 * 1024; // 64 KB
  var ALLOWED_CHUNK_SIZES = [16384, 32768, 65536, 131072, 262144];

  var SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);

  /**
   * Incremental FIPS 180-4 SHA-256 implementation so large files can be hashed
   * chunk-by-chunk without loading entire files into memory or requiring HTTPS.
   */
  function Sha256() {
    this.h = new Uint32Array([
      0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
      0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
    ]);
    this.block = new Uint8Array(64);
    this.blockLen = 0;
    this.totalBytes = 0;
    this.w = new Uint32Array(64);
  }

  Sha256.prototype._compress = function (chunk, offset) {
    var w = this.w;
    var i;
    for (i = 0; i < 16; i++) {
      var j = offset + i * 4;
      w[i] = ((chunk[j] << 24) | (chunk[j + 1] << 16) | (chunk[j + 2] << 8) | chunk[j + 3]) >>> 0;
    }
    for (i = 16; i < 64; i++) {
      var s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      var s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    var a = this.h[0], b = this.h[1], c = this.h[2], d = this.h[3];
    var e = this.h[4], f = this.h[5], g = this.h[6], h = this.h[7];

    for (i = 0; i < 64; i++) {
      var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      var ch = (e & f) ^ ((~e) & g);
      var temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      var maj = (a & b) ^ (a & c) ^ (b & c);
      var temp2 = (S0 + maj) >>> 0;

      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }

    this.h[0] = (this.h[0] + a) >>> 0;
    this.h[1] = (this.h[1] + b) >>> 0;
    this.h[2] = (this.h[2] + c) >>> 0;
    this.h[3] = (this.h[3] + d) >>> 0;
    this.h[4] = (this.h[4] + e) >>> 0;
    this.h[5] = (this.h[5] + f) >>> 0;
    this.h[6] = (this.h[6] + g) >>> 0;
    this.h[7] = (this.h[7] + h) >>> 0;
  };

  Sha256.prototype.update = function (input) {
    var data = input instanceof Uint8Array ? input : new Uint8Array(input);
    var len = data.length;
    if (len === 0) return this;
    this.totalBytes += len;

    var pos = 0;
    if (this.blockLen > 0) {
      var need = 64 - this.blockLen;
      var take = len < need ? len : need;
      this.block.set(data.subarray(0, take), this.blockLen);
      this.blockLen += take;
      pos += take;
      if (this.blockLen === 64) {
        this._compress(this.block, 0);
        this.blockLen = 0;
      }
    }

    while (pos + 64 <= len) {
      this._compress(data, pos);
      pos += 64;
    }

    if (pos < len) {
      this.block.set(data.subarray(pos), 0);
      this.blockLen = len - pos;
    }
    return this;
  };

  Sha256.prototype.digestHex = function () {
    var savedH = new Uint32Array(this.h);
    var savedBlock = new Uint8Array(this.block);
    var savedBlockLen = this.blockLen;
    var totalBits = this.totalBytes * 8;

    this.block[this.blockLen++] = 0x80;
    if (this.blockLen > 56) {
      this.block.fill(0, this.blockLen, 64);
      this._compress(this.block, 0);
      this.blockLen = 0;
    }
    this.block.fill(0, this.blockLen, 56);

    var highBits = Math.floor(totalBits / 0x100000000);
    var lowBits = totalBits >>> 0;
    this.block[56] = (highBits >>> 24) & 0xff;
    this.block[57] = (highBits >>> 16) & 0xff;
    this.block[58] = (highBits >>> 8) & 0xff;
    this.block[59] = highBits & 0xff;
    this.block[60] = (lowBits >>> 24) & 0xff;
    this.block[61] = (lowBits >>> 16) & 0xff;
    this.block[62] = (lowBits >>> 8) & 0xff;
    this.block[63] = lowBits & 0xff;
    this._compress(this.block, 0);

    var out = '';
    for (var i = 0; i < 8; i++) {
      out += ('00000000' + this.h[i].toString(16)).slice(-8);
    }

    this.h = savedH;
    this.block = savedBlock;
    this.blockLen = savedBlockLen;
    return out;
  };

  function sanitizeFilename(name) {
    if (typeof name !== 'string') return 'download.bin';
    var cleaned = name.replace(/[\x00-\x1f\x7f/\\?%*:|"<>]/g, '_').trim();
    return cleaned || 'download.bin';
  }

  function createTransferId() {
    if (global.crypto && typeof global.crypto.getRandomValues === 'function') {
      var arr = new Uint8Array(12);
      global.crypto.getRandomValues(arr);
      return Array.prototype.map.call(arr, function (b) {
        return ('00' + b.toString(16)).slice(-2);
      }).join('');
    }
    return Date.now().toString(16) + Math.random().toString(16).slice(2, 10);
  }

  function clampChunkSize(size) {
    var n = Number(size);
    if (ALLOWED_CHUNK_SIZES.indexOf(n) !== -1) {
      return n;
    }
    return DEFAULT_CHUNK_SIZE;
  }

  function waitForBackpressure(dc, maxBuffered, shouldAbort) {
    if (!dc || dc.readyState !== 'open') {
      return Promise.reject(new Error('DataChannel closed'));
    }
    if (dc.bufferedAmount <= maxBuffered) {
      return Promise.resolve();
    }

    dc.bufferedAmountLowThreshold = Math.floor(maxBuffered / 2);

    return new Promise(function (resolve, reject) {
      var settled = false;
      var pollTimer = null;

      function cleanup() {
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
        if (typeof dc.removeEventListener === 'function') {
          dc.removeEventListener('bufferedamountlow', check);
          dc.removeEventListener('close', onClose);
        }
      }

      function finish(err) {
        if (settled) return;
        settled = true;
        cleanup();
        if (err) reject(err);
        else resolve();
      }

      function onClose() {
        finish(new Error('DataChannel closed'));
      }

      function check() {
        if (shouldAbort()) {
          finish(new Error('Transfer aborted'));
          return;
        }
        if (dc.readyState !== 'open') {
          finish(new Error('DataChannel closed'));
          return;
        }
        if (dc.bufferedAmount <= maxBuffered) {
          finish(null);
        }
      }

      if (typeof dc.addEventListener === 'function') {
        dc.addEventListener('bufferedamountlow', check);
        dc.addEventListener('close', onClose);
      }
      pollTimer = setInterval(check, 25);
    });
  }

  function createTransferManager(options) {
    var opts = options || {};
    var session = null;
    var lastEmitAt = 0;

    function log(msg) {
      if (typeof opts.onLog === 'function') opts.onLog(msg);
    }

    function sendCtrl(payload) {
      if (typeof opts.sendControl === 'function') {
        return opts.sendControl(payload);
      }
      return false;
    }

    function recordHistory(status) {
      if (!session || typeof opts.onHistoryEntry !== 'function') return;
      opts.onHistoryEntry({
        id: session.id,
        direction: session.direction,
        status: status,
        files: session.files.map(function (f) {
          return { name: f.name, size: f.size, sha256Verified: Boolean(f.sha256Verified) };
        }),
        totalBytes: session.totalBytes,
        transferredBytes: session.transferredBytes,
        timestamp: new Date().toISOString()
      });
    }

    function computeSnapshot() {
      if (!session) {
        return {
          status: 'idle',
          direction: null,
          transferId: null,
          files: [],
          currentFileIndex: -1,
          currentFileName: '',
          transferredBytes: 0,
          totalBytes: 0,
          speedBps: 0,
          message: 'No active transfer.'
        };
      }
      var current = session.files[session.currentFileIndex] || null;
      return {
        status: session.status,
        direction: session.direction,
        transferId: session.id,
        files: session.files.map(function (f) {
          return {
            fileId: f.fileId,
            name: f.name,
            size: f.size,
            mime: f.mime,
            transferred: f.transferred || 0,
            sha256Verified: Boolean(f.sha256Verified)
          };
        }),
        currentFileIndex: session.currentFileIndex,
        currentFileName: current ? current.name : '',
        transferredBytes: session.transferredBytes,
        totalBytes: session.totalBytes,
        speedBps: session.speedBps || 0,
        message: session.message || ''
      };
    }

    function emitState(force) {
      if (typeof opts.onStateChange !== 'function') return;
      var now = Date.now();
      if (!force && now - lastEmitAt < 120) return;
      lastEmitAt = now;
      opts.onStateChange(computeSnapshot());
    }

    function updateSpeed(bytesDelta) {
      if (!session) return;
      var now = Date.now();
      if (!session.speedWindowStart) {
        session.speedWindowStart = now;
        session.speedWindowBytes = 0;
      }
      session.speedWindowBytes += bytesDelta;
      var elapsed = now - session.speedWindowStart;
      if (elapsed >= 400) {
        var instant = (session.speedWindowBytes * 1000) / elapsed;
        session.speedBps = session.speedBps ? (session.speedBps * 0.4 + instant * 0.6) : instant;
        session.speedWindowStart = now;
        session.speedWindowBytes = 0;
      }
    }

    function cleanupSessionWriters(s) {
      if (!s) return;
      for (var i = 0; i < s.files.length; i++) {
        var f = s.files[i];
        if (f.writer) {
          try { f.writer.abort(); } catch (err) { /* ignore */ }
          f.writer = null;
        }
        f.chunks = null;
        f.sha = null;
        f.rawFile = null;
      }
    }

    function finishWithStatus(status, message) {
      if (!session) return;
      session.status = status;
      session.speedBps = 0;
      session.message = message;
      if (status !== 'completed') {
        cleanupSessionWriters(session);
      }
      recordHistory(status);
      emitState(true);
    }

    function offerFiles(fileList) {
      var dc = typeof opts.getDataChannel === 'function' ? opts.getDataChannel() : null;
      if (!dc || dc.readyState !== 'open') {
        return { error: 'DataChannel is not open yet.' };
      }
      if (session && (session.status === 'sending' || session.status === 'receiving' || session.status === 'waiting-accept')) {
        return { error: 'A transfer is already in progress.' };
      }
      var rawFiles = Array.prototype.slice.call(fileList || []);
      if (rawFiles.length === 0) {
        return { error: 'Select at least one file first.' };
      }

      var totalBytes = 0;
      var files = rawFiles.map(function (file, idx) {
        totalBytes += file.size;
        return {
          fileId: 'f' + idx,
          name: sanitizeFilename(file.name),
          size: file.size,
          mime: file.type || 'application/octet-stream',
          rawFile: file,
          transferred: 0,
          sha: new Sha256(),
          sha256Verified: false
        };
      });

      var transferId = createTransferId();
      session = {
        id: transferId,
        direction: 'send',
        status: 'waiting-accept',
        files: files,
        currentFileIndex: 0,
        transferredBytes: 0,
        totalBytes: totalBytes,
        speedBps: 0,
        pauseRequested: false,
        cancelRequested: false,
        sendingLoopActive: false,
        message: 'Waiting for recipient to accept (' + files.length + ' file(s))…'
      };

      sendCtrl({
        type: 'transfer-offer',
        transferId: transferId,
        files: files.map(function (f) {
          return { fileId: f.fileId, name: f.name, size: f.size, mime: f.mime };
        })
      });
      log('Sent file offer (' + files.length + ' file(s))');
      emitState(true);
      return { ok: true, transferId: transferId };
    }

    function pumpSendLoop() {
      if (!session || session.direction !== 'send' || session.sendingLoopActive) {
        return;
      }
      var currentSession = session;
      currentSession.sendingLoopActive = true;
      currentSession.status = 'sending';
      currentSession.pauseRequested = false;
      currentSession.message = 'Sending files…';
      emitState(true);

      var chunkSize = clampChunkSize(typeof opts.getChunkSize === 'function' ? opts.getChunkSize() : DEFAULT_CHUNK_SIZE);
      var maxBuffered = Math.max(chunkSize * 8, 512 * 1024);

      function sendNextFile() {
        if (session !== currentSession || currentSession.cancelRequested) {
          currentSession.sendingLoopActive = false;
          return;
        }
        if (currentSession.pauseRequested) {
          currentSession.sendingLoopActive = false;
          currentSession.status = 'paused';
          currentSession.speedBps = 0;
          var pausedFile = currentSession.files[currentSession.currentFileIndex];
          sendCtrl({
            type: 'transfer-paused',
            transferId: currentSession.id,
            fileIndex: currentSession.currentFileIndex,
            offset: pausedFile ? pausedFile.transferred : 0
          });
          currentSession.message = 'Transfer paused.';
          emitState(true);
          return;
        }
        if (currentSession.currentFileIndex >= currentSession.files.length) {
          currentSession.sendingLoopActive = false;
          currentSession.message = 'All files sent. Waiting for integrity confirmation…';
          emitState(true);
          return;
        }

        var fileEntry = currentSession.files[currentSession.currentFileIndex];
        if (!fileEntry.started) {
          fileEntry.started = true;
          sendCtrl({
            type: 'file-start',
            transferId: currentSession.id,
            fileId: fileEntry.fileId,
            index: currentSession.currentFileIndex,
            totalFiles: currentSession.files.length,
            name: fileEntry.name,
            size: fileEntry.size,
            mime: fileEntry.mime,
            offset: fileEntry.transferred
          });
        }

        function sendNextChunk() {
          if (session !== currentSession || currentSession.cancelRequested) {
            currentSession.sendingLoopActive = false;
            return;
          }
          if (currentSession.pauseRequested) {
            sendNextFile();
            return;
          }
          if (fileEntry.transferred >= fileEntry.size) {
            var digest = fileEntry.sha.digestHex();
            fileEntry.sentDigest = digest;
            sendCtrl({
              type: 'file-end',
              transferId: currentSession.id,
              fileId: fileEntry.fileId,
              sha256: digest
            });
            currentSession.currentFileIndex++;
            sendNextFile();
            return;
          }

          var dc = typeof opts.getDataChannel === 'function' ? opts.getDataChannel() : null;
          waitForBackpressure(dc, maxBuffered, function () {
            return session !== currentSession || currentSession.cancelRequested || currentSession.pauseRequested;
          }).then(function () {
            if (session !== currentSession || currentSession.cancelRequested || currentSession.pauseRequested) {
              sendNextFile();
              return null;
            }
            var end = Math.min(fileEntry.transferred + chunkSize, fileEntry.size);
            var slice = fileEntry.rawFile.slice(fileEntry.transferred, end);
            return slice.arrayBuffer().then(function (buf) {
              if (session !== currentSession || currentSession.cancelRequested) {
                return;
              }
              if (!dc || dc.readyState !== 'open') {
                throw new Error('DataChannel closed');
              }
              var u8 = new Uint8Array(buf);
              fileEntry.sha.update(u8);
              dc.send(buf);
              fileEntry.transferred += u8.byteLength;
              currentSession.transferredBytes += u8.byteLength;
              updateSpeed(u8.byteLength);
              emitState(false);
              sendNextChunk();
            });
          }).catch(function (err) {
            if (session !== currentSession) return;
            currentSession.sendingLoopActive = false;
            if (currentSession.pauseRequested) {
              sendNextFile();
              return;
            }
            if (!currentSession.cancelRequested) {
              log('Send error: ' + (err && err.message ? err.message : 'unknown'));
              finishWithStatus('interrupted', 'Connection interrupted while sending.');
            }
          });
        }

        sendNextChunk();
      }

      sendNextFile();
    }

    function acceptOffer(transferId, fileHandles) {
      if (!session || session.id !== transferId || session.direction !== 'receive' || session.status !== 'pending-accept') {
        return false;
      }
      for (var i = 0; i < session.files.length; i++) {
        var f = session.files[i];
        f.writer = fileHandles && fileHandles[f.fileId] ? fileHandles[f.fileId] : null;
        f.chunks = f.writer ? null : [];
        f.sha = new Sha256();
      }
      session.status = 'receiving';
      session.message = 'Accepted. Waiting for data…';
      sendCtrl({ type: 'transfer-accept', transferId: transferId });
      log('Accepted incoming transfer (' + session.files.length + ' file(s))');
      emitState(true);
      return true;
    }

    function rejectOffer(transferId) {
      if (!session || session.id !== transferId || session.direction !== 'receive') {
        return false;
      }
      sendCtrl({ type: 'transfer-reject', transferId: transferId, reason: 'Recipient declined' });
      log('Rejected incoming transfer');
      finishWithStatus('rejected', 'Transfer rejected.');
      return true;
    }

    function pause() {
      if (!session) return false;
      if (session.direction === 'send' && session.status === 'sending') {
        session.pauseRequested = true;
        session.message = 'Pausing…';
        emitState(true);
        return true;
      }
      if (session.direction === 'receive' && session.status === 'receiving') {
        sendCtrl({ type: 'transfer-pause', transferId: session.id });
        session.message = 'Pause requested…';
        emitState(true);
        return true;
      }
      return false;
    }

    function resume() {
      if (!session || session.status !== 'paused') return false;
      var dc = typeof opts.getDataChannel === 'function' ? opts.getDataChannel() : null;
      if (!dc || dc.readyState !== 'open') return false;

      if (session.direction === 'send') {
        sendCtrl({ type: 'transfer-resume', transferId: session.id });
        pumpSendLoop();
        return true;
      }
      if (session.direction === 'receive') {
        session.status = 'receiving';
        session.message = 'Resuming transfer…';
        sendCtrl({ type: 'transfer-resume', transferId: session.id });
        emitState(true);
        return true;
      }
      return false;
    }

    function cancel() {
      if (!session) return false;
      if (session.status === 'completed' || session.status === 'cancelled' || session.status === 'rejected' || session.status === 'failed') {
        return false;
      }
      session.cancelRequested = true;
      sendCtrl({ type: 'transfer-cancel', transferId: session.id, by: session.direction });
      log('Transfer cancelled');
      finishWithStatus('cancelled', 'Transfer cancelled.');
      return true;
    }

    function handleControlMessage(msg) {
      if (!msg || typeof msg.type !== 'string') return;

      switch (msg.type) {
        case 'transfer-offer': {
          if (!Array.isArray(msg.files) || typeof msg.transferId !== 'string') return;
          if (session && (session.status === 'sending' || session.status === 'receiving')) {
            sendCtrl({ type: 'transfer-reject', transferId: msg.transferId, reason: 'Peer busy' });
            return;
          }
          var totalBytes = 0;
          var files = msg.files.map(function (f) {
            var sz = Math.max(0, Number(f.size) || 0);
            totalBytes += sz;
            return {
              fileId: String(f.fileId || ''),
              name: sanitizeFilename(f.name),
              size: sz,
              mime: typeof f.mime === 'string' && f.mime ? f.mime : 'application/octet-stream',
              transferred: 0,
              sha: null,
              sha256Verified: false
            };
          });
          session = {
            id: msg.transferId,
            direction: 'receive',
            status: 'pending-accept',
            files: files,
            currentFileIndex: 0,
            transferredBytes: 0,
            totalBytes: totalBytes,
            speedBps: 0,
            writeChain: Promise.resolve(),
            message: 'Incoming file offer (' + files.length + ' file(s)).'
          };
          log('Received file offer (' + files.length + ' file(s))');
          emitState(true);
          if (typeof opts.onIncomingOffer === 'function') {
            opts.onIncomingOffer(computeSnapshot());
          }
          break;
        }

        case 'transfer-accept':
          if (session && session.id === msg.transferId && session.direction === 'send') {
            log('Recipient accepted transfer');
            pumpSendLoop();
          }
          break;

        case 'transfer-reject':
          if (session && session.id === msg.transferId && session.direction === 'send') {
            log('Recipient rejected transfer');
            finishWithStatus('rejected', 'Recipient rejected the transfer.');
          }
          break;

        case 'transfer-pause':
          if (session && session.id === msg.transferId && session.direction === 'send' && session.status === 'sending') {
            session.pauseRequested = true;
            emitState(true);
          }
          break;

        case 'transfer-paused':
          if (session && session.id === msg.transferId && session.direction === 'receive') {
            session.status = 'paused';
            session.speedBps = 0;
            session.message = 'Transfer paused.';
            emitState(true);
          }
          break;

        case 'transfer-resume':
          if (!session || session.id !== msg.transferId) return;
          if (session.direction === 'send' && session.status === 'paused') {
            pumpSendLoop();
          } else if (session.direction === 'receive' && session.status === 'paused') {
            session.status = 'receiving';
            session.message = 'Receiving files…';
            emitState(true);
          }
          break;

        case 'transfer-cancel':
          if (session && session.id === msg.transferId) {
            session.cancelRequested = true;
            log('Peer cancelled transfer');
            finishWithStatus('cancelled', 'Transfer cancelled by peer.');
          }
          break;

        case 'file-start':
          if (session && session.id === msg.transferId && session.direction === 'receive') {
            session.currentFileIndex = Number(msg.index) || 0;
            var startedFile = session.files[session.currentFileIndex];
            session.message = startedFile ? 'Receiving ' + startedFile.name + '…' : 'Receiving…';
            emitState(true);
          }
          break;

        case 'file-end': {
          if (!session || session.id !== msg.transferId || session.direction !== 'receive') return;
          var currentSession = session;
          var fileEntry = currentSession.files[currentSession.currentFileIndex];
          if (!fileEntry || fileEntry.fileId !== msg.fileId) return;

          currentSession.writeChain = currentSession.writeChain.then(function () {
            if (session !== currentSession || currentSession.cancelRequested) return;
            var actualSha = fileEntry.sha ? fileEntry.sha.digestHex() : '';
            if (!actualSha || actualSha !== msg.sha256) {
              sendCtrl({
                type: 'file-ack',
                transferId: currentSession.id,
                fileId: fileEntry.fileId,
                ok: false,
                sha256: actualSha,
                error: 'SHA-256 mismatch'
              });
              log('Integrity check failed for ' + fileEntry.name);
              finishWithStatus('failed', 'Integrity check failed (SHA-256 mismatch) for ' + fileEntry.name + '.');
              return;
            }

            fileEntry.sha256Verified = true;
            var finalizePromise = fileEntry.writer
              ? fileEntry.writer.close().then(function () {
                  fileEntry.writer = null;
                  return null;
                })
              : Promise.resolve(new Blob(fileEntry.chunks || [], { type: fileEntry.mime }));

            return finalizePromise.then(function (blob) {
              fileEntry.chunks = null;
              fileEntry.sha = null;
              sendCtrl({
                type: 'file-ack',
                transferId: currentSession.id,
                fileId: fileEntry.fileId,
                ok: true,
                sha256: actualSha
              });
              if (typeof opts.onFileReady === 'function') {
                opts.onFileReady({
                  name: fileEntry.name,
                  size: fileEntry.size,
                  mime: fileEntry.mime,
                  sha256: actualSha,
                  savedViaPicker: !blob,
                  blob: blob
                });
              }
              currentSession.currentFileIndex++;
              if (currentSession.currentFileIndex >= currentSession.files.length) {
                sendCtrl({ type: 'transfer-complete', transferId: currentSession.id });
                log('Transfer complete and SHA-256 verified');
                finishWithStatus('completed', 'All files received and verified (SHA-256).');
              } else {
                emitState(true);
              }
            });
          }).catch(function (err) {
            if (session === currentSession) {
              finishWithStatus('failed', 'Failed saving file: ' + (err && err.message ? err.message : 'unknown'));
            }
          });
          break;
        }

        case 'file-ack':
          if (session && session.id === msg.transferId && session.direction === 'send') {
            for (var i = 0; i < session.files.length; i++) {
              if (session.files[i].fileId === msg.fileId) {
                session.files[i].sha256Verified = Boolean(msg.ok);
                break;
              }
            }
            if (!msg.ok) {
              log('Receiver reported integrity failure: ' + (msg.error || 'unknown'));
              finishWithStatus('failed', 'Integrity verification failed on receiver.');
            } else {
              emitState(true);
            }
          }
          break;

        case 'transfer-complete':
          if (session && session.id === msg.transferId && session.direction === 'send') {
            log('Transfer complete and verified by recipient');
            finishWithStatus('completed', 'All files sent and verified (SHA-256).');
          }
          break;

        default:
          break;
      }
    }

    function handleBinaryChunk(data) {
      if (!session || session.direction !== 'receive' || session.cancelRequested) return;
      if (session.status !== 'receiving' && session.status !== 'paused') return;

      var currentSession = session;
      var fileEntry = currentSession.files[currentSession.currentFileIndex];
      if (!fileEntry) return;

      var toArrayBuffer = (data instanceof ArrayBuffer)
        ? Promise.resolve(data)
        : (typeof Blob !== 'undefined' && data instanceof Blob && typeof data.arrayBuffer === 'function'
          ? data.arrayBuffer()
          : Promise.resolve(new Uint8Array(data).buffer));

      currentSession.writeChain = currentSession.writeChain.then(function () {
        if (session !== currentSession || currentSession.cancelRequested) return;
        return toArrayBuffer.then(function (buf) {
          if (session !== currentSession || currentSession.cancelRequested) return;
          var u8 = new Uint8Array(buf);
          fileEntry.sha.update(u8);
          fileEntry.transferred += u8.byteLength;
          currentSession.transferredBytes += u8.byteLength;
          updateSpeed(u8.byteLength);
          if (fileEntry.writer) {
            return fileEntry.writer.write(u8).then(function () {
              emitState(false);
            });
          }
          fileEntry.chunks.push(u8);
          emitState(false);
        });
      }).catch(function (err) {
        if (session === currentSession) {
          finishWithStatus('failed', 'Write error: ' + (err && err.message ? err.message : 'unknown'));
        }
      });
    }

    function handleChannelClosed() {
      if (!session) return;
      if (session.status === 'sending' || session.status === 'receiving' || session.status === 'waiting-accept' || session.status === 'paused' || session.status === 'pending-accept') {
        session.cancelRequested = true;
        log('DataChannel closed during transfer');
        finishWithStatus('interrupted', 'Connection closed mid-transfer.');
      }
    }

    return {
      offerFiles: offerFiles,
      acceptOffer: acceptOffer,
      rejectOffer: rejectOffer,
      pause: pause,
      resume: resume,
      cancel: cancel,
      handleControlMessage: handleControlMessage,
      handleBinaryChunk: handleBinaryChunk,
      handleChannelClosed: handleChannelClosed,
      getSnapshot: computeSnapshot
    };
  }

  var api = {
    DEFAULT_CHUNK_SIZE: DEFAULT_CHUNK_SIZE,
    ALLOWED_CHUNK_SIZES: ALLOWED_CHUNK_SIZES,
    Sha256: Sha256,
    sanitizeFilename: sanitizeFilename,
    clampChunkSize: clampChunkSize,
    createTransferManager: createTransferManager
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    global.NepTransfer = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
