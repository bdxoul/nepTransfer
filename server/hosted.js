'use strict';

/**
 * Hosted shares: this device serves files itself (like a small HTTP/FTP server),
 * so receivers just open a link. No browser page has to stay open.
 *
 * Public (anyone with the link):
 *   GET  /s/<token>                     share page (download, preview, zip, decrypt)
 *   GET  /api/public/<token>            share metadata (file list hidden until unlocked)
 *   POST /api/public/<token>/unlock     {password} -> sets an HttpOnly cookie
 *   GET  /d/<token>/<index>[/name]      one file (HTTP Range = resumable). ?inline=1 for preview
 *   GET  /d/<token>/zip[/name]          all files as one ZIP, streamed on the fly
 *
 * Owner (only from this device: loopback and not forwarded by a tunnel/proxy):
 *   GET  /host, GET /api/info, GET /api/shares, GET /api/live
 *   GET/POST /api/settings              {notify}
 *   POST /api/shares                    {name, expiresIn, maxDownloads, password, encrypted, kind: 'files'|'text'}
 *   POST /api/shares/<t>/files          headers X-Filename, X-Plain-Size -> {index}
 *   POST /api/shares/<t>/files/<i>/append   raw body (call repeatedly for chunked/encrypted uploads)
 *   POST /api/shares/<t>/publish
 *   DELETE /api/shares/<t>
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zip = require('./zip');
const notifier = require('./notify');
const NepStrip = require('../public/js/strip');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.resolve(process.env.NEP_DATA_DIR || path.join(ROOT, 'shares'));
const STATE_DIR = path.resolve(process.env.NEP_STATE_DIR || path.join(ROOT, '.nep'));
const DB_FILE = path.join(DATA_DIR, 'shares.json');
const PUBLIC_DIR = path.join(ROOT, 'public');
const LOG_LIMIT = 100;
const DRAFT_TTL_MS = 24 * 3600 * 1000;
const TEXT_LIMIT = 512 * 1024;
notifier.init(DATA_DIR);

// ---------- storage ----------

// Cached in memory, re-read when another process (the `nep share` CLI) changes the file.
let saveTimer = null;
let cache = null;
let cacheMtime = 0;
function mtime() { try { return fs.statSync(DB_FILE).mtimeMs; } catch (e) { return 0; } }
function load() {
  if (cache && (saveTimer || mtime() === cacheMtime)) return cache;
  try { cache = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); } catch (e) { cache = {}; }
  cacheMtime = mtime();
  // Upgrade single-file records from the first version.
  for (const t of Object.keys(cache)) {
    const r = cache[t];
    if (!Array.isArray(r.files)) {
      cache[t] = {
        name: r.name || 'file', created: r.created || new Date().toISOString(), expiresAt: null, maxDownloads: null,
        downloads: r.downloads || 0, pass: null, encrypted: false, published: true, log: [],
        files: r.path ? [{ path: r.path, name: r.name || 'file', size: r.size || 0, mime: mimeOf(r.name || ''), owned: !!r.owned }] : []
      };
    }
  }
  return cache;
}
function reload() { cache = null; return load(); }
function saveNow() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(DB_FILE + '.tmp', JSON.stringify(load(), null, 1));
  fs.renameSync(DB_FILE + '.tmp', DB_FILE);
  cacheMtime = mtime();
}
function save(soon) {
  if (!soon) { clearTimeout(saveTimer); saveTimer = null; return saveNow(); }
  if (!saveTimer) saveTimer = setTimeout(() => { saveTimer = null; try { saveNow(); } catch (e) { /* ignore */ } }, 1000);
}

function secret() {
  const f = path.join(DATA_DIR, 'secret');
  try { return fs.readFileSync(f, 'utf8').trim(); } catch (e) { /* create */ }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const s = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(f, s, { mode: 0o600 });
  return s;
}

// ---------- helpers ----------

const MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.bmp': 'image/bmp',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/mp4',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/ogg', '.wav': 'audio/wav', '.flac': 'audio/flac',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain', '.md': 'text/plain', '.log': 'text/plain', '.csv': 'text/plain', '.json': 'text/plain', '.srt': 'text/plain', '.vtt': 'text/plain'
};
function mimeOf(name) { return MIME[path.extname(name).toLowerCase()] || 'application/octet-stream'; }
function previewKind(mime) {
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime === 'application/pdf') return 'pdf';
  if (mime === 'text/plain') return 'text';
  return null;
}

