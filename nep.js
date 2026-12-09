#!/usr/bin/env node
'use strict';

/**
 * nepTransfer command line - works the same in Termux, Linux, macOS and Windows.
 *
 *   node nep.js start [--port 3000] [--local]   start server + public tunnel in the background
 *   node nep.js stop                            stop both
 *   node nep.js status                          show what is running and the public URL
 *   node nep.js share <file|folder>... [--expire 1h] [--max 3] [--password pw] [--name "Holiday"] [--keep-meta]
 *   node nep.js share --text "some text" [same options]   share a piece of text
 *   node nep.js list                            list shares with their links
 *   node nep.js remove <token|all>              stop sharing
 *   node nep.js receive [--name t] [--expire 1d] [--max-size 1g] [--password pw]   make a receive (upload) link
 *   node nep.js inbox                           list receive links and files waiting
 *   node nep.js accept <id|all> | reject <id|all>
 *   node nep.js notify on|off|test
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const os = require('os');
const { spawn, spawnSync } = require('child_process');

const ROOT = __dirname;
const STATE = path.join(ROOT, '.nep');
const F = {
  serverPid: path.join(STATE, 'server.pid'),
  tunnelPid: path.join(STATE, 'tunnel.pid'),
  url: path.join(STATE, 'url'),
  port: path.join(STATE, 'port'),
  serverLog: path.join(STATE, 'server.log'),
  tunnelLog: path.join(STATE, 'tunnel.log'),
  bin: path.join(STATE, 'bin')
};
const IS_WIN = process.platform === 'win32';
const IS_TERMUX = process.platform === 'android' || /com\.termux/.test(process.env.PREFIX || '');

// ---------- small helpers ----------

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--') || k === 'keep-meta' || k === 'local') out[k] = true;
      else { out[k] = next; i++; }
    } else out._.push(a);
  }
  return out;
}

function read(f) { try { return fs.readFileSync(f, 'utf8').trim(); } catch (e) { return ''; } }
function alive(pid) {
  pid = Number(pid);
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
function kill(pid) {
  pid = Number(pid);
  if (!alive(pid)) return;
  if (IS_WIN) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  else { try { process.kill(pid, 'SIGTERM'); } catch (e) { /* gone */ } }
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function port() { return Number(read(F.port)) || Number(process.env.PORT) || 3000; }

function health(p) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: p, path: '/health', timeout: 1500 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

function which(name) {
  const exts = IS_WIN ? ['.exe', '.cmd', ''] : [''];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    for (const ext of exts) {
      const p = path.join(dir, name + ext);
      try { if (fs.statSync(p).isFile()) return p; } catch (e) { /* next */ }
    }
  }
  return null;
}

function download(url, dest, redirects) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'nepTransfer' } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && (redirects || 0) < 8) {
        res.resume();
        return resolve(download(new URL(res.headers.location, url).toString(), dest, (redirects || 0) + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode + ' for ' + url)); }
      const total = Number(res.headers['content-length']) || 0;
      let got = 0;
      const out = fs.createWriteStream(dest);
      res.on('data', (c) => {
        got += c.length;
        if (total && process.stdout.isTTY) process.stdout.write('\r  downloading cloudflared ' + Math.floor(got * 100 / total) + '%');
      });
      res.pipe(out);
      out.on('finish', () => { if (process.stdout.isTTY) process.stdout.write('\n'); resolve(); });
      out.on('error', reject);
    }).on('error', reject);
  });
}

async function findCloudflared() {
  const local = path.join(F.bin, IS_WIN ? 'cloudflared.exe' : 'cloudflared');
  if (fs.existsSync(local)) return local;
  const sys = which('cloudflared');
  if (sys) return sys;
  if (IS_TERMUX) {
    console.log('cloudflared is missing. Install it with:  pkg install cloudflared');
    return null;
  }
  const arch = { x64: 'amd64', arm64: 'arm64', arm: 'arm', ia32: '386' }[process.arch];
  const base = 'https://github.com/cloudflare/cloudflared/releases/latest/download/';
  let asset;
  if (process.platform === 'linux' && arch) asset = 'cloudflared-linux-' + arch;
  else if (process.platform === 'win32') asset = 'cloudflared-windows-' + (arch === '386' ? '386' : 'amd64') + '.exe';
  else if (process.platform === 'darwin') asset = 'cloudflared-darwin-' + (arch === 'arm64' ? 'arm64' : 'amd64') + '.tgz';
  if (!asset) {
    console.log('No cloudflared download for ' + process.platform + '/' + process.arch + '. Install it yourself: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/');
    return null;
  }
  fs.mkdirSync(F.bin, { recursive: true });
  console.log('cloudflared not found - fetching ' + asset + ' from GitHub (one time)...');
  if (asset.endsWith('.tgz')) {
    const tgz = path.join(F.bin, asset);
    await download(base + asset, tgz);
    const r = spawnSync('tar', ['xzf', tgz, '-C', F.bin], { stdio: 'inherit' });
    fs.unlinkSync(tgz);
    if (r.status !== 0) throw new Error('Could not unpack ' + asset);
  } else {
    await download(base + asset, local);
  }
  if (!IS_WIN) fs.chmodSync(local, 0o755);
  return local;
}

