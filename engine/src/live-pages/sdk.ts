// SPIL REO — Live Pages (`It`-inspired two-way interactive surfaces) client SDK & sandboxed HTML wrapper.
// Produces self-contained browser JS (`window.It` / `window.ReoSurface`) for both:
//   - "iframe" mode: rendered inside `<iframe sandbox="allow-scripts">` (no `allow-same-origin`), using postMessage.
//   - "standalone" mode: opened directly on REO's local origin, using fetch + 2s pulse polling.

import { maskOutgoing } from "../mask/mask.ts";
import { maskDeep } from "../qa/safe-out.ts";

export type LivePageRenderMode = "iframe" | "standalone";

export interface LivePageSdkOptions {
  pageId: string;
  initialState: Record<string, unknown>;
  revision: number;
  say: string;
  mode: LivePageRenderMode;
  displayId?: string;
}

export interface RenderSandboxedLivePageOptions {
  pageId: string;
  html: string;
  title?: string;
  initialState?: Record<string, unknown>;
  revision?: number;
  say?: string;
  mode?: LivePageRenderMode;
  displayId?: string;
}

/** Escapes JSON for safe embedding inside an inline `<script>` block without premature tag termination. */
export function safeInlineJson(value: unknown): string {
  return JSON.stringify(value ?? null)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function escapeHtmlText(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => {
    if (ch === "&") return "&amp;";
    if (ch === "<") return "&lt;";
    if (ch === ">") return "&gt;";
    if (ch === '"') return "&quot;";
    return "&#39;";
  });
}

function sanitizePlainObject(obj: unknown): Record<string, unknown> {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
  return maskDeep({ ...(obj as Record<string, unknown>) });
}

/**
 * Builds the browser-side `It` / `ReoSurface` runtime script as an IIFE string.
 * Designed to execute inside `<iframe sandbox="allow-scripts">` (opaque origin, no storage access)
 * as well as standalone mode against `/api/live-pages/:id/*`.
 */
