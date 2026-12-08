'use strict';

/**
 * Streaming ZIP writer (store / no compression) for files already on disk.
 * - Nothing is buffered in memory beyond one read chunk.
 * - Exact Content-Length is known in advance (sizes come from fs.stat).
 * - ZIP64 is used automatically when the archive is >= 4 GiB or has > 65535 entries.
 * CRC-32 is computed while streaming and written in a data descriptor.
 */

const fs = require('fs');
const zlib = require('zlib');

let crc32;
if (typeof zlib.crc32 === 'function') {
  crc32 = (buf, prev) => zlib.crc32(buf, prev);
} else {
  const T = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    T[n] = c;
  }
  crc32 = (buf, prev) => {
    let c = (prev ^ -1) >>> 0;
    for (let i = 0; i < buf.length; i++) c = T[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  };
}

const MAX32 = 0xffffffff;

function dosTime(d) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

function u64(buf, v, off) {
  buf.writeUInt32LE(v % 0x100000000, off);
  buf.writeUInt32LE(Math.floor(v / 0x100000000), off + 4);
}

/** entries: [{ path, name, size }] -> { length, z64 } */
function plan(entries) {
  let total = 0;
  for (const e of entries) {
    const n = Buffer.byteLength(e.name);
    total += 30 + n + 20 + e.size + 24 + 46 + n + 28;
  }
  const z64 = total + 22 >= MAX32 || entries.length > 0xfffe;
  let length = 0;
  for (const e of entries) {
    const n = Buffer.byteLength(e.name);
    length += 30 + n + (z64 ? 20 : 0) + e.size + (z64 ? 24 : 16);
    length += 46 + n + (z64 ? 28 : 0);
  }
  length += 22 + (z64 ? 56 + 20 : 0);
  return { length, z64 };
}

/**
 * Write the zip to `out` (a writable stream). Calls done(err) at the end.
 * onBytes(n) is called for progress accounting.
 */
function writeZip(entries, out, onBytes, done) {
  const { z64 } = plan(entries);
  const now = dosTime(new Date());
  const central = [];
  let offset = 0;
  let i = 0;
  let aborted = false;

  const write = (buf, cb) => {
    offset += buf.length;
    if (onBytes) onBytes(buf.length);
    if (out.write(buf)) return cb();
    out.once('drain', cb);
  };

  out.on('close', () => { aborted = true; });

  function next() {
    if (aborted) return done(new Error('aborted'));
    if (i >= entries.length) return finish();
    const e = entries[i++];
    const name = Buffer.from(e.name);
    const start = offset;
    const lh = Buffer.alloc(30 + name.length + (z64 ? 20 : 0));
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(z64 ? 45 : 20, 4);
    lh.writeUInt16LE(0x0808, 6); // data descriptor + UTF-8 names
    lh.writeUInt16LE(0, 8); // stored
    lh.writeUInt16LE(now.time, 10);
    lh.writeUInt16LE(now.date, 12);
    lh.writeUInt32LE(0, 14);
    lh.writeUInt32LE(z64 ? MAX32 : 0, 18);
    lh.writeUInt32LE(z64 ? MAX32 : 0, 22);
    lh.writeUInt16LE(name.length, 26);
    lh.writeUInt16LE(z64 ? 20 : 0, 28);
    name.copy(lh, 30);
    if (z64) {
      lh.writeUInt16LE(1, 30 + name.length);
      lh.writeUInt16LE(16, 32 + name.length);
      // sizes zero here; real values in the data descriptor
    }
    write(lh, () => {
      let crc = 0;
      let size = 0;
      const rs = fs.createReadStream(e.path, { start: 0, end: e.size > 0 ? e.size - 1 : 0 });
      if (e.size === 0) { rs.destroy(); return afterData(); }
      rs.on('error', (err) => done(err));
      rs.on('data', (chunk) => {
        if (size + chunk.length > e.size) chunk = chunk.subarray(0, e.size - size);
        crc = crc32(chunk, crc);
        size += chunk.length;
        offset += chunk.length;
        if (onBytes) onBytes(chunk.length);
        if (!out.write(chunk)) { rs.pause(); out.once('drain', () => rs.resume()); }
      });
      rs.on('end', () => {
        if (size !== e.size) return done(new Error('File changed while zipping: ' + e.name));
        afterData();
      });
      function afterData() {
        const dd = Buffer.alloc(z64 ? 24 : 16);
        dd.writeUInt32LE(0x08074b50, 0);
        dd.writeUInt32LE(crc >>> 0, 4);
        if (z64) { u64(dd, size, 8); u64(dd, size, 16); } else { dd.writeUInt32LE(size, 8); dd.writeUInt32LE(size, 12); }
        central.push({ name, crc: crc >>> 0, size, start });
        write(dd, next);
      }
    });
  }

  function finish() {
    const cdStart = offset;
    const parts = central.map((c) => {
      const ch = Buffer.alloc(46 + c.name.length + (z64 ? 28 : 0));
      ch.writeUInt32LE(0x02014b50, 0);
      ch.writeUInt16LE(z64 ? 45 : 20, 4);
      ch.writeUInt16LE(z64 ? 45 : 20, 6);
      ch.writeUInt16LE(0x0808, 8);
      ch.writeUInt16LE(0, 10);
      ch.writeUInt16LE(now.time, 12);
      ch.writeUInt16LE(now.date, 14);
      ch.writeUInt32LE(c.crc, 16);
      ch.writeUInt32LE(z64 ? MAX32 : c.size, 20);
      ch.writeUInt32LE(z64 ? MAX32 : c.size, 24);
      ch.writeUInt16LE(c.name.length, 28);
      ch.writeUInt16LE(z64 ? 28 : 0, 30);
      ch.writeUInt32LE(z64 ? MAX32 : c.start, 42);
      c.name.copy(ch, 46);
      if (z64) {
        const o = 46 + c.name.length;
        ch.writeUInt16LE(1, o);
        ch.writeUInt16LE(24, o + 2);
        u64(ch, c.size, o + 4);
        u64(ch, c.size, o + 12);
        u64(ch, c.start, o + 20);
      }
      return ch;
    });
    const cd = Buffer.concat(parts);
    const cdSize = cd.length;
    const tail = [];
    if (z64) {
      const e64 = Buffer.alloc(56);
      e64.writeUInt32LE(0x06064b50, 0);
      u64(e64, 44, 4);
      e64.writeUInt16LE(45, 12);
      e64.writeUInt16LE(45, 14);
      u64(e64, central.length, 24);
      u64(e64, central.length, 32);
      u64(e64, cdSize, 40);
      u64(e64, cdStart, 48);
      const loc = Buffer.alloc(20);
      loc.writeUInt32LE(0x07064b50, 0);
      u64(loc, cdStart + cdSize, 8);
      loc.writeUInt32LE(1, 16);
      tail.push(e64, loc);
    }
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(z64 ? 0xffff : central.length, 8);
    eocd.writeUInt16LE(z64 ? 0xffff : central.length, 10);
    eocd.writeUInt32LE(z64 ? MAX32 : cdSize, 12);
    eocd.writeUInt32LE(z64 ? MAX32 : cdStart, 16);
    tail.push(eocd);
    write(Buffer.concat([cd].concat(tail)), () => { out.end(); done(null); });
  }

  next();
}

module.exports = { plan, writeZip, crc32 };