/** Sanitize a (possibly relative "dir/sub/file") name: no "..", no control chars. */
function safeName(name) {
  const parts = String(name || '').split(/[\\/]+/)
    .map((s) => s.replace(/[\x00-\x1f\x7f"]/g, '_').trim())
    .filter((s) => s && s !== '.' && s !== '..');
  const n = parts.join('/').slice(-240);
  return n || 'file';
}

function hashPassword(pw, salt) {
  return crypto.scryptSync(String(pw), salt, 32).toString('hex');
}

function expired(rec) {
  return !!(rec.expiresAt && Date.now() > Date.parse(rec.expiresAt));
}
function limitReached(rec) {
  return !!(rec.maxDownloads && rec.downloads >= rec.maxDownloads);
}

function json(res, status, obj, headers) {
  const body = JSON.stringify(obj);
  res.writeHead(status, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  }, headers || {}));
  res.end(body);
}

function readJson(req, cb) {
  let size = 0;
  const chunks = [];
  req.on('data', (c) => { size += c.length; if (size > 65536) req.destroy(); else chunks.push(c); });
  req.on('end', () => {
    try { cb(null, JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { cb(e); }
  });
  req.on('error', cb);
}

function clientIp(req) {
  return String(req.headers['cf-connecting-ip'] || req.socket.remoteAddress || '').replace(/^::ffff:/, '');
}
function maskIp(ip) {
  if (ip.includes('.')) return ip.split('.').slice(0, 2).join('.') + '.x.x';
  if (ip.includes(':')) return ip.split(':').slice(0, 3).join(':') + ':…';
  return '?';
}

function isOwner(req) {
  const a = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  const loop = a === '127.0.0.1' || a === '::1';
  const h = req.headers;
  return loop && !h['cf-connecting-ip'] && !h['x-forwarded-for'] && !h['cf-ray'] && !h['x-real-ip'];
}

function authToken(token) {
  return crypto.createHmac('sha256', secret()).update('unlock:' + token).digest('hex');
}
function cookieName(token) { return 'nep_' + token.slice(0, 12); }
function unlocked(req, token, rec) {
  if (!rec.pass) return true;
  const m = new RegExp('(?:^|;\\s*)' + cookieName(token) + '=([0-9a-f]{64})').exec(req.headers.cookie || '');
  if (!m) return false;
  const a = Buffer.from(m[1]);
  const b = Buffer.from(authToken(token));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Brute-force protection for passwords: 8 tries per 10 minutes per IP and share.
const attempts = new Map();
function allowAttempt(key) {
  const now = Date.now();
  const a = attempts.get(key);
  if (!a || now > a.reset) { attempts.set(key, { n: 1, reset: now + 600000 }); return true; }
  a.n++;
  return a.n <= 8;
}

// ---------- share management ----------

function newShare(opts) {
  opts = opts || {};
  const db = load();
  const token = crypto.randomBytes(16).toString('hex');
  const expiresIn = Number(opts.expiresIn) || 0;
  const maxDownloads = Math.max(0, Math.floor(Number(opts.maxDownloads) || 0));
  let pass = null;
  if (opts.password) {
    const salt = crypto.randomBytes(16).toString('hex');
    pass = { salt, hash: hashPassword(opts.password, salt) };
  }
  db[token] = {
    name: safeName(opts.name || 'Shared files').replace(/\//g, '_'),
    created: new Date().toISOString(),
    expiresAt: expiresIn > 0 ? new Date(Date.now() + expiresIn * 1000).toISOString() : null,
    maxDownloads: maxDownloads || null,
    downloads: 0,
    pass,
    encrypted: !!opts.encrypted,
    kind: opts.kind === 'text' ? 'text' : 'files',
    published: !!opts.published,
    files: [],
    log: []
  };
  save();
  return token;
}

function uniqueName(rec, name) {
  const taken = new Set(rec.files.map((f) => f.name));
  if (!taken.has(name)) return name;
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  for (let i = 2; ; i++) if (!taken.has(base + ' (' + i + ')' + ext)) return base + ' (' + i + ')' + ext;
}

function walk(dir, prefix, out) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, prefix + ent.name + '/', out);
    else if (ent.isFile()) out.push({ abs: p, name: prefix + ent.name });
  }
  return out;
}

/**
 * Share files/folders already on the device without copying them.
 * paths: string | string[]; folders are added recursively (keeping sub-paths).
 */
function addShare(paths, opts) {
  paths = [].concat(paths);
  opts = Object.assign({}, opts);
  const list = [];
  for (const p of paths) {
    const abs = path.resolve(p);
    const st = fs.statSync(abs);
    if (st.isDirectory()) walk(abs, path.basename(abs) + '/', list);
    else if (st.isFile()) list.push({ abs, name: path.basename(abs) });
    else throw new Error('Not a file or folder: ' + abs);
  }
  if (!list.length) throw new Error('Nothing to share');
  if (!opts.name) opts.name = paths.length === 1 ? path.basename(path.resolve(paths[0])) : list.length + ' files';
  opts.published = true;
  opts.encrypted = false;
  const token = newShare(opts);
  const rec = load()[token];
  for (const f of list) {
    const size = fs.statSync(f.abs).size;
    const name = uniqueName(rec, safeName(f.name));
    rec.files.push({ path: f.abs, name, size, mime: mimeOf(name), owned: false });
  }
  if (opts.strip) rec.stripped = stripShare(token);
  save();
  hashSoon();
  return Object.assign({ token }, rec);
}

/** Share a piece of text (a note, a snippet) as its own link. */
function addText(text, opts) {
  text = String(text || '');
  if (!text.trim()) throw new Error('Nothing to share: the text is empty');
  if (Buffer.byteLength(text) > TEXT_LIMIT) throw new Error('Text is too long (max 512 KB). Share it as a file instead.');
  opts = Object.assign({}, opts, { published: true, encrypted: false, kind: 'text' });
  if (!opts.name) opts.name = text.trim().split('\n')[0].slice(0, 60) || 'Text';
  const token = newShare(opts);
  const rec = load()[token];
  const dir = path.join(DATA_DIR, 'files', token);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, '0');
  fs.writeFileSync(file, text);
  rec.files.push({ path: file, name: 'text.txt', size: Buffer.byteLength(text), mime: 'text/plain', owned: true });
  save();
  hashSoon();
  return Object.assign({ token }, rec);
}

/**
 * Remove photo metadata (GPS, camera, dates) from JPEG/PNG/WebP files of a share.
 * Originals are never modified: a cleaned copy is stored with the share instead.
 * Returns how many files were cleaned.
 */
function stripShare(token) {
  const rec = load()[token];
  if (!rec || rec.encrypted) return 0;
  let n = 0;
  rec.files.forEach((f, i) => {
    if (!NepStrip.supported(f.name) || f.size > NepStrip.MAX_SIZE) return;
    let out;
    try { out = NepStrip.strip(fs.readFileSync(f.path), f.name); } catch (e) { return; }
    if (!out) return;
    const dir = path.join(DATA_DIR, 'files', token);
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, 'clean-' + i);
    fs.writeFileSync(dest, out);
    if (f.owned && f.path !== dest) { try { fs.unlinkSync(f.path); } catch (e) { /* ignore */ } }
    f.path = dest;
    f.size = out.length;
    f.owned = true;
    f.sha256 = null;
    n++;
  });
  return n;
}

