// SPIL REO — Live Pages (`It`-inspired two-way interactive surfaces) persistent store.
// Manages bounded, secret-masked Live Pages, staged/dispatched Live Actions,
// paired Live Displays (with agent-push locks), and built-in starter templates.

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { maskOutgoing } from "../mask/mask.ts";
import { maskDeep } from "../qa/safe-out.ts";
import { renderSandboxedLivePageHtml, type LivePageRenderMode } from "./sdk.ts";

export { renderSandboxedLivePageHtml };

/** Hard cap on stored Live Pages per workspace so disk usage and list/summary reads stay bounded. */
export const MAX_LIVE_PAGES = 100;
/** Hard cap on stored Live Action records so interactive event history cannot grow unboundedly. */
export const MAX_LIVE_ACTIONS = 500;
/** Hard cap on paired Live Displays so fan-out pushes and UI polling stay fast and bounded. */
export const MAX_LIVE_DISPLAYS = 20;
/** Maximum HTML size (256 KiB) per Live Page to keep persistence and sandboxed iframe srcDoc fast. */
export const MAX_PAGE_HTML_BYTES = 256 * 1024;

const MAX_ID_CHARS = 80;
const MAX_TITLE_CHARS = 160;
const MAX_SAY_CHARS = 2000;
const MAX_FAULT_CHARS = 2000;
const MAX_ACTION_CHARS = 120;
const MAX_NOTE_CHARS = 1000;

const SAFE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,79}$/i;
const RESERVED_PAGE_IDS = new Set(["summary", "displays", "actions"]);
const VALID_ACTION_STATUSES: ReadonlySet<LiveActionStatus> = new Set(["pending", "acked", "failed"]);

export type LiveActionStatus = "pending" | "acked" | "failed";