function spawnBg(cmd, args, logFile, env) {
  fs.mkdirSync(STATE, { recursive: true });
  const fd = fs.openSync(logFile, 'w');
  const child = spawn(cmd, args, {
    cwd: ROOT,
    detached: true,
    stdio: ['ignore', fd, fd],
    env: Object.assign({}, process.env, env || {}),
    windowsHide: true
  });
  child.unref();
  fs.closeSync(fd);
  return child.pid;
}

// ---------- commands ----------

async function start(args) {
  const p = Number(args.port) || port();
  fs.mkdirSync(STATE, { recursive: true });

  if (alive(read(F.serverPid)) && await health(p)) {
    console.log('Server already running on port ' + p);
  } else {
    if (await health(p)) {
      console.log('Port ' + p + ' is already used by another nepTransfer/server. Stop it or use --port.');
      return;
    }
    fs.writeFileSync(F.port, String(p));
    const pid = spawnBg(process.execPath, [path.join(ROOT, 'server', 'server.js')], F.serverLog, { PORT: String(p) });
    fs.writeFileSync(F.serverPid, String(pid));
    let ok = false;
    for (let i = 0; i < 20 && !ok; i++) { await sleep(300); ok = await health(p); }
    if (!ok) {
      console.log('Server did not start. Log:\n' + read(F.serverLog));
      return;
    }
    console.log('Server running   http://localhost:' + p);
  }

  if (IS_TERMUX && which('termux-wake-lock')) spawnSync('termux-wake-lock', { stdio: 'ignore' });

  if (args.local) {
    console.log('Local only (no tunnel). Manage shares at http://localhost:' + p + '/host');
    return;
  }

  if (alive(read(F.tunnelPid)) && read(F.url)) {
    console.log('Public URL       ' + read(F.url));
    console.log('Manage shares    http://localhost:' + p + '/host');
    return;
  }

  const cf = await findCloudflared().catch((e) => { console.log('cloudflared download failed: ' + e.message); return null; });
  if (!cf) {
    console.log('Running without a public link. Manage shares at http://localhost:' + p + '/host');
    return;
  }
  try { fs.unlinkSync(F.url); } catch (e) { /* none */ }
  const tpid = spawnBg(cf, ['tunnel', '--no-autoupdate', '--url', 'http://localhost:' + p], F.tunnelLog);
  fs.writeFileSync(F.tunnelPid, String(tpid));
  process.stdout.write('Opening public tunnel');
  let url = '';
  for (let i = 0; i < 90 && !url; i++) {
    await sleep(500);
    if (i % 4 === 0) process.stdout.write('.');
    const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(read(F.tunnelLog));
    if (m) url = m[0];
    if (!alive(tpid)) break;
  }
  process.stdout.write('\n');
  if (!url) {
    console.log('Tunnel failed to start. Last log lines:\n' + read(F.tunnelLog).split('\n').slice(-8).join('\n'));
    return;
  }
  fs.writeFileSync(F.url, url);
  console.log('Public URL       ' + url + '   (a new address can take ~1 min to work)');
  console.log('Manage shares    http://localhost:' + p + '/host');
  console.log('Stop everything  node nep.js stop');
}

async function stop() {
  const t = read(F.tunnelPid);
  const s = read(F.serverPid);
  kill(t);
  kill(s);
  for (const f of [F.tunnelPid, F.serverPid, F.url]) { try { fs.unlinkSync(f); } catch (e) { /* none */ } }
  if (IS_TERMUX && which('termux-wake-unlock')) spawnSync('termux-wake-unlock', { stdio: 'ignore' });
  console.log(t || s ? 'Stopped.' : 'Nothing was running (started outside nep.js? stop it with Ctrl+C there).');
}

async function status() {
  const p = port();
  const up = await health(p);
  console.log('Server   ' + (up ? 'running on http://localhost:' + p : 'stopped'));
  console.log('Tunnel   ' + (alive(read(F.tunnelPid)) ? 'running  ' + (read(F.url) || '(no URL yet)') : 'stopped'));
}