// ---------- SHA-256 checksums (computed in the background, one file at a time) ----------

let hashing = false;
let hashTimer = null;
function hashSoon() {
  if (hashTimer || hashing) return;
  hashTimer = setTimeout(() => { hashTimer = null; hashNext(); }, 200);
  hashTimer.unref();
}
function hashNext() {
  const db = load();
  let job = null;
  for (const t of Object.keys(db)) {
    const r = db[t];
    if (!r.published || r.encrypted) continue;
    for (const f of r.files) {
      let st;
      try { st = fs.statSync(f.path); } catch (e) { continue; }
      const stamp = st.size + ':' + st.mtimeMs;
      if (f.sha256 && f.hashStamp === stamp) continue;
      job = { token: t, path: f.path, stamp };
      break;
    }
    if (job) break;
  }
  if (!job) { hashing = false; return; }
  hashing = true;
  const h = crypto.createHash('sha256');
  const s = fs.createReadStream(job.path);
  s.on('data', (c) => h.update(c));
  s.on('error', () => { hashing = false; });
  s.on('end', () => {
    const digest = h.digest('hex');
    const r = load()[job.token];
    const f = r && r.files.find((x) => x.path === job.path);
    if (f) { f.sha256 = digest; f.hashStamp = job.stamp; save(true); }
    setImmediate(hashNext);
  });
}
function fileHash(f) {
  if (!f.sha256) return null;
  try {
    const st = fs.statSync(f.path);
    return f.hashStamp === st.size + ':' + st.mtimeMs ? f.sha256 : null;
  } catch (e) { return null; }
}