export interface LivePage {
  id: string;
  title: string;
  html: string;
  templateId?: string;
  state: Record<string, unknown>;
  revision: number;
  say: string;
  fault?: string;
  chatId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface LiveAction {
  id: string;
  pageId: string;
  action: string;
  data: Record<string, unknown>;
  status: LiveActionStatus;
  displayId?: string;
  stateRevision?: number;
  fault?: string;
  note?: string;
  createdAt: string;
  ackedAt?: string;
}

export interface LiveDisplay {
  id: string;
  name: string;
  agentsAllowed: boolean;
  lockedPageId: string | null;
  activePageId: string | null;
  pairCode?: string;
  pairedAt: string;
  updatedAt: string;
  lastPushedAt?: string;
}

export interface LivePageTemplate {
  id: string;
  name: string;
  description: string;
  defaultTitle: string;
  defaultState: Record<string, unknown>;
  html: string;
}

export interface CreateLivePageInput {
  id?: string;
  title?: string;
  templateId?: string;
  html?: string;
  state?: Record<string, unknown>;
  chatId?: string;
  say?: string;
}

export interface UpdateLivePageInput {
  title?: string;
  html?: string;
  templateId?: string;
  state?: Record<string, unknown>;
  say?: string;
  fault?: string | null;
  chatId?: string | null;
}

export interface RecordLiveActionInput {
  action: string;
  data?: Record<string, unknown>;
  displayId?: string;
  fault?: string;
  stateRevision?: number;
}

export interface RecordLiveActionResult {
  action: LiveAction;
  conflictMessage?: string;
}

export interface PushSkippedDisplay {
  displayId: string;
  name: string;
  reason: "agents_off" | "locked";
  lockedPageId?: string;
}

export interface PushPageToDisplaysResult {
  pageId: string;
  pushed: LiveDisplay[];
  skipped: PushSkippedDisplay[];
}

const SHARED_TEMPLATE_CSS = `<style>
  :root { color-scheme: light; }
  body { margin: 0; padding: 20px; font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; background: #f8fafc; color: #0f172a; line-height: 1.45; }
  .lp-shell { max-width: 820px; margin: 0 auto; display: grid; gap: 16px; }
  .lp-card { background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px 18px; box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04); }
  .lp-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
  .lp-title { margin: 0; font-size: 18px; font-weight: 700; color: #0f172a; }
  .lp-meta { font-size: 12px; color: #475569; }
  .lp-badge { display: inline-flex; align-items: center; padding: 3px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; background: #e0f2fe; color: #0369a1; }
  .lp-say { padding: 10px 12px; border-radius: 8px; background: #f1f5f9; border-left: 3px solid #0284c7; font-size: 13px; color: #1e293b; min-height: 20px; }
  .lp-say:empty { display: none; }
  .lp-list { display: grid; gap: 8px; }
  .lp-check { display: flex; align-items: center; gap: 10px; padding: 8px 10px; border: 1px solid #e2e8f0; border-radius: 8px; cursor: pointer; background: #f8fafc; }
  .lp-row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .lp-btn { appearance: none; border: 1px solid #cbd5e1; background: #ffffff; color: #0f172a; border-radius: 8px; padding: 8px 14px; font-size: 13px; font-weight: 600; cursor: pointer; }
  .lp-btn:hover { background: #f1f5f9; }
  .lp-btn-primary { background: #0f172a; border-color: #0f172a; color: #ffffff; }
  .lp-btn-primary:hover { background: #1e293b; }
  .lp-btn-warn { background: #fef3c7; border-color: #f59e0b; color: #92400e; }
  .lp-btn-ok { background: #dcfce7; border-color: #22c55e; color: #166534; }
  .lp-input, .lp-textarea { width: 100%; border: 1px solid #cbd5e1; border-radius: 8px; padding: 8px 10px; font: inherit; font-size: 13px; color: #0f172a; background: #ffffff; }
  .lp-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; }
  .lp-kpi { padding: 10px 12px; border: 1px solid #e2e8f0; border-radius: 8px; background: #f8fafc; }
  .lp-kpi-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: #64748b; }
  .lp-kpi-val { font-size: 15px; font-weight: 700; color: #0f172a; margin-top: 2px; }
</style>`;

export const LIVE_PAGE_TEMPLATES: readonly LivePageTemplate[] = [
  {
    id: "pr-review-board",
    name: "PR Review & Merge Checklist",
    description: "Interactive PR review board with merge checklist and approve, request changes, or comment actions.",
    defaultTitle: "PR Review Board",
    defaultState: {
      prTitle: "PR #142 — Harden session auth checks",
      branch: "feat/session-hardening -> main",
      status: "Pending Review",
      checksSummary: "Typecheck passed · Unit tests 48/48 passed",
      approvals: 0,
      lastComment: "Waiting for reviewer feedback.",
    },
    html: `${SHARED_TEMPLATE_CSS}
<main class="lp-shell">
  <section class="lp-card">
    <div class="lp-head">
      <div>
        <h1 class="lp-title" data-it-bind="prTitle">PR Review Board</h1>
        <div class="lp-meta" data-it-bind="branch"></div>
      </div>
      <span class="lp-badge" data-it-bind="status">Pending Review</span>
    </div>
    <p class="lp-meta" data-it-bind="checksSummary"></p>
    <div class="lp-say" data-it-say></div>
  </section>

  <section class="lp-card lp-list">
    <strong>Merge Checklist</strong>
    <label class="lp-check"><input type="checkbox" class="pr-check" value="tests" checked> Unit and integration tests verified</label>
    <label class="lp-check"><input type="checkbox" class="pr-check" value="security"> Secret masking and auth boundaries checked</label>
    <label class="lp-check"><input type="checkbox" class="pr-check" value="docs"> Changelog / handoff notes updated</label>
    <textarea id="pr-comment" class="lp-textarea" rows="2" placeholder="Add review note for the author or REO..."></textarea>
    <div class="lp-row">
      <button type="button" class="lp-btn lp-btn-ok" id="btn-approve">Approve PR</button>
      <button type="button" class="lp-btn lp-btn-warn" id="btn-changes">Request Changes</button>
      <button type="button" class="lp-btn" id="btn-comment">Post Comment</button>
    </div>
    <div class="lp-meta">Approvals: <strong data-it-bind="approvals">0</strong> · Latest note: <span data-it-bind="lastComment"></span></div>
  </section>
</main>
<script>
  (function () {
    function selectedChecks() {
      var boxes = document.querySelectorAll(".pr-check");
      var out = [];
      for (var i = 0; i < boxes.length; i++) {
        if (boxes[i].checked) out.push(boxes[i].value);
      }
      return out;
    }
    function noteText() {
      var el = document.getElementById("pr-comment");
      return el ? String(el.value || "").trim() : "";
    }
    document.getElementById("btn-approve").addEventListener("click", function () {
      It.action("approve", { checklist: selectedChecks(), comment: noteText() });
    });
    document.getElementById("btn-changes").addEventListener("click", function () {
      It.action("request_changes", { checklist: selectedChecks(), comment: noteText() });
    });
    document.getElementById("btn-comment").addEventListener("click", function () {
      It.action("comment", { checklist: selectedChecks(), comment: noteText() });
    });
  })();
</script>`,
  },
  {
    id: "qa-signoff",
    name: "QA Release Sign-Off Board",
    description: "Interactive QA release readiness checklist using It.stage and It.commit('signoff').",
    defaultTitle: "QA Release Sign-Off",
    defaultState: {
      release: "v2.4.0-rc1",
      environment: "staging",
      verdict: "Pending Sign-Off",
      smokePassed: false,
      regressionPassed: false,
      securityPassed: false,
      notes: "",
    },
    html: `${SHARED_TEMPLATE_CSS}
<main class="lp-shell">
  <section class="lp-card">
    <div class="lp-head">
      <div>
        <h1 class="lp-title" data-it-bind="release">QA Release Sign-Off</h1>
        <div class="lp-meta">Environment: <strong data-it-bind="environment">staging</strong></div>
      </div>
      <span class="lp-badge" data-it-bind="verdict">Pending Sign-Off</span>
    </div>
    <div class="lp-say" data-it-say></div>
  </section>

  <section class="lp-card lp-list">
    <strong>Verification Gates (Staged Locally Before Commit)</strong>
    <label class="lp-check"><input type="checkbox" id="chk-smoke" data-it-bind="smokePassed"> Smoke suite passed on target build</label>
    <label class="lp-check"><input type="checkbox" id="chk-reg" data-it-bind="regressionPassed"> Critical path regression verified</label>
    <label class="lp-check"><input type="checkbox" id="chk-sec" data-it-bind="securityPassed"> Security &amp; masking checks clean</label>
    <textarea id="qa-notes" class="lp-textarea" rows="2" data-it-bind="notes" placeholder="Release notes, caveats, or blocker summary..."></textarea>
    <div class="lp-row">
      <button type="button" class="lp-btn lp-btn-ok" id="btn-pass">Stage Pass &amp; Commit Sign-Off</button>
      <button type="button" class="lp-btn lp-btn-warn" id="btn-block">Stage Hold &amp; Commit Sign-Off</button>
      <button type="button" class="lp-btn lp-btn-primary" id="btn-commit">Commit Staged Sign-Off</button>
    </div>
    <div class="lp-meta" id="staged-preview">No staged changes yet.</div>
  </section>
</main>
<script>
  (function () {
    var preview = document.getElementById("staged-preview");
    function refreshPreview() {
      preview.textContent = "Staged payload: " + JSON.stringify(It.staged);
    }
    document.getElementById("chk-smoke").addEventListener("change", function (e) {
      It.stage("smokePassed", Boolean(e.target.checked));
      refreshPreview();
    });
    document.getElementById("chk-reg").addEventListener("change", function (e) {
      It.stage("regressionPassed", Boolean(e.target.checked));
      refreshPreview();
    });
    document.getElementById("chk-sec").addEventListener("change", function (e) {
      It.stage("securityPassed", Boolean(e.target.checked));
      refreshPreview();
    });
    document.getElementById("qa-notes").addEventListener("input", function (e) {
      It.stage("notes", String(e.target.value || ""));
      refreshPreview();
    });
    document.getElementById("btn-pass").addEventListener("click", function () {
      It.stage("verdict", "Approved for Release");
      It.commit("signoff");
      refreshPreview();
    });
    document.getElementById("btn-block").addEventListener("click", function () {
      It.stage("verdict", "Release Blocked");
      It.commit("signoff");
      refreshPreview();
    });
    document.getElementById("btn-commit").addEventListener("click", function () {
      It.commit("signoff");
      refreshPreview();
    });
  })();
</script>`,
  },
  {
    id: "defect-triage",
    name: "Defect Triage & Priority Matrix",
    description: "Interactive defect triage board for assigning priority, severity, and disposition.",
    defaultTitle: "Defect Triage Matrix",
    defaultState: {
      defectId: "DEF-1042",
      summary: "Timeout under concurrent checkout load",
      severity: "high",
      priority: "P1",
      disposition: "open",
      owner: "unassigned",
    },
    html: `${SHARED_TEMPLATE_CSS}
<main class="lp-shell">
  <section class="lp-card">
    <div class="lp-head">
      <div>
        <h1 class="lp-title"><span data-it-bind="defectId">DEF-1042</span> — <span data-it-bind="summary"></span></h1>
        <div class="lp-meta">Owner: <strong data-it-bind="owner">unassigned</strong></div>
      </div>
      <span class="lp-badge" data-it-bind="disposition">open</span>
    </div>
    <div class="lp-grid" style="margin-top: 12px;">
      <div class="lp-kpi"><div class="lp-kpi-label">Severity</div><div class="lp-kpi-val" data-it-bind="severity">high</div></div>
      <div class="lp-kpi"><div class="lp-kpi-label">Priority</div><div class="lp-kpi-val" data-it-bind="priority">P1</div></div>
      <div class="lp-kpi"><div class="lp-kpi-label">Disposition</div><div class="lp-kpi-val" data-it-bind="disposition">open</div></div>
    </div>
    <div class="lp-say" data-it-say style="margin-top: 12px;"></div>
  </section>

  <section class="lp-card lp-list">
    <strong>Priority Matrix</strong>
    <div class="lp-row">
      <button type="button" class="lp-btn lp-btn-warn" data-sev="critical" data-pri="P0">P0 · Critical Blocker</button>
      <button type="button" class="lp-btn lp-btn-primary" data-sev="high" data-pri="P1">P1 · High Impact</button>
      <button type="button" class="lp-btn" data-sev="medium" data-pri="P2">P2 · Standard Fix</button>
      <button type="button" class="lp-btn" data-sev="low" data-pri="P3">P3 · Low / Backlog</button>
    </div>
    <input id="triage-owner" class="lp-input" placeholder="Assignee handle or team (optional)" />
    <div class="lp-row">
      <button type="button" class="lp-btn lp-btn-ok" data-disp="triaged">Mark Triaged</button>
      <button type="button" class="lp-btn" data-disp="fixed">Mark Fixed</button>
      <button type="button" class="lp-btn" data-disp="false_positive">False Positive</button>
    </div>
  </section>
</main>
<script>
  (function () {
    var priButtons = document.querySelectorAll("[data-pri]");
    for (var i = 0; i < priButtons.length; i++) {
      priButtons[i].addEventListener("click", function (ev) {
        var btn = ev.currentTarget;
        It.action("set_priority", {
          priority: btn.getAttribute("data-pri"),
          severity: btn.getAttribute("data-sev"),
        });
      });
    }
    var dispButtons = document.querySelectorAll("[data-disp]");
    for (var j = 0; j < dispButtons.length; j++) {
      dispButtons[j].addEventListener("click", function (ev) {
        var btn = ev.currentTarget;
        var ownerEl = document.getElementById("triage-owner");
        var owner = ownerEl ? String(ownerEl.value || "").trim() : "";
        It.action("triage", {
          disposition: btn.getAttribute("data-disp"),
          owner: owner || undefined,
        });
      });
    }
  })();
</script>`,
  },
  {
    id: "blank",
    name: "Blank Live Surface",
    description: "Minimal starter page demonstrating It.state, data-it-bind, and It.action.",
    defaultTitle: "Blank Live Page",
    defaultState: {
      heading: "Live Surface Ready",
      counter: 0,
      message: "Press Ping to send an action back to REO.",
    },
    html: `${SHARED_TEMPLATE_CSS}
<main class="lp-shell">
  <section class="lp-card lp-list">
    <div class="lp-head">
      <h1 class="lp-title" data-it-bind="heading">Live Surface Ready</h1>
      <span class="lp-badge">Count: <span data-it-bind="counter">0</span></span>
    </div>
    <p class="lp-meta" data-it-bind="message"></p>
    <div class="lp-say" data-it-say></div>
    <div class="lp-row">
      <button type="button" class="lp-btn lp-btn-primary" id="btn-ping">Ping REO</button>
    </div>
  </section>
</main>
<script>
  (function () {
    document.getElementById("btn-ping").addEventListener("click", function () {
      var nextCount = Number(It.state.counter || 0) + 1;
      It.state.counter = nextCount;
      It.action("ping", { counter: nextCount });
    });
  })();
</script>`,
  },
];

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

/**
 * Masks arbitrary string values via `maskOutgoing` first (scrubbing secrets and sensitive tokens in place)
 * and then passes nested structures through `maskDeep` for SPIL REO persistence compliance.
 */
function maskText(raw: string, maxChars?: number): string {
  const trimmed = maxChars !== undefined ? raw.slice(0, maxChars) : raw;
  const out = maskOutgoing(trimmed).text;
  return maxChars !== undefined ? out.slice(0, maxChars) : out;
}

function maskStringsRecursively<T>(value: T): T {
  if (typeof value === "string") {
    return maskOutgoing(value).text as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => maskStringsRecursively(item)) as T;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = maskStringsRecursively(v);
    }
    return out as T;
  }
  return value;
}