export function buildLivePageSdkScript(opts: LivePageSdkOptions): string {
  const mode: LivePageRenderMode = opts.mode === "standalone" ? "standalone" : "iframe";
  const pageId = maskOutgoing(String(opts.pageId ?? "")).text;
  const displayId = opts.displayId ? maskOutgoing(String(opts.displayId)).text : "";
  const revision = typeof opts.revision === "number" && Number.isFinite(opts.revision) ? Math.trunc(opts.revision) : 0;
  const say = maskOutgoing(String(opts.say ?? "")).text;
  const initialState = sanitizePlainObject(opts.initialState);

  const bootJson = safeInlineJson({
    pageId,
    initialState,
    revision,
    say,
    mode,
    ...(displayId ? { displayId } : {}),
  });

  // Note: keep this string free of the literal closing script sequence so inline embedding is always safe.
  return `(function () {
  var BOOT = ${bootJson};
  var pageId = String(BOOT.pageId || "");
  var mode = BOOT.mode === "standalone" ? "standalone" : "iframe";
  var displayId = BOOT.displayId ? String(BOOT.displayId) : undefined;
  var revision = typeof BOOT.revision === "number" ? BOOT.revision : 0;
  var currentSay = typeof BOOT.say === "string" ? BOOT.say : "";
  var stateTarget = {};
  var staged = {};
  var stateListeners = [];
  var sayListeners = [];
  var pulseTimer = null;
  var pulseInFlight = false;
  var reportingFault = false;

  function isPlainObject(v) {
    return Boolean(v) && typeof v === "object" && !Array.isArray(v);
  }

  function cloneValue(v) {
    if (Array.isArray(v)) return v.map(cloneValue);
    if (isPlainObject(v)) {
      var out = {};
      var keys = Object.keys(v);
      for (var i = 0; i < keys.length; i++) {
        out[keys[i]] = cloneValue(v[keys[i]]);
      }
      return out;
    }
    return v;
  }

  function assignState(next, replace) {
    var src = isPlainObject(next) ? next : {};
    if (replace) {
      var oldKeys = Object.keys(stateTarget);
      for (var i = 0; i < oldKeys.length; i++) {
        delete stateTarget[oldKeys[i]];
      }
    }
    var newKeys = Object.keys(src);
    for (var j = 0; j < newKeys.length; j++) {
      var k = newKeys[j];
      stateTarget[k] = cloneValue(src[k]);
    }
  }

  assignState(BOOT.initialState, true);

  function resolveKey(obj, key) {
    if (!key) return undefined;
    if (Object.prototype.hasOwnProperty.call(obj, key)) return obj[key];
    var parts = String(key).split(".");
    var cur = obj;
    for (var i = 0; i < parts.length; i++) {
      if (!cur || typeof cur !== "object") return undefined;
      cur = cur[parts[i]];
    }
    return cur;
  }

  function formatBoundValue(v) {
    if (v === undefined || v === null) return "";
    if (typeof v === "string") return v;
    if (typeof v === "number" || typeof v === "boolean") return String(v);
    try {
      return JSON.stringify(v, null, 2);
    } catch (_) {
      return String(v);
    }
  }

  function applyBinds() {
    if (typeof document === "undefined" || !document.querySelectorAll) return;
    var bound = document.querySelectorAll("[data-it-bind]");
    for (var i = 0; i < bound.length; i++) {
      var el = bound[i];
      var key = el.getAttribute("data-it-bind");
      if (!key) continue;
      var val = resolveKey(stateTarget, key);
      var tag = (el.tagName || "").toUpperCase();
      if (tag === "INPUT") {
        var type = (el.getAttribute("type") || "text").toLowerCase();
        if (type === "checkbox") {
          el.checked = Boolean(val);
        } else if (type === "radio") {
          el.checked = val !== undefined && val !== null && String(val) === String(el.value);
        } else {
          var nextIn = val === undefined || val === null ? "" : String(val);
          if (el.value !== nextIn) el.value = nextIn;
        }
      } else if (tag === "TEXTAREA" || tag === "SELECT") {
        var nextTxt = val === undefined || val === null ? "" : String(val);
        if (el.value !== nextTxt) el.value = nextTxt;
      } else {
        el.textContent = formatBoundValue(val);
      }
    }

    var sayNodes = document.querySelectorAll("[data-it-say]");
    for (var j = 0; j < sayNodes.length; j++) {
      sayNodes[j].textContent = currentSay || "";
    }
  }

  function reportFault(message) {
    if (reportingFault) return;
    reportingFault = true;
    try {
      var text = String(message || "Unknown surface script error").slice(0, 500);
      if (mode === "iframe") {
        if (window.parent && window.parent !== window) {
          window.parent.postMessage(
            {
              type: "it:fault",
              pageId: pageId,
              message: text,
              stateRevision: revision,
              displayId: displayId,
            },
            "*"
          );
        }
      } else if (typeof fetch === "function") {
        fetch("/api/live-pages/" + encodeURIComponent(pageId) + "/action", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "it:fault",
            fault: text,
            stateRevision: revision,
            displayId: displayId,
          }),
        }).catch(function () {});
      }
    } catch (_) {
      // Never rethrow from fault reporter.
    } finally {
      reportingFault = false;
    }
  }

  function notifyState() {
    applyBinds();
    var snapshot = cloneValue(stateTarget);
    for (var i = 0; i < stateListeners.length; i++) {
      try {
        stateListeners[i](snapshot, revision, currentSay);
      } catch (err) {
        reportFault(err && err.message ? err.message : String(err));
      }
    }
  }

  function notifySay() {
    applyBinds();
    for (var i = 0; i < sayListeners.length; i++) {
      try {
        sayListeners[i](currentSay);
      } catch (err) {
        reportFault(err && err.message ? err.message : String(err));
      }
    }
  }

  function applyIncomingState(nextState, nextRevision, replace, nextSay) {
    var changed = false;
    if (isPlainObject(nextState)) {
      assignState(nextState, Boolean(replace));
      changed = true;
    }
    if (typeof nextRevision === "number" && Number.isFinite(nextRevision)) {
      if (nextRevision !== revision) changed = true;
      revision = Math.trunc(nextRevision);
    }
    if (typeof nextSay === "string" && nextSay !== currentSay) {
      currentSay = nextSay;
      notifySay();
    }
    if (changed) notifyState();
    else applyBinds();
  }

  function applyIncomingSay(message) {
    var next = typeof message === "string" ? message : "";
    if (next !== currentSay) {
      currentSay = next;
      notifySay();
    } else {
      applyBinds();
    }
  }

  var reactiveState = typeof Proxy === "function"
    ? new Proxy(stateTarget, {
        get: function (target, prop) {
          return target[prop];
        },
        set: function (target, prop, value) {
          target[prop] = value;
          notifyState();
          return true;
        },
        deleteProperty: function (target, prop) {
          var ok = delete target[prop];
          if (ok) notifyState();
          return ok;
        },
      })
    : stateTarget;

  function sendAction(name, data) {
    var actionName = typeof name === "string" ? name.trim() : "";
    if (!actionName) return Promise.resolve({ ok: false, error: "Action name is required." });
    var payloadData = isPlainObject(data) ? cloneValue(data) : (data === undefined ? {} : { value: cloneValue(data) });

    if (mode === "iframe") {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage(
          {
            type: "it:action",
            pageId: pageId,
            action: actionName,
            data: payloadData,
            stateRevision: revision,
            displayId: displayId,
          },
          "*"
        );
      }
      return Promise.resolve({ ok: true, mode: "iframe", action: actionName, stateRevision: revision });
    }

    if (typeof fetch !== "function") {
      return Promise.resolve({ ok: false, error: "fetch unavailable" });
    }

    return fetch("/api/live-pages/" + encodeURIComponent(pageId) + "/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: actionName,
        data: payloadData,
        stateRevision: revision,
        displayId: displayId,
      }),
    })
      .then(function (res) {
        return res.json().catch(function () { return { ok: res.ok }; });
      })
      .catch(function (err) {
        reportFault(err && err.message ? err.message : String(err));
        return { ok: false, error: err && err.message ? err.message : "Action failed" };
      });
  }

  function stageField(key, value) {
    if (isPlainObject(key)) {
      var keys = Object.keys(key);
      for (var i = 0; i < keys.length; i++) {
        staged[keys[i]] = cloneValue(key[keys[i]]);
      }
      return cloneValue(staged);
    }
    if (typeof key === "string" && key.trim()) {
      staged[key.trim()] = cloneValue(value);
    }
    return cloneValue(staged);
  }

  function commitStaged(name) {
    var commitName = typeof name === "string" && name.trim() ? name.trim() : "commit";
    var payload = cloneValue(staged);
    staged = {};
    return sendAction(commitName, payload);
  }

  function onState(cb) {
    if (typeof cb !== "function") return function () {};
    stateListeners.push(cb);
    return function () {
      var idx = stateListeners.indexOf(cb);
      if (idx >= 0) stateListeners.splice(idx, 1);
    };
  }

  function onSay(cb) {
    if (typeof cb !== "function") return function () {};
    sayListeners.push(cb);
    return function () {
      var idx = sayListeners.indexOf(cb);
      if (idx >= 0) sayListeners.splice(idx, 1);
    };
  }

  function setState(patch, replace) {
    if (!isPlainObject(patch)) return;
    assignState(patch, Boolean(replace));
    notifyState();
  }

  function startStandalonePolling() {
    if (pulseTimer || typeof fetch !== "function") return;
    pulseTimer = setInterval(function () {
      if (pulseInFlight) return;
      pulseInFlight = true;
      fetch("/api/live-pages/" + encodeURIComponent(pageId) + "/pulse", {
        method: "GET",
        headers: { "Accept": "application/json" },
      })
        .then(function (res) {
          if (!res.ok) return null;
          return res.json();
        })
        .then(function (pulse) {
          if (!pulse || typeof pulse !== "object") return;
          var hasRevisionChange = typeof pulse.revision === "number" && pulse.revision !== revision;
          var hasSayChange = typeof pulse.say === "string" && pulse.say !== currentSay;
          if (hasRevisionChange || hasSayChange) {
            applyIncomingState(pulse.state, pulse.revision, true, pulse.say);
          }
        })
        .catch(function () {})
        .finally(function () {
          pulseInFlight = false;
        });
    }, 2000);
  }

  if (typeof window !== "undefined") {
    window.onerror = function (message, source, lineno, colno, error) {
      var detail = error && error.message ? error.message : String(message || "Script error");
      if (lineno) detail += " (line " + lineno + (colno ? ":" + colno : "") + ")";
      reportFault(detail);
      return false;
    };

    if (typeof window.addEventListener === "function") {
      window.addEventListener("unhandledrejection", function (ev) {
        var reason = ev ? ev.reason : null;
        var msg = reason && reason.message ? reason.message : String(reason || "Unhandled promise rejection");
        reportFault(msg);
      });

      if (mode === "iframe") {
        window.addEventListener("message", function (ev) {
          if (window.parent && window.parent !== window && ev.source !== window.parent) return;
          var msg = ev ? ev.data : null;
          if (!msg || typeof msg !== "object") return;
          if (msg.pageId && msg.pageId !== pageId) return;
          if (msg.type === "it:state") {
            applyIncomingState(msg.state, msg.revision, Boolean(msg.replace), msg.say);
          } else if (msg.type === "it:say") {
            applyIncomingSay(typeof msg.say === "string" ? msg.say : msg.message);
          }
        });
      }
    }
  }

  if (mode === "standalone") {
    startStandalonePolling();
  } else if (typeof window !== "undefined" && window.parent && window.parent !== window) {
    try {
      window.parent.postMessage(
        { type: "it:ready", pageId: pageId, revision: revision, displayId: displayId },
        "*"
      );
    } catch (_) {}
  }

  if (typeof document !== "undefined") {
    if (document.readyState === "loading" && typeof document.addEventListener === "function") {
      document.addEventListener("DOMContentLoaded", applyBinds);
    } else {
      applyBinds();
    }
  }

  var api = {
    get pageId() { return pageId; },
    get mode() { return mode; },
    get displayId() { return displayId; },
    get revision() { return revision; },
    get say() { return currentSay; },
    get state() { return reactiveState; },
    get staged() { return cloneValue(staged); },
    getState: function () { return cloneValue(stateTarget); },
    setState: setState,
    onState: onState,
    onSay: onSay,
    action: sendAction,
    stage: stageField,
    commit: commitStaged,
    clearStaged: function () { staged = {}; },
    bind: applyBinds,
    fault: reportFault,
  };

  if (typeof window !== "undefined") {
    window.It = api;
    window.ReoSurface = api;
  }
})();`;
}