function parseDuration(s) {
  if (!s || s === true) return 0;
  const m = /^(\d+(?:\.\d+)?)\s*(m|min|h|d|w)?$/i.exec(String(s).trim());
  if (!m) throw new Error('Bad --expire value "' + s + '" (examples: 30m, 2h, 7d)');
  const mult = { m: 60, min: 60, h: 3600, d: 86400, w: 604800 }[(m[2] || 'h').toLowerCase()];
  return Math.round(Number(m[1]) * mult);
}

function linkBase() {
  return read(F.url) || 'http://localhost:' + port();
}

function share(args) {
  const hosted = require('./server/hosted');
  const opts = {
    name: typeof args.name === 'string' ? args.name : '',
    expiresIn: parseDuration(args.expire),
    maxDownloads: Number(args.max) || 0,
    password: typeof args.password === 'string' ? args.password : '',
    strip: !args['keep-meta']
  };
  if (args.text !== undefined) {
    let text = typeof args.text === 'string' ? args.text : args._.join(' ');
    if (text === '-' || (args.text === true && !args._.length)) text = fs.readFileSync(0, 'utf8'); // from stdin
    const rec = hosted.addText(text, opts);
    console.log(linkBase() + '/s/' + rec.token);
    console.log('  text, ' + rec.files[0].size + ' bytes' + (rec.expiresAt ? ', expires ' + new Date(rec.expiresAt).toLocaleString() : '') +
      (rec.maxDownloads ? ', max ' + rec.maxDownloads + ' views' : '') + (rec.pass ? ', password protected' : ''));
    return;
  }
  if (!args._.length) { console.log('Usage: node nep.js share <file|folder>... [--expire 2h] [--max 5] [--password pw] [--name label] [--keep-meta]\n       node nep.js share --text "some text"'); process.exitCode = 1; return; }
  const rec = hosted.addShare(args._, opts);
  console.log(linkBase() + '/s/' + rec.token);
  console.log('  ' + rec.files.length + ' file(s)' + (rec.stripped ? ', photo info removed from ' + rec.stripped : '') +
    (rec.expiresAt ? ', expires ' + new Date(rec.expiresAt).toLocaleString() : '') +
    (rec.maxDownloads ? ', max ' + rec.maxDownloads + ' downloads' : '') +
    (rec.pass ? ', password protected' : ''));
}

function list() {
  const hosted = require('./server/hosted');
  hosted.sweep();
  const db = hosted.reload();
  const tokens = Object.keys(db).filter((t) => db[t].published);
  if (!tokens.length) return console.log('Nothing shared.');
  for (const t of tokens) {
    const r = db[t];
    console.log(linkBase() + '/s/' + t);
    console.log('  ' + r.name + ' - ' + r.files.length + ' file(s), ' + r.downloads + ' download(s)' +
      (r.maxDownloads ? '/' + r.maxDownloads : '') + (r.expiresAt ? ', expires ' + new Date(r.expiresAt).toLocaleString() : '') +
      (r.pass ? ', password' : '') + (r.encrypted ? ', encrypted' : '') + '   [' + t + ']');
  }
}

function remove(args) {
  const hosted = require('./server/hosted');
  const db = hosted.reload();
  const target = args._[0];
  if (!target) { console.log('Usage: node nep.js remove <token|all>'); process.exitCode = 1; return; }
  const tokens = target === 'all' ? Object.keys(db) : Object.keys(db).filter((t) => t.startsWith(target));
  if (!tokens.length) return console.log('No such share.');
  tokens.forEach((t) => hosted.removeShare(t));
  console.log('Removed ' + tokens.length + ' share(s).');
}

// ---------- inbox & notifications (through the running server) ----------

function api(method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : '';
    const req = http.request({ host: '127.0.0.1', port: port(), method, path: p, headers: body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {} }, (res) => {
      const c = [];
      res.on('data', (d) => c.push(d));
      res.on('end', () => {
        let j = {};
        try { j = JSON.parse(Buffer.concat(c).toString() || '{}'); } catch (e) { /* ignore */ }
        if (res.statusCode >= 400) reject(new Error(j.error || 'HTTP ' + res.statusCode)); else resolve(j);
      });
    });
    req.on('error', () => reject(new Error('The server is not running. Start it with: node nep.js start')));
    req.end(data);
  });
}

function parseSize(s) {
  if (!s || s === true) return 0;
  const m = /^(\d+(?:\.\d+)?)\s*(k|m|g|t)?b?$/i.exec(String(s).trim());
  if (!m) throw new Error('Bad --max-size "' + s + '" (examples: 500m, 2g)');
  return Math.round(Number(m[1]) * Math.pow(1024, { k: 1, m: 2, g: 3, t: 4 }[(m[2] || 'm').toLowerCase()]));
}
function human(n) {
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return (i ? n.toFixed(n < 10 ? 1 : 0) : n) + ' ' + u[i];
}