function maskRecord<T>(record: T): T {
  return maskDeep(maskStringsRecursively(record));
}

function maskHtmlPayload(rawHtml: string): string {
  const bytes = Buffer.byteLength(rawHtml, "utf8");
  if (bytes > MAX_PAGE_HTML_BYTES) {
    throw new Error(`Live page HTML exceeds limit (${MAX_PAGE_HTML_BYTES} bytes).`);
  }
  const outgoing = maskOutgoing(rawHtml).text;
  return maskDeep(outgoing);
}

function normalizeId(raw: string, label: string, disallowReserved = false): string {
  const clean = raw.trim();
  if (!clean || clean.length > MAX_ID_CHARS || !SAFE_ID_RE.test(clean)) {
    throw new Error(`Invalid ${label}: must match /^[a-z0-9][a-z0-9_-]{0,79}$/i.`);
  }
  if (disallowReserved && RESERVED_PAGE_IDS.has(clean.toLowerCase())) {
    throw new Error(`Invalid ${label}: "${clean}" is reserved.`);
  }
  return clean;
}

function rootDir(dataDir: string): string {
  return join(dataDir, "live-pages");
}

function pagesDir(dataDir: string): string {
  return join(rootDir(dataDir), "pages");
}

function actionsFile(dataDir: string): string {
  return join(rootDir(dataDir), "actions.json");
}

