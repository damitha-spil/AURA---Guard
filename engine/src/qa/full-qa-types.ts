// Full app QA: shared types, the snapshot parser (new structured and old text-only formats) and the
// risk classifier. Under the owner's decision (docs/adr/002-full-qa-real-clicks.md) the risk match
// only ORDERS and FLAGS clicks; it never blocks one.

import type { ForbiddenList } from "./safety.ts";
import { matchForbiddenSelector, matchForbiddenText } from "./safety.ts";

export type PhaseId = "connect" | "explore" | "suites" | "monkey" | "playwright" | "deep" | "a11y" | "cua" | "selenium" | "security" | "api";
export type PhaseStatus = "passed" | "failed" | "skipped" | "blocked";
export type Risk = "ordinary" | "risky" | "run-ending";
/** Which layer performed an action: the app's DOM bridge, Chrome DevTools Protocol, native OS input or WebDriver. */
export type Via = "bridge" | "cdp" | "cua" | "webdriver";

export interface PhaseCounts { passed: number; failed: number; skipped: number; blocked: number }
export interface FullQaPhase {
  id: PhaseId;
  title: string;
  status: PhaseStatus;
  /** Always set when status is skipped or blocked: why, and what to do about it. */
  reason?: string;
  counts: PhaseCounts;
  durationMs: number;
  notes?: string[];
}

export interface SnapEl {
  ref?: string; tag: string; type?: string; testId?: string; role?: string; ariaLabel?: string; name?: string;
  text?: string; placeholder?: string; href?: string; disabled?: boolean; inDialog?: boolean; labelled?: boolean;
  hidden?: boolean; hiddenReason?: string; selector?: string;
  /** Set by the app: a row of a repeating list, or part of the sidebar that every page shows. */
  list?: string; shared?: boolean;
  x?: number; y?: number; w?: number; h?: number;
}
export interface Snap {
  route: string; title: string; routes: string[]; dialogOpen: boolean; count: number; truncated: boolean;
  elements: SnapEl[]; duplicateIds: string[]; legacy: boolean;
  /** Set by apps that can tell: a sign-in is on screen. */
  signIn?: boolean;
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim().slice(0, 200) : undefined);

export function resultText(res: unknown): string {
  const c = (res as { content?: { text?: string }[] } | null)?.content;
  return Array.isArray(c) ? c.map((x) => x?.text ?? "").join("\n") : typeof res === "string" ? res : "";
}

