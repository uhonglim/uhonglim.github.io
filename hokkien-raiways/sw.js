"use strict";

const root = new URL(self.registration.scope);
const vaultURL = new URL("vault.json", root);
const configCache = "hkr-public-v1:" + root.href;
const cipherCache = "hkr-cipher-v1:" + root.href;
const pendingBlobs = new Map();
const databaseName = "hkr-session-v1:" + root.href;
const sessionTTL = 12 * 60 * 60 * 1000;
const utf8 = new TextEncoder();
const readableGateFiles = new Set(["gate.html", "gate.js", "gate.css", "gate-icon.svg", "sw.js", "vault.json"]);
let currentVault;
let pendingVault;
let vaultCheckedAt = 0;
let activeSession;
let restoreInProgress;
let version = 0;
let commands = Promise.resolve();

function fail(code) {
  const error = new Error(code);
  error.gateCode = code;
  throw error;
}

function relativeToScope(value) {
  const url = new URL(value);
  if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname)) return null;
  const encoded = url.pathname.slice(root.pathname.length);
  if (/%(?:2f|5c|00)/i.test(encoded)) return null;
  try {
    const path = decodeURIComponent(encoded);
    if (path.includes("\\") || path.split("/").some(part => part === "." || part === "..")) return null;
    return path;
  } catch {
    return null;
  }
}

function unbase(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1) throw Error("Invalid encoded data");
  return Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), ch => ch.charCodeAt(0));
}

function invalidate() {
  version++;
  activeSession = undefined;
  restoreInProgress = undefined;
}

function setVault(data) {
  if (!data || data.v !== 1 || typeof data.build !== "string" || !data.build || data.iterations !== 600000 || !data.wrapped || !data.manifest) throw Error("Invalid vault");
  if (currentVault && currentVault.build !== data.build) invalidate();
  currentVault = data;
  vaultCheckedAt = Date.now();
  return data;
}

async function getVault(fresh = false) {
  if (!fresh && currentVault && Date.now() - vaultCheckedAt < 60000) return currentVault;
  if (pendingVault) return pendingVault;
  const task = (async () => {
    let response;
    try {
      response = await fetch(vaultURL, {cache:"no-store", credentials:"omit", redirect:"error"});
    } catch {
      if (currentVault) return currentVault;
      try { response = await (await caches.open(configCache)).match(vaultURL); } catch { /* cache may be unavailable */ }
      if (!response) fail("offline");
    }
    if (!response.ok) fail("offline");
    let data;
    try { data = setVault(await response.clone().json()); } catch { fail("unsupported"); }
    try { await (await caches.open(configCache)).put(vaultURL, response); } catch { /* online mode needs no public cache */ }
    return data;
  })();
  pendingVault = task;
  try { return await task; } finally { if (pendingVault === task) pendingVault = undefined; }
}

async function dbAction(action, mode) {
  if (!self.indexedDB) throw Error("Session storage unavailable");
  const db = await new Promise((resolve, reject) => {
    const open = indexedDB.open(databaseName, 1);
    open.onupgradeneeded = () => open.result.createObjectStore("sessions");
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
    open.onblocked = () => reject(Error("Session storage is busy"));
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("sessions", mode);
      const request = action(tx.objectStore("sessions"));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = tx.onabort = () => reject(tx.error || Error("Session storage transaction failed"));
    });
  } finally { db.close(); }
}

function openField(key, field, aad) {
  const iv = unbase(field.iv);
  if (iv.byteLength !== 12) throw Error("Invalid nonce");
  return crypto.subtle.decrypt({name:"AES-GCM", iv, additionalData:utf8.encode(aad), tagLength:128}, key, unbase(field.ct));
}

function aad(vault, suffix) { return "hkr-v1:" + vault.build + ":" + suffix; }

async function openManifest(vault, key) {
  const bytes = await openField(key, vault.manifest, aad(vault, "manifest"));
  const doc = JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(bytes));
  if (!doc.files || typeof doc.files !== "object" || !Object.hasOwn(doc.files, "index.html")) throw Error("Invalid manifest");
  for (const [path, file] of Object.entries(doc.files)) {
    if (!path || path.startsWith("/") || path.includes("\\") || path.split("/").some(x => !x || x === "." || x === "..")) throw Error("Invalid entry path");
    if (file?.aadBuild != null && (typeof file.aadBuild !== "string" || !file.aadBuild.length || file.aadBuild.length > 256)) throw Error("Invalid asset version");
    if (!file || !/^vault\/[a-zA-Z0-9_-]+\.bin$/.test(file.blob) || !["gzip", "identity"].includes(file.encoding) || typeof file.type !== "string" || /[\r\n]/.test(file.type) || unbase(file.iv).length !== 12) throw Error("Invalid file metadata");
  }
  return doc.files;
}

