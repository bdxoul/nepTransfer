'use strict';

/**
 * nepTransfer Service Worker (Stage 5).
 *
 * Security & privacy design:
 *  - Caches ONLY the static app shell and safe static assets listed below.
 *  - NEVER caches transferred files, Blob URLs, /ws, /health, /api/*, or ?room= session URLs.
 *  - Offline installation opens the cached dashboard shell, but worldwide P2P transfers
 *    still require an active network connection and signalling server.
 */

const CACHE_NAME = 'neptransfer-shell-v4';

const APP_SHELL_ASSETS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/css/style.css',
  '/js/webrtc.js',
  '/js/transfer.js',
  '/js/app.js',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/icon.svg'
];

const ASSET_SET = new Set(APP_SHELL_ASSETS);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') {
    return;
  }

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) {
    return;
  }

  // Never intercept or cache signalling, health, or API requests.
  if (url.pathname === '/ws' || url.pathname === '/health' || url.pathname === '/host' ||
      /^\/(api|s|d|u)\//.test(url.pathname)) {
    return;
  }

  // Never cache session URLs with query strings (e.g. /?room=...).
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(() => caches.match('/index.html'))
    );
    return;
  }

  // Only serve/update explicitly allowlisted static app shell assets.
  if (!url.search && ASSET_SET.has(url.pathname)) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(url.pathname).then((cached) => {
          const networkFetch = fetch(req).then((res) => {
            if (res && res.status === 200 && res.type === 'basic') {
              cache.put(url.pathname, res.clone());
            }
            return res;
          }).catch(() => cached);
          return cached || networkFetch;
        })
      )
    );
  }
});
