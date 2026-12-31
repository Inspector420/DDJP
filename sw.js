// File-071  Service worker
// Job:      gets index.html fresh from the network at every load, so that a normal refresh brings the newest version.
//           GitHub Pages lets browsers keep it for ten minutes, and the page holds the version numbers of all scripts
// Rules:    Rule-117  The service worker only fetches the page
// Lessons:  -
// History:  -

var SHELL_CACHE = 'ddjp-shell-v1';   // holds one page, only for when there is no network
var OFFLINE_DOC = './index.html';

self.addEventListener('install', function (event) {
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil((async function () {
    var keys = await caches.keys();
    await Promise.all(keys.filter(function (k) { return k !== SHELL_CACHE; })
                          .map(function (k) { return caches.delete(k); }));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', function (event) {
  var req = event.request;

  if (req.method !== 'GET') return;
  if (req.mode !== 'navigate') return;
  var url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return;

  event.respondWith((async function () {
    try {
      // reload: do not take the copy of the browser.
      var fresh = await fetch(url.href, { cache: 'reload', redirect: 'follow', credentials: 'same-origin' });
      try {
        var cache = await caches.open(SHELL_CACHE);
        await cache.put(OFFLINE_DOC, fresh.clone());
      } catch (e) {}
      return fresh;
    } catch (netErr) {
      var c = await caches.open(SHELL_CACHE);
      var fallback = await c.match(OFFLINE_DOC);
      if (fallback) return fallback;
      throw netErr;
    }
  })());
});

// Removes itself. Sent by sw-register.js.
self.addEventListener('message', function (event) {
  if (event.data && event.data.type === 'DDJP_SW_KILL') {
    event.waitUntil((async function () {
      var keys = await caches.keys();
      await Promise.all(keys.map(function (k) { return caches.delete(k); }));
      await self.registration.unregister();
      var clients = await self.clients.matchAll();
      clients.forEach(function (c) { try { c.navigate(c.url); } catch (e) {} });
    })());
  }
});
