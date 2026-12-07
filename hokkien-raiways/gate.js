"use strict";

(() => {
  const base = new URL(".", document.currentScript.src);
  const workerUrl = new URL("sw.js", base);
  const pendingKey = "private-rail-atlas:invite:" + base.pathname;
  const inviteFormat = /^[A-Za-z0-9_-]{43}$/;
  const destination = new URL(location.href);
  const fields = new URLSearchParams(destination.hash.slice(1));
  const hasInvite = fields.has("invite");
  let invite = "";
  let malformed = false;

  function savePending(value) {
    try {
      if (value) sessionStorage.setItem(pendingKey, value);
      else sessionStorage.removeItem(pendingKey);
    } catch {
      // The invite remains in memory if this tab disallows session storage.
    }
  }

  function isInvite(value) {
    if (!inviteFormat.test(value)) return false;
    // A 32-byte token has 43 unpadded base64url characters.
    return "AEIMQUYcgkosw048".includes(value.at(-1));
  }

  function defaultHash(pathname) {
    return /\/(?:names|research)\.html$/.test(pathname) ? "" : "#map";
  }

  function applyRoute(value) {
    let route = value || "";
    const page = /^(?:\.\/)?(index\.html|names\.html|research\.html)(?:#(.*))?$/.exec(route);
    if (page) {
      destination.pathname = new URL(page[1], base).pathname;
      route = page[2] || "";
    } else {
      route = route.replace(/^(?:\.\/|\/)?#/, "");
    }
    // Only fragments of these local pages can change. No URL scheme or external
    // hostname from an invitation ever becomes a navigation destination.
    let decoded;
    try {
      decoded = decodeURIComponent(route);
    } catch {
      decoded = "";
    }
    const atlas = /^(?:map|country|trip|(?:line|station)\/[A-Za-z0-9_-]+|(?:region|stops)(?:\/[\p{L}\p{N}_-]+){0,2})$/u;
    const names = /^(?:station|line|place)\/[\p{L}\p{N}_-]+$/u;
    const research = /^[\p{L}\p{N}_-]+$/u;
    const allowed = destination.pathname.endsWith("/research.html") ? research
      : destination.pathname.endsWith("/names.html") ? names : atlas;
    destination.hash = allowed.test(decoded) ? "#" + decoded : defaultHash(destination.pathname);
  }

  // This script runs in the head so the browser discards a submitted invite
  // before the UI starts, including when the token or the requested route is bad.
  if (hasInvite) {
    const tokens = fields.getAll("invite");
    if (tokens.length === 1 && isInvite(tokens[0])) invite = tokens[0];
    else malformed = true;
    savePending(invite);
    applyRoute(fields.get("route"));
  } else {
    try {
      const stored = sessionStorage.getItem(pendingKey);
      if (stored && isInvite(stored)) invite = stored;
      else if (stored) savePending("");
    } catch {
      // A browser can still unlock this page using an online verifier.
    }
    if (!destination.hash) destination.hash = defaultHash(destination.pathname);
  }
  destination.searchParams.delete("unlock");
  if (location.href !== destination.href)
    history.replaceState(history.state, "", destination.href);

  document.addEventListener("DOMContentLoaded", () => {
    const form = document.getElementById("unlock-form");
    const status = document.getElementById("gate-status");
    const pin = document.getElementById("pin");
    const toggle = document.getElementById("toggle-pin");
    const submit = document.getElementById("unlock-button");
    const retry = document.getElementById("retry");
    let worker;
    let busy = false;

    function say(chinese, english) {
      const line = document.createElement("p");
      const translation = document.createElement("span");
      translation.lang = "en";
      translation.textContent = english;
      line.append(chinese, translation);
      status.replaceChildren(line);
    }

    function setBusy(value) {
      busy = value;
      submit.disabled = value;
      retry.disabled = value;
      toggle.disabled = value;
      pin.readOnly = value;
      form.setAttribute("aria-busy", String(value));
    }

    function withTimeout(promise, milliseconds) {
      let timer;
      return Promise.race([
        promise,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")), milliseconds);
        }),
      ]).finally(() => clearTimeout(timer));
    }

    function ours(candidate) {
      return candidate && new URL(candidate.scriptURL).href === workerUrl.href;
    }

    function message(target, data, milliseconds = 15000) {
      if (!ours(target)) return Promise.reject(new Error("worker"));
      const channel = new MessageChannel();
      return withTimeout(new Promise((resolve, reject) => {
        channel.port1.onmessage = ({data: reply}) => {
          if (!reply || typeof reply.ok !== "boolean") reject(new Error("protocol"));
          else resolve(reply);
        };
        channel.port1.onmessageerror = () => reject(new Error("protocol"));
        target.postMessage(data, [channel.port2]);
      }), milliseconds).finally(() => channel.port1.close());
    }

    async function enter() {
      const service = navigator.serviceWorker;
      if (!ours(service.controller)) {
        let onChange;
        try {
          await withTimeout(new Promise((resolve) => {
            onChange = () => { if (ours(service.controller)) resolve(); };
            service.addEventListener("controllerchange", onChange);
            onChange();
          }), 8000);
        } finally {
          if (onChange) service.removeEventListener("controllerchange", onChange);
        }
      }
      const result = await message(service.controller, {type: "status"});
      if (!result.ok || !result.unlocked) throw new Error("session");
      savePending("");
      invite = "";
      pin.value = "";
      location.reload();
    }

    const errors = {
      invalid: ["口令未通过，请重新输入。", "The passcode was not accepted. Try again."],
      rate: ["尝试次数过多，请稍后再试。", "Too many attempts. Try again later."],
      offline: ["暂时无法验证访问权限，请联网后重试。", "Access could not be verified. Reconnect and try again."],
      invite: ["请先打开发给你的专属邀请链接。", "Open your personal invitation link first."],
      unsupported: ["请在支持此功能的浏览器中通过 HTTPS 打开地图。", "Open the atlas over HTTPS in a supported browser."],
    };

    async function connect() {
      if (busy) return;
      setBusy(true);
      form.hidden = true;
      retry.hidden = true;
      say("正在检查访问权限。", "Checking access.");
      try {
        if (!window.isSecureContext || !("serviceWorker" in navigator) || !window.crypto?.subtle) {
          say(...errors.unsupported);
          return;
        }
        await withTimeout(navigator.serviceWorker.register(workerUrl, {
          scope: base.href, updateViaCache: "none",
        }), 12000);
        const registration = await withTimeout(navigator.serviceWorker.ready, 12000);
        if (registration.scope !== base.href || !ours(registration.active))
          throw new Error("scope");
        worker = ours(navigator.serviceWorker.controller)
          ? navigator.serviceWorker.controller : registration.active;
        const reply = await message(worker, {type: "status"});
        if (!reply.ok) throw new Error("status");
        if (reply.unlocked) {
          await enter();
          return;
        }
        if (malformed) {
          say("邀请链接无效，请重新打开完整邀请。", "This invitation is invalid. Reopen the complete invitation link.");
          if (!reply.online) return;
        } else if (!invite && !reply.online) {
          say(...errors.invite);
          retry.hidden = false;
          return;
        } else {
          say("输入访问口令以打开地图。", "Enter your passcode to open the atlas.");
        }
        form.hidden = false;
      } catch {
        worker = null;
        say("无法连接地图入口，请重新连接。", "The atlas could not connect. Try reconnecting.");
        retry.hidden = false;
      } finally {
        setBusy(false);
      }
    }

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (busy || !worker || !pin.value) return;
      pin.removeAttribute("aria-invalid");
      retry.hidden = true;
      setBusy(true);
      say("正在验证口令。", "Verifying the passcode.");
      const request = {type: "unlock", pin: pin.value};
      if (invite) request.invite = invite;
      pin.value = "";
      try {
        const reply = await message(worker, request, 40000);
        if (!reply.ok) {
          if (reply.error === "invalid") pin.setAttribute("aria-invalid", "true");
          say(...(errors[reply.error] || errors.offline));
          retry.hidden = reply.error !== "offline";
          return;
        }
        await enter();
      } catch {
        say("暂时无法打开地图，请重新连接。", "The atlas could not open. Try reconnecting.");
        retry.hidden = false;
      } finally {
        setBusy(false);
        if (!form.hidden) pin.focus();
      }
    });

    toggle.addEventListener("click", () => {
      const reveal = pin.type === "password";
      pin.type = reveal ? "text" : "password";
      toggle.setAttribute("aria-pressed", String(reveal));
      toggle.setAttribute("aria-label", reveal ? "隐藏口令 / Hide passcode" : "显示口令 / Show passcode");
      document.getElementById("eye-slash").toggleAttribute("hidden", !reveal);
    });
    pin.addEventListener("input", () => pin.removeAttribute("aria-invalid"));
    retry.addEventListener("click", connect);
    window.addEventListener("pageshow", (event) => { if (event.persisted) connect(); });
    connect();
  }, {once: true});
})();