function removeShare(token) {
  const db = load();
  const rec = db[token];
  if (!rec) return false;
  for (const f of rec.files) if (f.owned) { try { fs.unlinkSync(f.path); } catch (e) { /* ignore */ } }
  fs.rm(path.join(DATA_DIR, 'files', token), { recursive: true, force: true }, () => {});
  delete db[token];
  save();
  return true;
}

function sweep() {
  const db = load();
  const now = Date.now();
  for (const t of Object.keys(db)) {
    const r = db[t];
    const staleDraft = !r.published && now - Date.parse(r.created) > DRAFT_TTL_MS;
    if (expired(r) || staleDraft) removeShare(t);
  }
  hashSoon();
}
const sweepTimer = setInterval(() => { try { sweep(); } catch (e) { /* ignore */ } }, 60000);
sweepTimer.unref();

function publicUrl() {
  if (process.env.NEP_PUBLIC_URL) return process.env.NEP_PUBLIC_URL.replace(/\/+$/, '');
  try { return fs.readFileSync(path.join(STATE_DIR, 'url'), 'utf8').trim(); } catch (e) { return ''; }
}

// ---------- live download tracking ----------

const live = new Map();
let liveSeq = 0;

function track(req, res, token, rec, label, total) {
  const id = ++liveSeq;
  const entry = { id, token, share: rec.name, file: label, who: maskIp(clientIp(req)), country: req.headers['cf-ipcountry'] || '', sent: 0, total, started: Date.now(), speed: 0, _last: Date.now(), _lastSent: 0 };
  live.set(id, entry);
  res.on('close', () => {
    live.delete(id);
    const r = load()[token];
    if (!r) return;
    r.log.unshift({ time: new Date().toISOString(), file: label, who: entry.who, country: entry.country, bytes: entry.sent, total, complete: entry.sent >= total, secs: Math.round((Date.now() - entry.started) / 1000) });
    r.log.length = Math.min(r.log.length, LOG_LIMIT);
    save(true);
    if (entry.sent >= total && total > 0) {
      notifier.notify('Downloaded: ' + label, r.name + ' · ' + humanSize(total) + ' · ' + entry.who + (entry.country ? ' (' + entry.country + ')' : ''));
    }
  });
  return (n) => {
    entry.sent += n;
    const now = Date.now();
    if (now - entry._last >= 1000) {
      entry.speed = Math.round((entry.sent - entry._lastSent) * 1000 / (now - entry._last));
      entry._last = now;
      entry._lastSent = entry.sent;
    }
  };
}

function liveList() {
  return Array.from(live.values()).map((e) => ({ id: e.id, token: e.token, share: e.share, file: e.file, who: e.who, country: e.country, sent: e.sent, total: e.total, speed: e.speed, started: e.started }));
}

// ---------- public handlers ----------

function humanSize(n) {
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return (i ? n.toFixed(n < 10 ? 1 : 0) : n) + ' ' + u[i];
}

function contentDisposition(type, name) {
  const base = path.basename(name);
  return type + '; filename="' + base.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') + '"; filename*=UTF-8\'\'' + encodeURIComponent(base);
}

function publicMeta(req, token, rec) {
  const left = rec.maxDownloads ? Math.max(0, rec.maxDownloads - rec.downloads) : null;
  const base = { name: rec.name, kind: rec.kind || 'files', encrypted: rec.encrypted, expiresAt: rec.expiresAt, downloadsLeft: left };
  if (!unlocked(req, token, rec)) return Object.assign(base, { locked: true });
  const files = rec.files.map((f, i) => ({
    index: i, name: f.name, size: f.plainSize != null ? f.plainSize : f.size, mime: f.mime,
    preview: !rec.encrypted && !rec.maxDownloads ? previewKind(f.mime) : null,
    sha256: rec.encrypted ? null : fileHash(f)
  }));
  if (!rec.encrypted && files.some((f) => !f.sha256)) hashSoon();
  return Object.assign(base, {
    locked: false,
    files,
    totalSize: files.reduce((a, f) => a + f.size, 0),
    zip: !rec.encrypted && files.length > 1 && rec.kind !== 'text'
  });
}

