// SPIL REO — Target Application MCP & Autonomous Human-Like Selenium QA Engine.
// Connects to any running target app's MCP server (e.g. Tauri dev MCP port, Playwright MCP,
// or WebDriver/Selenium MCP), manages declarative Selenium-style test suites & UI selectors,
// runs step-by-step or autonomous human-like QA journeys, and records defects on failures.

import { isRepeat, isSignInScreen, newRunMemory, remember, waitForSignIn } from "./qa-focus.ts";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CompleteFn } from "../brain/client.ts";
import { upsertDefect } from "../defects/store.ts";
import { maskOutgoing } from "../mask/mask.ts";
import { callExternalMcpTool, listExternalMcpServers } from "../plugins/mcp-hub.ts";
import type { McpConnectFn } from "../plugins/mcp-hub.ts";
import { RunStopped } from "./full-qa-bridge.ts";
import { classifyRisk, dedupeControls, elKey, elLabel, isPassword, isTextInput, parseSnapshot, RISK_RANK } from "./full-qa-types.ts";
import type { SnapEl } from "./full-qa-types.ts";
import { loadForbidden } from "./safety.ts";
import type { ForbiddenList } from "./safety.ts";
import { healSelector } from "./selector-heal.ts";
import { maskDeep } from "./safe-out.ts";
import type { GuardConfig } from "../types.ts";

export type AppQaStepAction =
  | "navigate"
  | "click"
  | "type"
  | "press"
  | "wait"
  | "assert_text"
  | "assert_visible"
  | "screenshot"
  | "snapshot"
  | "mcp_call";

export interface AppQaStep {
  id: string;
  action: AppQaStepAction;
  label: string;
  /** Semantic selector, data-testid, ARIA label, button text, or CSS selector */
  target?: string;
  /** Text to type, key to press, URL to navigate, or expected text for assertions */
  value?: string;
  /** Optional explicit MCP tool name when action === "mcp_call" */
  toolName?: string;
  /** Optional raw arguments when action === "mcp_call" */
  toolArgs?: Record<string, unknown>;
}

export interface AppQaSuite {
  id: string;
  name: string;
  description: string;
  serverId: string;
  appUrl?: string;
  /** Named selector aliases -> concrete data-testid / aria-label / CSS selector */
  selectors: Record<string, string>;
  steps: AppQaStep[];
  createdAt: string;
  updatedAt: string;
}

export interface AppQaStepOutcome {
  stepId: string;
  action: AppQaStepAction;
  label: string;
  toolUsed: string;
  target?: string;
  /** "flaky": failed once and passed on retry. It is not counted as passed. */
  status: "passed" | "failed" | "skipped" | "flaky";
  /** The saved selector no longer matched and exactly one similar control did. The suite is not rewritten. */
  healed?: { from: string; to: string };
  durationMs: number;
  detail: string;
  output?: unknown;
  screenshotDataUrl?: string;
  diagnostics?: string[];
}

export interface AppQaRunResult {
  runId: string;
  suiteId: string;
  suiteName: string;
  serverId: string;
  ok: boolean;
  passed: number;
  failed: number;
  flaky?: number;
  healed?: number;
  diagnosticsCount?: number;
  durationMs: number;
  defectIds: string[];
  steps: AppQaStepOutcome[];
  discoveredSelectors?: Record<string, string>;
  generatedSteps?: AppQaStep[];
}

export interface AppQaProgressEvent {
  /** With type "waiting": what the owner is asked to do; null when the run goes on. */
  message?: string | null;
  type: "start" | "step" | "done" | "error" | "waiting";
  index?: number;
  total?: number;
  outcome?: AppQaStepOutcome;
  result?: AppQaRunResult;
  error?: string;
}

function suitesFile(dataDir: string): string {
  const dir = join(dataDir, "qa");
  mkdirSync(dir, { recursive: true });
  return join(dir, "app-mcp-suites.json");
}

export function listAppQaSuites(dataDir: string): AppQaSuite[] {
  const file = suitesFile(dataDir);
  if (!existsSync(file)) return [];
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return Array.isArray(raw) ? (raw as AppQaSuite[]) : [];
  } catch {
    return [];
  }
}

function saveSuites(dataDir: string, suites: AppQaSuite[]): void {
  writeFileSync(suitesFile(dataDir), JSON.stringify(maskDeep(suites), null, 2), "utf8");
}