/** The page without the hash prefix: "#/settings/ai" and "settings/ai" are the same page. */
export const pageName = (route: string): string => route.replace(/^#\/?/, "");

/** Reads a ui_snapshot result: structuredContent when present, else the old `Route: #/x` plus tag lines. */
export function parseSnapshot(res: unknown): Snap {
  const sc = (res as { structuredContent?: Record<string, unknown> } | null)?.structuredContent;
  if (sc && Array.isArray(sc["elements"])) {
    const elements: SnapEl[] = (sc["elements"] as Record<string, unknown>[]).filter((e) => e && typeof e === "object").map((e) => {
      const o: SnapEl = { tag: String(e["tag"] ?? "div").toLowerCase() };
      for (const k of ["ref", "type", "testId", "role", "ariaLabel", "name", "text", "placeholder", "href", "hiddenReason", "list"] as const) { const v = str(e[k]); if (v) o[k] = v; }
      for (const k of ["disabled", "inDialog", "labelled", "hidden", "shared"] as const) if (typeof e[k] === "boolean") o[k] = e[k] as boolean;
      for (const k of ["x", "y", "w", "h"] as const) if (typeof e[k] === "number") o[k] = e[k] as number;
      return o;
    });
    const strings = (v: unknown, max: number): string[] => (Array.isArray(v) ? v.filter((r): r is string => typeof r === "string").slice(0, max) : []);
    return {
      route: pageName(str(sc["route"]) ?? ""), title: str(sc["title"]) ?? "", routes: [...new Set(strings(sc["routes"], 200).map(pageName).filter(Boolean))],
      dialogOpen: sc["dialogOpen"] === true, count: typeof sc["count"] === "number" ? sc["count"] : elements.length,
      truncated: sc["truncated"] === true, ...(typeof sc["signIn"] === "boolean" ? { signIn: sc["signIn"] } : {}), elements, duplicateIds: strings(sc["duplicateIds"], 50), legacy: false,
    };
  }
  const text = resultText(res);
  const route = /Route:\s*(\S+)/.exec(text)?.[1] ?? "";
  const elements: SnapEl[] = [];
  for (const m of text.matchAll(/<(\w+)([^<>]*)>([^<]*)<\/\1>/g)) {
    const attrs: Record<string, string> = {};
    for (const a of (m[2] ?? "").matchAll(/([\w-]+)="([^"]*)"/g)) attrs[a[1]!] = a[2]!;
    const el: SnapEl = { tag: m[1]!.toLowerCase() };
    if (attrs["data-testid"]) el.testId = attrs["data-testid"];
    if (attrs["aria-label"]) el.ariaLabel = attrs["aria-label"];
    if (attrs["type"]) el.type = attrs["type"];
    if (attrs["role"]) el.role = attrs["role"];
    if (attrs["href"]) el.href = attrs["href"];
    const t = (m[3] ?? "").trim();
    if (t) el.text = t.slice(0, 200);
    // The old format has no refs: a selector is the only handle.
    if (el.testId) el.selector = `[data-testid="${el.testId}"]`;
    else if (el.ariaLabel) el.selector = `[aria-label="${el.ariaLabel}"]`;
    elements.push(el);
  }
  const routes = [...new Set([...text.matchAll(/href="(#\/[^"]*)"/g)].map((x) => x[1]!))];
  return { route, title: "", routes, dialogOpen: /role="dialog"|aria-modal/.test(text), count: elements.length, truncated: false, elements, duplicateIds: [], legacy: true };
}

const INTERACTIVE_TAGS = new Set(["button", "a", "input", "select", "textarea", "summary"]);
const INTERACTIVE_ROLES = new Set(["button", "link", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "checkbox", "radio", "switch", "option", "combobox", "textbox", "searchbox", "treeitem"]);
export const isInteractive = (e: SnapEl): boolean =>
  INTERACTIVE_TAGS.has(e.tag) || (e.role !== undefined && INTERACTIVE_ROLES.has(e.role)) || (e.testId !== undefined && !["div", "span", "section", "main", "ul", "table"].includes(e.tag));
const NOT_TYPABLE = new Set(["checkbox", "radio", "button", "submit", "reset", "file", "image", "range", "color", "password", "hidden", "date", "time", "datetime-local", "month", "week"]);
export const isTextInput = (e: SnapEl): boolean =>
  e.tag === "textarea" || e.role === "textbox" || e.role === "searchbox" || (e.tag === "input" && !NOT_TYPABLE.has(e.type ?? "text"));
export const isPassword = (e: SnapEl): boolean =>
  e.type === "password" || ((e.tag === "input" || e.role === "textbox") && /\bpassword\b|\bpasscode\b|\bpin\b/i.test(`${e.name ?? ""} ${e.ariaLabel ?? ""} ${e.placeholder ?? ""} ${e.testId ?? ""}`));

/** A stable identity for a control across snapshots (refs change). */
export function elKey(e: SnapEl): string {
  return [e.tag, e.type ?? "", e.role ?? "", e.testId ?? "", e.ariaLabel ?? e.name ?? "", e.text ?? e.placeholder ?? "", e.href ?? ""].join("|").toLowerCase();
}
export const elLabel = (e: SnapEl): string => (e.ariaLabel || e.name || e.text || e.placeholder || e.testId || `unlabelled ${e.tag}${e.type ? `[${e.type}]` : ""}`).slice(0, 80);

export function snapSignature(s: Snap): string {
  return `${s.route}|${s.dialogOpen ? 1 : 0}|${[...new Set(s.elements.map((e) => elKey(e) + (e.hidden ? "~h" : "")))].sort().join(";")}`;
}

/** Controls to try: interactive, enabled, de-duplicated by identity. */
export function dedupeControls(s: Snap): SnapEl[] {
  const seen = new Set<string>();
  const out: SnapEl[] = [];
  for (const e of s.elements) {
    if (!isInteractive(e) || e.disabled) continue;
    const k = elKey(e);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(e);
  }
  return out;
}

/** Words for controls that end the run (the session, the connection or the window goes away). */
const RUN_ENDING = /\b(?:sign[\s_-]?out|log[\s_-]?out|logout|signout|disconnect|quit|exit|close (?:app|window|application)|shut[\s_-]?down|unlink|switch user)\b/i;
const COMMIT_HINT = /\b(?:save|submit|send|delete|remove|create|approve|confirm|pay|post|publish|install|connect|import|upload|reset|restore|apply|checkout|place order|forget|clear)\b/i;

export interface RiskVerdict { risk: Risk; reason?: string }

/** Orders and flags only. Uses safety.ts matching (names, selectors) plus run-ending and commit words. */
export function classifyRisk(e: SnapEl, list: ForbiddenList | null): RiskVerdict {
  const parts = [e.text, e.ariaLabel, e.name, e.testId?.replace(/[-_.]+/g, " "), e.placeholder].filter((x): x is string => !!x);
  const pool = parts.join(" | ");
  const ending = RUN_ENDING.exec(pool) ?? (/^(?:close|x)$/i.test((e.ariaLabel ?? e.text ?? "").trim()) && /window|titlebar|title-bar|app/i.test(e.testId ?? "") ? ["close window"] : null);
  if (ending) return { risk: "run-ending", reason: `label matches a run-ending word ("${ending[0]}")` };
  if (list) {
    for (const p of parts) {
      const hit = matchForbiddenText(p, list);
      if (hit) return { risk: "risky", reason: `matches the word "${hit}"` };
    }
    const sel = `${e.tag}${e.type ? `[type="${e.type}"]` : ""}${e.testId ? `[data-testid="${e.testId}"]` : ""}`;
    if (matchForbiddenSelector(sel, list)) return { risk: "risky", reason: "looks like a save, submit or delete control" };
  }
  const commit = COMMIT_HINT.exec(pool);
  if (commit) return { risk: "risky", reason: `label matches "${commit[0]}"` };
  if (e.type === "submit") return { risk: "risky", reason: "submit button" };
  if (e.inDialog && /\b(?:ok|yes|continue|accept|done)\b/i.test(pool)) return { risk: "risky", reason: "confirms a dialog" };
  if (!e.text && !e.ariaLabel && !e.name && !e.placeholder) return { risk: "risky", reason: "unlabelled control (effect unknown)" };
  return { risk: "ordinary" };
}
export const RISK_RANK: Record<Risk, number> = { ordinary: 0, risky: 1, "run-ending": 2 };

// ---- run result shapes ----

export type ActionKind = "navigate" | "click" | "type" | "press" | "hover" | "scroll" | "check" | "viewport" | "screenshot";
export interface FullQaAction {
  seq: number; phase: PhaseId; kind: ActionKind; route: string; target: string; via: Via;
  status: "passed" | "failed" | "flaky" | "skipped";
  durationMs: number; detail: string;
  risk?: Risk; riskReason?: string; force?: boolean; hidden?: boolean;
  newErrors?: string[];
}
export interface FullQaFailure {
  id: string; phase: PhaseId; title: string; route: string; target: string;
  expected: string; actual: string; severity: "high" | "medium" | "low";
  forceOnly?: boolean; screenshot?: string; confirmedBy?: "native input" | "bridge only";
  reproSteps?: string[]; seed?: number;
}
export interface RouteCoverage { route: string; visited: boolean; found: number; clicked: number; notReached: { label: string; reason: string }[]; failures: number; overflow: Record<string, boolean> }
export interface HiddenControl { label: string; route: string; reason?: string; outcome: "revealed" | "force-only" | "not-reached"; via?: string }
export interface A11yFinding { route: string; rule: string; detail: string; impact: "critical" | "serious" | "moderate" | "minor"; source: "snapshot" | "html-audit" | "axe-core" }
export interface SecurityFinding { tool: string; severity: string; detail: string }
export interface ToolReadiness { id: string; label: string; status: "installed" | "missing" | "not-configured"; howToEnable?: string; usedFor: string }

export interface FullQaResult {
  runId: string; app: string; serverId?: string; startedAt: string; finishedAt: string; durationMs: number;
  verdict: "passed" | "failed" | "incomplete" | "cancelled" | "blocked";
  /** Shown first on the card: clicks in this run are real. */
  notice: string;
  phases: FullQaPhase[];
  totals: PhaseCounts;
  actions: FullQaAction[];
  actionsDropped: number;
  routes: RouteCoverage[];
  coverage: { found: number; clicked: number; notReached: number };
  failures: FullQaFailure[];
  flaky: string[];
  hidden: HiddenControl[];
  a11y: A11yFinding[];
  security: SecurityFinding[];
  /** Every risky or run-ending click or typed field, for the owner to check what may have changed. */
  riskyClicks: { label: string; route: string; risk: Risk; reason?: string; via: Via }[];
  readiness: ToolReadiness[];
  seed: number;
  screenshots: string[];
  artifacts: string[];
  defectIds: string[];
  cancelled: boolean;
}

export type FullQaEvent =
  | { kind: "start"; runId: string; app: string; notice: string; phases: { id: PhaseId; title: string }[] }
  | { kind: "phase"; phase: FullQaPhase; state: "running" | "done" }
  | { kind: "action"; action: FullQaAction }
  | { kind: "route"; route: RouteCoverage }
  | { kind: "failure"; failure: FullQaFailure }
  /** The run waits for the owner (a sign-in). null when it goes on. */
  | { kind: "waiting"; message: string | null }
  | { kind: "done"; result: FullQaResult };

export const FULL_QA_NOTICE =
  "Clicks in this run are real. Full QA presses the controls it finds in the connected app, including ones that can save, send or delete data in that environment. Use it on a dev or test environment only.";
