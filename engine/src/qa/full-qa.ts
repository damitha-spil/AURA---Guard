// Full app QA: one multi-layer run of a named app, started only by an explicit request from the owner
// (the chat route or the QA Lab button). The engine drives it; no model gets a click tool. See
// docs/adr/002-full-qa-real-clicks.md. A layer that did not run is "skipped" or "blocked" with the
// reason, never "passed". One layer throwing does not stop the others.

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { upsertDefect } from "../defects/store.ts";
import { defaultConnect, listExternalMcpServers } from "../plugins/mcp-hub.ts";
import type { ExternalMcpServer, McpConnectFn } from "../plugins/mcp-hub.ts";
import { qeArchBoundaries, qeDeadCodeScan } from "../qe/tier0_suite.ts";
import type { GuardConfig } from "../types.ts";
import { qaK6SmokeLoad } from "./api_and_load.ts";
import { listAppQaSuites, runAppMcpQaSuite } from "./app-mcp-qa.ts";
import type { CuaClient, probeCuaDriver } from "./cua_client.ts";
import { secDependencyCves, secGitleaksHistory, secSemgrepScan } from "./devsecops_suite.ts";
import { openBridge, RunStopped } from "./full-qa-bridge.ts";
import type { Bridge } from "./full-qa-bridge.ts";
import { Explorer } from "./full-qa-explore.ts";
import type { ExploreOutcome, ExploreSink } from "./full-qa-explore.ts";
import { cdpAvailability, cuaLayer, deepCdpLayer, monkeyLayer, playwrightLayer, seleniumLayer, skippedLayer, toolReadiness } from "./full-qa-layers.ts";
import type { CdpContext, CdpSink, LayerResult } from "./full-qa-layers.ts";
import { saveFullQaRun } from "./full-qa-store.ts";
import type { A11yFinding, FullQaAction, FullQaEvent, FullQaFailure, FullQaPhase, FullQaResult, PhaseId, Snap } from "./full-qa-types.ts";
import { FULL_QA_NOTICE, isInteractive, isTextInput, elLabel } from "./full-qa-types.ts";
import { attachAura, probeCdp } from "./harness.ts";
import { maskDeep } from "./safe-out.ts";
import { isLocalUrl, loadForbidden } from "./safety.ts";
import type { ForbiddenList } from "./safety.ts";
import { qaAxeAudit } from "./visual_and_a11y.ts";

export type { FullQaEvent, FullQaResult } from "./full-qa-types.ts";

/** Actions and findings kept in a result, so a long run cannot grow without limit. */
export const MAX_KEPT_ACTIONS = 800;
export const MAX_KEPT_FINDINGS = 200;
/** Saved suites run per Full QA. */
export const MAX_SUITES = 20;
const MAX_PICTURE_BYTES = 8 * 1024 * 1024;

export const FULL_QA_PHASES: { id: PhaseId; title: string }[] = [
  { id: "connect", title: "Connect to the app" },
  { id: "explore", title: "UI exploration (DOM bridge)" },
  { id: "suites", title: "Saved Selenium-style suites" },
  { id: "monkey", title: "Seeded random walk" },
  { id: "playwright", title: "Playwright layout checks" },
  { id: "deep", title: "Deep browser checks (CDP)" },
  { id: "a11y", title: "Accessibility" },
  { id: "cua", title: "Native window checks (Cua)" },
  { id: "selenium", title: "Selenium WebDriver" },
  { id: "security", title: "Security and code quality" },
  { id: "api", title: "API and load smoke" },
];

export interface SecurityRunners {
  gitleaks: typeof secGitleaksHistory;
  dependencies: typeof secDependencyCves;
  semgrep: typeof secSemgrepScan;
  deadCode: typeof qeDeadCodeScan;
  boundaries: typeof qeArchBoundaries;
}

export interface FullQaDeps {
  connectFn?: McpConnectFn;
  attach?: typeof attachAura;
  probeCdp?: typeof probeCdp;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  env?: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
  probeCua?: typeof probeCuaDriver;
  cuaClient?: () => Promise<CuaClient>;
  suites?: typeof runAppMcpQaSuite;
  security?: SecurityRunners;
  apiLoad?: typeof qaK6SmokeLoad;
  selenium?: typeof seleniumLayer;
  playwright?: typeof playwrightLayer;
  deep?: typeof deepCdpLayer;
  /** Replace one whole layer (tests). */
  layers?: Partial<Record<PhaseId, () => Promise<LayerResult>>>;
}