function getRec(token) {
  const rec = load()[token];
  if (!rec || !rec.published) return null;
  if (expired(rec)) { removeShare(token); return null; }
  return rec;
}

function serveFile(req, res, token, rec, idx, inline) {
  const f = rec.files[idx];
  if (!f) return json(res, 404, { error: 'No such file' });
  let st;
  try { st = fs.statSync(f.path); } catch (e) { return json(res, 410, { error: 'This file is no longer available on the host' }); }
  const size = st.size;
  const kind = previewKind(f.mime);
  if (inline && (!kind || rec.encrypted || rec.maxDownloads)) return json(res, 403, { error: 'Preview not available' });

  let start = 0;
  let end = size - 1;
  let status = 200;
  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    const bad = () => { res.writeHead(416, { 'Content-Range': 'bytes */' + size }); res.end(); };
    if (!m || (m[1] === '' && m[2] === '')) return bad();
    if (m[1] === '') start = Math.max(0, size - Number(m[2]));
    else { start = Number(m[1]); if (m[2] !== '') end = Math.min(Number(m[2]), size - 1); }
    if (start > end || start >= size) return bad();
    status = 206;
  }

  if (!inline && start === 0 && req.method === 'GET') {
    if (limitReached(rec)) return json(res, 410, { error: 'Download limit reached' });
    rec.downloads++;
    save(true);
  }

  const headers = {
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': size === 0 ? 0 : end - start + 1
  };
  if (status === 206) headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
  if (inline) {
    headers['Content-Type'] = f.mime + (kind === 'text' ? '; charset=utf-8' : '');
    headers['Content-Disposition'] = contentDisposition('inline', f.name);
    if (kind !== 'pdf') headers['Content-Security-Policy'] = "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox";
  } else {
    headers['Content-Type'] = 'application/octet-stream';
    headers['Content-Disposition'] = contentDisposition('attachment', f.name + (rec.encrypted ? '.nepenc' : ''));
  }
  res.writeHead(status, headers);
  if (req.method === 'HEAD' || size === 0) return res.end();

  const onBytes = inline ? null : track(req, res, token, rec, f.name, end - start + 1);
  const s = fs.createReadStream(f.path, { start, end });
  s.on('error', () => res.destroy());
  res.on('close', () => s.destroy());
  if (onBytes) s.on('data', (c) => onBytes(c.length));
  s.pipe(res);
}