export function upsertAppQaSuite(
  dataDir: string,
  input: {
    id?: string;
    name: string;
    description?: string;
    serverId: string;
    appUrl?: string;
    selectors?: Record<string, string>;
    steps: AppQaStep[];
  },
): AppQaSuite {
  const name = input.name.trim();
  if (!name) throw new Error("Suite name is required.");
  if (!input.serverId.trim()) throw new Error("Target MCP serverId is required.");
  if (!Array.isArray(input.steps) || input.steps.length === 0) {
    throw new Error("Suite must contain at least one QA step.");
  }

  const all = listAppQaSuites(dataDir);
  const now = new Date().toISOString();
  const id = (input.id || name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || randomUUID().slice(0, 8)).slice(0, 48);
  const existing = all.find((s) => s.id === id);

  const suite: AppQaSuite = {
    id,
    name,
    description: (input.description || "").trim(),
    serverId: input.serverId.trim(),
    ...(input.appUrl?.trim() ? { appUrl: input.appUrl.trim() } : {}),
    selectors: input.selectors ?? existing?.selectors ?? {},
    steps: input.steps.map((st, idx) => ({
      id: st.id || `step-${idx + 1}`,
      action: st.action,
      label: st.label || `${st.action} ${st.target ?? ""}`.trim(),
      ...(st.target ? { target: st.target } : {}),
      ...(st.value !== undefined ? { value: st.value } : {}),
      ...(st.toolName ? { toolName: st.toolName } : {}),
      ...(st.toolArgs ? { toolArgs: st.toolArgs } : {}),
    })),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  const next = all.filter((s) => s.id !== id).concat(suite);
  saveSuites(dataDir, next);
  return suite;
}

export function deleteAppQaSuite(dataDir: string, id: string): boolean {
  const all = listAppQaSuites(dataDir);
  const next = all.filter((s) => s.id !== id);
  if (next.length === all.length) return false;
  saveSuites(dataDir, next);
  return true;
}

/** Matches an abstract human QA action to the actual tool exposed by the connected Target App MCP server. */
function resolveTargetMcpTool(
  discoveredTools: Array<{ name: string; description: string }>,
  action: AppQaStepAction,
  explicitTool?: string,
): string {
  if (explicitTool?.trim()) return explicitTool.trim();
  const names = discoveredTools.map((t) => t.name);
  const findFirst = (patterns: RegExp[]): string | undefined => {
    for (const p of patterns) {
      const hit = names.find((n) => p.test(n));
      if (hit) return hit;
    }
    return undefined;
  };

  switch (action) {
    case "navigate":
      return findFirst([/^ui_navigate$/i, /navigate/i, /open_url/i, /goto/i]) ?? "ui_navigate";
    case "click":
      return findFirst([/^ui_click$/i, /click_element/i, /click/i, /press_button/i]) ?? "ui_click";
    case "type":
      return findFirst([/^ui_type$/i, /type_text/i, /fill/i, /input/i, /type/i]) ?? "ui_type";
    case "press":
      return findFirst([/^ui_press$/i, /press_key/i, /key/i]) ?? "ui_press";
    case "assert_text":
      return findFirst([/^ui_assert_text$/i, /assert_text/i, /get_text/i, /snapshot/i, /dom/i]) ?? "ui_assert_text";
    case "assert_visible":
      return findFirst([/^ui_assert_visible$/i, /assert_visible/i, /is_visible/i, /snapshot/i]) ?? "ui_assert_visible";
    case "screenshot":
      return findFirst([/^ui_screenshot$/i, /take_screenshot/i, /screenshot/i, /capture/i]) ?? "ui_screenshot";
    case "snapshot":
      return findFirst([/^ui_snapshot$/i, /a11y/i, /accessibility/i, /elements/i, /snapshot/i, /dom/i]) ?? "ui_snapshot";
    default:
      return names[0] ?? action;
  }
}

function extractTextFromMcpResult(res: unknown): string {
  if (typeof res === "string") return res;
  if (!res || typeof res !== "object") return String(res ?? "");
  const obj = res as { content?: Array<{ text?: string }>; text?: string };
  if (Array.isArray(obj.content)) {
    return obj.content.map((c) => c.text || "").join("\n");
  }
  return JSON.stringify(res);
}

function extractScreenshotDataUrl(res: unknown): string | undefined {
  if (!res || typeof res !== "object") return undefined;
  const obj = res as {
    content?: Array<{ type?: string; data?: string; mimeType?: string; text?: string }>;
    structuredContent?: { dataUrl?: string; base64?: string; mimeType?: string };
  };
  if (typeof obj.structuredContent?.dataUrl === "string" && obj.structuredContent.dataUrl.startsWith("data:image/")) {
    return obj.structuredContent.dataUrl;
  }
  if (typeof obj.structuredContent?.base64 === "string" && obj.structuredContent.base64.length > 20) {
    return `data:${obj.structuredContent.mimeType || "image/png"};base64,${obj.structuredContent.base64}`;
  }
  if (Array.isArray(obj.content)) {
    for (const c of obj.content) {
      if (c?.type === "image" && typeof c.data === "string" && c.data.length > 20) {
        return `data:${c.mimeType || "image/png"};base64,${c.data}`;
      }
      if (typeof c?.text === "string") {
        const m = /(data:image\/[a-zA-Z0-9+.-]+;base64,[A-Za-z0-9+/=]+)/.exec(c.text);
        if (m) return m[1];
      }
    }
  }
  return undefined;
}

function parseDiagnosticsResult(res: unknown, sinceSeq: number): { seq: number; errors: string[] } {
  const sc = (res as { structuredContent?: { seq?: unknown; entries?: Array<{ seq?: unknown; level?: unknown; source?: unknown; text?: unknown }> } } | null)?.structuredContent;
  if (!sc) return { seq: sinceSeq, errors: [] };
  const nextSeq = typeof sc.seq === "number" ? sc.seq : sinceSeq;
  const errors = (sc.entries ?? [])
    .filter((e) => (e.level === "error" || e.level === "pageerror") && (typeof e.seq !== "number" || e.seq > sinceSeq))
    .map((e) => `${String(e.source ?? "console")}: ${String(e.text ?? "").slice(0, 200)}`)
    .slice(0, 10);
  return { seq: nextSeq, errors };
}

const DESTRUCTIVE_RE = /\b(?:delete|remove|drop|destroy|purge|wipe|truncate|revoke|terminate)\b/i;

function isSkippedInSafeMode(el: SnapEl, list: ForbiddenList | null): boolean {
  if (classifyRisk(el, list).risk === "run-ending") return true;
  const text = `${el.text ?? ""} ${el.ariaLabel ?? ""} ${el.name ?? ""} ${el.testId?.replace(/[-_.]+/g, " ") ?? ""}`;
  return DESTRUCTIVE_RE.test(text);
}

function sampleInputFor(el: SnapEl): string {
  const hint = `${el.type ?? ""} ${el.name ?? ""} ${el.placeholder ?? ""} ${el.ariaLabel ?? ""} ${el.testId ?? ""}`.toLowerCase();
  if (el.type === "number" || /\bqty|quantity|amount|count|price|port|age\b/.test(hint)) return "2";
  if (el.type === "email" || /\bemail\b/.test(hint)) return "qa@example.com";
  if (el.type === "url" || /\burl|website|link\b/.test(hint)) return "http://127.0.0.1:4310";
  if (el.type === "tel" || /\bphone|tel\b/.test(hint)) return "5550100";
  return "reo qa sample";
}

function selectorFor(el: SnapEl): string {
  if (el.selector) return el.selector;
  if (el.testId) return `[data-testid="${el.testId}"]`;
  if (el.ariaLabel) return `[aria-label="${el.ariaLabel}"]`;
  if (el.name) return `[name="${el.name}"]`;
  return el.text ? `${el.tag}:has-text("${el.text.replace(/"/g, '\\"').slice(0, 60)}")` : el.tag;
}

function aliasFor(el: SnapEl, idx: number): string {
  const base = (el.testId || el.ariaLabel || el.name || el.text || `${el.tag}_${idx + 1}`)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 28);
  return base || `ctrl_${idx + 1}`;
}
export interface AppQaDeps {
  connectFn?: McpConnectFn;
  onProgress?: (ev: AppQaProgressEvent) => void;
  /** An open connection to reuse. Without it each step connects on its own. */
  call?: (tool: string, args: Record<string, unknown>) => Promise<unknown>;
  signal?: AbortSignal;
}