export interface FullQaOptions {
  app: string;
  serverId?: string;
  apiUrl?: string;
  seed?: number;
  signal?: AbortSignal;
  onProgress?: (ev: FullQaEvent) => void;
}

export class FullQaBusy extends Error {
  constructor() {
    super("A Full QA run is already going. Wait for it to finish or stop it.");
    this.name = "FullQaBusy";
  }
}
let activeRun = false;
export const isFullQaRunning = (): boolean => activeRun;

const words = (s: string): string[] => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const matchesApp = (text: string, app: string): boolean => {
  const have = words(text);
  return words(app).every((w) => have.includes(w));
};
const isLoopbackUrl = (url: string): boolean => {
  try { return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname); } catch { return false; }
};
const howToConnect = (app: string): string =>
  `Start ${app} in dev mode, then in REO open QA Lab > Connect & Discover, save its local MCP address under a name containing "${app}", and ask again.`;

/** Connects to the saved, enabled, local HTTP MCP server of the named app that has ui_snapshot and ui_click. */
async function connectApp(cfg: GuardConfig, opts: FullQaOptions, connectFn: McpConnectFn): Promise<{ server: ExternalMcpServer; bridge: Bridge } | { reason: string }> {
  const all = listExternalMcpServers(cfg.dataDir).filter((s) => s.enabled && s.transport === "http");
  const named = opts.serverId ? all.filter((s) => s.id === opts.serverId) : all.filter((s) => matchesApp(`${s.name} ${s.id}`, opts.app));
  if (!named.length) return { reason: `No enabled HTTP MCP server is saved for "${opts.app}". ${howToConnect(opts.app)}` };
  const usable = (names: Iterable<string>): boolean => { const set = new Set(names); return set.has("ui_snapshot") && set.has("ui_click"); };
  // Servers that showed the UI tools last time come first; each one is probed again now.
  named.sort((a, b) => Number(usable(b.discoveredTools.map((t) => t.name))) - Number(usable(a.discoveredTools.map((t) => t.name))));
  const problems: string[] = [];
  for (const server of named) {
    if (!server.url || !isLoopbackUrl(server.url)) { problems.push(`${server.name}: its address is not on this computer, and Full QA only clicks in a local dev app.`); continue; }
    try {
      const bridge = await openBridge(server, connectFn, opts.signal);
      if (usable(bridge.tools)) {
        const live = { ...server, discoveredTools: [...bridge.tools].map((name) => ({ name, description: "" })) };
        return { server: live, bridge };
      }
      await bridge.close();
      problems.push(`${server.name}: it does not offer both ui_snapshot and ui_click.`);
    } catch (e) {
      if (e instanceof RunStopped) throw e;
      problems.push(`${server.name}: not reachable (${(e as Error).message.split("\n")[0]?.slice(0, 160)}).`);
    }
  }
  return { reason: `${problems.join(" ")} ${howToConnect(opts.app)}` };
}

export function snapshotA11y(snapshots: Map<string, Snap>): { findings: A11yFinding[]; checked: number } {
  const findings: A11yFinding[] = [];
  let checked = 0;
  for (const [route, snap] of snapshots) {
    const unnamed: string[] = [];
    const unlabelled: string[] = [];
    for (const e of snap.elements) {
      if (!isInteractive(e) || e.hidden) continue;
      checked++;
      if (isTextInput(e) || e.tag === "select") {
        if (e.labelled === false || (e.labelled === undefined && !e.ariaLabel && !e.name && !e.text)) unlabelled.push(elLabel(e));
      } else if (!e.ariaLabel && !e.name && !e.text) unnamed.push(e.testId ?? e.tag);
    }
    if (unnamed.length) findings.push({ route, rule: "control-name", detail: `${unnamed.length} control(s) have no name: ${unnamed.slice(0, 5).join(", ")}`, impact: "serious", source: "snapshot" });
    if (unlabelled.length) findings.push({ route, rule: "input-label", detail: `${unlabelled.length} input(s) have no label: ${unlabelled.slice(0, 5).join(", ")}`, impact: "serious", source: "snapshot" });
    if (snap.duplicateIds.length) findings.push({ route, rule: "duplicate-id", detail: `Duplicate ids: ${snap.duplicateIds.slice(0, 8).join(", ")}`, impact: "moderate", source: "snapshot" });
  }
  return { findings, checked };
}