function serveZip(req, res, token, rec) {
  if (rec.encrypted || rec.files.length < 1) return json(res, 400, { error: 'ZIP not available for this share' });
  const entries = [];
  for (const f of rec.files) {
    let st;
    try { st = fs.statSync(f.path); } catch (e) { return json(res, 410, { error: 'A file is no longer available: ' + f.name }); }
    entries.push({ path: f.path, name: f.name, size: st.size });
  }
  const { length } = zip.plan(entries);
  if (req.method === 'GET') {
    if (limitReached(rec)) return json(res, 410, { error: 'Download limit reached' });
    rec.downloads++;
    save(true);
  }
  res.writeHead(200, {
    'Content-Type': 'application/zip',
    'Content-Length': length,
    'Content-Disposition': contentDisposition('attachment', rec.name.replace(/\.zip$/i, '') + '.zip'),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  if (req.method === 'HEAD') return res.end();
  const onBytes = track(req, res, token, rec, 'All files (.zip)', length);
  zip.writeZip(entries, res, onBytes, (err) => { if (err && !res.writableEnded) res.destroy(); });
}

function servePage(res, file) {
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(fs.readFileSync(path.join(PUBLIC_DIR, file)));
}

// ---------- owner handlers ----------

function ownerList() {
  const db = load();
  return Object.keys(db).filter((t) => db[t].published).map((t) => {
    const r = db[t];
    return {
      token: t, name: r.name, created: r.created, expiresAt: r.expiresAt, maxDownloads: r.maxDownloads,
      downloads: r.downloads, password: !!r.pass, encrypted: r.encrypted, kind: r.kind || 'files', stripped: r.stripped || 0,
      files: r.files.map((f) => ({ name: f.name, size: f.plainSize != null ? f.plainSize : f.size, sha256: r.encrypted ? null : fileHash(f) })),
      totalSize: r.files.reduce((a, f) => a + (f.plainSize != null ? f.plainSize : f.size), 0),
      log: r.log.slice(0, 20)
    };
  }).sort((a, b) => b.created.localeCompare(a.created));
}

function handleOwner(req, res, p) {
  let m;
  if (p === '/host' && (req.method === 'GET' || req.method === 'HEAD')) return servePage(res, 'host.html');
  if (p === '/api/info' && req.method === 'GET') return json(res, 200, { publicUrl: publicUrl() });
  if (p === '/api/shares' && req.method === 'GET') return json(res, 200, ownerList());
  if (p === '/api/live' && req.method === 'GET') return json(res, 200, liveList());
  if (p === '/api/settings' && req.method === 'GET') return json(res, 200, Object.assign(notifier.settings(), { notifyMethod: notifier.method() }));
  if (p === '/api/settings' && req.method === 'POST') {
    return readJson(req, (err, body) => {
      if (err) return json(res, 400, { error: 'Bad JSON' });
      const patch = {};
      if (typeof body.notify === 'boolean') patch.notify = body.notify;
      const s = notifier.setSettings(patch);
      if (body.test) notifier.notify('nepTransfer', 'Notifications are working.');
      json(res, 200, Object.assign(s, { notifyMethod: notifier.method() }));
    });
  }

  if (p === '/api/shares' && req.method === 'POST') {
    return readJson(req, (err, body) => {
      if (err) return json(res, 400, { error: 'Bad JSON' });
      const token = newShare({
        name: body.name, expiresIn: body.expiresIn, maxDownloads: body.maxDownloads,
        password: body.password ? String(body.password).slice(0, 200) : '', encrypted: !!body.encrypted,
        kind: body.kind
      });
      if (body.stripped) load()[token].stripped = Math.max(0, Number(body.stripped) || 0);
      json(res, 201, { token });
    });
  }

  if ((m = /^\/api\/shares\/([0-9a-f]{32})\/files$/.exec(p)) && req.method === 'POST') {
    const rec = load()[m[1]];
    if (!rec || rec.published) return json(res, 404, { error: 'No such draft share' });
    let name;
    try { name = uniqueName(rec, safeName(decodeURIComponent(req.headers['x-filename'] || 'file'))); } catch (e) { return json(res, 400, { error: 'Bad file name' }); }
    const dir = path.join(DATA_DIR, 'files', m[1]);
    fs.mkdirSync(dir, { recursive: true });
    const idx = rec.files.length;
    const file = path.join(dir, String(idx));
    fs.writeFileSync(file, '');
    const plain = req.headers['x-plain-size'];
    rec.files.push({ path: file, name, size: 0, plainSize: rec.encrypted && plain ? Number(plain) : null, mime: mimeOf(name), owned: true });
    save();
    req.resume();
    return json(res, 201, { index: idx, name });
  }

  if ((m = /^\/api\/shares\/([0-9a-f]{32})\/files\/(\d+)\/append$/.exec(p)) && req.method === 'POST') {
    const rec = load()[m[1]];
    const f = rec && !rec.published && rec.files[Number(m[2])];
    if (!f) return json(res, 404, { error: 'No such upload' });
    const out = fs.createWriteStream(f.path, { flags: 'a' });
    let failed = false;
    const fail = (code, msg) => { if (failed) return; failed = true; out.destroy(); if (!res.headersSent) json(res, code, { error: msg }); };
    req.on('aborted', () => fail(400, 'Upload aborted'));
    out.on('error', (e) => fail(507, 'Could not write file: ' + e.message));
    out.on('finish', () => {
      if (failed) return;
      f.size = fs.statSync(f.path).size;
      save(true);
      json(res, 200, { size: f.size });
    });
    return req.pipe(out);
  }

  if ((m = /^\/api\/shares\/([0-9a-f]{32})\/publish$/.exec(p)) && req.method === 'POST') {
    const rec = load()[m[1]];
    if (!rec) return json(res, 404, { error: 'No such share' });
    if (!rec.files.length) return json(res, 400, { error: 'No files uploaded' });
    if (rec.kind === 'text' && (rec.files.length !== 1 || rec.files[0].size > TEXT_LIMIT + 65536)) return json(res, 400, { error: 'Text is too long (max 512 KB)' });
    rec.published = true;
    save();
    hashSoon();
    return json(res, 200, { token: m[1], page: '/s/' + m[1] });
  }

  if ((m = /^\/api\/shares\/([0-9a-f]{32})$/.exec(p)) && req.method === 'DELETE') {
    return json(res, removeShare(m[1]) ? 200 : 404, {});
  }
  return json(res, 405, { error: 'Method Not Allowed' });
}

/** Returns true if handled. */
function handle(req, res, p) {
  let m;
  if (p === '/host' || p === '/api/info' || p === '/api/live' || p === '/api/settings' || p.startsWith('/api/shares')) {
    if (!isOwner(req)) { json(res, 403, { error: 'Managing shares only works on the host device itself (http://localhost)' }); return true; }
    handleOwner(req, res, p);
    return true;
  }

  if ((m = /^\/s\/([0-9a-f]{32})\/?$/.exec(p))) {
    if (req.method !== 'GET' && req.method !== 'HEAD') { json(res, 405, { error: 'Method Not Allowed' }); return true; }
    servePage(res, 'share.html');
    return true;
  }

  if ((m = /^\/api\/public\/([0-9a-f]{32})(\/unlock)?$/.exec(p))) {
    const token = m[1];
    const rec = getRec(token);
    if (!rec) { json(res, 404, { error: 'This link is invalid, expired, or no longer shared.' }); return true; }
    if (!m[2]) {
      if (req.method !== 'GET') { json(res, 405, { error: 'Method Not Allowed' }); return true; }
      json(res, 200, publicMeta(req, token, rec));
      return true;
    }
    if (req.method !== 'POST') { json(res, 405, { error: 'Method Not Allowed' }); return true; }
    if (!allowAttempt(clientIp(req) + token)) { json(res, 429, { error: 'Too many attempts. Try again in 10 minutes.' }); return true; }
    readJson(req, (err, body) => {
      if (err || !rec.pass) return json(res, 400, { error: 'Bad request' });
      const a = Buffer.from(hashPassword(String(body.password || ''), rec.pass.salt));
      const b = Buffer.from(rec.pass.hash);
      if (!crypto.timingSafeEqual(a, b)) return json(res, 403, { error: 'Wrong password' });
      const secure = req.headers['x-forwarded-proto'] === 'https' || !!req.headers['cf-ray'];
      json(res, 200, { ok: true }, {
        'Set-Cookie': cookieName(token) + '=' + authToken(token) + '; Path=/; HttpOnly; SameSite=Lax' + (secure ? '; Secure' : '') + '; Max-Age=86400'
      });
    });
    return true;
  }

  if ((m = /^\/d\/([0-9a-f]{32})\/(zip|\d+)(?:\/.*)?$/.exec(p))) {
    if (req.method !== 'GET' && req.method !== 'HEAD') { json(res, 405, { error: 'Method Not Allowed' }); return true; }
    const token = m[1];
    const rec = getRec(token);
    if (!rec) { json(res, 404, { error: 'This link is invalid, expired, or no longer shared.' }); return true; }
    if (!unlocked(req, token, rec)) { json(res, 401, { error: 'Password required. Open the share page first.' }); return true; }
    const inline = /(?:^|[?&])inline=1(?:&|$)/.test((req.url.split('?')[1]) || '');
    if (m[2] === 'zip') serveZip(req, res, token, rec);
    else serveFile(req, res, token, rec, Number(m[2]), inline);
    return true;
  }
  return false;
}

module.exports = {
  handle, addShare, addText, stripShare, removeShare, newShare, load, reload, sweep, publicUrl, hashSoon, DATA_DIR, STATE_DIR,
  // shared with the inbox (receive links)
  util: { json, readJson, isOwner, clientIp, maskIp, safeName, hashPassword, allowAttempt, unlocked, authToken, cookieName, mimeOf, previewKind, contentDisposition, humanSize, servePage, notifier }
};