/** Runs a Selenium-style human QA test suite against a connected Target App MCP server. */
export async function runAppMcpQaSuite(
  cfg: GuardConfig,
  opts: {
    suiteId?: string;
    suite?: Omit<AppQaSuite, "id" | "createdAt" | "updatedAt"> & { id?: string };
    recordDefects?: boolean;
  },
  deps: AppQaDeps = {},
): Promise<AppQaRunResult> {
  const suite: AppQaSuite | undefined = opts.suiteId
    ? listAppQaSuites(cfg.dataDir).find((s) => s.id === opts.suiteId)
    : opts.suite
      ? {
          id: opts.suite.id || `ad-hoc-${Date.now().toString(36)}`,
          name: opts.suite.name,
          description: opts.suite.description || "",
          serverId: opts.suite.serverId,
          ...(opts.suite.appUrl ? { appUrl: opts.suite.appUrl } : {}),
          selectors: opts.suite.selectors ?? {},
          steps: opts.suite.steps,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }
      : undefined;

  if (!suite) throw new Error(`QA suite "${opts.suiteId ?? "inline"}" not found.`);

  const server = listExternalMcpServers(cfg.dataDir).find((s) => s.id === suite.serverId);
  if (!server) throw new Error(`Target MCP server "${suite.serverId}" not found.`);

  const runId = `appqa-${randomUUID().slice(0, 8)}`;
  const t0 = Date.now();
  const outcomes: AppQaStepOutcome[] = [];
  const defectIds: string[] = [];
  let passed = 0;
  let failed = 0;

  deps.onProgress?.({ type: "start", total: suite.steps.length });
  const call = deps.call ?? ((tool: string, args: Record<string, unknown>) => callExternalMcpTool(cfg.dataDir, server.id, tool, args, deps.connectFn));

  const fileDefect = (step: AppQaStep, i: number, actual: string): void => {
    if (opts.recordDefects === false) return;
    const d = upsertDefect(cfg.dataDir, {
      title: `[App MCP QA] ${suite.name} failed at "${step.label}"`,
      appName: server.name,
      branch: "live-mcp",
      commitSha: "",
      testedBy: "REO App MCP QA",
      assignedTo: "",
      agentSource: "qa",
      severity: "high",
      expected: step.value || `${step.action} succeeds`,
      actual,
      codeSuggestion: "",
      evidencePaths: [],
      reproSteps: suite.steps.slice(0, i + 1).map((x) => `${x.action} ${x.target ?? ""} ${x.value ?? ""}`.trim()),
    });
    defectIds.push(d.id);
  };

  for (let i = 0; i < suite.steps.length; i++) {
    if (deps.signal?.aborted) throw new RunStopped("user");
    const step = suite.steps[i]!;
    const s0 = Date.now();
    const resolvedTarget = step.target && suite.selectors[step.target] ? suite.selectors[step.target]! : step.target;

    if (step.action === "wait") {
      const ms = Math.min(10_000, Math.max(50, Number(step.value || 500) || 500));
      await new Promise<void>((r) => setTimeout(r, ms));
      const out: AppQaStepOutcome = {
        stepId: step.id,
        action: step.action,
        label: step.label,
        toolUsed: "timer",
        status: "passed",
        durationMs: Date.now() - s0,
        detail: `Waited ${ms}ms`,
      };
      passed++;
      outcomes.push(out);
      deps.onProgress?.({ type: "step", index: i, total: suite.steps.length, outcome: out });
      continue;
    }

    const toolName = resolveTargetMcpTool(server.discoveredTools, step.action, step.toolName);
    const args: Record<string, unknown> =
      step.action === "mcp_call"
        ? { ...(step.toolArgs ?? {}) }
        : {
            ...(resolvedTarget ? { selector: resolvedTarget, target: resolvedTarget } : {}),
            ...(step.value !== undefined ? { value: step.value, text: step.value, expected: step.value } : {}),
          };

    /** One execution of the step. A thrown call is a failed attempt like any other. */
    const attempt = async (callArgs: Record<string, unknown>): Promise<{ ok: boolean; detail: string; res?: unknown }> => {
      try {
        const res = await call(toolName, callArgs);
        const text = extractTextFromMcpResult(res);
        if ((res as { isError?: boolean })?.isError) return { ok: false, detail: text.slice(0, 220) || `${toolName} returned an error`, res };
        if (step.action === "assert_text" && step.value) {
          return text.toLowerCase().includes(step.value.toLowerCase())
            ? { ok: true, detail: `Verified text "${step.value}"`, res }
            : { ok: false, detail: `Expected "${step.value}" in target output, got: ${text.slice(0, 180)}`, res };
        }
        return { ok: true, detail: text ? text.slice(0, 180) : `Executed ${toolName}`, res };
      } catch (e) {
        if (e instanceof RunStopped) throw e;
        return { ok: false, detail: e instanceof Error ? e.message : String(e) };
      }
    };

    let got = await attempt(args);
    let status: AppQaStepOutcome["status"] = got.ok ? "passed" : "failed";
    let healed: AppQaStepOutcome["healed"];
    if (!got.ok) {
      const first = got.detail;
      // A selector that no longer matches is healed only when exactly one similar control exists.
      if (resolvedTarget && /not found|no element|no match|stale|unable to find/i.test(first)) {
        const snapTool = resolveTargetMcpTool(server.discoveredTools, "snapshot");
        const found: SnapEl | null = await call(snapTool, {}).then((r) => healSelector(resolvedTarget, parseSnapshot(r)), () => null);
        if (found?.ref) {
          const healedArgs: Record<string, unknown> = { ...args, ref: found.ref };
          delete healedArgs["selector"];
          delete healedArgs["target"];
          const retry = await attempt(healedArgs);
          if (retry.ok) {
            healed = { from: resolvedTarget, to: found.testId ? `[data-testid="${found.testId}"]` : `[aria-label="${found.ariaLabel ?? found.name ?? found.text}"]` };
            got = { ...retry, detail: `Healed: the saved selector did not match. Suggested edit: use ${healed.to}.` };
            status = "passed";
          }
        }
      }
      // Flake check: one retry, except for actions that could write twice.
      const repeatable = step.action !== "mcp_call" && step.action !== "press" && step.action !== "type" &&
        (step.action !== "click" || classifyRisk({ tag: "button", text: `${step.label} ${resolvedTarget ?? ""}` }, loadForbidden(cfg.root)).risk === "ordinary");
      if (status === "failed" && repeatable) {
        const retry = await attempt(args);
        if (retry.ok) {
          status = "flaky";
          got = { ...retry, detail: `Flaky: failed once, passed on retry. First result: ${first}` };
        }
      }
    }

    const screenshotDataUrl = step.action === "screenshot" && got.res !== undefined ? extractScreenshotDataUrl(got.res) : undefined;
    const out: AppQaStepOutcome = {
      stepId: step.id,
      action: step.action,
      label: step.label,
      toolUsed: toolName,
      ...(resolvedTarget ? { target: resolvedTarget } : {}),
      status,
      ...(healed ? { healed } : {}),
      durationMs: Date.now() - s0,
      detail: got.detail,
      ...(got.res !== undefined ? { output: got.res } : {}),
      ...(screenshotDataUrl ? { screenshotDataUrl } : {}),
    };
    if (status === "passed") passed++;
    else if (status === "failed") {
      failed++;
      fileDefect(step, i, got.detail);
    }
    outcomes.push(out);
    deps.onProgress?.({ type: "step", index: i, total: suite.steps.length, outcome: out });
  }

  const flakyCount = outcomes.filter((o) => o.status === "flaky").length;
  const healedCount = outcomes.filter((o) => !!o.healed).length;
  const result: AppQaRunResult = maskDeep({
    runId,
    suiteId: suite.id,
    suiteName: suite.name,
    serverId: server.id,
    ok: failed === 0 && flakyCount === 0,
    passed,
    failed,
    flaky: flakyCount,
    healed: healedCount,
    durationMs: Date.now() - t0,
    defectIds,
    steps: outcomes,
  });
  deps.onProgress?.({ type: "done", result });
  return result;
}

