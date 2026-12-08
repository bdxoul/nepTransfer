/*
 * End-to-end encryption for hosted shares (browser only, Web Crypto AES-256-GCM).
 *
 * The key never reaches the server: it lives only in the link's #fragment
 * (browsers do not send fragments in requests). The host device and Cloudflare
 * store/forward ciphertext only.
 *
 * Format: the plaintext is cut into 1 MiB chunks; each chunk becomes
 *   [12-byte random IV][AES-GCM ciphertext + 16-byte tag]
 * with additional data = chunk index (uint32 BE) + last-chunk flag, so chunks
 * cannot be reordered, dropped or truncated without the decryption failing.
 */
(function (global) {
  'use strict';

  var CHUNK = 1024 * 1024;
  var ENC_CHUNK = CHUNK + 28;

  function b64url(bytes) {
    var s = '';
    bytes = new Uint8Array(bytes);
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function unb64url(str) {
    str = str.replace(/-/g, '+').replace(/_/g, '/');
    while (str.length % 4) str += '=';
    var bin = atob(str);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function aad(index, last) {
    var a = new Uint8Array(5);
    new DataView(a.buffer).setUint32(0, index);
    a[4] = last ? 1 : 0;
    return a;
  }

  function available() {
    return !!(global.crypto && global.crypto.subtle);
  }

  function newKey() {
    return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt'])
      .then(function (key) {
        return crypto.subtle.exportKey('raw', key).then(function (raw) {
          return { key: key, text: b64url(raw) };
        });
      });
  }

  function importKey(text) {
    return crypto.subtle.importKey('raw', unb64url(text), { name: 'AES-GCM' }, false, ['decrypt']);
  }

  function chunkCount(size) {
    return Math.max(1, Math.ceil(size / CHUNK));
  }

  /** Encrypt chunk `index` of `file` (a Blob). Resolves to a Uint8Array. */
  function encryptChunk(key, file, index) {
    var total = chunkCount(file.size);
    var start = index * CHUNK;
    return file.slice(start, Math.min(start + CHUNK, file.size)).arrayBuffer().then(function (plain) {
      var iv = crypto.getRandomValues(new Uint8Array(12));
      return crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv, additionalData: aad(index, index === total - 1) }, key, plain)
        .then(function (ct) {
          var out = new Uint8Array(12 + ct.byteLength);
          out.set(iv, 0);
          out.set(new Uint8Array(ct), 12);
          return out;
        });
    });
  }

  function encryptedSize(size) {
    return size + chunkCount(size) * 28;
  }

  /**
   * Stream-decrypt a fetch Response body. Calls write(Uint8Array) for each
   * plaintext chunk (may return a promise) and onProgress(bytesIn).
   */
  function decryptStream(key, response, plainSize, write, onProgress) {
    var total = chunkCount(plainSize);
    var reader = response.body.getReader();
    var buf = new Uint8Array(ENC_CHUNK * 2);
    var have = 0;
    var index = 0;
    var received = 0;

    function take(n) {
      var out = buf.slice(0, n);
      buf.copyWithin(0, n, have);
      have -= n;
      return out;
    }

    function decryptOne(block) {
      var last = index === total - 1;
      return crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: block.subarray(0, 12), additionalData: aad(index, last) },
        key, block.subarray(12)
      ).then(function (plain) {
        index++;
        return write(new Uint8Array(plain));
      }, function () {
        throw new Error('Decryption failed: wrong key or damaged file');
      });
    }

    function drain(final) {
      if (have >= ENC_CHUNK) return decryptOne(take(ENC_CHUNK)).then(function () { return drain(final); });
      if (final && have > 0) return decryptOne(take(have));
      return Promise.resolve();
    }

    function pump() {
      return reader.read().then(function (r) {
        if (r.done) {
          return drain(true).then(function () {
            if (index !== total) throw new Error('File is incomplete');
          });
        }
        var v = r.value;
        received += v.length;
        if (onProgress) onProgress(received);
        if (have + v.length > buf.length) {
          var bigger = new Uint8Array(Math.max(buf.length * 2, have + v.length));
          bigger.set(buf.subarray(0, have));
          buf = bigger;
        }
        buf.set(v, have);
        have += v.length;
        return drain(false).then(pump);
      });
    }
    return pump();
  }

  global.NepCrypto = {
    CHUNK: CHUNK,
    available: available,
    newKey: newKey,
    importKey: importKey,
    chunkCount: chunkCount,
    encryptChunk: encryptChunk,
    encryptedSize: encryptedSize,
    decryptStream: decryptStream
  };
})(typeof window !== 'undefined' ? window : globalThis);