function displaysFile(dataDir: string): string {
  return join(rootDir(dataDir), "displays.json");
}

function pageFile(dataDir: string, id: string): string {
  const clean = normalizeId(id, "page id", true);
  const base = resolve(pagesDir(dataDir));
  const candidate = resolve(base, `${clean}.json`);
  if (!candidate.startsWith(base + sep)) {
    throw new Error("Invalid page id path.");
  }
  return candidate;
}

function atomicWriteJson(file: string, payload: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(payload, null, 2), "utf8");
    renameSync(tmp, file);
  } catch (err) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      // Ignore temp cleanup failure so the primary write error surfaces.
    }
    throw err;
  }
}

function readJsonArray<T>(file: string): T[] {
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function writePageRecord(dataDir: string, page: LivePage): LivePage {
  const safe = maskRecord(page);
  atomicWriteJson(pageFile(dataDir, safe.id), safe);
  return safe;
}

function writeActions(dataDir: string, actions: LiveAction[]): LiveAction[] {
  let bounded = actions;
  if (bounded.length > MAX_LIVE_ACTIONS) {
    // Prefer dropping oldest already-settled actions first, then oldest overall.
    const keepIds = new Set<string>();
    const pending = bounded.filter((a) => a.status === "pending").slice(0, MAX_LIVE_ACTIONS);
    for (const a of pending) keepIds.add(a.id);
    for (const a of bounded) {
      if (keepIds.size >= MAX_LIVE_ACTIONS) break;
      keepIds.add(a.id);
    }
    bounded = bounded.filter((a) => keepIds.has(a.id)).slice(0, MAX_LIVE_ACTIONS);
  }
  const safe = maskRecord(bounded);
  atomicWriteJson(actionsFile(dataDir), safe);
  return safe;
}

function writeDisplays(dataDir: string, displays: LiveDisplay[]): LiveDisplay[] {
  const safe = maskRecord(displays.slice(0, MAX_LIVE_DISPLAYS));
  atomicWriteJson(displaysFile(dataDir), safe);
  return safe;
}

export function getLivePageTemplate(templateId: string): LivePageTemplate | undefined {
  return LIVE_PAGE_TEMPLATES.find((t) => t.id === templateId);
}

/** Lists all persisted Live Pages sorted newest `updatedAt` first. */
export function listLivePages(dataDir: string): LivePage[] {
  const dir = pagesDir(dataDir);
  if (!existsSync(dir)) return [];
  const pages: LivePage[] = [];
  for (const entry of readdirSync(dir)) {
    if (!entry.endsWith(".json")) continue;
    const id = entry.slice(0, -5);
    if (!SAFE_ID_RE.test(id) || RESERVED_PAGE_IDS.has(id.toLowerCase())) continue;
    try {
      const parsed = JSON.parse(readFileSync(join(dir, entry), "utf8")) as unknown;
      if (isPlainObject(parsed) && typeof parsed["id"] === "string") {
        pages.push(maskRecord(parsed as unknown as LivePage));
      }
    } catch {
      // Skip unreadable or corrupt page file rather than crashing list reads.
    }
  }
  return pages.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** Reads one Live Page by ID, or returns null when absent/invalid. */
export function getLivePage(dataDir: string, id: string): LivePage | null {
  let file: string;
  try {
    file = pageFile(dataDir, id);
  } catch {
    return null;
  }
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (!isPlainObject(parsed) || typeof parsed["id"] !== "string") return null;
    return maskRecord(parsed as unknown as LivePage);
  } catch {
    return null;
  }
}

/** Creates a new Live Page from a starter template (`templateId`) or custom `html`, bounded by `MAX_LIVE_PAGES`. */
export function createLivePage(dataDir: string, input: CreateLivePageInput): LivePage {
  const existing = listLivePages(dataDir);
  if (existing.length >= MAX_LIVE_PAGES) {
    throw new Error(`Too many live pages (limit ${MAX_LIVE_PAGES}). Delete old pages first.`);
  }

  const id = input.id !== undefined
    ? normalizeId(input.id, "page id", true)
    : `lp_${randomBytes(6).toString("hex")}`;

  if (existsSync(pageFile(dataDir, id))) {
    throw new Error(`Live page "${id}" already exists.`);
  }

  const template = input.templateId
    ? getLivePageTemplate(input.templateId.trim())
    : (input.html === undefined ? getLivePageTemplate("blank") : undefined);

  if (input.templateId && !template && input.html === undefined) {
    throw new Error(`Unknown live page template "${input.templateId}".`);
  }

  const rawHtml = input.html !== undefined ? String(input.html) : (template?.html ?? "");
  const html = maskHtmlPayload(rawHtml);

  const rawTitle = input.title !== undefined && input.title.trim()
    ? input.title.trim()
    : (template?.defaultTitle ?? "Untitled Live Page");
  const title = maskText(rawTitle, MAX_TITLE_CHARS) || "Untitled Live Page";

  const baseState = template ? { ...template.defaultState } : {};
  const mergedState = isPlainObject(input.state) ? { ...baseState, ...input.state } : baseState;
  const state = maskRecord(mergedState);

  const say = input.say !== undefined ? maskText(String(input.say), MAX_SAY_CHARS) : "";
  const chatId = typeof input.chatId === "string" && input.chatId.trim()
    ? maskText(input.chatId.trim(), MAX_ID_CHARS)
    : undefined;

  const now = new Date().toISOString();
  const page: LivePage = {
    id,
    title,
    html,
    ...(template ? { templateId: template.id } : (input.templateId ? { templateId: maskText(input.templateId.trim(), MAX_ID_CHARS) } : {})),
    state,
    revision: 1,
    say,
    ...(chatId ? { chatId } : {}),
    createdAt: now,
    updatedAt: now,
  };

  return writePageRecord(dataDir, page);
}

/** Updates a Live Page's metadata, HTML, or state. Updating HTML clears any prior script fault unless overridden. */
export function updateLivePage(dataDir: string, id: string, patch: UpdateLivePageInput): LivePage | null {
  const page = getLivePage(dataDir, id);
  if (!page) return null;

  if (patch.title !== undefined) {
    const cleanTitle = maskText(patch.title.trim(), MAX_TITLE_CHARS);
    if (cleanTitle) page.title = cleanTitle;
  }
  if (patch.html !== undefined) {
    page.html = maskHtmlPayload(String(patch.html));
    if (patch.fault === undefined) {
      delete page.fault;
    }
  }
  if (patch.templateId !== undefined) {
    const t = patch.templateId.trim();
    if (t) page.templateId = maskText(t, MAX_ID_CHARS);
    else delete page.templateId;
  }
  if (patch.state !== undefined) {
    if (!isPlainObject(patch.state)) {
      throw new Error("state must be a plain object.");
    }
    page.state = maskRecord({ ...patch.state });
    page.revision += 1;
  }
  if (patch.say !== undefined) {
    page.say = maskText(String(patch.say), MAX_SAY_CHARS);
  }
  if (patch.fault !== undefined) {
    if (patch.fault === null || !patch.fault.trim()) delete page.fault;
    else page.fault = maskText(patch.fault.trim(), MAX_FAULT_CHARS);
  }
  if (patch.chatId !== undefined) {
    if (patch.chatId === null || !patch.chatId.trim()) delete page.chatId;
    else page.chatId = maskText(patch.chatId.trim(), MAX_ID_CHARS);
  }

  page.updatedAt = new Date().toISOString();
  return writePageRecord(dataDir, page);
}

/** Deletes a Live Page by ID and clears any display references pointing to it. */
export function deleteLivePage(dataDir: string, id: string): boolean {
  let file: string;
  try {
    file = pageFile(dataDir, id);
  } catch {
    return false;
  }
  if (!existsSync(file)) return false;
  rmSync(file);

  const displays = listLiveDisplays(dataDir);
  let dirty = false;
  for (const d of displays) {
    if (d.activePageId === id) {
      d.activePageId = null;
      dirty = true;
    }
    if (d.lockedPageId === id) {
      d.lockedPageId = null;
      dirty = true;
    }
  }
  if (dirty) writeDisplays(dataDir, displays);
  return true;
}

/** Patches or replaces a Live Page's reactive state, incrementing `revision` and masking all values with `maskDeep`. */
export function patchLivePageState(
  dataDir: string,
  id: string,
  patch: Record<string, unknown>,
  replace = false,
): LivePage | null {
  const page = getLivePage(dataDir, id);
  if (!page) return null;
  if (!isPlainObject(patch)) {
    throw new Error("State patch must be a plain object.");
  }

  const nextState = replace ? { ...patch } : { ...page.state, ...patch };
  page.state = maskDeep(maskStringsRecursively(nextState));
  page.revision += 1;
  page.updatedAt = new Date().toISOString();
  return writePageRecord(dataDir, page);
}

/** Updates the live banner/assistant message (`say`) displayed on a Live Page. */
export function sayOnLivePage(dataDir: string, id: string, message: string): LivePage | null {
  const page = getLivePage(dataDir, id);
  if (!page) return null;
  page.say = maskDeep(maskText(String(message ?? ""), MAX_SAY_CHARS));
  page.updatedAt = new Date().toISOString();
  return writePageRecord(dataDir, page);
}

/**
 * Records a user action or surface script fault (`it:fault`) emitted by a Live Page.
 * Detects stale-revision conflicts against `page.revision` and surfaces `conflictMessage` when mismatched.
 */
export function recordLiveAction(
  dataDir: string,
  pageId: string,
  input: RecordLiveActionInput,
): RecordLiveActionResult {
  const page = getLivePage(dataDir, pageId);
  if (!page) {
    throw new Error(`Live page "${pageId}" not found.`);
  }

  const rawFault = typeof input.fault === "string" ? input.fault.trim() : "";
  const rawAction = typeof input.action === "string" ? input.action.trim() : "";
  const actionName = maskText(rawAction || (rawFault ? "it:fault" : ""), MAX_ACTION_CHARS);
  if (!actionName) {
    throw new Error("Action name is required.");
  }

  const safeData = isPlainObject(input.data) ? maskRecord({ ...input.data }) : {};
  const displayId = typeof input.displayId === "string" && input.displayId.trim()
    ? normalizeId(input.displayId, "displayId")
    : undefined;
  const stateRevision = typeof input.stateRevision === "number" && Number.isFinite(input.stateRevision)
    ? Math.trunc(input.stateRevision)
    : undefined;

  let conflictMessage: string | undefined;
  if (stateRevision !== undefined && stateRevision !== page.revision) {
    conflictMessage = `State conflict: action targeted revision ${stateRevision}, current page revision is ${page.revision}.`;
  }

  let faultText: string | undefined;
  if (rawFault) {
    faultText = maskText(rawFault, MAX_FAULT_CHARS);
  } else if (actionName === "it:fault") {
    const msg = typeof safeData["message"] === "string" ? safeData["message"] : "Surface script error.";
    faultText = maskText(msg, MAX_FAULT_CHARS);
  }

  const now = new Date().toISOString();
  if (faultText) {
    page.fault = faultText;
    page.updatedAt = now;
    writePageRecord(dataDir, page);
  }

  const record: LiveAction = maskRecord({
    id: `act_${randomBytes(6).toString("hex")}`,
    pageId: page.id,
    action: actionName,
    data: safeData,
    status: faultText ? "failed" : "pending",
    ...(displayId ? { displayId } : {}),
    ...(stateRevision !== undefined ? { stateRevision } : {}),
    ...(faultText ? { fault: faultText } : {}),
    createdAt: now,
  });

  const existing = readJsonArray<LiveAction>(actionsFile(dataDir));
  const saved = writeActions(dataDir, [record, ...existing]);
  const storedRecord = saved[0] ?? record;

  return maskRecord({
    action: storedRecord,
    ...(conflictMessage ? { conflictMessage } : {}),
  });
}

/** Lists recorded Live Actions, optionally filtered by `pageId` and/or `status`. */
export function listLiveActions(
  dataDir: string,
  opts?: { pageId?: string; status?: LiveActionStatus },
): LiveAction[] {
  const all = readJsonArray<LiveAction>(actionsFile(dataDir));
  const filtered = all.filter((item) => {
    if (opts?.pageId && item.pageId !== opts.pageId) return false;
    if (opts?.status && VALID_ACTION_STATUSES.has(opts.status) && item.status !== opts.status) return false;
    return true;
  });
  return maskRecord(filtered);
}

/** Marks a pending Live Action as `acked` or `failed` with an optional masked note. */
export function ackLiveAction(
  dataDir: string,
  actionId: string,
  opts?: { failed?: boolean; note?: string },
): LiveAction | null {
  let cleanId: string;
  try {
    cleanId = normalizeId(actionId, "action id");
  } catch {
    return null;
  }
  const all = readJsonArray<LiveAction>(actionsFile(dataDir));
  const idx = all.findIndex((a) => a.id === cleanId);
  if (idx < 0) return null;

  const target = { ...all[idx]! };
  target.status = opts?.failed === true ? "failed" : "acked";
  target.ackedAt = new Date().toISOString();
  if (opts?.note !== undefined) {
    const cleanNote = maskText(opts.note.trim(), MAX_NOTE_CHARS);
    if (cleanNote) target.note = cleanNote;
    else delete target.note;
  }

  all[idx] = target;
  const saved = writeActions(dataDir, all);
  return saved[idx] ?? maskRecord(target);
}

/** Lists all paired Live Displays. */
export function listLiveDisplays(dataDir: string): LiveDisplay[] {
  return maskRecord(readJsonArray<LiveDisplay>(displaysFile(dataDir)));
}

/** Pairs a new Live Display up to `MAX_LIVE_DISPLAYS`. */
export function pairLiveDisplay(
  dataDir: string,
  nameOrOpts?: string | { name?: string; agentsAllowed?: boolean; activePageId?: string | null },
): LiveDisplay {
  const all = readJsonArray<LiveDisplay>(displaysFile(dataDir));
  if (all.length >= MAX_LIVE_DISPLAYS) {
    throw new Error(`Too many paired live displays (limit ${MAX_LIVE_DISPLAYS}).`);
  }
  const opts = typeof nameOrOpts === "string" ? { name: nameOrOpts } : (nameOrOpts ?? {});
  const rawName = typeof opts.name === "string" && opts.name.trim() ? opts.name.trim() : `Display ${all.length + 1}`;
  const cleanName = maskText(rawName, MAX_TITLE_CHARS) || `Display ${all.length + 1}`;
  const activePageId =
    typeof opts.activePageId === "string" && opts.activePageId.trim()
      ? normalizeId(opts.activePageId, "activePageId", true)
      : null;
  const now = new Date().toISOString();
  const display: LiveDisplay = maskRecord({
    id: `dsp_${randomBytes(6).toString("hex")}`,
    name: cleanName,
    agentsAllowed: opts.agentsAllowed !== false,
    lockedPageId: null,
    activePageId,
    pairCode: randomBytes(3).toString("hex").toUpperCase(),
    pairedAt: now,
    updatedAt: now,
  });

  const saved = writeDisplays(dataDir, [display, ...all]);
  return saved[0] ?? display;
}

/** Updates a paired Live Display's name, agent-push allowance, locked page, or active page. */
export function updateLiveDisplay(
  dataDir: string,
  id: string,
  patch: {
    name?: string;
    agentsAllowed?: boolean;
    lockedPageId?: string | null;
    activePageId?: string | null;
  },
): LiveDisplay | null {
  let cleanId: string;
  try {
    cleanId = normalizeId(id, "display id");
  } catch {
    return null;
  }
  const all = readJsonArray<LiveDisplay>(displaysFile(dataDir));
  const idx = all.findIndex((d) => d.id === cleanId);
  if (idx < 0) return null;

  const next: LiveDisplay = { ...all[idx]! };
  if (patch.name !== undefined) {
    const cleanName = maskText(patch.name.trim(), MAX_TITLE_CHARS);
    if (cleanName) next.name = cleanName;
  }
  if (patch.agentsAllowed !== undefined) {
    next.agentsAllowed = Boolean(patch.agentsAllowed);
  }
  if (patch.lockedPageId !== undefined) {
    if (patch.lockedPageId === null || !patch.lockedPageId.trim()) {
      next.lockedPageId = null;
    } else {
      next.lockedPageId = normalizeId(patch.lockedPageId, "lockedPageId", true);
    }
  }
  if (patch.activePageId !== undefined) {
    if (patch.activePageId === null || !patch.activePageId.trim()) {
      next.activePageId = null;
    } else {
      next.activePageId = normalizeId(patch.activePageId, "activePageId", true);
    }
  }

  next.updatedAt = new Date().toISOString();
  all[idx] = next;
  const saved = writeDisplays(dataDir, all);
  return saved[idx] ?? maskRecord(next);
}

/** Removes a paired Live Display by ID. */
export function deleteLiveDisplay(dataDir: string, id: string): boolean {
  let cleanId: string;
  try {
    cleanId = normalizeId(id, "display id");
  } catch {
    return false;
  }
  const all = readJsonArray<LiveDisplay>(displaysFile(dataDir));
  const remaining = all.filter((d) => d.id !== cleanId);
  if (remaining.length === all.length) return false;
  writeDisplays(dataDir, remaining);
  return true;
}

/**
 * Pushes a Live Page onto a target display or all paired displays (`everywhere: true`).
 * Skips displays with `agentsAllowed === false` (`"agents_off"`) or locked to another page (`"locked"`).
 */
export function pushPageToDisplays(
  dataDir: string,
  pageId: string,
  opts?: { displayId?: string; everywhere?: boolean },
): PushPageToDisplaysResult {
  const page = getLivePage(dataDir, pageId);
  if (!page) {
    throw new Error(`Live page "${pageId}" not found.`);
  }

  const all = readJsonArray<LiveDisplay>(displaysFile(dataDir));
  const targetDisplayId = opts?.displayId ? normalizeId(opts.displayId, "displayId") : undefined;

  let targetIndices: number[];
  if (targetDisplayId) {
    const idx = all.findIndex((d) => d.id === targetDisplayId);
    if (idx < 0) {
      throw new Error(`Live display "${targetDisplayId}" not found.`);
    }
    targetIndices = [idx];
  } else if (opts?.everywhere !== false) {
    targetIndices = all.map((_, idx) => idx);
  } else {
    targetIndices = [];
  }

  const pushed: LiveDisplay[] = [];
  const skipped: PushSkippedDisplay[] = [];
  const now = new Date().toISOString();

  for (const idx of targetIndices) {
    const d = { ...all[idx]! };
    if (d.agentsAllowed === false) {
      skipped.push({ displayId: d.id, name: d.name, reason: "agents_off" });
      continue;
    }
    if (d.lockedPageId && d.lockedPageId !== page.id) {
      skipped.push({
        displayId: d.id,
        name: d.name,
        reason: "locked",
        lockedPageId: d.lockedPageId,
      });
      continue;
    }
    d.activePageId = page.id;
    d.lastPushedAt = now;
    d.updatedAt = now;
    all[idx] = d;
    pushed.push(d);
  }

  if (pushed.length > 0) {
    writeDisplays(dataDir, all);
  }

  return maskRecord({
    pageId: page.id,
    pushed,
    skipped,
  });
}

/** Renders the full sandboxed HTML document for a stored Live Page with the injected `It` SDK script. */
export function renderLivePageDocument(
  dataDir: string,
  pageId: string,
  opts?: { mode?: LivePageRenderMode; displayId?: string },
): string {
  const page = getLivePage(dataDir, pageId);
  if (!page) {
    throw new Error(`Live page "${pageId}" not found.`);
  }
  return renderSandboxedLivePageHtml({
    pageId: page.id,
    html: page.html,
    title: page.title,
    initialState: page.state,
    revision: page.revision,
    say: page.say,
    mode: opts?.mode ?? "iframe",
    ...(opts?.displayId ? { displayId: opts.displayId } : {}),
  });
}