function buildSandboxCsp(mode: LivePageRenderMode): string {
  if (mode === "standalone") {
    return "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; base-uri 'self'";
  }
  return "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'";
}

/**
 * Wraps a Live Page's HTML with a strict CSP meta tag and the `It` SDK script for rendering
 * inside `<iframe sandbox="allow-scripts">` (without `allow-same-origin`) or standalone view.
 */
export function renderSandboxedLivePageHtml(opts: RenderSandboxedLivePageOptions): string {
  const mode: LivePageRenderMode = opts.mode === "standalone" ? "standalone" : "iframe";
  const safeHtml = maskDeep(maskOutgoing(String(opts.html ?? "")).text);
  const safeTitle = maskDeep(maskOutgoing(String(opts.title ?? "REO Live Page")).text).trim() || "REO Live Page";
  const sdkScript = buildLivePageSdkScript({
    pageId: opts.pageId,
    initialState: opts.initialState ?? {},
    revision: opts.revision ?? 0,
    say: opts.say ?? "",
    mode,
    ...(opts.displayId ? { displayId: opts.displayId } : {}),
  });

  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${escapeHtmlText(buildSandboxCsp(mode))}">`;
  const sdkTag = `<script>${sdkScript}</script>`;
  const trimmed = safeHtml.trim();

  const looksFullDoc = /<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>]/i.test(trimmed);
  if (!looksFullDoc) {
    return [
      "<!doctype html>",
      '<html lang="en">',
      "<head>",
      '<meta charset="utf-8">',
      '<meta name="viewport" content="width=device-width, initial-scale=1">',
      cspMeta,
      `<title>${escapeHtmlText(safeTitle)}</title>`,
      "<style>",
      "*, *::before, *::after { box-sizing: border-box; }",
      "body { margin: 0; font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; color: #0f172a; background: #f8fafc; }",
      "</style>",
      sdkTag,
      "</head>",
      "<body>",
      safeHtml,
      "</body>",
      "</html>",
    ].join("\n");
  }

  // Full HTML document: inject CSP + SDK early so `window.It` is defined before any page scripts run.
  if (/<head[^>]*>/i.test(safeHtml)) {
    return safeHtml.replace(/<head([^>]*)>/i, `<head$1>\n${cspMeta}\n${sdkTag}`);
  }
  if (/<html[^>]*>/i.test(safeHtml)) {
    return safeHtml.replace(/<html([^>]*)>/i, `<html$1>\n<head>\n${cspMeta}\n${sdkTag}\n</head>`);
  }
  if (/<!doctype\s+html[^>]*>/i.test(safeHtml)) {
    return safeHtml.replace(/<!doctype\s+html([^>]*)>/i, `<!doctype html$1>\n<head>\n${cspMeta}\n${sdkTag}\n</head>`);
  }
  return `${cspMeta}\n${sdkTag}\n${safeHtml}`;
}