export interface AutonomousExploreOptions {
  serverId: string;
  goal?: string;
  maxSteps?: number;
  useModel?: boolean;
  completeFn?: CompleteFn;
  safeMode?: boolean;
  includeInputs?: boolean;
  checkDiagnostics?: boolean;
  captureScreenshots?: boolean;
}

/**
 * Autonomously inspects the live UI of a Target App MCP server across multiple turns:
 * re-snapshots after actions to discover newly opened dialogs/routes, safely tests inputs
 * and risk-ranked controls, monitors console/network diagnostics, captures screenshots,
 * and exports reproducible steps + selectors for one-click regression suite creation.
 */
/** Steps one autonomous run may take, and clicks on one page before it moves to the next. */
export const AUTO_MAX_STEPS = 150;
export const AUTO_ACTIONS_PER_ROUTE = 10;

export async function autonomousAppMcpExplore(
  cfg: GuardConfig,
  opts: AutonomousExploreOptions,
  deps: { connectFn?: McpConnectFn; onProgress?: (ev: AppQaProgressEvent) => void; signal?: AbortSignal; sleep?: (ms: number) => Promise<void> } = {},
): Promise<AppQaRunResult> {
  const server = listExternalMcpServers(cfg.dataDir).find((s) => s.id === opts.serverId);
  if (!server) throw new Error(`Target MCP server "${opts.serverId}" not found.`);

  const cap = Math.min(AUTO_MAX_STEPS, Math.max(1, opts.maxSteps ?? 8));
  const safeMode = opts.safeMode !== false;
  const includeInputs = opts.includeInputs !== false;
  const checkDiagnostics = opts.checkDiagnostics !== false;
  const captureScreenshots = opts.captureScreenshots !== false;

  const call = (tool: string, args: Record<string, unknown>) =>
    callExternalMcpTool(cfg.dataDir, server.id, tool, args, deps.connectFn);

  const snapshotTool = resolveTargetMcpTool(server.discoveredTools, "snapshot");
  const screenshotTool = server.discoveredTools.find((t) => /screenshot|capture/i.test(t.name))?.name;
  const diagTool = server.discoveredTools.find((t) => /diagnostics/i.test(t.name))?.name;
  const list = loadForbidden(cfg.root);

  const runId = `autoqa-${randomUUID().slice(0, 8)}`;
  const t0 = Date.now();
  const outcomes: AppQaStepOutcome[] = [];
  const generatedSteps: AppQaStep[] = [];
  const discoveredSelectors: Record<string, string> = {};
  const defectIds: string[] = [];
  const visitedKeys = new Set<string>();
  let passed = 0;
  let failed = 0;
  let flaky = 0;
  let healedCount = 0;
  let diagnosticsCount = 0;
  let diagSeq = -1;

  deps.onProgress?.({ type: "start", total: cap });

  // One sample per list and one visit per sidebar control across the run; then every page the app names.
  const memory = newRunMemory();
  const navTool = server.discoveredTools.find((t) => /^ui_navigate$/i.test(t.name))?.name;
  const visitedRoutes = new Set<string>();
  const routeQueue: string[] = [];
  let onThisRoute = 0;
  let signInGivenUp = false;
  const plain = (r: string): string => r.replace(/^#?\/?/, "");

  if (checkDiagnostics && diagTool) {
    try {
      const baseDiag = await call(diagTool, {});
      diagSeq = parseDiagnosticsResult(baseDiag, -1).seq;
    } catch { /* diagnostics optional */ }
  }

  const recordOutcome = (out: AppQaStepOutcome, step?: AppQaStep): void => {
    if (out.status === "passed") passed++;
    else if (out.status === "failed") failed++;
    else if (out.status === "flaky") flaky++;
    if (out.healed) healedCount++;
    outcomes.push(out);
    if (step) generatedSteps.push(step);
    deps.onProgress?.({ type: "step", index: outcomes.length - 1, total: cap, outcome: out });
  };

  const fileAutoDefect = (title: string, expected: string, actual: string, traceSteps: AppQaStep[]): void => {
    const d = upsertDefect(cfg.dataDir, {
      title,
      appName: server.name,
      branch: "live-mcp",
      commitSha: "",
      testedBy: "REO Autonomous QA",
      assignedTo: "",
      agentSource: "qa",
      severity: "high",
      expected,
      actual,
      codeSuggestion: "",
      evidencePaths: [],
      reproSteps: traceSteps.map((x) => `${x.action} ${x.target ?? ""} ${x.value ?? ""}`.trim()),
    });
    defectIds.push(d.id);
  };

  const takeShot = async (label: string): Promise<string | undefined> => {
    if (!captureScreenshots || !screenshotTool) return undefined;
    const s0 = Date.now();
    try {
      const res = await call(screenshotTool, {});
      const dataUrl = extractScreenshotDataUrl(res);
      const text = extractTextFromMcpResult(res);
      recordOutcome({
        stepId: `auto-${outcomes.length + 1}`,
        action: "screenshot",
        label,
        toolUsed: screenshotTool,
        status: (res as { isError?: boolean })?.isError ? "failed" : "passed",
        durationMs: Date.now() - s0,
        detail: text ? text.slice(0, 180) : "Captured screenshot",
        ...(dataUrl ? { screenshotDataUrl: dataUrl } : {}),
      }, { id: `step-${generatedSteps.length + 1}`, action: "screenshot", label });
      return dataUrl;
    } catch {
      return undefined;
    }
  };

  // Optional AI planner queue for the current screen; re-plans when a dialog opens or route changes.
  let plannedQueue: AppQaStep[] = [];
  let lastScreenSig = "";

  const planWithModel = async (snapText: string, route: string): Promise<AppQaStep[]> => {
    if (!opts.useModel || !opts.completeFn || !snapText.trim()) return [];
    const visitedNote = visitedKeys.size ? `\nAlready tested (${visitedKeys.size}): ${[...visitedKeys].slice(-12).join(", ")}` : "";
    const masked = maskOutgoing(
      `Goal: ${opts.goal || "Explore visible buttons, inputs, modals and routes safely"}\nRoute: ${route || "/"}${visitedNote}\n\nUI Snapshot:\n${snapText.slice(0, 6000)}`,
    );
    if (!masked.ok) return [];
    try {
      const reply = await opts.completeFn({
        role: "qa-autonomous",
        system: [
          "You are SPIL REO's autonomous QA agent. Given a live UI snapshot, output ONLY a JSON array of up to 4 safe next AppQaStep objects (actions: click, type, press, assert_visible, assert_text). Use exact [data-testid=\"...\"] or [aria-label=\"...\"] selectors from the snapshot. Never click destructive delete/drop/logout controls and never type into password fields.",
        ],
        user: masked.text,
        maxTokens: 700,
      });
      const m = /\[[\s\S]*\]/.exec(reply.text);
      if (!m) return [];
      const parsed = JSON.parse(m[0]) as AppQaStep[];
      return Array.isArray(parsed) ? parsed.slice(0, 4) : [];
    } catch {
      return [];
    }
  };

  const reserveSlot = captureScreenshots && screenshotTool && cap > 1 ? cap - 1 : cap;

  while (outcomes.length < reserveSlot) {
    if (deps.signal?.aborted) throw new RunStopped("user");

    const snapStart = Date.now();
    const rawSnap = await call(snapshotTool, {});
    const snapText = extractTextFromMcpResult(rawSnap);
    const snap = parseSnapshot(rawSnap);

    if (!signInGivenUp && isSignInScreen(snap)) {
      const waitStart = Date.now();
      const got = await waitForSignIn({
        look: async () => parseSnapshot(await call(snapshotTool, {})),
        sleep: deps.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms))),
        check: () => { if (deps.signal?.aborted) throw new RunStopped("user"); },
        tell: (message) => deps.onProgress?.({ type: "waiting", message }),
      });
      if (got === "timeout") {
        signInGivenUp = true;
        await call(resolveTargetMcpTool(server.discoveredTools, "press"), { key: "Escape", value: "Escape" }).catch(() => {});
      }
      recordOutcome({ stepId: `auto-signin-${outcomes.length + 1}`, action: "snapshot", label: "Sign-in by the owner", toolUsed: snapshotTool, status: got === "cleared" ? "passed" : "skipped", durationMs: Date.now() - waitStart, detail: got === "cleared" ? "The sign-in screen closed. Testing continues." : "Nobody signed in in time. Testing goes on without it." });
      continue;
    }

    visitedRoutes.add(plain(snap.route));
    for (const r of snap.routes) if (!visitedRoutes.has(plain(r)) && !routeQueue.includes(plain(r))) routeQueue.push(plain(r));

    if (outcomes.length === 0) {
      recordOutcome({
        stepId: "auto-init-snapshot",
        action: "snapshot",
        label: `Inspect live UI (${snap.elements.length} controls${snap.route ? ` on ${snap.route}` : ""})`,
        toolUsed: snapshotTool,
        status: (rawSnap as { isError?: boolean })?.isError ? "failed" : "passed",
        durationMs: Date.now() - snapStart,
        detail: `Found ${snap.elements.length} elements${snap.dialogOpen ? " (dialog open)" : ""}`,
      }, { id: "step-1", action: "snapshot", label: "Inspect live UI controls" });
      if (outcomes.length >= reserveSlot) break;
    }

    const screenSig = `${snap.route}|${snap.dialogOpen ? "1" : "0"}|${snap.elements.length}`;
    if (opts.useModel && screenSig !== lastScreenSig && plannedQueue.length === 0) {
      lastScreenSig = screenSig;
      plannedQueue = await planWithModel(snapText, snap.route);
    }

    // Pick next step either from AI queue (filtered by safety) or deterministic multi-turn explorer.
    let step: AppQaStep | null = null;
    let chosenEl: SnapEl | undefined;

    const pageDone = onThisRoute >= AUTO_ACTIONS_PER_ROUTE && navTool !== undefined && routeQueue.some((r) => !visitedRoutes.has(r));
    while (!pageDone && plannedQueue.length > 0) {
      const cand = plannedQueue.shift()!;
      const candTarget = cand.target ?? "";
      const key = `${snap.route}#${cand.action}:${candTarget}`;
      if (visitedKeys.has(key)) continue;
      const synthEl: SnapEl = { tag: cand.action === "type" ? "input" : "button", text: cand.label ?? "", selector: candTarget };
      if (safeMode && isSkippedInSafeMode(synthEl, list)) continue;
      if (cand.action === "type" && /password|passcode|pin/i.test(`${cand.label ?? ""} ${candTarget}`)) continue;
      visitedKeys.add(key);
      step = {
        id: `auto-${outcomes.length + 1}`,
        action: cand.action || "click",
        label: cand.label || `${cand.action} ${candTarget}`.trim(),
        ...(candTarget ? { target: candTarget } : {}),
        ...(cand.value !== undefined ? { value: cand.value } : {}),
      };
      break;
    }

    if (!step) {
      const interactive = dedupeControls(snap);
      const fromText = snap.legacy
        ? [...snapText.matchAll(/data-testid=["']([a-zA-Z0-9_.:-]+)["']/g)].map((m) => m[1]!)
        : [];
      const fallbackEls: SnapEl[] = fromText
        .filter((tid) => !interactive.some((e) => e.testId === tid))
        .map((tid) => ({ tag: "button", testId: tid, selector: `[data-testid="${tid}"]` }));

      const candidates = [...interactive, ...fallbackEls]
        .filter((el) => {
          if (el.disabled || el.hidden) return false;
          if (isPassword(el)) return false;
          if (!includeInputs && isTextInput(el)) return false;
          const k = `${snap.route}#${elKey(el)}`;
          if (visitedKeys.has(k) || isRepeat(el, memory)) return false;
          if (safeMode && isSkippedInSafeMode(el, list)) return false;
          return true;
        })
        .sort((a, b) => {
          // Focus newly opened dialogs first, then inputs before action buttons, then lower risk.
          if (snap.dialogOpen && Boolean(a.inDialog) !== Boolean(b.inDialog)) return a.inDialog ? -1 : 1;
          const ra = RISK_RANK[classifyRisk(a, list).risk];
          const rb = RISK_RANK[classifyRisk(b, list).risk];
          if (ra !== rb) return ra - rb;
          if (isTextInput(a) !== isTextInput(b)) return isTextInput(a) ? -1 : 1;
          return 0;
        });

      chosenEl = pageDone ? undefined : candidates[0];
      if (!chosenEl) {
        // Nothing left to try here: open the next page, such as the settings sections.
        const next = navTool ? routeQueue.find((r) => !visitedRoutes.has(r)) : undefined;
        if (!next) break;
        visitedRoutes.add(next);
        onThisRoute = 0;
        const navStart = Date.now();
        const nav = await call(navTool!, { target: next, value: next, url: next }).catch((e) => ({ isError: true, content: [{ text: (e as Error).message }] }));
        const bad = (nav as { isError?: boolean }).isError === true;
        recordOutcome({ stepId: `auto-${outcomes.length + 1}`, action: "navigate", label: `Open ${next}`, toolUsed: navTool!, target: next, status: bad ? "failed" : "passed", durationMs: Date.now() - navStart, detail: extractTextFromMcpResult(nav).slice(0, 180) }, { id: `step-${generatedSteps.length + 1}`, action: "navigate", label: `Open ${next}`, target: next });
        continue;
      }
      remember(chosenEl, memory);
      onThisRoute++;

      visitedKeys.add(`${snap.route}#${elKey(chosenEl)}`);
      const sel = selectorFor(chosenEl);
      const alias = aliasFor(chosenEl, generatedSteps.length);
      if (!discoveredSelectors[alias]) discoveredSelectors[alias] = sel;

      if (isTextInput(chosenEl)) {
        const val = sampleInputFor(chosenEl);
        step = {
          id: `auto-${outcomes.length + 1}`,
          action: "type",
          label: `Type "${val}" into ${elLabel(chosenEl)}`,
          target: sel,
          value: val,
        };
      } else {
        step = {
          id: `auto-${outcomes.length + 1}`,
          action: "click",
          label: `Click ${chosenEl.testId ? `[data-testid="${chosenEl.testId}"]` : elLabel(chosenEl)}`,
          target: sel,
        };
      }
    }

    const toolName = resolveTargetMcpTool(server.discoveredTools, step.action, step.toolName);
    const callArgs: Record<string, unknown> = {
      ...(chosenEl?.ref ? { ref: chosenEl.ref } : {}),
      ...(step.target ? { selector: step.target, target: step.target } : {}),
      ...(step.value !== undefined ? { value: step.value, text: step.value, expected: step.value } : {}),
    };

    const s0 = Date.now();
    let ok = false;
    let detail = "";
    let stepStatus: AppQaStepOutcome["status"] = "failed";
    let healed: AppQaStepOutcome["healed"];
    let rawRes: unknown;

    try {
      rawRes = await call(toolName, callArgs);
      const text = extractTextFromMcpResult(rawRes);
      ok = !(rawRes as { isError?: boolean })?.isError;
      if (ok && step.action === "assert_text" && step.value) {
        ok = text.toLowerCase().includes(step.value.toLowerCase());
        detail = ok ? `Verified text "${step.value}"` : `Expected "${step.value}" in output, got: ${text.slice(0, 180)}`;
      } else {
        detail = text ? text.slice(0, 180) : `Executed ${toolName}`;
      }
      stepStatus = ok ? "passed" : "failed";
    } catch (e) {
      if (e instanceof RunStopped) throw e;
      detail = e instanceof Error ? e.message : String(e);
    }

    if (!ok && step.target && /not found|no element|no match|stale|unable to find/i.test(detail)) {
      const found = await call(snapshotTool, {}).then((r) => healSelector(step!.target!, parseSnapshot(r)), () => null);
      if (found?.ref) {
        try {
          const retryRes = await call(toolName, { ...callArgs, ref: found.ref });
          if (!(retryRes as { isError?: boolean })?.isError) {
            const toSel = found.testId ? `[data-testid="${found.testId}"]` : `[aria-label="${found.ariaLabel ?? found.name ?? found.text}"]`;
            healed = { from: step.target, to: toSel };
            detail = `Healed: matched ${toSel}`;
            stepStatus = "passed";
            ok = true;
            rawRes = retryRes;
          }
        } catch { /* keep failed */ }
      }
    }

    let diagErrors: string[] = [];
    if (checkDiagnostics && diagTool) {
      try {
        const dRes = await call(diagTool, diagSeq >= 0 ? { sinceSeq: diagSeq } : {});
        const parsed = parseDiagnosticsResult(dRes, diagSeq);
        diagSeq = parsed.seq;
        diagErrors = parsed.errors;
        if (diagErrors.length > 0) diagnosticsCount += diagErrors.length;
      } catch { /* ignore diag errors */ }
    }

    let shotUrl: string | undefined;
    if (!ok || diagErrors.length > 0) {
      if (captureScreenshots && screenshotTool) {
        try {
          shotUrl = extractScreenshotDataUrl(await call(screenshotTool, {}));
        } catch { /* ignore */ }
      }
      if (!ok) {
        fileAutoDefect(
          `[Autonomous QA] ${server.name}: ${step.label} failed`,
          `${step.action} succeeds cleanly without UI errors`,
          diagErrors.length ? `${detail} | Console/Network: ${diagErrors.join("; ")}` : detail,
          [...generatedSteps, step],
        );
      }
    }

    recordOutcome({
      stepId: step.id,
      action: step.action,
      label: step.label,
      toolUsed: toolName,
      ...(step.target ? { target: step.target } : {}),
      status: stepStatus,
      ...(healed ? { healed } : {}),
      durationMs: Date.now() - s0,
      detail,
      ...(rawRes !== undefined ? { output: rawRes } : {}),
      ...(shotUrl ? { screenshotDataUrl: shotUrl } : {}),
      ...(diagErrors.length ? { diagnostics: diagErrors } : {}),
    }, step);

    if (diagErrors.length > 0 && outcomes.length < reserveSlot) {
      const diagDetail = `Detected ${diagErrors.length} runtime error(s): ${diagErrors.join(" | ")}`;
      fileAutoDefect(
        `[Autonomous QA] Console/Network error after "${step.label}"`,
        "No console, uncaught page, or network errors after UI interaction",
        diagDetail,
        [...generatedSteps],
      );
      recordOutcome({
        stepId: `auto-diag-${outcomes.length + 1}`,
        action: "assert_text",
        label: `Runtime diagnostics check after ${step.label}`,
        toolUsed: diagTool!,
        status: "failed",
        durationMs: 1,
        detail: diagDetail,
        diagnostics: diagErrors,
      });
    }
  }

  if (captureScreenshots && screenshotTool && outcomes.length < cap) {
    await takeShot("Capture post-exploration screenshot");
  }

  const result: AppQaRunResult = maskDeep({
    runId,
    suiteId: `autonomous-${server.id}`,
    suiteName: `Autonomous Human QA (${server.name})`,
    serverId: server.id,
    ok: failed === 0 && flaky === 0,
    passed,
    failed,
    flaky,
    healed: healedCount,
    diagnosticsCount,
    durationMs: Date.now() - t0,
    defectIds,
    steps: outcomes,
    discoveredSelectors,
    generatedSteps,
  });
  deps.onProgress?.({ type: "done", result });
  return result;
}
