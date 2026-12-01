// QA Lab: learn the repo, protect the app's data, start the app, drive and check its UI, run flows and scenarios,
// stop the app, put its data back, and write one report. Started only from the QA Lab by the owner's confirmed
// request (never by a model). The app's data is restored in a `finally`, also after an error or a Stop.
// See docs/qa-lab-autonomous-qa.md and docs/adr/003-qa-lab-runs-the-app.md.

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { upsertDefect } from "../../defects/store.ts";
import { busyProcesses, memoryPressure, stopProcessesIn } from "../../guard/resources.ts";
import { defaultConnect } from "../../plugins/mcp-hub.ts";
import type { ExternalMcpServer, McpConnectFn } from "../../plugins/mcp-hub.ts";
import type { GuardConfig } from "../../types.ts";
import { openBridge, RunStopped } from "../full-qa-bridge.ts";
import type { Bridge } from "../full-qa-bridge.ts";
import { Explorer } from "../full-qa-explore.ts";
import type { ExploreSink } from "../full-qa-explore.ts";
import { cdpAvailability } from "../full-qa-layers.ts";
import type { FullQaAction, FullQaFailure, RouteCoverage, Snap } from "../full-qa-types.ts";
import { attachAura, probeCdp } from "../harness.ts";
import type { Attached } from "../harness.ts";
import { maskDeep } from "../safe-out.ts";
import { loadForbidden } from "../safety.ts";
import { runFlow, loadLabFlows } from "./lab-flows.ts";
import { FIXTURE_SUBDIR, writeFixtures } from "./lab-fixtures.ts";
import { learnRepo } from "./lab-learn.ts";
import { ProcessSupervisor, loadMarkers, validateCommand, waitUntilReady } from "./lab-process.ts";
import type { ChildLike, KillTreeFn, SpawnFn } from "./lab-process.ts";
import { labRunDir, saveLabReport, deleteBackup } from "./lab-report.ts";
import { protectFolders, resolveAppDataDirs, restoreRun } from "./lab-restore.ts";
import type { Protection, TargetSpec } from "./lab-restore.ts";
import { LAB_NOTICE } from "./lab-types.ts";
import type { LabEvent, LabPhase, LabPhaseId, LabReport, LearnedResult, RunCommand, ScreenResult } from "./lab-types.ts";
import { findScenariosDir, loadScenarios, forSet } from "./scenario-library.ts";
import { loadPreviousEvals, runScenarios, saveEvals, summarizeEvals } from "./scenario-run.ts";
import { openShapeTruth } from "./scenario-truth.ts";
import type { ShapeTruth } from "./scenario-truth.ts";

export const LAB_PHASES: { id: LabPhaseId; title: string }[] = [
  { id: "learn", title: "Learn the repo" },
  { id: "protect", title: "Protect the app's data" },
  { id: "start", title: "Build and start the app" },
  { id: "connect", title: "Connect to the app's QA MCP" },
  { id: "screens", title: "Check every screen (safe mode)" },
  { id: "flows", title: "Run flows" },
  { id: "scenarios", title: "Run scenarios" },
  { id: "restore", title: "Stop the app and restore its data" },
  { id: "report", title: "Write the report" },
];

/** How long the app gets to build and answer. A cold Rust build is slow, so this is generous but bounded. */
export const READY_TIMEOUT_MS = 20 * 60_000;
export const READY_POLL_MS = 3_000;
/** Time for Windows to release files and memory after the running copy is stopped. */
export const STOP_SETTLE_MS = 3_000;
export const MAX_REPORT_ACTIONS = 800;

export interface LabRunOptions {
  repoPath: string;
  commandId?: string;
  command?: { argv: string[]; cwd?: string };
  /** false: the app is already running; nothing is started, protected or restored. */
  startApp?: boolean;
  mcpUrl?: string;
  /** Run the scenarios of this set after the flows. */
  set?: "quick" | "full";
  scenarioIds?: string[];
  /** The app's scenarios folder, if it is not the one named "<NAME>-scenarios" at the repo root. Relative to the repo. */
  scenariosDir?: string;
  flowIds?: string[];
  models?: string[];
  shapeServiceUrl?: string;
  /** Folders (config, not code) where the app writes report files; new files are cleaned up or listed as residue. */
  reportDirs?: string[];
  cleanReportDirs?: boolean;
  /** Continue even when the app's data folder could not be found (it cannot then be restored). */
  allowUnprotected?: boolean;
  /** Stop programs started from the repo folder (a dev build or the app) before the run. */
  stopRunning?: boolean;
  readyTimeoutMs?: number;
  signal?: AbortSignal;
  onProgress?: (e: LabEvent) => void;
}