async function receive(args) {
  const r = await api('POST', '/api/inboxes', {
    name: typeof args.name === 'string' ? args.name : '',
    password: typeof args.password === 'string' ? args.password : '',
    expiresIn: args.expire === undefined ? 86400 : parseDuration(args.expire),
    maxSize: args['max-size'] === undefined ? 1024 * 1024 * 1024 : parseSize(args['max-size'])
  });
  console.log(linkBase() + '/u/' + r.token);
  console.log('  Anyone with this link can send you files. Review them with: node nep.js inbox');
}

async function inboxList() {
  const d = await api('GET', '/api/inboxes');
  if (!d.boxes.length) return console.log('No receive links. Make one with: node nep.js receive');
  for (const b of d.boxes) {
    console.log((b.expired ? '(closed) ' : '') + linkBase() + '/u/' + b.token + '   ' + b.name);
    const pending = b.items.filter((i) => i.status === 'pending');
    if (!pending.length) console.log('  nothing waiting');
    for (const i of pending) console.log('  [' + i.id + '] ' + i.name + '  ' + human(i.size) + (i.from ? '  from ' + i.from : '') + '  ' + i.who);
  }
  console.log('Accepted files go to ' + d.receivedDir);
}

async function decide(args, what) {
  const target = args._[0];
  if (!target) { console.log('Usage: node nep.js ' + what + ' <id|all>'); process.exitCode = 1; return; }
  if (target === 'all') {
    const r = await api('POST', '/api/inbox/' + what + '-all', {});
    return console.log((what === 'accept' ? 'Saved ' : 'Deleted ') + r.count + ' file(s)' + (r.dir ? ' to ' + r.dir : '') + '.');
  }
  const d = await api('GET', '/api/inboxes');
  for (const b of d.boxes) {
    const it = b.items.find((i) => i.status === 'pending' && i.id.startsWith(target));
    if (it) {
      const r = await api('POST', '/api/inbox/' + b.token + '/' + it.id + '/' + what);
      return console.log(what === 'accept' ? 'Saved to ' + r.savedAs : 'Deleted ' + it.name);
    }
  }
  console.log('No waiting file with id ' + target);
}

async function notifyCmd(args) {
  const v = args._[0];
  let st;
  if (v === 'on' || v === 'off') st = await api('POST', '/api/settings', { notify: v === 'on' });
  else if (v === 'test') st = await api('POST', '/api/settings', { notify: true, test: true });
  else st = await api('GET', '/api/settings');
  console.log('Notifications ' + (st.notify ? 'on' : 'off') + ' (' + (st.notifyMethod || 'no notifier found: on Termux run "pkg install termux-api" and install the Termux:API app') + ')');
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);
  switch (cmd) {
    case 'start': return start(args);
    case 'stop': return stop();
    case 'status': return status();
    case 'share': return share(args);
    case 'list': case 'ls': return list();
    case 'remove': case 'rm': return remove(args);
    case 'url': return console.log(read(F.url) || '(no tunnel running)');
    case 'receive': return receive(args);
    case 'inbox': return inboxList();
    case 'accept': return decide(args, 'accept');
    case 'reject': return decide(args, 'reject');
    case 'notify': return notifyCmd(args);
    default:
      console.log([
        'nepTransfer - share files from this device',
        '',
        '  node nep.js start [--port 3000] [--local]   start server + public link (background)',
        '  node nep.js stop                            stop everything',
        '  node nep.js status                          show state and public URL',
        '  node nep.js share <file|folder>... [--expire 2h] [--max 5] [--password pw] [--name label] [--keep-meta]',
        '  node nep.js share --text "hello"            share a piece of text (or --text - to read stdin)',
        '  node nep.js list                            list shares',
        '  node nep.js remove <token|all>              stop sharing',
        '  node nep.js receive [--expire 1d] [--max-size 1g] [--password pw] [--name label]   receive link',
        '  node nep.js inbox                           files people sent you',
        '  node nep.js accept <id|all> / reject <id|all>',
        '  node nep.js notify on|off|test              download & inbox notifications',
        '',
        'Manage shares in a browser on this device: http://localhost:' + port() + '/host',
        'Platform: ' + os.platform() + '/' + process.arch + (IS_TERMUX ? ' (Termux)' : '')
      ].join('\n'));
  }
}

main().catch((e) => { console.error('Error: ' + e.message); process.exitCode = 1; });