async function sessionFor(vault) {
  if (activeSession && activeSession.build === vault.build && activeSession.expires > Date.now()) return activeSession;
  if (activeSession) invalidate();
  if (restoreInProgress) return restoreInProgress;
  const snapshot = version;
  const task = (async () => {
    let record;
    try { record = await dbAction(store => store.get("active"), "readonly"); } catch { return null; }
    if (!record || record.build !== vault.build || !record.key || record.key.extractable || !Number.isFinite(record.expires) || record.expires <= Date.now()) return null;
    try {
      const files = await openManifest(vault, record.key);
      if (version !== snapshot || currentVault?.build !== vault.build || record.expires <= Date.now()) return null;
      activeSession = {...record, files};
      return activeSession;
    } catch { return null; }
  })();
  restoreInProgress = task;
  try { return await task; } finally { if (restoreInProgress === task) restoreInProgress = undefined; }
}

async function unlock({pin, invite}, vault) {
  if (!self.crypto?.subtle) fail("unsupported");
  if (typeof pin !== "string" || !pin.length || pin.length > 1024) fail("invalid");
  let raw;
  if (typeof invite === "string" && invite.length) {
    if (invite.length > 8192) fail("invalid");
    try {
      const password = await crypto.subtle.importKey("raw", utf8.encode("hkr-v1\n"+invite+"\n"+pin), "PBKDF2", false, ["deriveKey"]);
      const wrapping = await crypto.subtle.deriveKey({name:"PBKDF2", salt:unbase(vault.salt), iterations:600000, hash:"SHA-256"}, password, {name:"AES-GCM",length:256}, false, ["decrypt"]);
      raw = new Uint8Array(await openField(wrapping,vault.wrapped,aad(vault,"key")));
    } catch { fail("invalid"); }
  } else {
    if (!vault.endpoint) fail("invite");
    let endpoint;
    try { endpoint = new URL(vault.endpoint); } catch { fail("unsupported"); }
    if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.hash) fail("unsupported");
    let result;
    try {
      result = await fetch(endpoint, {method:"POST", mode:"cors", credentials:"omit", redirect:"error", cache:"no-store", referrerPolicy:"no-referrer", headers:{"Content-Type":"application/json"}, body:JSON.stringify({pin})});
    } catch { fail("offline"); }
    if (result.status === 429) fail("rate");
    if (result.status === 401 || result.status === 403 || result.status === 400) fail("invalid");
    if (!result.ok) fail("offline");
    try { raw = unbase((await result.json()).key); } catch { fail("unsupported"); }
  }
  let key, files;
  try {
    if (raw.byteLength !== 32) throw Error("Invalid key length");
    key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
    files = await openManifest(vault, key);
  } catch { fail("invalid"); } finally { raw.fill(0); }
  if (currentVault?.build !== vault.build) fail("offline");
  invalidate();
  const stored = {build:vault.build, key, expires:Date.now()+sessionTTL};
  try { await dbAction(store => store.put(stored, "active"), "readwrite"); } catch { fail("unsupported"); }
  activeSession = {...stored, files};
}

async function command(data) {
  if (data.type === "logout") {
    invalidate();
    try { await dbAction(store => store.clear(), "readwrite"); } catch { fail("unsupported"); }
    return {ok:true};
  }
  const vault = await getVault(true);
  if (data.type === "status") return {ok:true, unlocked:!!(await sessionFor(vault)), online:!!vault.endpoint};
  if (data.type !== "unlock") fail("unsupported");
  await unlock(data, vault);
  return {ok:true};
}

self.addEventListener("message", event => {
  if (!event.ports[0] || event.source?.type !== "window" || relativeToScope(event.source.url) === null) return;
  const task = commands.then(() => command(event.data || {}));
  commands = task.catch(() => {});
  event.waitUntil(task.then(response => event.ports[0].postMessage(response), error => event.ports[0].postMessage({ok:false,error:error.gateCode || "unsupported"})));
});

function textResponse(status, message) {
  return new Response(message,{status,headers:{"Content-Type":"text/plain;charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"}});
}

