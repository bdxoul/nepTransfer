'use strict';

/**
 * Inbox: "receive links" that let other people send files TO this device.
 * Uploaded files wait in a holding area until the owner accepts (moved to the
 * Received folder) or rejects (deleted) them.
 *
 * Public (anyone with the link):
 *   GET  /u/<token>                          upload page
 *   GET  /api/drop/<token>                   {name, maxSize, locked, expiresAt}
 *   POST /api/drop/<token>/unlock            {password}
 *   POST /api/drop/<token>/files             headers X-Filename, X-Size, X-From -> {id, key}
 *   POST /api/drop/<token>/files/<id>/append?key=<key>   raw body; send in pieces (Cloudflare caps one request at 100 MB)
 *
 * Owner (this device only):
 *   GET    /api/inboxes                      boxes with their files
 *   POST   /api/inboxes                      {name, password, expiresIn, maxSize}
 *   DELETE /api/inboxes/<token>
 *   GET    /api/inbox/<token>/<id>/file[?inline=1]
 *   POST   /api/inbox/<token>/<id>/accept | reject
 *   POST   /api/inbox/accept-all | reject-all  {token?}
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const hosted = require('./hosted');

const U = hosted.util;
const DATA_DIR = hosted.DATA_DIR;
const DB_FILE = path.join(DATA_DIR, 'inbox.json');
const HOLD_DIR = path.join(DATA_DIR, 'inbox');
const MAX_PENDING_FILES = 500;
const STALE_UPLOAD_MS = 24 * 3600 * 1000;
const RESERVE_BYTES = 200 * 1024 * 1024; // always leave this much free space

function receivedDir() {
  if (process.env.NEP_RECEIVED_DIR) return path.resolve(process.env.NEP_RECEIVED_DIR);
  const termuxDl = path.join(os.homedir(), 'storage', 'downloads');
  if (fs.existsSync(termuxDl)) return termuxDl; // the phone's Download folder
  const dl = path.join(os.homedir(), 'Downloads');
  if (fs.existsSync(dl)) return dl;
  return path.join(__dirname, '..', 'received');
}

/** "/data/data/com.termux/files/home/storage/downloads/a.jpg" -> "Download/a.jpg" */
function friendly(p) {
  if (!p) return p;
  const home = os.homedir();
  return p
    .replace(/^.*\/storage\/downloads(?=\/|$)/, 'Download')
    .replace(/^\/(?:storage\/emulated\/0|sdcard)\//, '')
    .replace(home + path.sep, '~' + path.sep);
}

/** Tell Android about the new file so it shows up in Files/Gallery right away. */
function mediaScan(file) {
  const scan = ['termux-media-scan'].map((n) => (process.env.PATH || '').split(path.delimiter).map((d) => path.join(d, n)).find((x) => fs.existsSync(x)))[0];
  if (!scan) return;
  try {
    const c = require('child_process').spawn(scan, [file], { stdio: 'ignore' });
    c.on('error', () => {});
    const t = setTimeout(() => { try { c.kill(); } catch (e) { /* gone */ } }, 15000);
    t.unref();
    c.on('exit', () => clearTimeout(t));
  } catch (e) { /* ignore */ }
}

// ---------- storage ----------

let db = null;
function load() {
  if (db) return db;
  try { db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); } catch (e) { db = {}; }
  return db;
}
function save() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(DB_FILE + '.tmp', JSON.stringify(load(), null, 1));
  fs.renameSync(DB_FILE + '.tmp', DB_FILE);
}

function expired(box) { return !!(box.expiresAt && Date.now() > Date.parse(box.expiresAt)); }
function itemPath(token, id) { return path.join(HOLD_DIR, token, id); }

function createBox(opts) {
  opts = opts || {};
  const token = crypto.randomBytes(16).toString('hex');
  const expiresIn = Number(opts.expiresIn) || 0;
  let pass = null;
  if (opts.password) {
    const salt = crypto.randomBytes(16).toString('hex');
    pass = { salt, hash: U.hashPassword(String(opts.password).slice(0, 200), salt) };
  }
  load()[token] = {
    name: String(opts.name || 'Send me files').replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 120) || 'Send me files',
    created: new Date().toISOString(),
    expiresAt: expiresIn > 0 ? new Date(Date.now() + expiresIn * 1000).toISOString() : null,
    maxSize: Math.max(0, Number(opts.maxSize) || 0) || null, // bytes per file; null = no limit
    pass,
    items: []
  };
  save();
  return token;
}

function removeBox(token) {
  const box = load()[token];
  if (!box) return false;
  fs.rm(path.join(HOLD_DIR, token), { recursive: true, force: true }, () => {});
  delete load()[token];
  save();
  return true;
}

