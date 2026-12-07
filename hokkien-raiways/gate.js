"use strict";

(function () {
  // Both the old sign-in page and the network-only recovery page load this file.
  var here = new URL(location.href);
  var base = new URL(".", document.currentScript.src);
  var route = here.pathname.slice(base.pathname.length);
  var requestedPage = here.searchParams.get("__hkr_page");
  var page = route === "research.html" || route === "names.html" ? route :
    requestedPage === "research.html" || requestedPage === "names.html" ? requestedPage : "";
  var target = new URL(page || "./", base);
  var oldAttempt = here.searchParams.get("__hkr_open");
  target.search = here.search;
  target.hash = here.hash;
  target.searchParams.delete("__hkr_page");
  ["invite", "pin", "password", "key"].forEach(function (name) { target.searchParams.delete(name); });
  var fragment = new URLSearchParams(here.hash.slice(1));
  if (fragment.has("invite")) {
    var wanted = fragment.get("route") || "";
    var nested = /^(?:\.\/)?(names\.html|research\.html|index\.html)(?:#(.*))?$/.exec(wanted);
    if (nested) {
      target.pathname = new URL(nested[1] === "index.html" ? "./" : nested[1], base).pathname;
      wanted = nested[2] || "";
    }
    if (/^[#]?[\w\u0080-\uFFFF%/.-]+$/.test(wanted)) target.hash = wanted;
    else target.hash = target.pathname.endsWith(".html") ? "" : "map";
  }
  try { sessionStorage.removeItem("private-rail-atlas:invite:" + base.pathname); } catch (_) {}
  var handoff = new URL("vault/open.html", base);
  handoff.search = target.search;
  handoff.searchParams.delete("__hkr_open");
  if (page) handoff.searchParams.set("__hkr_page", page);
  handoff.hash = target.hash;

  function exposeRecovery() {
    function show() {
      var link = document.createElement("a");
      link.href = handoff.href;
      link.textContent = "打开地图 / Open map";
      var parent = document.getElementById("hkr-recovery") || document.body;
      // This could be an already-cached copy of the retired password form.
      var form = document.getElementById("unlock-form");
      if (form) form.hidden = true;
      if (parent && !document.getElementById("hkr-recovery-link")) {
        link.id = "hkr-recovery-link"; parent.appendChild(link);
      }
    }
    if (document.body) show(); else document.addEventListener("DOMContentLoaded", show, {once:true});
  }
  exposeRecovery();
  // Two cache-busted full navigations recover stale Pages HTML; no background
  // reload loop on a temporarily stale CDN node. The visible link starts fresh.
  if (oldAttempt === "2" && route !== "vault/open.html") return;
  target.searchParams.set("__hkr_open", oldAttempt === "1" ? "2" : "1");
  var recoveryURL = new URL("sw.js", base);
  recoveryURL.searchParams.set("public", "20261208");
  var moved = false;
  function enter() {
    if (moved) return;
    moved = true;
    location.replace(target.href);
  }
  var service = navigator.serviceWorker;
  if (!service || typeof service.getRegistration !== "function") { enter(); return; }
  // Register only when the old atlas has a registration; first-time visitors to
  // the public site do not acquire a service worker for the migration.
  var timer = setTimeout(enter, 4200);
  function finish() { clearTimeout(timer); enter(); }
  service.getRegistration(base.href).then(function (old) {
    if (!old || old.scope !== base.href) { finish(); return; }
    if (old.active && old.active.scriptURL === recoveryURL.href) {
      old.unregister().then(finish, finish);
      return;
    }
    service.register(recoveryURL.href, {scope: base.pathname, updateViaCache: "none"}).then(function (reg) {
      var worker = reg.installing || reg.waiting || reg.active;
      if (!worker || worker.scriptURL !== recoveryURL.href) {
        reg.unregister().then(finish, finish); return;
      }
      function inspect() {
        if (worker.state === "activated" || worker.state === "redundant") finish();
      }
      worker.addEventListener("statechange", inspect);
      inspect();
    }, function () { old.unregister().then(finish, finish); });
  }, finish);
})();