/** Status a static check reports. "threw" is added by the layer when a check throws. */
export type ScanStatusLike = "measured" | "partial" | "not_measured";

/** One static check in the security layer, after it ran. */
export interface SecurityCheckOutcome {
  name: string;
  status: ScanStatusLike | "threw";
  bad: string[];
  note: string;
  unknownCount: number;
}

/**
 * Turn the security checks into a layer result. A check that did not measure, measured only partly, or
 * has advisories of unknown severity is skipped with its reason. It is never counted as passed.
 */
export function securityLayerResult(outcomes: readonly SecurityCheckOutcome[]): LayerResult {
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  const notes: string[] = [];
  const reasons: string[] = [];
  for (const o of outcomes) {
    if (o.note) notes.push(`${o.name}: ${o.note}`);
    if (o.bad.length > 0) {
      failed++;
      continue;
    }
    if (o.status === "measured" && o.unknownCount === 0) {
      passed++;
      continue;
    }
    skipped++;
    if (o.status === "threw") reasons.push(`${o.name}: could not run`);
    else if (o.status === "not_measured") reasons.push(`${o.name}: not measured`);
    else if (o.status === "partial") reasons.push(`${o.name}: partial`);
    if (o.status === "measured" && o.unknownCount > 0) reasons.push(`${o.name}: ${o.unknownCount} advisor${o.unknownCount === 1 ? "y" : "ies"} with unknown severity need review`);
  }
  if (failed > 0) return { status: "failed", passed, failed, skipped, notes };
  if (skipped > 0 || outcomes.length === 0) {
    const reason = outcomes.length === 0 ? "No scan could run." : `${skipped} check(s) not fully measured: ${reasons.join("; ")}`;
    return { status: "skipped", passed, failed, skipped, notes, reason };
  }
  return { status: "passed", passed, failed, skipped, notes };
}

export async function runFullAppQa(cfg: GuardConfig, opts: FullQaOptions, deps: FullQaDeps = {}): Promise<FullQaResult> {
  if (activeRun) throw new FullQaBusy();
  activeRun = true;
  try {
    return await run(cfg, opts, deps);
  } finally {
    activeRun = false;
  }
}

