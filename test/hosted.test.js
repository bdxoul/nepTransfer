'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const fs = require('fs');
const path = require('path');
const http = require('http');
const vm = require('vm');
const { spawnSync } = require('child_process');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nep-'));
process.env.NEP_DATA_DIR = path.join(TMP, 'data');
process.env.NEP_STATE_DIR = path.join(TMP, 'state');

const { createAppServer } = require('../server/server');
const hosted = require('../server/hosted');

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
const J = (r) => JSON.parse(r.body.toString());
const CF = { 'cf-connecting-ip': '203.0.113.9', 'cf-ray': 'x' };

async function withServer(fn) {
  const { server, signaling } = createAppServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try { await fn(server.address().port); } finally { signaling.close(); server.close(); }
}

async function upload(port, opts, files) {
  const { token } = J(await req(port, 'POST', '/api/shares', { 'Content-Type': 'application/json' }, JSON.stringify(opts)));
  for (const [name, data] of files) {
    const r = J(await req(port, 'POST', '/api/shares/' + token + '/files', { 'X-Filename': encodeURIComponent(name), 'X-Plain-Size': String(data.length) }));
    // send in two appends to exercise chunked upload
    const mid = Math.floor(data.length / 2);
    await req(port, 'POST', `/api/shares/${token}/files/${r.index}/append`, {}, data.subarray(0, mid));
    await req(port, 'POST', `/api/shares/${token}/files/${r.index}/append`, {}, data.subarray(mid));
  }
  assert.equal((await req(port, 'POST', `/api/shares/${token}/publish`)).status, 200);
  return token;
}

test('upload, share page, metadata, download, range, preview', async () => {
  await withServer(async (port) => {
    const data = Buffer.from('hello nepTransfer hosted file\n');
    const token = await upload(port, { name: 'Notes' }, [['notes.txt', data], ['dir/b.bin', Buffer.alloc(5000, 7)]]);

    assert.equal((await req(port, 'GET', '/s/' + token, CF)).status, 200);
    const meta = J(await req(port, 'GET', '/api/public/' + token, CF));
    assert.equal(meta.locked, false);
    assert.equal(meta.files.length, 2);
    assert.equal(meta.files[0].preview, 'text');
    assert.equal(meta.files[1].name, 'dir/b.bin');
    assert.equal(meta.zip, true);

    const dl = await req(port, 'GET', `/d/${token}/0/notes.txt`, CF);
    assert.equal(dl.status, 200);
    assert.deepEqual(dl.body, data);
    assert.match(dl.headers['content-disposition'], /^attachment/);
    assert.equal(dl.headers['content-type'], 'application/octet-stream');

    const part = await req(port, 'GET', `/d/${token}/0`, Object.assign({ Range: 'bytes=6-' }, CF));
    assert.equal(part.status, 206);
    assert.equal(part.body.toString(), data.subarray(6).toString());

    const inl = await req(port, 'GET', `/d/${token}/0?inline=1`, CF);
    assert.equal(inl.status, 200);
    assert.match(inl.headers['content-type'], /^text\/plain/);
    assert.match(inl.headers['content-security-policy'], /sandbox/);
    assert.equal((await req(port, 'GET', `/d/${token}/1?inline=1`, CF)).status, 403);

    // live stats + log
    const list = J(await req(port, 'GET', '/api/shares'));
    assert.equal(list[0].downloads, 1); // range + inline requests don't count
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(hosted.load()[token].log.length >= 1);
  });
});

test('zip of all files is valid and streams the exact Content-Length', async () => {
  await withServer(async (port) => {
    const big = Buffer.alloc(300000);
    for (let i = 0; i < big.length; i++) big[i] = (i * 31) & 255;
    const token = await upload(port, { name: 'Bundle' }, [['a.txt', Buffer.from('A')], ['sub/b.bin', big], ['empty.txt', Buffer.alloc(0)], ['a.txt', Buffer.from('dup')]]);
    const z = await req(port, 'GET', `/d/${token}/zip`, CF);
    assert.equal(z.status, 200);
    assert.equal(Number(z.headers['content-length']), z.body.length);
    const zf = path.join(TMP, 'out.zip');
    fs.writeFileSync(zf, z.body);
    const py = spawnSync('python3', ['-c', `
import zipfile,sys
z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None
print("|".join(f"{i.filename}:{i.file_size}" for i in z.infolist()))`, zf], { encoding: 'utf8' });
    if (py.error) return; // python not installed: length check above still ran
    assert.equal(py.status, 0, py.stderr);
    assert.equal(py.stdout.trim(), 'a.txt:1|sub/b.bin:300000|empty.txt:0|a (2).txt:3');
  });
});