/** Drop expired boxes that have nothing left to review, and stale half-finished uploads. */
function sweep() {
  const all = load();
  let changed = false;
  for (const t of Object.keys(all)) {
    const box = all[t];
    const before = box.items.length;
    box.items = box.items.filter((it) => {
      if (it.status === 'uploading' && Date.now() - Date.parse(it.time) > STALE_UPLOAD_MS) {
        try { fs.unlinkSync(itemPath(t, it.id)); } catch (e) { /* gone */ }
        return false;
      }
      return true;
    });
    if (box.items.length !== before) changed = true;
    if (expired(box) && !box.items.some((i) => i.status === 'pending')) { removeBox(t); changed = false; }
  }
  if (changed) save();
}
const timer = setInterval(() => { try { sweep(); } catch (e) { /* ignore */ } }, 60000);
timer.unref();

function freeSpace(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const s = fs.statfsSync(dir);
    return s.bavail * s.bsize;
  } catch (e) { return Infinity; } // statfs needs Node 18.15+; skip the check otherwise
}

function uniqueTarget(dir, name) {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  let p = path.join(dir, name);
  for (let i = 2; fs.existsSync(p); i++) p = path.join(dir, base + ' (' + i + ')' + ext);
  return p;
}

/** Move across filesystems if needed (Termux home -> shared storage is a different one). */
function moveFile(src, dest, cb) {
  fs.rename(src, dest, (err) => {
    if (!err) return cb(null);
    if (err.code !== 'EXDEV') return cb(err);
    const r = fs.createReadStream(src);
    const w = fs.createWriteStream(dest);
    r.on('error', cb);
    w.on('error', cb);
    w.on('finish', () => fs.unlink(src, () => cb(null)));
    r.pipe(w);
  });
}

function accept(token, id, cb) {
  const box = load()[token];
  const it = box && box.items.find((x) => x.id === id && x.status === 'pending');
  if (!it) return cb(new Error('No such file'));
  const dir = receivedDir();
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { return cb(e); }
  const flat = it.name.split('/').pop();
  const dest = uniqueTarget(dir, flat);
  it.status = 'moving';
  moveFile(itemPath(token, id), dest, (err) => {
    if (err) { it.status = 'pending'; return cb(err); }
    it.status = 'accepted';
    it.savedAs = dest;
    it.decided = new Date().toISOString();
    trimDone(box);
    save();
    mediaScan(dest);
    cb(null, dest);
  });
}

function reject(token, id) {
  const box = load()[token];
  const it = box && box.items.find((x) => x.id === id && x.status === 'pending');
  if (!it) return false;
  try { fs.unlinkSync(itemPath(token, id)); } catch (e) { /* gone */ }
  it.status = 'rejected';
  it.decided = new Date().toISOString();
  trimDone(box);
  save();
  return true;
}

function trimDone(box) {
  const done = box.items.filter((i) => i.status === 'accepted' || i.status === 'rejected');
  if (done.length > 30) {
    const drop = new Set(done.slice(0, done.length - 30).map((i) => i.id));
    box.items = box.items.filter((i) => !drop.has(i.id));
  }
}

function ownerList() {
  const all = load();
  return {
    receivedDir: friendly(receivedDir()),
    boxes: Object.keys(all).map((t) => {
      const b = all[t];
      return {
        token: t, name: b.name, created: b.created, expiresAt: b.expiresAt, expired: expired(b),
        maxSize: b.maxSize, password: !!b.pass,
        items: b.items.filter((i) => i.status !== 'uploading').map((i) => ({
          id: i.id, name: i.name, size: i.size, from: i.from, who: i.who, country: i.country, time: i.time,
          status: i.status, savedAs: friendly(i.savedAs) || null, sha256: i.sha256 || null,
          preview: U.previewKind(U.mimeOf(i.name))
        })).reverse()
      };
    }).sort((a, b) => b.created.localeCompare(a.created))
  };
}

function pendingTotal() {
  const all = load();
  return Object.keys(all).reduce((n, t) => n + all[t].items.filter((i) => i.status === 'pending').length, 0);
}

// ---------- HTTP ----------