async function run(cfg: GuardConfig, opts: FullQaOptions, deps: FullQaDeps): Promise<FullQaResult> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const env = deps.env ?? process.env;
  const started = now();
  const runId = `fq-${Math.max(started, 0).toString(36).padStart(6, "0").slice(-12)}-${randomBytes(3).toString("hex")}`;
  const runDir = join(cfg.dataDir, "qa", "full", runId);
  const shotDir = join(runDir, "shots");
  const signal = opts.signal;
  const result: FullQaResult = {
    runId, app: opts.app, startedAt: new Date(started).toISOString(), finishedAt: "", durationMs: 0, verdict: "blocked", notice: FULL_QA_NOTICE,
    phases: [], totals: { passed: 0, failed: 0, skipped: 0, blocked: 0 }, actions: [], actionsDropped: 0, routes: [], coverage: { found: 0, clicked: 0, notReached: 0 },
    failures: [], flaky: [], hidden: [], a11y: [], security: [], riskyClicks: [], readiness: [], seed: opts.seed ?? randomBytes(4).readUInt32BE(0),
    screenshots: [], artifacts: [], defectIds: [], cancelled: false,
  };
  const emit = (ev: FullQaEvent): void => {
    // A broken progress listener must not break the run.
    try { opts.onProgress?.(maskDeep(ev)); } catch { /* ignore */ }
  };
  emit({ kind: "start", runId, app: opts.app, notice: FULL_QA_NOTICE, phases: FULL_QA_PHASES });

  let bridge: Bridge | null = null;
  let server: ExternalMcpServer | null = null;
  let explorer: Explorer | null = null;
  let explored: ExploreOutcome | null = null;
  let list: ForbiddenList | null = null;
  try { list = loadForbidden(cfg.root); } catch { /* ordering and flags fall back to the built-in words */ }
  let html: string | undefined;
  let axeRan = false;
  let begun = false;
  let seq = 0;
  let pictures = 0;

  const addAction = (a: Omit<FullQaAction, "seq">): void => {
    const action = { ...a, seq: ++seq };
    if (result.actions.length < MAX_KEPT_ACTIONS) result.actions.push(action);
    else result.actionsDropped++;
    emit({ kind: "action", action });
  };
  const addFailure = (f: Omit<FullQaFailure, "id">, record = true): void => {
    const failure: FullQaFailure = maskDeep({ ...f, id: `f${result.failures.length + 1}` });
    result.failures.push(failure);
    emit({ kind: "failure", failure });
    if (!record) return;
    try {
      const d = upsertDefect(cfg.dataDir, {
        title: `[Full QA] ${failure.title}`, appName: server?.name ?? opts.app, branch: "live-app", commitSha: "", testedBy: "REO Full QA", assignedTo: "",
        agentSource: failure.phase === "security" ? "security" : failure.phase === "api" ? "api" : "qa",
        severity: failure.severity, expected: failure.expected, actual: failure.actual, codeSuggestion: "",
        evidencePaths: failure.screenshot ? [failure.screenshot] : [], reproSteps: failure.reproSteps ?? [`Run Full QA on ${opts.app} (${failure.phase})`],
      });
      if (!result.defectIds.includes(d.id)) result.defectIds.push(d.id);
    } catch (e) {
      failure.actual += ` (the defect could not be saved: ${(e as Error).message.slice(0, 120)})`;
    }
  };
  const risky: ExploreSink["risky"] = (label, route, v, via) => {
    result.riskyClicks.push({ label, route, risk: v.risk, ...(v.reason ? { reason: v.reason } : {}), via });
  };
  const bridgePicture = async (): Promise<string | undefined> => {
    if (!bridge?.has("ui_screenshot")) return undefined;
    const r = await bridge.call("ui_screenshot", {});
    const img = (r.raw as { content?: { type?: string; data?: string; mimeType?: string }[] }).content?.find((c) => c.type === "image" && c.data);
    if (!img?.data || img.data.length > MAX_PICTURE_BYTES) return undefined;
    mkdirSync(shotDir, { recursive: true });
    const file = join(shotDir, `fail-${++pictures}.${img.mimeType === "image/jpeg" ? "jpg" : "png"}`);
    writeFileSync(file, Buffer.from(img.data, "base64"));
    result.screenshots.push(file);
    return file;
  };
  const sink: ExploreSink = { action: addAction, failure: addFailure, risky, route: (r) => emit({ kind: "route", route: r }), screenshot: bridgePicture };

  const noBridge = (): LayerResult => ({ status: "blocked", reason: "There is no connection to the app. See the first step." });

  const layerConnect = async (): Promise<LayerResult> => {
    const got = await connectApp(cfg, opts, deps.connectFn ?? defaultConnect);
    if ("reason" in got) return { status: "blocked", reason: got.reason };
    ({ server, bridge } = got);
    result.serverId = got.server.id;
    sink.waiting = (message) => emit({ kind: "waiting", message });
    explorer = new Explorer({ bridge: got.bridge, sink, list, signal, now, sleep });
    if (got.bridge.has("ui_begin_run")) {
      await got.bridge.call("ui_begin_run", { label: "REO Full QA", total: FULL_QA_PHASES.length });
      begun = true;
    }
    return { status: "passed", passed: 1, notes: [`Connected to "${got.server.name}" (${got.bridge.tools.size} tools).`] };
  };

  const layerExplore = async (): Promise<LayerResult> => {
    if (!explorer) return noBridge();
    const ex = explorer;
    try {
      explored = await ex.run();
    } finally {
      explored = ex.out;
      result.routes = ex.out.routes;
      result.hidden = ex.out.hidden;
      result.flaky.push(...ex.out.flaky);
    }
    const o = ex.out;
    const status = o.failed ? "failed" : o.passed ? "passed" : "skipped";
    return {
      status, passed: o.passed, failed: o.failed, skipped: o.skipped, notes: [...o.notes, ...(o.flaky.length ? [`${o.flaky.length} flaky action(s): not counted as passed.`] : [])],
      ...(status === "skipped" ? { reason: "No control could be used." } : {}),
    };
  };

  const layerSuites = async (): Promise<LayerResult> => {
    if (!bridge || !server) return noBridge();
    const b = bridge;
    const mine = listAppQaSuites(cfg.dataDir).filter((s) => s.serverId === server!.id).slice(0, MAX_SUITES);
    if (!mine.length) return skippedLayer("No saved suite uses this app's server. Build one in QA Lab > Target App MCP & Selenium.");
    let passed = 0, failed = 0, skipped = 0;
    const notes: string[] = [];
    for (const suite of mine) {
      if (signal?.aborted) throw new RunStopped("user");
      try {
        const r = await (deps.suites ?? runAppMcpQaSuite)(cfg, { suiteId: suite.id }, {
          call: async (tool, args) => (await b.call(tool, args)).raw,
          ...(signal ? { signal } : {}),
          onProgress: (ev) => {
            const o = ev.outcome;
            if (ev.type !== "step" || !o) return;
            addAction({ phase: "suites", kind: "check", route: suite.name, target: o.label, via: "bridge", status: o.status, durationMs: o.durationMs, detail: o.detail.slice(0, 220) });
            if (o.status === "failed") addFailure({ phase: "suites", title: `Suite "${suite.name}" fails at "${o.label}"`, route: suite.name, target: o.target ?? o.label, expected: `${o.action} succeeds`, actual: o.detail, severity: "high" }, false);
            if (o.status === "flaky") result.flaky.push(`${suite.name}: ${o.label}`);
            if (o.healed) notes.push(`Healed in "${suite.name}", step "${o.label}": suggested selector ${o.healed.to} instead of ${o.healed.from}. The saved suite was not changed.`);
          },
        });
        passed += r.passed;
        failed += r.failed;
        skipped += r.steps.filter((s) => s.status === "skipped").length;
        for (const id of r.defectIds) if (!result.defectIds.includes(id)) result.defectIds.push(id);
      } catch (e) {
        if (e instanceof RunStopped) throw e;
        failed++;
        notes.push(`Suite "${suite.name}" could not run: ${(e as Error).message.slice(0, 160)}`);
      }
    }
    return { status: failed ? "failed" : passed ? "passed" : "skipped", passed, failed, skipped, notes, ...(!failed && !passed ? { reason: "No suite step passed or failed." } : {}) };
  };

  const layerMonkey = async (): Promise<LayerResult> => {
    if (!explorer) return noBridge();
    return monkeyLayer(explorer, list ?? { names: [], selectors: [], keys: [], allowedHosts: [], allowedUploadDirs: [] }, result.seed, addFailure, sleep, signal);
  };

  const cdpSink: CdpSink = {
    failure: addFailure,
    screenshot: (p) => result.screenshots.push(p),
    artifact: (p) => result.artifacts.push(p),
    a11y: (f) => result.a11y.push(f),
    action: (kind, route, target, ok, detail) => addAction({ phase: kind === "viewport" ? "playwright" : "deep", kind, route, target, via: "cdp", status: ok ? "passed" : "failed", durationMs: 0, detail }),
  };
  /** Attaches over CDP for one layer. Detaching never closes the app. */
  const withCdp = async (fn: (c: CdpContext) => Promise<LayerResult>): Promise<LayerResult> => {
    if (!server) return noBridge();
    const cdp = await cdpAvailability(env, deps.probeCdp ?? probeCdp);
    if ("reason" in cdp) return skippedLayer(cdp.reason);
    let attached;
    try { attached = await (deps.attach ?? attachAura)(cdp.url); } catch (e) { return skippedLayer((e as Error).message); }
    try {
      const routes = result.routes.filter((r) => r.visited).map((r) => r.route);
      return await fn({ attached, list: list ?? loadForbidden(cfg.root), routes: routes.length ? routes : [""], coverage: result.routes, shotDir, dataDir: cfg.dataDir, runDir, sink: cdpSink, signal });
    } finally {
      await attached.detach().catch(() => {});
    }
  };
  const layerPlaywright = (): Promise<LayerResult> => withCdp(async (c) => {
    const r = await (deps.playwright ?? playwrightLayer)(c);
    html = r.html;
    return r;
  });
  const layerDeep = (): Promise<LayerResult> => withCdp(async (c) => {
    mkdirSync(runDir, { recursive: true });
    const r = await (deps.deep ?? deepCdpLayer)(c);
    axeRan = r.axeRan;
    return r;
  });

  const layerA11y = async (): Promise<LayerResult> => {
    const snaps = explored?.snapshots ?? new Map<string, Snap>();
    const own = snapshotA11y(snaps);
    result.a11y.push(...own.findings);
    const notes: string[] = [];
    if (axeRan) notes.push("axe-core ran in the live page.");
    else if (html) {
      const audit = await qaAxeAudit(cfg, { html, recordDefects: false });
      for (const v of audit.violations) result.a11y.push({ route: "(current page)", rule: v.id, detail: v.description, impact: v.impact, source: "html-audit" });
      notes.push("axe-core did not run; REO's own HTML rule check was used on one page.");
    } else notes.push("Only the snapshot checks ran: no page HTML or axe-core without CDP.");
    if (!snaps.size && !html && !axeRan) return skippedLayer("There was no snapshot or page HTML to check.");
    if (snaps.size && [...snaps.values()].every((s) => s.legacy)) notes.push("The older snapshot format has little accessibility data.");
    result.a11y.splice(MAX_KEPT_FINDINGS);
    const serious = result.a11y.filter((f) => f.impact === "serious" || f.impact === "critical");
    for (const f of serious) addFailure({ phase: "a11y", title: `Accessibility rule ${f.rule} fails on ${f.route || "the first screen"}`, route: f.route, target: f.rule, expected: "No serious accessibility problems", actual: f.detail, severity: f.impact === "critical" ? "high" : "medium" });
    return { status: serious.length ? "failed" : "passed", passed: serious.length ? 0 : 1, failed: serious.length, notes };
  };

  const layerCua = async (): Promise<LayerResult> => {
    if (!explorer) return noBridge();
    const ex = explorer;
    return cuaLayer(cfg, opts.app, shotDir, result.failures, () => ex.newErrors(), {
      screenshot: (p) => result.screenshots.push(p),
      risky: (label, route) => risky(label, route, { risk: "risky", reason: "native re-check of a failure" }, "cua"),
    }, { ...(deps.probeCua ? { probe: deps.probeCua } : {}), ...(deps.cuaClient ? { client: deps.cuaClient } : {}) });
  };

  const layerSelenium = async (): Promise<LayerResult> => {
    if (!server) return noBridge();
    const cdp = await cdpAvailability(env, deps.probeCdp ?? probeCdp);
    if ("reason" in cdp) return skippedLayer(cdp.reason);
    return (deps.selenium ?? seleniumLayer)(env, cdp.url);
  };

  const layerSecurity = async (): Promise<LayerResult> => {
    const repo = cfg.repos.find((r) => matchesApp(`${r.id} ${r.module ?? ""} ${r.sub ?? ""}`, opts.app) && existsSync(r.path));
    if (!repo) return skippedLayer(`No repo whose id contains "${opts.app}" is configured. Add it under Repositories.`);
    const s = deps.security ?? { gitleaks: secGitleaksHistory, dependencies: secDependencyCves, semgrep: secSemgrepScan, deadCode: qeDeadCodeScan, boundaries: qeArchBoundaries };
    const target = { repo: repo.id, targetDir: repo.path };
    const outcomes: SecurityCheckOutcome[] = [];
    const notes = [`Repo: ${repo.id}. Mutation testing is not part of Full QA.`];
    const tool = async (name: string, fn: () => Promise<{ bad: string[]; status: ScanStatusLike; note: string; unknownCount?: number }>): Promise<void> => {
      if (signal?.aborted) throw new RunStopped("user");
      try {
        const r = await fn();
        const outcome: SecurityCheckOutcome = { name, status: r.status, bad: r.bad, note: r.note, unknownCount: r.unknownCount ?? 0 };
        outcomes.push(outcome);
        if (!r.bad.length) return;
        for (const detail of r.bad.slice(0, 20)) result.security.push({ tool: name, severity: "high", detail });
        addFailure({ phase: "security", title: `${name} reports problems in ${repo.id}`, route: "", target: name, expected: "No high severity findings", actual: `${r.bad.length} finding(s). First: ${r.bad[0]}`, severity: "high" });
      } catch (e) {
        if (e instanceof RunStopped) throw e;
        outcomes.push({ name, status: "threw", bad: [], note: `could not run: ${(e as Error).message.slice(0, 160)}`, unknownCount: 0 });
      }
    };
    await tool("Secret history scan", async () => {
      const r = await s.gitleaks(cfg, target);
      return {
        bad: r.findings.map((f) => `${(f as { ruleId?: string; secretKind?: string; file?: string }).secretKind ?? (f as { ruleId?: string }).ruleId ?? "secret"} in ${(f as { file?: string }).file ?? "history"}`),
        status: r.status,
        note: `${r.commitsScanned} commits scanned. ${r.note}`,
      };
    });
    await tool("Dependency check", async () => {
      const r = await s.dependencies(cfg, { ...target, recordDefects: false });
      return {
        bad: r.vulnerabilities.filter((v) => /critical|high/i.test(v.severity)).map((v) => `${(v as { id?: string }).id ?? "CVE"} (${v.severity})`),
        status: r.status,
        note: `${r.lockfilesScanned} lockfiles, engine ${r.engine}. ${r.note}`,
        unknownCount: r.unknownCount,
      };
    });
    await tool("Static analysis", async () => {
      const r = await s.semgrep(cfg, { ...target, recordDefects: false });
      return {
        bad: r.findings.filter((f) => /critical|high|error/i.test(String((f as { severity?: string }).severity))).map((f) => { const x = f as { ruleId?: string; file?: string; line?: number }; return `${x.ruleId ?? "rule"} at ${x.file ?? "?"}:${x.line ?? 0}`; }),
        status: r.status,
        note: `${r.totalFindings} findings in all, engine ${r.engine}. ${r.note}`,
      };
    });
    await tool("Dead code", async () => {
      const r = await s.deadCode(cfg, target);
      return {
        bad: [],
        status: r.status,
        note: `${r.unusedFiles.length} unused files, ${r.unusedExports.length} unused exports, ${r.unusedDependencies.length} unused dependencies (information only). ${r.note}`,
      };
    });
    await tool("Architecture boundaries", async () => {
      const r = await s.boundaries(cfg, target);
      return {
        bad: [...r.boundaryViolations.map((v) => `${v.from} imports ${v.to} (${v.rule})`), ...r.circularDependencies.map((c) => `cycle: ${c.join(" > ")}`)],
        status: r.status,
        note: r.note,
      };
    });
    result.security.splice(MAX_KEPT_FINDINGS);
    const layer = securityLayerResult(outcomes);
    return { ...layer, notes: [...notes, ...layer.notes ?? []] };
  };

  const layerApi = async (): Promise<LayerResult> => {
    const url = opts.apiUrl ?? listAppQaSuites(cfg.dataDir).find((s) => s.serverId === result.serverId && s.appUrl)?.appUrl;
    if (!url) return skippedLayer("No local app address is configured. Set an app URL on a saved suite for this app.");
    if (!isLocalUrl(url, list ?? loadForbidden(cfg.root))) return skippedLayer("The configured app address is not local, so no load is sent to it.");
    const r = await (deps.apiLoad ?? qaK6SmokeLoad)(cfg, { url, vus: 2, durationSeconds: 2, ...(deps.fetchFn ? { fetchFn: deps.fetchFn } : {}) });
    const ok = r.budgetPassed && r.errorRatePct === 0;
    if (!ok) addFailure({ phase: "api", title: `Load smoke fails for ${url}`, route: "", target: url, expected: `p95 under ${r.p95BudgetMs} ms and no errors`, actual: `p95 ${r.latency.p95Ms} ms, errors ${r.errorRatePct}%`, severity: "medium" });
    return { status: ok ? "passed" : "failed", passed: ok ? 1 : 0, failed: ok ? 0 : 1, notes: [`${r.totalRequests} requests, p95 ${r.latency.p95Ms} ms.`] };
  };

  const layers: Record<PhaseId, () => Promise<LayerResult>> = {
    connect: layerConnect, explore: layerExplore, suites: layerSuites, monkey: layerMonkey, playwright: layerPlaywright, deep: layerDeep,
    a11y: layerA11y, cua: layerCua, selenium: layerSelenium, security: layerSecurity, api: layerApi, ...deps.layers,
  };

  try {
    for (const { id, title } of FULL_QA_PHASES) {
      const t0 = now();
      const phase: FullQaPhase = { id, title, status: "blocked", counts: { passed: 0, failed: 0, skipped: 0, blocked: 0 }, durationMs: 0 };
      if (result.cancelled || signal?.aborted) {
        result.cancelled = true;
        phase.reason = "The run was stopped before this layer.";
      } else {
        emit({ kind: "phase", phase, state: "running" });
        try {
          const r = await layers[id]();
          phase.status = r.status;
          if (r.reason) phase.reason = r.reason;
          if (r.notes?.length) phase.notes = r.notes.slice(0, 20);
          phase.counts = { passed: r.passed ?? 0, failed: r.failed ?? 0, skipped: r.skipped ?? 0, blocked: 0 };
        } catch (e) {
          if (e instanceof RunStopped || signal?.aborted) {
            result.cancelled = true;
            phase.reason = e instanceof RunStopped ? e.message : "The run was stopped.";
          } else {
            phase.status = "failed";
            phase.reason = `This layer stopped with an error: ${(e as Error).message.split("\n")[0]?.slice(0, 240)}`;
            phase.counts.failed = 1;
          }
        }
        // Counts of a layer that stopped part way still come from what it did.
        const partial = explored as ExploreOutcome | null;
        if (id === "explore" && partial && !phase.counts.passed && !phase.counts.failed) phase.counts = { passed: partial.passed, failed: partial.failed, skipped: partial.skipped, blocked: 0 };
      }
      if (phase.status === "skipped" && !phase.counts.skipped) phase.counts.skipped = 1;
      if (phase.status === "blocked") phase.counts.blocked = 1;
      phase.durationMs = now() - t0;
      result.phases.push(phase);
      emit({ kind: "phase", phase, state: "done" });
    }
    try { result.readiness = await toolReadiness(cfg, env, (bridge as Bridge | null)?.tools ?? null, deps.probeCua); } catch { /* the list is informational */ }
  } finally {
    const b = bridge as Bridge | null;
    if (b) {
      if (begun && b.has("ui_end_run")) {
        const sum = (k: "passed" | "failed"): number => result.phases.reduce((n, p) => n + p.counts[k], 0);
        await b.call("ui_end_run", { passed: sum("passed"), failed: sum("failed") }).catch(() => {});
      }
      await b.close();
    }
  }

  for (const p of result.phases) for (const k of ["passed", "failed", "skipped", "blocked"] as const) result.totals[k] += p.counts[k];
  result.coverage = result.routes.reduce((c, r) => ({ found: c.found + r.found, clicked: c.clicked + r.clicked, notReached: c.notReached + r.notReached.length }), { found: 0, clicked: 0, notReached: 0 });
  const connected = result.phases.find((p) => p.id === "connect")?.status === "passed";
  result.verdict = result.cancelled ? "cancelled"
    : result.phases.some((p) => p.status === "failed") ? "failed"
    : !connected ? "blocked"
    : result.flaky.length || result.phases.some((p) => p.status !== "passed" || p.counts.skipped > 0) ? "incomplete"
    : "passed";
  result.finishedAt = new Date(now()).toISOString();
  result.durationMs = now() - started;
  const safe = maskDeep(result);
  saveFullQaRun(cfg.dataDir, safe);
  emit({ kind: "done", result: safe });
  return safe;
}
