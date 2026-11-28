// SPIL REO — Target Application MCP & Autonomous Human-Like Selenium QA Engine.
// Connects to any running target app's MCP server (e.g. Tauri dev MCP port, Playwright MCP,
// or WebDriver/Selenium MCP), manages declarative Selenium-style test suites & UI selectors,
// runs step-by-step or autonomous human-like QA journeys, and records defects on failures.

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CompleteFn } from "../brain/client.ts";
import { upsertDefect } from "../defects/store.ts";
import { maskOutgoing } from "../mask/mask.ts";
import { callExternalMcpTool, listExternalMcpServers } from "../plugins/mcp-hub.ts";
import type { McpConnectFn } from "../plugins/mcp-hub.ts";
import { RunStopped } from "./full-qa-bridge.ts";
import { classifyRisk, parseSnapshot, RISK_RANK } from "./full-qa-types.ts";
import type { SnapEl } from "./full-qa-types.ts";
import { loadForbidden } from "./safety.ts";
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
}

export interface AppQaRunResult {
  runId: string;
  suiteId: string;
  suiteName: string;
  serverId: string;
  ok: boolean;
  passed: number;
  failed: number;
  durationMs: number;
  defectIds: string[];
  steps: AppQaStepOutcome[];
}

export interface AppQaProgressEvent {
  type: "start" | "step" | "done" | "error";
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
    };
    if (status === "passed") passed++;
    else if (status === "failed") {
      failed++;
      fileDefect(step, i, got.detail);
    }
    outcomes.push(out);
    deps.onProgress?.({ type: "step", index: i, total: suite.steps.length, outcome: out });
  }

  const result: AppQaRunResult = maskDeep({
    runId,
    suiteId: suite.id,
    suiteName: suite.name,
    serverId: server.id,
    ok: failed === 0 && !outcomes.some((o) => o.status === "flaky"),
    passed,
    failed,
    durationMs: Date.now() - t0,
    defectIds,
    steps: outcomes,
  });
  deps.onProgress?.({ type: "done", result });
  return result;
}

/**
 * Autonomously inspects the live UI snapshot of a Target App MCP server, plans human-like
 * button/control checks (optionally with an AI model), and executes a bounded exploration run.
 */
export async function autonomousAppMcpExplore(
  cfg: GuardConfig,
  opts: { serverId: string; goal?: string; maxSteps?: number; useModel?: boolean; completeFn?: CompleteFn },
  deps: { connectFn?: McpConnectFn; onProgress?: (ev: AppQaProgressEvent) => void } = {},
): Promise<AppQaRunResult> {
  const server = listExternalMcpServers(cfg.dataDir).find((s) => s.id === opts.serverId);
  if (!server) throw new Error(`Target MCP server "${opts.serverId}" not found.`);

  const snapshotTool = resolveTargetMcpTool(server.discoveredTools, "snapshot");
  const rawSnap = await callExternalMcpTool(cfg.dataDir, server.id, snapshotTool, {}, deps.connectFn);
  const snapText = extractTextFromMcpResult(rawSnap);

  let steps: AppQaStep[] = [];
  const cap = Math.min(10, Math.max(1, opts.maxSteps ?? 5));

  if (opts.useModel && opts.completeFn && snapText.trim()) {
    const masked = maskOutgoing(`${opts.goal || "Inspect visible buttons and UI controls safely"}\n\n${snapText.slice(0, 6000)}`);
    if (!masked.ok) throw new Error("Blocked outgoing UI snapshot by secret masking gate.");
    const reply = await opts.completeFn({
      role: "qa-autonomous",
      system: [
        "You are SPIL REO's autonomous QA agent. Given a target app's UI element snapshot, output a JSON array of safe read-only/UI-navigation AppQaStep objects (actions: click, assert_visible, assert_text, screenshot). Never output destructive delete/save ERP writes.",
      ],
      user: masked.text,
      maxTokens: 700,
    });
    try {
      const m = /\[[\s\S]*\]/.exec(reply.text);
      if (m) {
        const parsed = JSON.parse(m[0]) as AppQaStep[];
        if (Array.isArray(parsed)) steps = parsed.slice(0, cap);
      }
    } catch {
      /* fallback to deterministic heuristic steps */
    }
  }

  if (steps.length === 0) {
    // Deterministic fallback: find visible clickable/button testids or labels in snapshot text
    // Ordinary controls go first; ones that look like they save, send or end the session go last.
    const list = loadForbidden(cfg.root);
    const snap = parseSnapshot(rawSnap);
    const rank = (tid: string): number => RISK_RANK[classifyRisk(snap.elements.find((e) => e.testId === tid) ?? { tag: "button", testId: tid }, list).risk];
    const fromText = [...snapText.matchAll(/data-testid=["']([a-zA-Z0-9_.:-]+)["']/g)].map((m) => m[1]!);
    const structured = snap.legacy ? [] : snap.elements.flatMap((e) => (e.testId && /^[a-zA-Z0-9_.:-]+$/.test(e.testId) ? [e.testId] : []));
    const testIds = [...new Set([...structured, ...fromText])].sort((a, b) => rank(a) - rank(b)).slice(0, cap - 1);
    steps = testIds.map((tid, idx) => ({
      id: `auto-${idx + 1}`,
      action: "click" as const,
      label: `Click [data-testid="${tid}"]`,
      target: `[data-testid="${tid}"]`,
    }));
    steps.push({ id: `auto-shot`, action: "screenshot", label: "Capture post-exploration screenshot" });
  }

  return runAppMcpQaSuite(
    cfg,
    {
      suite: {
        name: `Autonomous Human QA (${server.name})`,
        description: opts.goal || "Autonomous UI inspection via Target App MCP",
        serverId: server.id,
        selectors: {},
        steps,
      },
      recordDefects: true,
    },
    deps,
  );
}