function handleOwner(req, res, p) {
  let m;
  if (p === '/api/inboxes' && req.method === 'GET') return U.json(res, 200, ownerList());
  if (p === '/api/inboxes' && req.method === 'POST') {
    return U.readJson(req, (err, body) => {
      if (err) return U.json(res, 400, { error: 'Bad JSON' });
      U.json(res, 201, { token: createBox(body) });
    });
  }
  if ((m = /^\/api\/inboxes\/([0-9a-f]{32})$/.exec(p)) && req.method === 'DELETE') {
    return U.json(res, removeBox(m[1]) ? 200 : 404, {});
  }
  if ((p === '/api/inbox/accept-all' || p === '/api/inbox/reject-all') && req.method === 'POST') {
    return U.readJson(req, (err, body) => {
      const all = load();
      const jobs = [];
      for (const t of Object.keys(all)) {
        if (body && body.token && body.token !== t) continue;
        for (const i of all[t].items) if (i.status === 'pending') jobs.push([t, i.id]);
      }
      if (p.endsWith('reject-all')) { jobs.forEach(([t, id]) => reject(t, id)); return U.json(res, 200, { count: jobs.length }); }
      let k = 0;
      const next = () => {
        if (k >= jobs.length) return U.json(res, 200, { count: jobs.length, dir: friendly(receivedDir()) });
        const [t, id] = jobs[k++];
        accept(t, id, (e) => (e ? U.json(res, 500, { error: 'Could not save: ' + e.message }) : next()));
      };
      next();
    });
  }
  if ((m = /^\/api\/inbox\/([0-9a-f]{32})\/([0-9a-f]{16})\/(accept|reject|file)$/.exec(p))) {
    const [, token, id, act] = m;
    if (act === 'file' && (req.method === 'GET' || req.method === 'HEAD')) return serveItem(req, res, token, id);
    if (req.method !== 'POST') return U.json(res, 405, { error: 'Method Not Allowed' });
    if (act === 'reject') return U.json(res, reject(token, id) ? 200 : 404, {});
    return accept(token, id, (err, dest) => (err ? U.json(res, err.message === 'No such file' ? 404 : 500, { error: err.message }) : U.json(res, 200, { savedAs: friendly(dest) })));
  }
  return U.json(res, 405, { error: 'Method Not Allowed' });
}

/** Lets the owner look at a file before accepting it. Untrusted content: never rendered as HTML. */
function serveItem(req, res, token, id) {
  const box = load()[token];
  const it = box && box.items.find((x) => x.id === id && x.status === 'pending');
  if (!it) return U.json(res, 404, { error: 'No such file' });
  const inline = /(?:^|[?&])inline=1(?:&|$)/.test(req.url.split('?')[1] || '');
  const mime = U.mimeOf(it.name);
  const kind = U.previewKind(mime);
  const headers = {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': it.size,
    'Content-Security-Policy': "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox"
  };
  if (inline && kind) {
    headers['Content-Type'] = mime + (kind === 'text' ? '; charset=utf-8' : '');
    headers['Content-Disposition'] = U.contentDisposition('inline', it.name);
    if (kind === 'pdf') delete headers['Content-Security-Policy'];
  } else {
    headers['Content-Type'] = 'application/octet-stream';
    headers['Content-Disposition'] = U.contentDisposition('attachment', it.name);
  }
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  const s = fs.createReadStream(itemPath(token, id));
  s.on('error', () => res.destroy());
  s.pipe(res);
}