async function showGate(request) {
  for (const name of ["gate.html","index.html"]) {
    try {
      const res = await fetch(new URL(name,root),{cache:"no-store", credentials:"omit", redirect:"error"});
      if (res.ok) {
        const headers=new Headers(res.headers);
        headers.set("Cache-Control","no-store");
        headers.set("Referrer-Policy","no-referrer");
        return new Response(request.method==="HEAD"?null:res.body,{status:200,headers});
      }
    } catch { /* try the physical index */ }
  }
  return textResponse(503,"Connection required to load the sign-in page.");
}

async function getCipherBlob(url, reload) {
  const id = (reload ? "reload " : "") + url.href;
  if (pendingBlobs.has(id)) return pendingBlobs.get(id);
  const load = (async () => {
    let cache;
    try { cache = await caches.open(cipherCache); } catch { /* HTTP cache remains available */ }
    if (cache && !reload) {
      const cached = await cache.match(url).catch(() => undefined);
      if (cached) return {data:await cached.arrayBuffer(), cache, cached:true};
    }
    const response = await fetch(url, {cache:reload ? "reload" : "force-cache", credentials:"omit", redirect:"error", referrerPolicy:"no-referrer"});
    if (response.status !== 200) throw Error("Ciphertext unavailable");
    return {data:await response.arrayBuffer(), cache, cached:false};
  })();
  pendingBlobs.set(id,load);
  try { return await load; } finally { if (pendingBlobs.get(id) === load) pendingBlobs.delete(id); }
}

async function decryptAsset(vault, session, name, file) {
  const url = new URL(file.blob, root);
  const options = {name:"AES-GCM", iv:unbase(file.iv), tagLength:128,
    additionalData:utf8.encode(aad({build:file.aadBuild || vault.build},name))};
  for (let attempt=0; attempt<2; attempt++) {
    const {data, cache, cached} = await getCipherBlob(url, attempt===1);
    let clear;
    try { clear = await crypto.subtle.decrypt(options, session.key, data); }
    catch (error) {
      if (cache) await cache.delete(url).catch(() => {});
      if (attempt===0) continue;
      throw error;
    }
    // Store only ciphertext whose GCM tag was authenticated for this path and build.
    if (cache && !cached) {
      try { await cache.put(url,new Response(data,{headers:{"Content-Type":"application/octet-stream"}})); }
      catch { /* quota and private-mode restrictions must not block a valid response */ }
    }
    return clear;
  }
}

async function serve(request, path) {
  const isPage = path === "" || path.endsWith(".html") || (request.mode==="navigate" && !/\.[^/]+$/.test(path));
  const name = path === "" ? "index.html" : path;
  if (isPage && new URL(request.url).searchParams.has("unlock")) return showGate(request);
  let vault;
  try { vault=await getVault(request.mode==="navigate"); } catch { return isPage?showGate(request):textResponse(503,"Vault unavailable."); }
  await commands;
  const session = await sessionFor(vault);
  if (!session) return isPage?showGate(request):textResponse(401,"Authentication required.");
  const file=Object.hasOwn(session.files,name)?session.files[name]:null;
  if (!file) return textResponse(404,"Not found.");
  const snapshot=version;
  const headers=new Headers({"Content-Type":file.type,"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"});
  if (request.method==="HEAD") return new Response(null,{headers});
  try {
    const clear=await decryptAsset(vault,session,name,file);
    if (snapshot!==version || session.expires<=Date.now()) return isPage?showGate(request):textResponse(401,"Session expired.");
    let body=clear;
    if (file.encoding==="gzip") {
      if (!self.DecompressionStream) return textResponse(503,"This browser cannot decompress map assets.");
      body=new Blob([clear]).stream().pipeThrough(new DecompressionStream("gzip"));
    }
    return new Response(body,{status:200,headers});
  } catch { return textResponse(503,"Protected asset unavailable."); }
}

self.addEventListener("fetch",event=>{
  const path=relativeToScope(event.request.url);
  if (path===null || readableGateFiles.has(path) || path.startsWith("vault/")) return;
  if (event.request.method!=="GET" && event.request.method!=="HEAD") {
    event.respondWith(textResponse(405,"Method not allowed."));
    return;
  }
  event.respondWith(serve(event.request,path).catch(()=>textResponse(503,"Protected site unavailable.")));
});
self.addEventListener("install",event=>event.waitUntil(self.skipWaiting()));
self.addEventListener("activate",event=>event.waitUntil(self.clients.claim()));
