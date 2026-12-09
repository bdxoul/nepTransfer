'use strict';

/**
 * nepTransfer - Stage 1 & 2 server.
 *
 * Node.js HTTP + WebSocket signalling server that:
 *  - serves the static frontend from `public/`
 *  - exposes a health/status endpoint at /health (also /api/health, /api/status)
 *  - attaches WebSocket signalling at /ws
 */

const http = require('http');
const fs = require('fs');
const path = require('path');

const { createSignaling } = require('./signaling');
const hosted = require('./hosted');
const inbox = require('./inbox');

const ROOT_DIR = path.join(__dirname, '..');
const PUBLIC_DIR = path.resolve(ROOT_DIR, 'public');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

function sendJSON(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function sendFile(req, res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  fs.readFile(filePath, (err, data) => {
    if (err) {
      return sendJSON(res, 404, { error: 'Not Found' });
    }
    const headers = {
      'Content-Type': contentType,
      'Content-Length': data.length
    };
    const baseName = path.basename(filePath);
    if (baseName === 'sw.js' || baseName === 'manifest.json') {
      headers['Cache-Control'] = 'no-cache';
    }
    res.writeHead(200, headers);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    res.end(data);
  });
}

function createAppServer(signalingOptions) {
  let signaling;

  const server = http.createServer((req, res) => {
    // Hosted shares (device serves files directly): /s/, /d/, /host, /api/shares
    let hp;
    try { hp = new URL(req.url, 'http://localhost').pathname; } catch (e) { hp = ''; }
    if (/^\/(s|d)\/|^\/host$|^\/api\/(shares|public|info|live|settings)(\/|$)/.test(hp)) {
      try { if (hosted.handle(req, res, hp)) return; } catch (e) { return sendJSON(res, 500, { error: 'Internal error' }); }
    }
    // Inbox / receive links: /u/, /api/drop, /api/inbox(es)
    if (/^\/u\/|^\/api\/(drop|inbox|inboxes)(\/|$)/.test(hp)) {
      try { if (inbox.handle(req, res, hp)) return; } catch (e) { return sendJSON(res, 500, { error: 'Internal error' }); }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return sendJSON(res, 405, { error: 'Method Not Allowed' });
    }

    const rawPath = (req.url || '/').split('?')[0];
    let decodedRaw;
    try {
      decodedRaw = decodeURIComponent(rawPath);
    } catch (err) {
      return sendJSON(res, 400, { error: 'Bad Request' });
    }

    // Reject path traversal attempts before URL normalization.
    if (decodedRaw.split('/').indexOf('..') !== -1) {
      return sendJSON(res, 400, { error: 'Bad Request' });
    }

    let pathname;
    try {
      pathname = new URL(req.url, 'http://localhost').pathname;
    } catch (err) {
      return sendJSON(res, 400, { error: 'Bad Request' });
    }

    let cleanPath;
    try {
      cleanPath = decodeURIComponent(pathname);
    } catch (err) {
      return sendJSON(res, 400, { error: 'Bad Request' });
    }

    if (cleanPath.split('/').indexOf('..') !== -1) {
      return sendJSON(res, 400, { error: 'Bad Request' });
    }

    if (cleanPath === '/' || cleanPath === '/index.html') {
      return sendFile(req, res, path.join(PUBLIC_DIR, 'index.html'));
    }

    if (cleanPath === '/health' || cleanPath === '/api/health' || cleanPath === '/api/status') {
      const stats = signaling ? signaling.getStats() : { connections: 0, rooms: 0 };
      return sendJSON(res, 200, {
        status: 'ok',
        uptime: process.uptime(),
        time: new Date().toISOString(),
        signaling: true,
        connections: stats.connections,
        rooms: stats.rooms
      });
    }

    // Serve static files strictly within PUBLIC_DIR.
    const segments = cleanPath.split('/').filter((s) => s.length > 0);
    const filePath = path.resolve(PUBLIC_DIR, ...segments);
    if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
      return sendJSON(res, 400, { error: 'Bad Request' });
    }

    fs.stat(filePath, (err, stats) => {
      if (err || !stats.isFile()) {
        return sendJSON(res, 404, { error: 'Not Found' });
      }
      return sendFile(req, res, filePath);
    });
  });

  signaling = createSignaling(server, signalingOptions);
  return { server, signaling };
}

if (require.main === module) {
  const { server } = createAppServer();
  server.listen(PORT, HOST, () => {
    console.log(`nepTransfer server listening on http://${HOST}:${PORT}`);
    console.log(`Serving the frontend from ${PUBLIC_DIR}`);
  });
}

module.exports = { createAppServer, PUBLIC_DIR };