function handlePublic(req, res, p) {
  let m = /^\/api\/drop\/([0-9a-f]{32})(?:\/(unlock|files)(?:\/([0-9a-f]{16})\/append)?)?$/.exec(p);
  if (!m) return U.json(res, 404, { error: 'Not Found' });
  const [, token, sub, id] = m;
  const box = load()[token];
  if (!box || expired(box)) return U.json(res, 404, { error: 'This upload link is invalid or has expired.' });

  if (!sub) {
    if (req.method !== 'GET') return U.json(res, 405, { error: 'Method Not Allowed' });
    return U.json(res, 200, { name: box.name, maxSize: box.maxSize, expiresAt: box.expiresAt, locked: !U.unlocked(req, token, box) });
  }

  if (req.method !== 'POST') return U.json(res, 405, { error: 'Method Not Allowed' });

  if (sub === 'unlock') {
    if (!U.allowAttempt(U.clientIp(req) + token)) return U.json(res, 429, { error: 'Too many attempts. Try again in 10 minutes.' });
    return U.readJson(req, (err, body) => {
      if (err || !box.pass) return U.json(res, 400, { error: 'Bad request' });
      const a = Buffer.from(U.hashPassword(String(body.password || ''), box.pass.salt));
      if (!crypto.timingSafeEqual(a, Buffer.from(box.pass.hash))) return U.json(res, 403, { error: 'Wrong password' });
      const secure = req.headers['x-forwarded-proto'] === 'https' || !!req.headers['cf-ray'];
      U.json(res, 200, { ok: true }, {
        'Set-Cookie': U.cookieName(token) + '=' + U.authToken(token) + '; Path=/; HttpOnly; SameSite=Lax' + (secure ? '; Secure' : '') + '; Max-Age=86400'
      });
    });
  }

  if (!U.unlocked(req, token, box)) return U.json(res, 401, { error: 'Password required' });

  if (!id) {
    // start an upload
    req.resume();
    const size = Number(req.headers['x-size']);
    if (!Number.isSafeInteger(size) || size < 0) return U.json(res, 400, { error: 'Missing file size' });
    if (box.maxSize && size > box.maxSize) return U.json(res, 413, { error: 'File is too big. The limit is ' + U.humanSize(box.maxSize) + ' per file.' });
    if (pendingTotal() + box.items.filter((i) => i.status === 'uploading').length >= MAX_PENDING_FILES) {
      return U.json(res, 429, { error: 'The receiver has too many files waiting. Try again later.' });
    }
    if (freeSpace(HOLD_DIR) < size + RESERVE_BYTES) return U.json(res, 507, { error: 'Not enough free space on the receiving device.' });
    let name;
    try { name = U.safeName(decodeURIComponent(req.headers['x-filename'] || 'file')).split('/').pop(); } catch (e) { return U.json(res, 400, { error: 'Bad file name' }); }
    let from = '';
    try { from = decodeURIComponent(req.headers['x-from'] || ''); } catch (e) { /* ignore */ }
    from = from.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 60);
    const item = {
      id: crypto.randomBytes(8).toString('hex'), key: crypto.randomBytes(16).toString('hex'),
      name, size, got: 0, from, who: U.maskIp(U.clientIp(req)), country: String(req.headers['cf-ipcountry'] || '').slice(0, 4),
      time: new Date().toISOString(), status: 'uploading'
    };
    fs.mkdirSync(path.join(HOLD_DIR, token), { recursive: true });
    fs.writeFileSync(itemPath(token, item.id), '');
    box.items.push(item);
    save();
    if (size === 0) finish(token, box, item);
    return U.json(res, 201, { id: item.id, key: item.key, done: size === 0 });
  }

  // append a piece
  const it = box.items.find((x) => x.id === id && x.status === 'uploading');
  const key = (/(?:^|[?&])key=([0-9a-f]{32})(?:&|$)/.exec(req.url.split('?')[1] || '') || [])[1] || '';
  if (!it || !key || !crypto.timingSafeEqual(Buffer.from(key), Buffer.from(it.key))) { req.resume(); return U.json(res, 404, { error: 'No such upload' }); }
  const len = Number(req.headers['content-length']);
  if (!Number.isSafeInteger(len) || it.got + len > it.size) { req.resume(); return U.json(res, 400, { error: 'Upload is bigger than announced' }); }
  const out = fs.createWriteStream(itemPath(token, id), { flags: 'a' });
  let wrote = 0;
  let failed = false;
  const fail = (code, msg) => { if (failed) return; failed = true; out.destroy(); if (!res.headersSent) U.json(res, code, { error: msg }); };
  req.on('data', (c) => { wrote += c.length; if (it.got + wrote > it.size) { fail(400, 'Upload is bigger than announced'); req.destroy(); } });
  req.on('aborted', () => fail(400, 'Upload aborted'));
  out.on('error', (e) => fail(507, 'Could not write: ' + e.message));
  out.on('finish', () => {
    if (failed) return;
    it.got += wrote;
    const got = it.got;
    const done = got >= it.size;
    if (done) finish(token, box, it);
    else save();
    U.json(res, 200, { got, done });
  });
  req.pipe(out);
}

function finish(token, box, it) {
  it.status = 'pending';
  delete it.key;
  delete it.got;
  save();
  // checksum so the sender and the owner can compare
  const h = crypto.createHash('sha256');
  fs.createReadStream(itemPath(token, it.id)).on('data', (c) => h.update(c)).on('end', () => { it.sha256 = h.digest('hex'); save(); }).on('error', () => {});
  U.notifier.notify('New file in your inbox', it.name + ' · ' + U.humanSize(it.size) + (it.from ? ' · from ' + it.from : '') + ' — open nepTransfer to accept or reject');
}

/** Returns true if handled. */
function handle(req, res, p) {
  if (p === '/api/inboxes' || p.startsWith('/api/inboxes/') || p.startsWith('/api/inbox/')) {
    if (!U.isOwner(req)) { U.json(res, 403, { error: 'The inbox can only be managed on the host device itself (http://localhost)' }); return true; }
    handleOwner(req, res, p);
    return true;
  }
  if (/^\/u\/[0-9a-f]{32}\/?$/.test(p)) {
    if (req.method !== 'GET' && req.method !== 'HEAD') { U.json(res, 405, { error: 'Method Not Allowed' }); return true; }
    U.servePage(res, 'upload.html');
    return true;
  }
  if (p.startsWith('/api/drop/')) { handlePublic(req, res, p); return true; }
  return false;
}

module.exports = { friendly, handle, createBox, removeBox, accept, reject, ownerList, receivedDir, sweep, load };
