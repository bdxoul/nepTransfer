'use strict';

// Photo-metadata stripping, text links, SHA-256 checksums, notifications and the inbox.

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nepf-'));
const NOTES = path.join(TMP, 'notifications.log');
process.env.NEP_DATA_DIR = path.join(TMP, 'data');
process.env.NEP_STATE_DIR = path.join(TMP, 'state');
process.env.NEP_RECEIVED_DIR = path.join(TMP, 'received');
process.env.NEP_NOTIFY_CMD = 'printf "%s|%s\\n" "$NEP_TITLE" "$NEP_BODY" >> ' + JSON.stringify(NOTES);

const { createAppServer } = require('../server/server');
const hosted = require('../server/hosted');
const NepStrip = require('../public/js/strip');

function req(port, method, p, headers, body) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: headers || {} }, (x) => {
      const c = [];
      x.on('data', (d) => c.push(d));
      x.on('end', () => resolve({ status: x.statusCode, headers: x.headers, body: Buffer.concat(c) }));
    });
    r.on('error', reject);
    r.end(body);
  });
}
const J = (r) => JSON.parse(r.body.toString() || '{}');
const CF = { 'cf-connecting-ip': '203.0.113.9', 'cf-ray': 'x', 'cf-ipcountry': 'NP' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function withServer(fn) {
  const { server, signaling } = createAppServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try { await fn(server.address().port); } finally { signaling.close(); server.close(); }
}

// ---------- sample images ----------

function seg(marker, payload) {
  const b = Buffer.alloc(4);
  b[0] = 0xff; b[1] = marker; b.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([b, payload]);
}
function exifWithGps(orientation) {
  // little-endian TIFF, IFD0: Orientation + Make("Pixel") + GPS pointer
  const t = Buffer.alloc(80);
  t.write('II', 0); t.writeUInt16LE(42, 2); t.writeUInt32LE(8, 4);
  t.writeUInt16LE(3, 8);
  t.writeUInt16LE(0x0112, 10); t.writeUInt16LE(3, 12); t.writeUInt32LE(1, 14); t.writeUInt16LE(orientation, 18);
  t.writeUInt16LE(0x010f, 22); t.writeUInt16LE(2, 24); t.writeUInt32LE(6, 26); t.writeUInt32LE(50, 30);
  t.writeUInt16LE(0x8825, 34); t.writeUInt16LE(4, 36); t.writeUInt32LE(1, 38); t.writeUInt32LE(60, 42);
  t.writeUInt32LE(0, 46);
  t.write('Pixel\0', 50);
  t.write('GPS27.7172N85.3240E', 60, 'latin1');
  return Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), t]);
}
function jpeg(orientation) {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1')),
    seg(0xe1, exifWithGps(orientation)),
    seg(0xe1, Buffer.from('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>secret place</x:xmpmeta>', 'latin1')),
    seg(0xe2, Buffer.from('ICC_PROFILE\0\x01\x01colour', 'latin1')),
    seg(0xfe, Buffer.from('comment: home address', 'latin1')),
    seg(0xdb, Buffer.alloc(67, 1)),
    Buffer.from([0xff, 0xda, 0x00, 0x08, 1, 2, 3, 4, 5, 6, 0x12, 0x34, 0x56, 0xff, 0xd9])
  ]);
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  return Buffer.concat([len, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]);
}
function png() {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', Buffer.alloc(13, 1)),
    pngChunk('tEXt', Buffer.from('Location\0Kathmandu', 'latin1')),
    pngChunk('eXIf', Buffer.from('MM\0*GPS', 'latin1')),
    pngChunk('IDAT', Buffer.alloc(20, 9)),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}
function riffChunk(id, data) {
  const h = Buffer.alloc(8); h.write(id, 0, 'latin1'); h.writeUInt32LE(data.length, 4);
  return Buffer.concat([h, data, data.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)]);
}
function webp() {
  const vp8x = Buffer.alloc(10); vp8x[0] = 0x0c; // EXIF + XMP flags
  const body = Buffer.concat([Buffer.from('WEBP'), riffChunk('VP8X', vp8x), riffChunk('VP8 ', Buffer.alloc(30, 5)), riffChunk('EXIF', Buffer.from('GPS secret!')), riffChunk('XMP ', Buffer.from('<xmp/>'))]);
  const h = Buffer.alloc(8); h.write('RIFF'); h.writeUInt32LE(body.length, 4);
  return Buffer.concat([h, body]);
}