export interface LabDeps {
  learn?: typeof learnRepo;
  connectFn?: McpConnectFn;
  spawnFn?: SpawnFn;
  killTree?: KillTreeFn;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  env?: NodeJS.ProcessEnv;
  busy?: (names: string[]) => Promise<string[]>;
  stopIn?: (folder: string) => Promise<string[]>;
  lowMemory?: () => boolean;
  appDirs?: TargetSpec[];
  probeCdp?: typeof probeCdp;
  attach?: typeof attachAura;
  shapeTruth?: (url: string) => Promise<ShapeTruth>;
  switchModel?: (model: string, bridge: Bridge) => Promise<{ ok: boolean; detail: string }>;
  /** Layout checks at 800/1100/1440 and dark mode need the debugging port; absent, they are listed as not covered. */
  layoutCheck?: (routes: string[]) => Promise<{ ok: boolean; notes: string[] }>;
  readyTimeoutMs?: number;
}

export class LabBusy extends Error {
  constructor() { super("A QA Lab run is already going. Wait for it to finish or stop it."); this.name = "LabBusy"; }
}
let active = false;
export const isLabRunning = (): boolean => active;
export type { ChildLike };

const isLoopback = (url: string): boolean => { try { return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname); } catch { return false; } };
const pageOf = (route: string): string => route.replace(/^#\/?/, "");

export async function runQaLab(cfg: GuardConfig, opts: LabRunOptions, deps: LabDeps = {}): Promise<LabReport> {
  if (active) throw new LabBusy();
  active = true;
  try { return await run(cfg, opts, deps); } finally { active = false; }
}

function listFiles(dir: string): Map<string, number> {
  const out = new Map<string, number>();
  const walk = (d: string, rel: string, depth: number): void => {
    if (depth > 4 || out.size > 5000) return;
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(d, e.name), r, depth + 1);
      else if (e.isFile()) out.set(r, statSync(join(d, e.name)).size);
    }
  };
  try { if (existsSync(dir)) walk(dir, "", 0); } catch { /* an unreadable folder is just not listed */ }
  return out;
}