test('password, download limit and expiry', async () => {
  await withServer(async (port) => {
    const token = await upload(port, { name: 'Secret', password: 'hunter2', maxDownloads: 1 }, [['s.txt', Buffer.from('top secret')]]);
    const m = J(await req(port, 'GET', '/api/public/' + token, CF));
    assert.equal(m.locked, true);
    assert.equal(m.files, undefined);
    assert.equal((await req(port, 'GET', `/d/${token}/0`, CF)).status, 401);

    const bad = await req(port, 'POST', `/api/public/${token}/unlock`, Object.assign({ 'Content-Type': 'application/json' }, CF), JSON.stringify({ password: 'nope' }));
    assert.equal(bad.status, 403);
    const ok = await req(port, 'POST', `/api/public/${token}/unlock`, Object.assign({ 'Content-Type': 'application/json' }, CF), JSON.stringify({ password: 'hunter2' }));
    assert.equal(ok.status, 200);
    const cookie = ok.headers['set-cookie'][0].split(';')[0];
    assert.match(ok.headers['set-cookie'][0], /HttpOnly/);
    assert.match(ok.headers['set-cookie'][0], /Secure/);
    const auth = Object.assign({ Cookie: cookie }, CF);

    assert.equal(J(await req(port, 'GET', '/api/public/' + token, auth)).files.length, 1);
    assert.equal(J(await req(port, 'GET', '/api/public/' + token, auth)).files[0].preview, null); // no preview with limits
    assert.equal((await req(port, 'GET', `/d/${token}/0`, auth)).body.toString(), 'top secret');
    assert.equal((await req(port, 'GET', `/d/${token}/0`, auth)).status, 410); // limit reached
    // resume of the started download is still allowed
    assert.equal((await req(port, 'GET', `/d/${token}/0`, Object.assign({ Range: 'bytes=4-' }, auth))).status, 206);

    // brute force protection
    let last;
    for (let i = 0; i < 9; i++) last = await req(port, 'POST', `/api/public/${token}/unlock`, Object.assign({ 'Content-Type': 'application/json' }, CF), JSON.stringify({ password: 'x' }));
    assert.equal(last.status, 429);

    // expiry
    const t2 = await upload(port, { name: 'Soon', expiresIn: 60 }, [['x.txt', Buffer.from('x')]]);
    assert.equal((await req(port, 'GET', '/api/public/' + t2, CF)).status, 200);
    hosted.load()[t2].expiresAt = new Date(Date.now() - 1000).toISOString();
    assert.equal((await req(port, 'GET', '/api/public/' + t2, CF)).status, 404);
    assert.equal(hosted.load()[t2], undefined); // files deleted
  });
});

test('owner-only management through a tunnel is refused; drafts are not public', async () => {
  await withServer(async (port) => {
    for (const [m, p] of [['GET', '/host'], ['GET', '/api/shares'], ['POST', '/api/shares'], ['GET', '/api/live'], ['GET', '/api/info']]) {
      assert.equal((await req(port, m, p, CF, m === 'POST' ? '{}' : undefined)).status, 403, p);
    }
    assert.equal((await req(port, 'GET', '/host')).status, 200);
    const { token } = J(await req(port, 'POST', '/api/shares', {}, '{}'));
    assert.equal((await req(port, 'GET', '/api/public/' + token, CF)).status, 404);
    assert.equal((await req(port, 'GET', '/s/' + 'a'.repeat(32), CF)).status, 200); // page itself loads, API says 404
    assert.equal((await req(port, 'GET', '/api/public/' + 'a'.repeat(32), CF)).status, 404);
    assert.equal((await req(port, 'POST', `/api/shares/${token}/files`, { 'X-Filename': encodeURIComponent('../../etc/passwd') })).status, 201);
    const f = hosted.load()[token].files[0];
    assert.equal(f.name, 'etc/passwd');
    assert.ok(f.path.startsWith(hosted.DATA_DIR));
  });
});

test('CLI-style share of an existing folder without copying', async () => {
  await withServer(async (port) => {
    const dir = path.join(TMP, 'album');
    fs.mkdirSync(path.join(dir, 'raw'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'one.jpg'), 'jpg');
    fs.writeFileSync(path.join(dir, 'raw', 'two.dng'), 'dng!');
    const rec = hosted.addShare(dir, { maxDownloads: 5 });
    const meta = J(await req(port, 'GET', '/api/public/' + rec.token, CF));
    assert.deepEqual(meta.files.map((f) => f.name).sort(), ['album/one.jpg', 'album/raw/two.dng']);
    const i = meta.files.findIndex((f) => f.name === 'album/raw/two.dng');
    assert.equal((await req(port, 'GET', `/d/${rec.token}/${i}`, CF)).body.toString(), 'dng!');
    hosted.removeShare(rec.token);
    assert.ok(fs.existsSync(path.join(dir, 'raw', 'two.dng'))); // originals untouched
  });
});

test('end-to-end encryption format round-trips and detects tampering', async () => {
  const ctx = { crypto: globalThis.crypto, btoa, atob, Uint8Array, DataView, Promise, Math, Error, Blob, globalThis: {} };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'nepcrypto.js'), 'utf8'), ctx);
  const C = ctx.NepCrypto;
  const plain = Buffer.alloc(C.CHUNK * 2 + 12345);
  for (let i = 0; i < plain.length; i++) plain[i] = (i * 7) & 255;
  const file = new Blob([plain]);
  const k = await C.newKey();
  const parts = [];
  for (let i = 0; i < C.chunkCount(plain.length); i++) parts.push(await C.encryptChunk(k.key, file, i));
  const enc = Buffer.concat(parts.map((p) => Buffer.from(p)));
  assert.equal(enc.length, C.encryptedSize(plain.length));

  const key = await C.importKey(k.text);
  const out = [];
  await C.decryptStream(key, new Response(enc), plain.length, (c) => { out.push(Buffer.from(c)); });
  assert.deepEqual(Buffer.concat(out), plain);

  // truncated (last chunk dropped) must fail
  const cut = enc.subarray(0, C.CHUNK + 28);
  await assert.rejects(C.decryptStream(key, new Response(cut), plain.length, () => {}));
  // wrong key must fail
  const other = await C.importKey((await C.newKey()).text);
  await assert.rejects(C.decryptStream(other, new Response(enc), plain.length, () => {}));
});