test('JPEG: GPS/camera/XMP/comments removed, orientation + colour profile + image data kept', () => {
  const src = jpeg(6);
  const out = Buffer.from(NepStrip.strip(src, 'photo.jpg'));
  const s = out.toString('latin1');
  assert.ok(!s.includes('GPS27'), 'GPS gone');
  assert.ok(!s.includes('Pixel'), 'camera make gone');
  assert.ok(!s.includes('secret place'), 'XMP gone');
  assert.ok(!s.includes('home address'), 'comment gone');
  assert.ok(s.includes('ICC_PROFILE'), 'colour profile kept');
  assert.ok(s.includes('JFIF'), 'JFIF kept');
  assert.deepEqual(out.subarray(out.length - 15), src.subarray(src.length - 15), 'scan data untouched');
  // orientation 6 survives in a minimal EXIF right after APP0
  const app0Len = out.readUInt16BE(4);
  const at = 4 + app0Len;
  assert.equal(out[at], 0xff); assert.equal(out[at + 1], 0xe1);
  assert.equal(out.subarray(at + 4, at + 10).toString('latin1'), 'Exif\0\0');
  assert.equal(out.readUInt16BE(at + 4 + 6 + 8 + 2 + 8), 6);
  // no orientation -> no EXIF at all
  assert.ok(!Buffer.from(NepStrip.strip(jpeg(1), 'a.jpeg')).toString('latin1').includes('Exif'));
  // already clean -> null (nothing to do); unsupported -> null
  assert.equal(NepStrip.strip(out.subarray(0, 2), 'x.jpg'), null);
  assert.equal(NepStrip.strip(Buffer.from('hello'), 'x.txt'), null);
  assert.equal(NepStrip.strip(Buffer.from('not a jpeg at all'), 'x.jpg'), null);
});

test('PNG and WebP metadata removed, structure stays valid', () => {
  const p = Buffer.from(NepStrip.strip(png(), 'a.png'));
  const ps = p.toString('latin1');
  assert.ok(!ps.includes('Kathmandu') && !ps.includes('eXIf'));
  assert.ok(ps.includes('IHDR') && ps.includes('IDAT') && ps.includes('IEND'));

  const w = Buffer.from(NepStrip.strip(webp(), 'a.webp'));
  const ws = w.toString('latin1');
  assert.ok(!ws.includes('GPS secret') && !ws.includes('XMP '));
  assert.equal(w.readUInt32LE(4), w.length - 8, 'RIFF size updated');
  assert.equal(w[20] & 0x0c, 0, 'VP8X EXIF/XMP flags cleared');
});

test('CLI-style share removes photo info from a copy, never the original; --keep-meta skips it', () => {
  const dir = path.join(TMP, 'photos');
  fs.mkdirSync(dir, { recursive: true });
  const orig = jpeg(3);
  fs.writeFileSync(path.join(dir, 'IMG_1.jpg'), orig);
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'hi');
  const rec = hosted.addShare([dir], { strip: true });
  assert.equal(rec.stripped, 1);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'IMG_1.jpg')), orig, 'original untouched');
  const img = rec.files.find((f) => f.name.endsWith('IMG_1.jpg'));
  assert.ok(img.owned && img.path.startsWith(hosted.DATA_DIR));
  assert.ok(!fs.readFileSync(img.path).toString('latin1').includes('GPS27'));
  const kept = hosted.addShare([path.join(dir, 'IMG_1.jpg')], {});
  assert.equal(kept.stripped, undefined);
  assert.equal(kept.files[0].path, path.join(dir, 'IMG_1.jpg'));
  hosted.removeShare(rec.token);
  assert.ok(fs.existsSync(path.join(dir, 'IMG_1.jpg')), 'removing the share keeps the original');
  hosted.removeShare(kept.token);
});