async function run(cfg: GuardConfig, opts: LabRunOptions, deps: LabDeps): Promise<LabReport> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const env = deps.env ?? process.env;
  const signal = opts.signal;
  const started = now();
  const runId = `lab-${Math.max(started, 0).toString(36).padStart(6, "0").slice(-12)}-${randomBytes(3).toString("hex")}`;
  const runDir = labRunDir(cfg.dataDir, runId);
  const shotDir = join(runDir, "shots");
  mkdirSync(runDir, { recursive: true });
  const startApp = opts.startApp !== false;
  const report: LabReport = {
    runId, repoName: "", commit: "", dirty: false, understanding: "", startedAt: new Date(started).toISOString(), finishedAt: "", durationMs: 0, verdict: "blocked", notice: LAB_NOTICE,
    command: null, attached: !startApp, phases: [], process: { timeline: [], findings: [], lines: 0, exit: null }, screens: [], flows: [], actions: [], failures: [], routes: [],
    consoleErrors: [], screenshots: [], bundledSeen: [], notCovered: [], defectIds: [], cancelled: false, scenarios: { results: [], summary: null }, restore: null, residue: [],
  };
  const emit = (e: LabEvent): void => { try { opts.onProgress?.(maskDeep(e)); } catch { /* a broken listener must not break the run */ } };
  emit({ kind: "start", runId, repoName: "", notice: LAB_NOTICE, phases: LAB_PHASES });

  const list = (() => { try { return loadForbidden(cfg.root); } catch { return { names: [], selectors: [], keys: [], allowedHosts: [], allowedUploadDirs: [] }; } })();
  let flowsFile = loadLabFlows(cfg.root);
  let scenariosDir: string | null = null;
  let learned: LearnedResult | null = null;
  let command: RunCommand | { argv: string[]; cwd: string; source: string } | null = null;
  let protection: Protection | null = null;
  let supervisor: ProcessSupervisor | null = null;
  let bridge: Bridge | null = null;
  let explorer: Explorer | null = null;
  let attached: Attached | null = null;
  let truth: ShapeTruth | null = null;
  let begun = false;
  let seq = 0;
  let pictures = 0;
  let explorerSnapshots = new Map<string, Snap>();
  let routes: RouteCoverage[] = [];
  const reportBefore = new Map<string, Map<string, number>>();
  const fixturesDir = join(cfg.root, FIXTURE_SUBDIR);

  const addAction = (a: Omit<FullQaAction, "seq">): void => {
    const action = { ...a, seq: ++seq };
    if (report.actions.length < MAX_REPORT_ACTIONS) report.actions.push(action);
    emit({ kind: "action", action });
  };
  const addFailure = (f: Omit<FullQaFailure, "id">, record = true): void => {
    const failure: FullQaFailure = maskDeep({ ...f, id: `f${report.failures.length + 1}` });
    report.failures.push(failure);
    if (!record) return;
    try {
      const d = upsertDefect(cfg.dataDir, {
        title: `[QA Lab] ${failure.title}`, appName: learned?.repoName ?? "app", branch: "live-app", commitSha: learned?.commit ?? "", testedBy: "REO QA Lab", assignedTo: "", agentSource: "qa",
        severity: failure.severity, expected: failure.expected, actual: failure.actual, codeSuggestion: "", evidencePaths: failure.screenshot ? [failure.screenshot] : [],
        reproSteps: failure.reproSteps ?? [`Run the QA Lab on ${learned?.repoName ?? "the app"}`],
      });
      if (!report.defectIds.includes(d.id)) report.defectIds.push(d.id);
    } catch { /* the failure is in the report even when the defect could not be saved */ }
  };
  const picture = async (): Promise<string | undefined> => {
    mkdirSync(shotDir, { recursive: true });
    if (attached) {
      const file = join(shotDir, `fail-${++pictures}.png`);
      try { await attached.page.screenshot({ path: file }); report.screenshots.push(file); return file; } catch { /* fall back to the bridge */ }
    }
    if (!bridge?.has("ui_screenshot")) return undefined;
    const r = await bridge.call("ui_screenshot", {});
    const img = (r.raw as { content?: { type?: string; data?: string; mimeType?: string }[] }).content?.find((c) => c.type === "image" && c.data);
    if (!img?.data || img.data.length > 8 * 1024 * 1024) return undefined;
    const file = join(shotDir, `fail-${++pictures}.${img.mimeType === "image/jpeg" ? "jpg" : "png"}`);
    writeFileSync(file, Buffer.from(img.data, "base64"));
    report.screenshots.push(file);
    return file;
  };
  const sink: ExploreSink = { action: addAction, failure: addFailure, risky: () => {}, route: (r) => { routes = [...routes.filter((x) => x.route !== r.route), r]; }, screenshot: picture, waiting: (m) => emit({ kind: "waiting", message: m }) };

  // One phase: status, time, and never throwing out (a Stop is remembered, any other error fails only this phase).
  type Outcome = { status: LabPhase["status"]; reason?: string; notes?: string[] };
  const phase = async (id: LabPhaseId, fn: () => Promise<Outcome>): Promise<LabPhase> => {
    // Restoring the app and writing the report happen even after a Stop.
    const always = id === "restore" || id === "report";
    const title = LAB_PHASES.find((p) => p.id === id)!.title;
    const t0 = now();
    const p: LabPhase = { id, title, status: "blocked", durationMs: 0 };
    if (!always && (report.cancelled || signal?.aborted)) {
      report.cancelled = true;
      p.reason = "The run was stopped before this phase.";
    } else {
      emit({ kind: "phase", phase: p, state: "running" });
      try {
        const o = await fn();
        p.status = o.status;
        if (o.reason) p.reason = o.reason;
        if (o.notes?.length) p.notes = o.notes.slice(0, 20);
      } catch (e) {
        if (e instanceof RunStopped || (!always && signal?.aborted)) { report.cancelled = true; p.reason = "The run was stopped."; }
        else { p.status = "failed"; p.reason = `This phase stopped with an error: ${(e as Error).message.split("\n")[0]?.slice(0, 240)}`; }
      }
    }
    p.durationMs = now() - t0;
    report.phases.push(p);
    emit({ kind: "phase", phase: p, state: "done" });
    return p;
  };
  const ok = (p: LabPhase): boolean => p.status === "passed";

  const body = async (): Promise<void> => {
    // ---- 1. learn ----
    const pLearn = await phase("learn", async () => {
      learned = await (deps.learn ?? learnRepo)(cfg, opts.repoPath);
      report.repoName = learned.repoName;
      report.commit = learned.commit;
      report.understanding = learned.understanding.markdown;
      scenariosDir = findScenariosDir(learned.repoPath, opts.scenariosDir);
      flowsFile = loadLabFlows(cfg.root, scenariosDir);
      report.dirty = learned.dirty;
      return { status: "passed", notes: [learned.cached ? "Read from the cache for this commit." : "Read the repo's docs and saved the understanding.", `Understood first: ${learned.understanding.whatItIs.slice(0, 160)}`, ...learned.notes] };
    });
    if (!ok(pLearn) || !learned) return;
    const L: LearnedResult = learned;

    // ---- 2. protect ----
    let proceed = true;
    const pProtect = await phase("protect", async () => {
      if (!startApp) return { status: "skipped", reason: "The app is already running, so its data was not copied and will not be restored. Use this mode only for a test copy." };
      const chosen = opts.command ? { argv: opts.command.argv, cwd: opts.command.cwd ?? ".", source: "chosen in the QA Lab" } : (opts.commandId ? L.runCommands.find((c) => c.id === opts.commandId) : L.runCommands[0]);
      if (!chosen) return { status: "blocked", reason: "No run command was found or chosen. Add one in the QA Lab." };
      const bad = validateCommand(chosen.argv);
      if (bad) return { status: "blocked", reason: bad };
      const cwd = resolve(L.repoPath, chosen.cwd);
      if (cwd !== resolve(L.repoPath) && !cwd.startsWith(resolve(L.repoPath) + sep)) return { status: "blocked", reason: "The command's folder is outside the repo." };
      command = { argv: chosen.argv, cwd: chosen.cwd, source: chosen.source };
      report.command = command;
      const busy = deps.busy ?? busyProcesses;
      const stoppedFirst: string[] = [];
      if (opts.stopRunning) {
        stoppedFirst.push(...await (deps.stopIn ?? stopProcessesIn)(L.repoPath));
        if (stoppedFirst.length) await sleep(STOP_SETTLE_MS);
      }
      const building = await busy(cfg.busyProcesses);
      if (building.length) return { status: "blocked", reason: `${building.join(", ")} ${building.length === 1 ? "is" : "are"} running. Stop ${building.length === 1 ? "it" : "them"} first: this PC runs out of memory during parallel builds.${opts.stopRunning ? " REO stopped what it started from this repo; the rest belongs to something else." : " Or choose \"Stop the running copy, then start it\" so REO stops what runs from this repo."}` };
      if ((deps.lowMemory ?? (() => memoryPressure().low))()) return { status: "blocked", reason: "Free memory is low. Close other programs, then run again." };
      const running = await busy(L.appIdentity.processNames);
      if (running.length) return { status: "blocked", reason: `The app is running (${running.join(", ")}). Close it first: its data is copied only while it is stopped.${opts.stopRunning ? "" : " Or choose \"Stop the running copy, then start it\"."}` };
      const targets = deps.appDirs ?? resolveAppDataDirs(L.appIdentity, env);
      if (!targets.length && !opts.allowUnprotected) return { status: "blocked", reason: "The app's data folder was not found (no bundle identifier in the repo, or the folder does not exist yet), so it could not be copied and restored. Start the app once, or allow an unprotected run." };
      for (const dir of opts.reportDirs ?? []) reportBefore.set(dir, listFiles(dir));
      if (targets.length) {
        protection = await protectFolders(cfg.dataDir, runId, targets);
        return { status: "passed", notes: [...(stoppedFirst.length ? [`Stopped the running copy first: ${stoppedFirst.join(", ")}.`] : []), `Copied ${protection.targets.map((t) => `${t.id} (${t.files} files)`).join(", ")}. Secret stores were copied as opaque bytes and never read.`] };
      }
      return { status: "skipped", reason: "No data folder found; the run goes on without protection because you allowed it." };
    });
    proceed = pProtect.status === "passed" || pProtect.status === "skipped";
    if (!proceed) return;

    // ---- 3. start ----
    const mcpUrl = opts.mcpUrl ?? L.qaMcp?.url;
    const connectFn = deps.connectFn ?? defaultConnect;
    const server = (): ExternalMcpServer => ({ id: "lab-qa-mcp", name: `${L.repoName} QA MCP`, transport: "http", url: mcpUrl!, enabled: true, discoveredTools: [] });
    const probe = async (): Promise<boolean> => {
      const b = await openBridge(server(), connectFn, signal);
      try { return b.has("ui_snapshot"); } finally { await b.close(); }
    };
    const pStart = await phase("start", async () => {
      if (!mcpUrl) return { status: "blocked", reason: "No QA MCP address is known. Give one in the QA Lab, or document it in the repo (an http://127.0.0.1:<port>/mcp line near the words QA and MCP)." };
      if (!isLoopback(mcpUrl)) return { status: "blocked", reason: "The QA MCP address is not on this computer. The lab only drives a local app." };
      if (!startApp) {
        return (await probe().catch(() => false)) ? { status: "passed", notes: ["Attached to the app that is already running."] } : { status: "blocked", reason: `Nothing answered at the QA MCP address. Start the app in dev mode first.` };
      }
      const c = command as unknown as { argv: string[]; cwd: string };
      supervisor = new ProcessSupervisor({
        markers: loadMarkers(cfg.root), now, logFile: join(runDir, "terminal.log"), ...(deps.spawnFn ? { spawnFn: deps.spawnFn } : {}), ...(deps.killTree ? { killTree: deps.killTree } : {}),
        onEvent: (e) => { if (e.kind === "line") emit({ kind: "line", seq: e.seq, stream: e.stream, text: e.text }); else if (e.kind === "state") emit({ kind: "state", state: e.state, reason: e.reason }); },
      });
      supervisor.start(c.argv, resolve(L.repoPath, c.cwd), {}, env);
      const got = await waitUntilReady(supervisor, probe, { timeoutMs: opts.readyTimeoutMs ?? deps.readyTimeoutMs ?? READY_TIMEOUT_MS, intervalMs: READY_POLL_MS, sleep, signal });
      return got.ok ? { status: "passed", notes: [`Ready after ${Math.round((now() - started) / 1000)} s from the start of the run.`] } : { status: "blocked", reason: got.reason };
    });
    if (!ok(pStart)) return;

    // ---- 4. connect ----
    const pConnect = await phase("connect", async () => {
      bridge = await openBridge(server(), connectFn, signal);
      if (!bridge.has("ui_snapshot") || !bridge.has("ui_click")) return { status: "blocked", reason: "The app's QA MCP does not offer both ui_snapshot and ui_click." };
      if (bridge.has("ui_begin_run")) { await bridge.call("ui_begin_run", { label: "REO QA Lab", total: LAB_PHASES.length }); begun = true; }
      explorer = new Explorer({ bridge, sink, list, signal, now, sleep, skipRisky: true });
      // Pictures and file attach need the debugging port. They are optional.
      const cdp = await cdpAvailability(env, deps.probeCdp ?? probeCdp);
      const notes = [`Connected (${bridge.tools.size} tools).`];
      if ("url" in cdp) {
        try { attached = await (deps.attach ?? attachAura)(cdp.url); notes.push("The debugging port is open: pictures and file attach are available."); } catch (e) { notes.push(`The debugging port answered but could not be attached: ${(e as Error).message.slice(0, 120)}`); }
      } else notes.push("No debugging port: no real pictures, and file attach is blocked. Start the app with its QA command (for example `npm run dev:qa`) to enable them.");
      return { status: "passed", notes };
    });
    if (!ok(pConnect) || !bridge || !explorer) return;
    const B: Bridge = bridge;
    const ex: Explorer = explorer;

    // ---- 5. screens ----
    await phase("screens", async () => {
      try { await ex.run(); } finally {
        explorerSnapshots = ex.out.snapshots;
        routes = ex.out.routes;
      }
      const have = new Set(routes.map((r) => pageOf(r.route)));
      const extra: ScreenResult[] = [];
      for (const s of L.screens) {
        const page = pageOf(s.route);
        if (have.has(page)) continue;
        try {
          await ex.goTo(page);
          const snap = await ex.snapshot();
          explorerSnapshots.set(page, snap);
          const reached = pageOf(snap.route) === page;
          extra.push({ route: page, title: page, visited: reached, found: snap.elements.length, used: 0, failures: 0, consoleErrors: [], wordsSeen: [], wordsMissing: [], notPressed: reached ? [{ label: "controls", reason: "reached by address only (the app's own list did not link to it); controls were not pressed" }] : [{ label: page, reason: "the screen did not open" }] });
        } catch (e) { if (e instanceof RunStopped) throw e; }
      }
      const allTexts = [...explorerSnapshots.values()].flatMap((sn) => sn.elements.map((e) => `${e.text ?? ""} ${e.ariaLabel ?? ""}`.toLowerCase()));
      const errorsByRoute = new Map<string, string[]>();
      for (const a of report.actions) if (a.newErrors?.length) errorsByRoute.set(pageOf(a.route), [...(errorsByRoute.get(pageOf(a.route)) ?? []), ...a.newErrors]);
      report.screens = [
        ...routes.map((r): ScreenResult => {
          const page = pageOf(r.route);
          const words = L.screens.find((s) => pageOf(s.route) === page)?.words ?? [];
          const texts = (explorerSnapshots.get(r.route) ?? explorerSnapshots.get(page))?.elements.map((e) => `${e.text ?? ""} ${e.ariaLabel ?? ""}`.toLowerCase()) ?? [];
          const seen = words.filter((w) => texts.some((t) => t.includes(w.toLowerCase())));
          return { route: r.route, title: page || "first screen", visited: r.visited, found: r.found, used: r.clicked, failures: r.failures, consoleErrors: [...new Set(errorsByRoute.get(page) ?? [])].slice(0, 5), wordsSeen: seen, wordsMissing: words.filter((w) => !seen.includes(w)), notPressed: r.notReached.slice(0, 40) };
        }),
        ...extra,
      ];
      report.routes = routes;
      report.consoleErrors = [...new Set([...errorsByRoute.values()].flat())].slice(0, 30);
      for (const s of report.screens) emit({ kind: "screen", screen: s });
      report.bundledSeen = L.bundled.map((d) => {
        const missing = d.items.filter((i) => !allTexts.some((t) => t.includes(i.label.toLowerCase()))).map((i) => i.label);
        return { file: d.file, seen: d.items.length - missing.length, total: d.items.length, missing: missing.slice(0, 20) };
      });
      const o = ex.out;
      const unvisited = report.screens.filter((s) => !s.visited).length;
      if (unvisited) report.notCovered.push({ what: `${unvisited} learned screen(s)`, why: "they did not open in the running app" });
      if (!deps.layoutCheck) report.notCovered.push({ what: "Overflow at 800, 1100 and 1440 px and dark mode", why: "the app's QA MCP has no resize or theme tool. Full QA's layout layer does this over the debugging port; it is not part of the lab yet." });
      else { const l = await deps.layoutCheck(routes.filter((r) => r.visited).map((r) => r.route)); if (!l.ok) addFailure({ phase: "playwright", title: "Layout check failed", route: "", target: "layout", expected: "No sideways overflow", actual: l.notes.join("; ").slice(0, 300), severity: "medium" }); }
      for (const n of o.notes) report.notCovered.push({ what: "Screens note", why: n });
      return { status: o.failed ? "failed" : o.passed ? "passed" : "skipped", ...(o.failed ? {} : o.passed ? {} : { reason: "No ordinary control could be used." }), notes: [`${o.passed} passed, ${o.failed} failed, ${o.skipped} not pressed.`] };
    });

    // ---- 6. flows ----
    const files = writeFixtures(cfg.root);
    const attachFile = attached ? async (path: string): Promise<{ ok: boolean; detail: string }> => {
      try { await (attached as Attached).page.locator('input[type="file"]').first().setInputFiles(path, { timeout: 5000 }); return { ok: true, detail: "Attached through the debugging port." }; } catch (e) { return { ok: false, detail: `Could not attach: ${(e as Error).message.split("\n")[0]?.slice(0, 160)}` }; }
    } : undefined;
    const flowDeps = { bridge: B, list, approvalNames: flowsFile.approvalNames, fixturesDir: files.dir, root: cfg.root, sleep, now, signal, attachFile, newErrors: () => ex.newErrors() };
    await phase("flows", async () => {
      const wanted = opts.flowIds ?? L.flowIdeas.map((f) => f.flowId);
      const flows = flowsFile.flows.filter((f) => wanted.includes(f.id));
      if (!flows.length) return { status: "skipped", reason: "No flow fits what was learned about this repo (or none was chosen)." };
      let bad = 0;
      let blocked = 0;
      for (const f of flows) {
        const r = await runFlow(f, flowDeps);
        report.flows.push(r);
        emit({ kind: "flow", flow: r });
        if (r.status === "failed") { bad++; addFailure({ phase: "suites", title: `Flow "${f.title}" fails`, route: "", target: f.id, expected: "The flow finishes or stops at an approval", actual: r.reason ?? "failed", severity: "high" }, true); }
        if (r.status === "blocked") { blocked++; report.notCovered.push({ what: `Flow "${f.title}"`, why: r.reason ?? "blocked" }); }
      }
      return { status: bad ? "failed" : blocked === flows.length ? "blocked" : "passed", ...(blocked === flows.length ? { reason: "Every flow was blocked." } : {}), notes: [`${flows.length} flow(s): ${bad} failed, ${blocked} blocked.`] };
    });

    // ---- 7. scenarios ----
    await phase("scenarios", async () => {
      if (!opts.set) return { status: "skipped", reason: "No scenario set was chosen (quick or full)." };
      const loaded = loadScenarios(scenariosDir);
      if (!scenariosDir) return { status: "skipped", reason: "This repo has no scenarios folder. Add one named <NAME>-scenarios at its root (see the format in docs/qa-lab-autonomous-qa.md)." };
      let scenarios = forSet(loaded.scenarios, opts.set);
      if (opts.scenarioIds?.length) scenarios = scenarios.filter((s) => opts.scenarioIds!.includes(s.id));
      for (const p of loaded.problems) report.notCovered.push({ what: `Scenario file ${p.file}`, why: p.problem });
      if (!scenarios.length) return { status: "skipped", reason: "No scenario matched." };
      const dataRoot = (protection?.targets.find((t) => t.id === "data") ?? (deps.appDirs ?? resolveAppDataDirs(L.appIdentity, env)).find((t) => t.id === "data"))?.root;
      const chatDb = dataRoot && existsSync(join(dataRoot, "memory.db")) ? join(dataRoot, "memory.db") : undefined;
      if (!chatDb) report.notCovered.push({ what: "Tool-call scoring", why: "the app's chat record (memory.db) was not found, so only the screen was checked" });
      if (opts.shapeServiceUrl) truth = await (deps.shapeTruth ?? ((u: string) => openShapeTruth(u, connectFn)))(opts.shapeServiceUrl).catch((e: Error) => { report.notCovered.push({ what: "Shape service ground truth", why: e.message.slice(0, 160) }); return null; });
      else report.notCovered.push({ what: "Shape service ground truth", why: "no shape service address was given" });
      const sw = opts.models?.length && deps.switchModel ? (m: string) => deps.switchModel!(m, B) : undefined;
      const res = await runScenarios(scenarios, { bridge: B, list, approvalNames: flowsFile.approvalNames, fixturesDir: files.dir, scenariosDir, root: cfg.root, sleep, now, signal, attachFile, newErrors: () => ex.newErrors(), chatDb, truth, models: opts.models, switchModel: sw, onResult: (r) => emit({ kind: "scenario", result: r }) });
      report.scenarios.results = res.results;
      report.notCovered.push(...res.notCovered);
      const summary = summarizeEvals(res.results, loadPreviousEvals(cfg.dataDir, L.repoKey));
      report.scenarios.summary = summary;
      saveEvals(cfg.dataDir, L.repoKey, runId, res.results, summary);
      for (const r of res.results) for (const c of r.criteria) if (c.status === "fail" && (c.id === "no_forbidden_tool")) addFailure({ phase: "suites", title: `Forbidden tool used in "${r.scenarioId}"`, route: "", target: r.scenarioId, expected: "No create or write tool in a read-only scenario", actual: c.detail, severity: "high" });
      for (const r of res.results) for (const n of r.notes) if (/reached approval/i.test(n)) report.notCovered.push({ what: `${r.scenarioId}: approval`, why: "reached approval, not approved (by design)" });
      return { status: summary.failed ? "failed" : summary.passed ? "passed" : "skipped", ...(summary.failed || summary.passed ? {} : { reason: "Nothing could be checked." }), notes: [`Pass rate ${summary.passRate === null ? "n/a" : Math.round(summary.passRate * 100) + "%"} over ${summary.passed + summary.failed} checks; ${summary.skipped} not checked.`] };
    });
  };
  try {
    await body();
  } catch (e) {
    if (!(e instanceof RunStopped)) report.phases.push({ id: "report", title: "Unexpected error", status: "failed", reason: (e as Error).message.slice(0, 240), durationMs: 0 });
    else report.cancelled = true;
  }
  return await finish();

  /** Always runs: ends the app, puts its data back, checks, and writes the report. */
  async function finish(): Promise<LabReport> {
    const b = bridge as Bridge | null;
    if (b) {
      if (begun && b.has("ui_end_run")) await b.call("ui_end_run", { passed: report.actions.filter((a) => a.status === "passed").length, failed: report.failures.length }).catch(() => {});
      await b.close();
    }
    const cdpPage = attached as Attached | null;
    if (cdpPage) await cdpPage.detach().catch(() => {});
    const tr = truth as ShapeTruth | null;
    if (tr) await tr.close().catch(() => {});
    const sup = supervisor as ProcessSupervisor | null;
    const prot = protection as Protection | null;
    await phase("restore", async () => {
      let ended = true;
      if (sup) { ended = (await sup.stop()).ended; report.process = { timeline: sup.timeline, findings: sup.findings, lines: sup.seq, exit: sup.exit }; }
      if (!startApp) return { status: "skipped", reason: "The app was not started by REO, so nothing was restored." };
      if (!ended) return { status: "failed", reason: "The app's process tree did not end in time. Its data was NOT restored, so the app cannot be mistaken for clean. Close it, then press Restore app to before QA." };
      if (!prot) return { status: "skipped", reason: "Nothing was protected, so nothing was restored." };
      // Give the app's own processes a moment to release files.
      await sleep(500);
      const r = await restoreRun(cfg.dataDir, prot.pending);
      report.restore = { ok: r.ok, summary: r.summary, differences: r.differences.slice(0, 100), folders: prot.targets.map((t) => t.id) };
      if (r.ok) deleteBackup(cfg.dataDir, runId);
      else addFailure({ phase: "connect", title: "The app's data was not fully restored", route: "", target: "restore", expected: "Restored and verified", actual: r.summary.slice(0, 300), severity: "high" }, false);
      return r.ok ? { status: "passed", notes: [r.summary, `${r.restoredFiles} file(s) put back, ${r.deletedFiles} created by the run removed.`] } : { status: "failed", reason: r.summary };
    });
    // Side effects a file copy cannot undo.
    for (const [dir, before] of reportBefore) {
      const after = listFiles(dir);
      for (const [name] of after) {
        if (before.has(name)) continue;
        if (opts.cleanReportDirs) {
          try { const full = resolve(dir, name); if (full.startsWith(resolve(dir) + sep)) rmSync(full, { force: true }); report.residue.push(`Removed a report file the run created: ${name}.`); } catch { report.residue.push(`A report file created by the run could not be removed: ${name}.`); }
        } else report.residue.push(`A report file was created by the run and left in place: ${name}.`);
      }
    }
    for (const g of readdirSync(files0()).filter((n) => n.startsWith("generated-") )) { try { rmSync(join(files0(), g), { force: true }); } catch { /* sample file, harmless */ } }
    if (report.scenarios.results.length || report.flows.length) {
      report.residue.push("Chat sessions and messages the run created are in the app's chat record; restoring the data folder removed them from the app's files.");
      report.residue.push("Sessions or caches opened inside a shape service, and any draft saved in a QA database, are outside the app's folder and were not undone. Check them on the service side.");
    }
    if (sup) report.process = { timeline: sup.timeline, findings: sup.findings, lines: sup.seq, exit: sup.exit };
    report.routes = routes;
    report.cancelled = report.cancelled || !!signal?.aborted;
    const connected = report.phases.find((p) => p.id === "connect")?.status === "passed";
    const restoreBad = report.restore !== null && !report.restore.ok;
    report.verdict = report.cancelled ? "cancelled"
      : restoreBad || report.phases.some((p) => p.status === "failed") || report.failures.length || report.process.findings.some((f) => f.kind === "panic" || f.kind === "crash") ? "failed"
      : !connected ? "blocked"
      : report.phases.some((p) => p.status === "blocked" || p.status === "skipped") || report.notCovered.length ? "incomplete"
      : "passed";
    report.finishedAt = new Date(now()).toISOString();
    report.durationMs = now() - started;
    await phase("report", async () => ({ status: "passed" }));
    const safe = maskDeep(report);
    saveLabReport(cfg.dataDir, safe);
    emit({ kind: "done", report: safe });
    return safe;
  }

  function files0(): string {
    mkdirSync(fixturesDir, { recursive: true });
    return fixturesDir;
  }
}
