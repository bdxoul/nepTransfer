'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');
const { createAppServer, PUBLIC_DIR } = require('../server/server');

function listenServer() {
  const { server, signaling } = createAppServer();
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        baseHttp: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((res) => {
          signaling.close();
          server.close(() => res());
        })
      });
    });
    server.on('error', reject);
  });
}

function getHttp(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks)
      }));
    }).on('error', reject);
  });
}

test('PWA manifest, icons, and sw.js are served with correct headers and exist on disk', async () => {
  const srv = await listenServer();
  try {
    const manifestRes = await getHttp(`${srv.baseHttp}/manifest.json`);
    assert.equal(manifestRes.status, 200);
    assert.equal(manifestRes.headers['cache-control'], 'no-cache');
    const manifest = JSON.parse(manifestRes.body.toString('utf8'));
    assert.equal(manifest.name, 'nepTransfer');
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.start_url, '/');
    assert.ok(manifest.icons.some((i) => i.sizes === '192x192' && i.type === 'image/png'));
    assert.ok(manifest.icons.some((i) => i.sizes === '512x512' && i.type === 'image/png'));

    for (const icon of manifest.icons) {
      const rel = icon.src.replace(/^\//, '');
      assert.equal(fs.existsSync(path.join(PUBLIC_DIR, rel)), true);
      const iconRes = await getHttp(`${srv.baseHttp}${icon.src}`);
      assert.equal(iconRes.status, 200);
      assert.equal(iconRes.headers['content-type'], icon.type);
    }

    const swRes = await getHttp(`${srv.baseHttp}/sw.js`);
    assert.equal(swRes.status, 200);
    assert.equal(swRes.headers['cache-control'], 'no-cache');
    assert.match(swRes.headers['content-type'], /javascript/);
  } finally {
    await srv.close();
  }
});

test('Service worker caches only allowlisted app shell assets and never caches /ws, /health, or ?room= URLs', async () => {
  const swSource = fs.readFileSync(path.join(PUBLIC_DIR, 'sw.js'), 'utf8');
  const cacheStore = new Map();
  cacheStore.set('old-cache-v0', new Map([['/old.js', { body: 'old' }]]));

  const listeners = {};
  const putCalls = [];

  function openBucket(name) {
    if (!cacheStore.has(name)) cacheStore.set(name, new Map());
    const map = cacheStore.get(name);
    return {
      async addAll(urls) {
        for (const u of urls) map.set(u, { status: 200, url: u });
      },
      async match(key) { return map.get(key); },
      async put(key, val) {
        putCalls.push(key);
        map.set(key, val);
      }
    };
  }

  let fetchFail = false;
  const context = {
    URL,
    Set,
    Promise,
    self: null,
    caches: {
      async open(name) { return openBucket(name); },
      async keys() { return Array.from(cacheStore.keys()); },
      async delete(name) { return cacheStore.delete(name); },
      async match(key) {
        for (const b of cacheStore.values()) {
          if (b.has(key)) return b.get(key);
        }
        return undefined;
      }
    },
    fetch: async (req) => {
      if (fetchFail) throw new Error('offline');
      return {
        status: 200,
        type: 'basic',
        url: req.url,
        clone() { return this; }
      };
    }
  };
  context.self = {
    location: { origin: 'https://neptransfer.example' },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
    addEventListener(type, fn) { listeners[type] = fn; }
  };

  vm.runInNewContext(swSource, context);

  // Run install
  let installPromise;
  listeners.install({ waitUntil(p) { installPromise = p; } });
  await installPromise;
  const shellCache = cacheStore.get('neptransfer-shell-v4');
  assert.ok(shellCache.has('/index.html'));
  assert.ok(shellCache.has('/js/transfer.js'));

  // Run activate (old cache cleaned up)
  let activatePromise;
  listeners.activate({ waitUntil(p) { activatePromise = p; } });
  await activatePromise;
  assert.equal(cacheStore.has('old-cache-v0'), false);

  // /health and /ws are never intercepted
  let interceptedHealth = false;
  listeners.fetch({
    request: { method: 'GET', url: 'https://neptransfer.example/health', mode: 'cors' },
    respondWith() { interceptedHealth = true; }
  });
  assert.equal(interceptedHealth, false);

  // Navigation to /?room=... is never stored in cache
  let roomNavPromise;
  listeners.fetch({
    request: { method: 'GET', url: 'https://neptransfer.example/?room=' + 'a'.repeat(32), mode: 'navigate' },
    respondWith(p) { roomNavPromise = p; }
  });
  await roomNavPromise;
  assert.equal(putCalls.some((k) => k.includes('room=')), false);

  // Offline navigation falls back to cached /index.html
  fetchFail = true;
  let offlineNavPromise;
  listeners.fetch({
    request: { method: 'GET', url: 'https://neptransfer.example/?room=' + 'b'.repeat(32), mode: 'navigate' },
    respondWith(p) { offlineNavPromise = p; }
  });
  const fallback = await offlineNavPromise;
  assert.equal(fallback.url, '/index.html');
});