test('text links: CLI + upload API, page metadata, download counts, size limit', async () => {
  await withServer(async (port) => {
    const rec = hosted.addText('Wi-Fi: cafe\npassword: hunter2', { maxDownloads: 1 });
    const meta = J(await req(port, 'GET', '/api/public/' + rec.token, CF));
    assert.equal(meta.kind, 'text');
    assert.equal(meta.name, 'Wi-Fi: cafe');
    assert.equal(meta.zip, false);
    const body = await req(port, 'GET', '/d/' + rec.token + '/0', CF);
    assert.equal(body.body.toString(), 'Wi-Fi: cafe\npassword: hunter2');
    assert.equal((await req(port, 'GET', '/d/' + rec.token + '/0', CF)).status, 410, 'view limit applies');
    assert.throws(() => hosted.addText('   '), /empty/);
    assert.throws(() => hosted.addText('x'.repeat(600 * 1024)), /too long/);

    // browser path: kind=text through the owner API
    const { token } = J(await req(port, 'POST', '/api/shares', { 'Content-Type': 'application/json' }, JSON.stringify({ name: 'Note', kind: 'text' })));
    const f = J(await req(port, 'POST', `/api/shares/${token}/files`, { 'X-Filename': 'text.txt' }));
    await req(port, 'POST', `/api/shares/${token}/files/${f.index}/append`, {}, Buffer.from('hello'));
    assert.equal((await req(port, 'POST', `/api/shares/${token}/publish`)).status, 200);
    assert.equal(J(await req(port, 'GET', '/api/public/' + token, CF)).kind, 'text');
  });
});

test('SHA-256 checksums appear on the download page and owner list', async () => {
  await withServer(async (port) => {
    const file = path.join(TMP, 'big.bin');
    const data = crypto.randomBytes(300000);
    fs.writeFileSync(file, data);
    const rec = hosted.addShare([file], {});
    const want = crypto.createHash('sha256').update(data).digest('hex');
    let got = null;
    for (let i = 0; i < 40 && !got; i++) {
      got = J(await req(port, 'GET', '/api/public/' + rec.token, CF)).files[0].sha256;
      if (!got) await sleep(50);
    }
    assert.equal(got, want);
    const mine = J(await req(port, 'GET', '/api/shares')).find((s) => s.token === rec.token);
    assert.equal(mine.files[0].sha256, want);
    // file changed on disk -> old checksum is not shown any more
    await sleep(20);
    fs.writeFileSync(file, Buffer.from('changed'));
    assert.equal(J(await req(port, 'GET', '/api/public/' + rec.token, CF)).files[0].sha256, null);
  });
});

test('notifications: download finished, settings on/off, owner-only', async () => {
  await withServer(async (port) => {
    const file = path.join(TMP, 'report.pdf');
    fs.writeFileSync(file, Buffer.alloc(2048, 3));
    const rec = hosted.addShare([file], { name: 'Report' });
    await req(port, 'GET', '/d/' + rec.token + '/0', CF);
    await sleep(400);
    assert.match(fs.readFileSync(NOTES, 'utf8'), /Downloaded: report\.pdf\|Report · 2\.0 KB · 203\.0\.x\.x \(NP\)/);

    assert.equal((await req(port, 'GET', '/api/settings', CF)).status, 403);
    assert.equal(J(await req(port, 'POST', '/api/settings', { 'Content-Type': 'application/json' }, '{"notify":false}')).notify, false);
    fs.writeFileSync(NOTES, '');
    await req(port, 'GET', '/d/' + rec.token + '/0', Object.assign({ 'cf-connecting-ip': '198.51.100.1' }, CF));
    await sleep(300);
    assert.equal(fs.readFileSync(NOTES, 'utf8'), '', 'off means off');
    assert.equal(J(await req(port, 'POST', '/api/settings', { 'Content-Type': 'application/json' }, '{"notify":true}')).notify, true);
    assert.equal(J(await req(port, 'GET', '/api/settings')).notifyMethod, 'custom');
  });
});

test('inbox paths are shown as Download/…', () => {
  const { friendly } = require('../server/inbox');
  assert.equal(friendly('/data/data/com.termux/files/home/storage/downloads/a b.mp4'), 'Download/a b.mp4');
  assert.equal(friendly('/data/data/com.termux/files/home/storage/downloads'), 'Download');
  assert.equal(friendly('/storage/emulated/0/Download/x.jpg'), 'Download/x.jpg');
});

