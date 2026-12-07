"use strict";

// Replace only the service worker previously installed for this atlas.
const scope = self.registration.scope;
const base = new URL(scope);
const key = "hkr-session-v1:" + scope;
const cachesToRemove = ["hkr-public-v1:" + scope, "hkr-cipher-v1:" + scope];

function clearLegacySession() {
  return new Promise(resolve => {
    // Another frozen tab may still have the database open. Its pending deletion
    // completes when that handle closes and never delays access to the map.
    let done = false;
    const timer = setTimeout(finish, 1200);
    function finish() {
      if (!done) { done = true; clearTimeout(timer); resolve(); }
    }
    try {
      const request = indexedDB.deleteDatabase(key);
      request.onsuccess = request.onerror = request.onblocked = finish;
    } catch (_) { finish(); }
  });
}

function manualHandoff(client) {
  let url;
  try { url = new URL(client.url); } catch (_) { return; }
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) return;
  const path = url.pathname.slice(base.pathname.length);
  if (["", "index.html", "research.html", "names.html", "gate.html"].indexOf(path) < 0) return;
  // The former worker always let this recovery URL reach the network. The
  // page is responsible for stripping old invitations and keeping deep links.
  const target = new URL("vault/open.html", base);
  target.search = url.search;
  target.hash = url.hash;
  if (path === "names.html" || path === "research.html") target.searchParams.set("__hkr_page", path);
  return client.navigate(target.href).catch(() => {});
}

self.addEventListener("install", event => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    await self.clients.claim();
    const windows = await self.clients.matchAll({type:"window", includeUncontrolled:true});
    await Promise.all([
      clearLegacySession(),
      ...cachesToRemove.map(name => caches.delete(name).catch(() => {})),
      self.registration.unregister().catch(() => false),
    ]);
    await Promise.all(windows.map(manualHandoff));
  })());
});
// No fetch handler: every navigation and asset request goes to the public site.