test('inbox: receive link, chunked upload, limits, accept and reject', async () => {
  await withServer(async (port) => {
    const H = { 'Content-Type': 'application/json' };
    // owner-only management
    assert.equal((await req(port, 'POST', '/api/inboxes', Object.assign({}, H, CF), '{}')).status, 403);
    assert.equal((await req(port, 'GET', '/api/inboxes', CF)).status, 403);
    const { token } = J(await req(port, 'POST', '/api/inboxes', H, JSON.stringify({ name: 'Trip photos', maxSize: 1000, password: 'pw' })));

    assert.equal((await req(port, 'GET', '/u/' + token, CF)).status, 200);
    const meta = J(await req(port, 'GET', '/api/drop/' + token, CF));
    assert.equal(meta.name, 'Trip photos');
    assert.equal(meta.locked, true);
    const start = (cookie, name, size) => req(port, 'POST', `/api/drop/${token}/files`, Object.assign({ 'X-Filename': encodeURIComponent(name), 'X-Size': String(size), 'X-From': encodeURIComponent('Asha'), Cookie: cookie || '' }, CF));
    assert.equal((await start('', 'a.txt', 10)).status, 401, 'password first');
    assert.equal((await req(port, 'POST', `/api/drop/${token}/unlock`, Object.assign({}, H, CF), '{"password":"no"}')).status, 403);
    const un = await req(port, 'POST', `/api/drop/${token}/unlock`, Object.assign({}, H, CF), '{"password":"pw"}');
    const cookie = un.headers['set-cookie'][0].split(';')[0];

    assert.equal((await start(cookie, 'huge.bin', 5000)).status, 413, 'size limit');

    const data = Buffer.from('0123456789'.repeat(50));
    const s = J(await start(cookie, '../../evil/beach.jpg', data.length));
    assert.ok(s.id && s.key);
    const up = (k, body) => req(port, 'POST', `/api/drop/${token}/files/${s.id}/append?key=${k}`, Object.assign({ Cookie: cookie }, CF), body);
    assert.equal((await up('0'.repeat(32), data.subarray(0, 10))).status, 404, 'needs the upload key');
    assert.equal(J(await up(s.key, data.subarray(0, 200))).done, false);
    assert.equal((await up(s.key, Buffer.alloc(400))).status, 400, 'cannot exceed announced size');
    assert.equal(J(await up(s.key, data.subarray(200))).done, true);
    await sleep(300);
    assert.match(fs.readFileSync(NOTES, 'utf8'), /New file in your inbox\|beach\.jpg · 500 B · from Asha/);

    let list = J(await req(port, 'GET', '/api/inboxes'));
    const box = list.boxes.find((b) => b.token === token);
    const item = box.items[0];
    assert.equal(item.name, 'beach.jpg', 'path stripped from name');
    assert.equal(item.status, 'pending');
    assert.equal(item.from, 'Asha');
    assert.equal(item.preview, 'image');

    // owner can look before accepting; the public cannot
    const look = await req(port, 'GET', `/api/inbox/${token}/${item.id}/file?inline=1`);
    assert.deepEqual(look.body, data);
    assert.match(look.headers['content-security-policy'], /sandbox/);
    assert.equal((await req(port, 'GET', `/api/inbox/${token}/${item.id}/file`, CF)).status, 403);

    const acc = J(await req(port, 'POST', `/api/inbox/${token}/${item.id}/accept`));
    assert.ok(acc.savedAs.endsWith('beach.jpg'));
    assert.deepEqual(fs.readFileSync(path.join(TMP, 'received', 'beach.jpg')), data);
    assert.equal((await req(port, 'POST', `/api/inbox/${token}/${item.id}/accept`)).status, 404, 'only once');

    // second file: reject deletes it
    const s2 = J(await start(cookie, 'x.bin', 3));
    await req(port, 'POST', `/api/drop/${token}/files/${s2.id}/append?key=${s2.key}`, Object.assign({ Cookie: cookie }, CF), Buffer.from('abc'));
    assert.equal((await req(port, 'POST', `/api/inbox/${token}/${s2.id}/reject`)).status, 200);
    assert.ok(!fs.existsSync(path.join(hosted.DATA_DIR, 'inbox', token, s2.id)));
    list = J(await req(port, 'GET', '/api/inboxes'));
    assert.equal(list.boxes.find((b) => b.token === token).items.find((i) => i.id === s2.id).status, 'rejected');

    // accept-all + same name gets a unique file name
    const s3 = J(await start(cookie, 'beach.jpg', 2));
    await req(port, 'POST', `/api/drop/${token}/files/${s3.id}/append?key=${s3.key}`, Object.assign({ Cookie: cookie }, CF), Buffer.from('hi'));
    assert.equal(J(await req(port, 'POST', '/api/inbox/accept-all', H, '{}')).count, 1);
    assert.equal(fs.readFileSync(path.join(TMP, 'received', 'beach (2).jpg'), 'utf8'), 'hi');

    // closing the link
    assert.equal((await req(port, 'DELETE', '/api/inboxes/' + token)).status, 200);
    assert.equal((await req(port, 'GET', '/api/drop/' + token, CF)).status, 404);
  });
});
