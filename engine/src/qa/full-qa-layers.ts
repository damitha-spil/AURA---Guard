// Full QA layers beyond the DOM bridge: tool readiness, Playwright over CDP, deeper CDP checks,
// real Selenium/WebDriver, native input through Cua Driver, and the seeded monkey walk. Nothing is
// installed or downloaded here. A missing tool makes its layer "skipped" with the steps to enable it.
// Screenshots and traces can hold business data: they stay in local, git-ignored folders and are
// never sent to a model.

import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { rmSync } from "node:fs";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, join } from "node:path";
import type { Page } from "playwright-core";
import type { GuardConfig } from "../types.ts";
import { CuaClient, CuaBackgroundUnavailableError, createMcpCuaTransport, probeCuaDriver } from "./cua_client.ts";
import type { CuaTreeNode } from "./cua_client.ts";
import { judgeProtectedWindow } from "./cua_harness.ts";
import { closeCheck, handleNewDialogs, resizeCheck, titleBarCheck } from "./cua_native.ts";
import type { NativeCheck, NativeDeps } from "./cua_native.ts";
import type { Explorer } from "./full-qa-explore.ts";
import { SETTLE_MS } from "./full-qa-explore.ts";
import type { A11yFinding, FullQaFailure, FullQaPhase, RouteCoverage, SnapEl, ToolReadiness } from "./full-qa-types.ts";
import { classifyRisk, dedupeControls, elKey, elLabel, isPassword } from "./full-qa-types.ts";
import { CDP_ENV, cdpHowTo, DEFAULT_WIDTHS, guardPage, probeCdp } from "./harness.ts";
import type { Attached } from "./harness.ts";
import { OWN_WINDOW_TITLE } from "./safety.ts";
import type { ForbiddenList } from "./safety.ts";

/** Where the app's `npm run dev:qa` opens its debugging port. This computer only. */
export const DEV_QA_CDP_URL = "http://127.0.0.1:9222";

export interface LayerResult {
  status: FullQaPhase["status"];
  reason?: string;
  passed?: number;
  failed?: number;
  skipped?: number;
  notes?: string[];
}
export const skippedLayer = (reason: string): LayerResult => ({ status: "skipped", reason });

const require_ = createRequire(import.meta.url);
function resolvable(name: string): boolean {
  try { require_.resolve(name); return true; } catch { return false; }
}
export function findOnPath(names: string[], env: NodeJS.ProcessEnv): string | null {
  for (const dir of (env["PATH"] ?? env["Path"] ?? "").split(delimiter).filter(Boolean)) {
    for (const n of names) if (existsSync(join(dir, n))) return join(dir, n);
  }
  return null;
}
export const SETUP_HINT = "Run `powershell -ExecutionPolicy Bypass -File scripts/qa-setup.ps1` in the REO folder.";
/** PATH first, then the folder the setup script uses for tools that are not put on PATH. */
export function findEdgeDriver(env: NodeJS.ProcessEnv): string | null {
  const names = ["msedgedriver.exe", "msedgedriver"];
  if (env["REO_MSEDGEDRIVER"] && existsSync(env["REO_MSEDGEDRIVER"])) return env["REO_MSEDGEDRIVER"];
  const onPath = findOnPath(names, env);
  if (onPath) return onPath;
  const local = env["LOCALAPPDATA"];
  return local ? names.map((n) => join(local, "SPIL-REO", "qa-tools", n)).find((p) => existsSync(p)) ?? null : null;
}

export async function toolReadiness(cfg: GuardConfig, env: NodeJS.ProcessEnv, bridgeTools: Set<string> | null, probeCua = probeCuaDriver): Promise<ToolReadiness[]> {
  const row = (id: string, label: string, ok: boolean, usedFor: string, how: string, missing: ToolReadiness["status"] = "missing"): ToolReadiness =>
    ({ id, label, status: ok ? "installed" : missing, usedFor, ...(ok ? {} : { howToEnable: how }) });
  const cua = await probeCua(cfg).catch(() => ({ available: false }));
  return [
    row("bridge", "App MCP bridge", !!bridgeTools?.has("ui_snapshot"), "UI exploration", "Start the app in dev, then QA Lab > Connect & Discover."),
    row("playwright", "playwright-core", resolvable("playwright-core"), "Layout and screenshot checks", SETUP_HINT),
    row("cdp", "App debugging port (CDP)", !!env[CDP_ENV], "Playwright, deep checks, Selenium", cdpHowTo().join(" "), "not-configured"),
    row("axe", "axe-core", resolvable("axe-core"), "Real accessibility rules", SETUP_HINT),
    row("selenium", "selenium-webdriver", resolvable("selenium-webdriver"), "Real WebDriver checks", SETUP_HINT),
    row("msedgedriver", "msedgedriver", !!findEdgeDriver(env), "Real WebDriver checks", `${SETUP_HINT} The driver must match the app's WebView2 version. A Full QA run never downloads it.`),
    row("cua", "Cua Driver", cua.available, "Native window checks and native re-check of failures", `${SETUP_HINT} Then check it with cua-driver doctor.`),
  ];
}

export interface CdpSink {
  failure: (f: Omit<FullQaFailure, "id">) => void;
  screenshot: (path: string) => void;
  artifact: (path: string) => void;
  a11y: (f: A11yFinding) => void;
  action: (kind: "navigate" | "viewport" | "check", route: string, target: string, ok: boolean, detail: string) => void;
}

/** Whether CDP can be used; otherwise the exact steps. */
export async function cdpAvailability(env: NodeJS.ProcessEnv, probe: typeof probeCdp = probeCdp): Promise<{ url: string } | { reason: string }> {
  const url = env[CDP_ENV];
  if (!url) {
    try { await probe(DEV_QA_CDP_URL); return { url: DEV_QA_CDP_URL }; } catch {
      return { reason: "No app debugging port is open. Close Aura, then start it with `npm run dev:qa` in the app's folder instead of the usual dev command (it opens --remote-debugging-port=9222) and run Full QA again." };
    }
  }
  try { await probe(url); return { url }; } catch (e) { return { reason: `${(e as Error).message} ${cdpHowTo(url).join(" ")}` }; }
}

export const LAYOUT_HEIGHT = 900;
const MAX_HTML_BYTES = 500_000;
const safeName = (s: string): string => s.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").slice(0, 40) || "home";

async function goRoute(page: Page, route: string): Promise<void> {
  if (route.startsWith("#")) await page.evaluate((h) => { window.location.hash = h; }, route);
  await page.waitForTimeout(SETTLE_MS * 2);
}

export interface CdpContext {
  attached: Attached;
  list: ForbiddenList;
  routes: string[];
  coverage: RouteCoverage[];
  shotDir: string;
  dataDir: string;
  runDir: string;
  sink: CdpSink;
  signal?: AbortSignal | undefined;
}

/** Each route at 800, 1100 and 1440 wide: sideways overflow, console errors and a real screenshot. */
export async function playwrightLayer(c: CdpContext): Promise<LayerResult & { html?: string }> {
  const page = guardPage(c.attached.page, c.list);
  const errors: string[] = [];
  const onConsole = (m: { type: () => string; text: () => string }): void => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); };
  const onError = (e: Error): void => { errors.push(e.message.slice(0, 200)); };
  page.on("console", onConsole);
  page.on("pageerror", onError);
  const before = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight, hash: window.location.hash }));
  const hadViewport = page.viewportSize();
  let passed = 0;
  let failed = 0;
  let html: string | undefined;
  try {
    for (const route of c.routes) {
      for (const width of DEFAULT_WIDTHS) {
        if (c.signal?.aborted) return { status: "blocked", reason: "The run was stopped.", passed, failed };
        errors.length = 0;
        await page.setViewportSize({ width, height: LAYOUT_HEIGHT });
        await goRoute(page, route);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
        const cov = c.coverage.find((r) => r.route === route);
        if (cov) cov.overflow[String(width)] = overflow;
        const file = join(c.shotDir, `${safeName(route)}-${width}.png`);
        mkdirSync(c.shotDir, { recursive: true });
        const shot = await page.screenshot({ path: file }).then(() => true, () => false);
        if (shot) c.sink.screenshot(file);
        const problems = [...(overflow ? ["the page scrolls sideways"] : []), ...(errors.length ? [`console error: ${errors[0]}`] : [])];
        c.sink.action("viewport", route, `${width}px wide`, !problems.length, problems.join("; ") || "No sideways scroll or console errors");
        if (problems.length) {
          failed++;
          c.sink.failure({ phase: "playwright", title: `${overflow ? "Sideways overflow" : "Console errors"} on ${route} at ${width}px`, route, target: `${width}px`, expected: "No sideways scroll and no console errors", actual: problems.join("; "), severity: overflow ? "low" : "medium", ...(shot ? { screenshot: file } : {}) });
        } else passed++;
      }
      html ??= await page.content().then((h) => h.slice(0, MAX_HTML_BYTES), () => undefined);
    }
  } finally {
    page.off("console", onConsole);
    page.off("pageerror", onError);
    // Put the window back. A native window has no fixed viewport, so the override is cleared.
    let restored = false;
    if (!hadViewport) {
      try {
        const session = await c.attached.page.context().newCDPSession(c.attached.page);
        await session.send("Emulation.clearDeviceMetricsOverride");
        await session.detach();
        restored = true;
      } catch { /* fall back to the size seen before */ }
    }
    if (!restored) await page.setViewportSize(hadViewport ?? { width: before.w, height: before.h }).catch(() => {});
    await goRoute(page, before.hash).catch(() => {});
  }
  return { status: failed ? "failed" : "passed", passed, failed, ...(html ? { html } : {}) };
}

/** Route changes repeated for the heap check, and the growth that counts as a likely leak. */
export const HEAP_ROUNDS = 5;
export const HEAP_GROWTH_LIMIT = 0.5;
export const CPU_THROTTLE_RATE = 4;

/**
 * Deeper checks over CDP: axe-core, a Playwright trace, JS coverage, heap growth, behaviour under a
 * slow CPU, slow network and offline (always restored), and screenshots against approved baselines.
 * A check that cannot run is reported as skipped. A screenshot with no baseline is "new", not passed.
 */
export async function deepCdpLayer(c: CdpContext): Promise<LayerResult & { axeRan: boolean }> {
  const page = c.attached.page;
  const notes: string[] = [];
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let axeRan = false;
  const startHash = await page.evaluate(() => window.location.hash);
  const skip = (what: string, e: unknown): void => { skipped++; notes.push(`${what} skipped: ${(e as Error)?.message?.split("\n")[0]?.slice(0, 160) ?? String(e)}`); };

  let tracing = false;
  try { await page.context().tracing.start({ screenshots: true, snapshots: true }); tracing = true; } catch (e) { skip("Trace", e); }
  let covering = false;
  try { await page.coverage.startJSCoverage({ resetOnNavigation: false }); covering = true; } catch (e) { skip("JavaScript coverage", e); }
  try {
    try {
      const source = (require_("axe-core") as { source: string }).source;
      for (const route of c.routes) {
        await goRoute(page, route);
        await page.evaluate(source);
        const res = (await page.evaluate("axe.run(document, { resultTypes: ['violations'] })")) as { violations?: { id: string; impact?: string; help: string; nodes: unknown[] }[] };
        axeRan = true;
        for (const v of res.violations ?? []) c.sink.a11y({ route, rule: v.id, detail: `${v.help} (${v.nodes.length} element(s))`, impact: (v.impact ?? "moderate") as A11yFinding["impact"], source: "axe-core" });
      }
    } catch (e) { skip("axe-core", e); }

    try {
      const session = await page.context().newCDPSession(page);
      const heap = async (): Promise<number> => {
        await session.send("HeapProfiler.collectGarbage");
        return (await session.send("Runtime.getHeapUsage")).usedSize;
      };
      try {
        for (const route of c.routes) await goRoute(page, route);
        const start = await heap();
        for (let i = 0; i < HEAP_ROUNDS; i++) for (const route of c.routes) await goRoute(page, route);
        const growth = start > 0 ? ((await heap()) - start) / start : 0;
        const ok = growth <= HEAP_GROWTH_LIMIT;
        c.sink.action("check", "", "Memory after repeated navigation", ok, `Heap changed by ${Math.round(growth * 100)}%`);
        if (ok) passed++;
        else { failed++; c.sink.failure({ phase: "deep", title: "Memory keeps growing across repeated navigation", route: "", target: "heap", expected: `Growth under ${HEAP_GROWTH_LIMIT * 100}%`, actual: `Heap grew by ${Math.round(growth * 100)}% over ${HEAP_ROUNDS} rounds`, severity: "low" }); }
      } catch (e) { skip("Heap check", e); }

      const network = (offline: boolean, latency: number, bytes: number): Promise<unknown> =>
        session.send("Network.emulateNetworkConditions", { offline, latency, downloadThroughput: bytes, uploadThroughput: bytes });
      try {
        await session.send("Network.enable");
        const conditions: [string, () => Promise<unknown>][] = [
          ["slow CPU", () => session.send("Emulation.setCPUThrottlingRate", { rate: CPU_THROTTLE_RATE })],
          ["slow network", () => network(false, 800, 50_000)],
          ["offline", () => network(true, 0, 0)],
        ];
        for (const [name, apply] of conditions) {
          const errors: string[] = [];
          const onError = (e: Error): void => { errors.push(e.message.slice(0, 200)); };
          page.on("pageerror", onError);
          try {
            await apply();
            for (const route of c.routes.slice(0, 5)) await goRoute(page, route);
          } finally {
            page.off("pageerror", onError);
            await session.send("Emulation.setCPUThrottlingRate", { rate: 1 }).catch(() => {});
            await network(false, 0, -1).catch(() => {});
          }
          c.sink.action("check", "", `Navigation with ${name}`, !errors.length, errors[0] ?? "No page errors");
          if (!errors.length) passed++;
          else { failed++; c.sink.failure({ phase: "deep", title: `The app throws errors with ${name}`, route: "", target: name, expected: "No page errors", actual: errors[0]!, severity: "low" }); }
        }
      } catch (e) { skip("Resilience checks", e); }
      await session.detach().catch(() => {});
    } catch (e) { skip("Heap and resilience checks", e); }

    // Visual regression: only a baseline the owner approved (copied into the baselines folder) counts.
    let fresh = 0;
    const baselines = join(c.dataDir, "qa", "full", "baselines");
    for (const route of c.routes) {
      try {
        await goRoute(page, route);
        const png = await page.screenshot();
        const name = `${safeName(route)}.png`;
        const base = join(baselines, name);
        if (!existsSync(base)) {
          mkdirSync(join(c.runDir, "visual-new"), { recursive: true });
          writeFileSync(join(c.runDir, "visual-new", name), png);
          fresh++;
          continue;
        }
        const same = createHash("sha256").update(png).digest("hex") === createHash("sha256").update(readFileSync(base)).digest("hex");
        if (same) passed++;
        else {
          failed++;
          const current = join(c.shotDir, `visual-${name}`);
          mkdirSync(c.shotDir, { recursive: true });
          writeFileSync(current, png);
          copyFileSync(base, join(c.shotDir, `baseline-${name}`));
          c.sink.screenshot(current);
          c.sink.failure({ phase: "deep", title: `Screen differs from the approved baseline on ${route}`, route, target: name, expected: "Identical to the approved baseline", actual: "The picture changed (exact comparison; check both pictures)", severity: "low", screenshot: current });
        }
      } catch (e) { skip(`Visual check of ${route}`, e); }
    }
    if (fresh) { skipped += fresh; notes.push(`${fresh} screen(s) are new: no approved baseline, so they are not counted as passed. Approve one by copying it from this run's visual-new folder to ${baselines}.`); }
  } finally {
    if (covering) {
      try {
        const entries = await page.coverage.stopJSCoverage();
        writeFileSync(join(c.runDir, "js-coverage.json"), JSON.stringify(entries.map((e) => ({ url: e.url, functions: e.functions.length, unused: e.functions.filter((f) => f.ranges.every((r) => r.count === 0)).length }))), "utf8");
        c.sink.artifact(join(c.runDir, "js-coverage.json"));
      } catch (e) { skip("JavaScript coverage", e); }
    }
    if (tracing) {
      try {
        const file = join(c.runDir, "playwright-trace.zip");
        await page.context().tracing.stop({ path: file });
        c.sink.artifact(file);
      } catch (e) { skip("Trace", e); }
    }
    await goRoute(page, startHash).catch(() => {});
  }
  const status = failed ? "failed" : passed ? "passed" : "skipped";
  return { status, passed, failed, skipped, notes, axeRan, ...(status === "skipped" ? { reason: notes[0] ?? "No deep check could run." } : {}) };
}

/**
 * Real WebDriver: msedgedriver attached to the running WebView2 through debuggerAddress. The driver
 * path is explicit and SE_OFFLINE is set, so Selenium Manager downloads nothing. The driver process
 * is stopped without a WebDriver quit or close, so the app stays open.
 */
export async function seleniumLayer(env: NodeJS.ProcessEnv, cdpUrl: string): Promise<LayerResult> {
  if (!resolvable("selenium-webdriver")) return skippedLayer(`selenium-webdriver is not installed. ${SETUP_HINT}`);
  const driverPath = findEdgeDriver(env);
  if (!driverPath) return skippedLayer(`msedgedriver was not found. ${SETUP_HINT}`);
  process.env["SE_OFFLINE"] = "true";
  const { default: edge } = (await import("selenium-webdriver/edge.js" as string)) as { default: any };
  const options = new edge.Options();
  options.set("ms:edgeOptions", { debuggerAddress: new URL(cdpUrl).host });
  const service = new edge.ServiceBuilder(driverPath).build();
  try {
    const driver = edge.Driver.createSession(options, service);
    const title = String(await driver.getTitle());
    if (OWN_WINDOW_TITLE.test(title)) return skippedLayer("WebDriver attached to REO's own window, which is never tested.");
    const state = String(await driver.executeScript("return document.readyState"));
    const ok = state === "complete" || state === "interactive";
    return { status: ok ? "passed" : "failed", passed: ok ? 1 : 0, failed: ok ? 0 : 1, notes: [`Attached to "${title.slice(0, 80)}"; document state ${state}. This is an attach and page-health check, not a full WebDriver journey.`] };
  } catch (e) {
    return skippedLayer(`WebDriver could not attach (often a version mismatch between msedgedriver and WebView2): ${(e as Error).message.split("\n")[0]?.slice(0, 200)}`);
  } finally {
    await service.kill().catch(() => {});
  }
}

function findNode(nodes: CuaTreeNode[], label: string): CuaTreeNode | null {
  const hits: CuaTreeNode[] = [];
  const walk = (list: CuaTreeNode[]): void => {
    for (const n of list) {
      if (n.name.trim().toLowerCase() === label.trim().toLowerCase()) hits.push(n);
      if (n.children) walk(n.children);
    }
  };
  walk(nodes);
  return hits.length === 1 ? hits[0]! : null;
}

/** Native re-checks per run. */
export const MAX_NATIVE_RECHECKS = 5;

/** Native input and a real window screenshot through Cua Driver. Background only: no foreground fallback. */
export async function cuaLayer(
  cfg: GuardConfig,
  app: string,
  shotDir: string,
  failures: FullQaFailure[],
  newErrors: () => Promise<string[]>,
  sink: { screenshot: (p: string) => void; risky: (label: string, route: string) => void },
  deps: { probe?: typeof probeCuaDriver; client?: () => Promise<CuaClient>; sleep?: (ms: number) => Promise<void> } = {},
): Promise<LayerResult> {
  const probe = await (deps.probe ?? probeCuaDriver)(cfg);
  if (!probe.available) return skippedLayer(`Cua Driver is not installed or not on PATH. ${SETUP_HINT} Then check it with cua-driver doctor, or set CUA_DRIVER_CMD.`);
  const client = deps.client ? await deps.client() : new CuaClient(await createMcpCuaTransport(cfg));
  const notes: string[] = [];
  try {
    const wanted = app.toLowerCase();
    const matches = (await client.listWindows()).filter((w) => w.title.toLowerCase().includes(wanted) && !OWN_WINDOW_TITLE.test(w.title));
    if (matches.length !== 1) return skippedLayer(matches.length ? `${matches.length} windows have "${app}" in the title, so the target is not certain.` : `No window with "${app}" in its title was found.`);
    const target = matches[0]!;
    const refused = judgeProtectedWindow(target);
    if (refused) return skippedLayer(`The window is refused: ${refused}.`);
    /** The window is verified again before every call. */
    const verify = async (): Promise<void> => {
      const now = (await client.listWindows()).find((w) => w.pid === target.pid && w.windowId === target.windowId);
      if (!now || now.title !== target.title || OWN_WINDOW_TITLE.test(now.title)) throw new Error("The target window changed or closed.");
    };
    await verify();
    const state = await client.getWindowState(target.pid, target.windowId, true);
    if (state.screenshotBase64) {
      mkdirSync(shotDir, { recursive: true });
      const file = join(shotDir, "native-window.png");
      writeFileSync(file, Buffer.from(state.screenshotBase64, "base64"));
      sink.screenshot(file);
    }
    const native: NativeCheck[] = [];
    const fixtureFile = join(tmpdir(), `reo-fixture-${process.pid}.txt`);
    writeFileSync(fixtureFile, "REO fixture file\n");
    const nd: NativeDeps = { client, target, shotDir, sleep: deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))), screenshot: sink.screenshot };
    for (const f of failures.filter((x) => x.phase === "explore").slice(0, MAX_NATIVE_RECHECKS)) {
      await verify();
      const node = findNode((await client.getWindowState(target.pid, target.windowId, false)).tree, f.target);
      if (!node) { notes.push(`"${f.target}": no single native element with this name on the current screen, so it was not re-checked.`); continue; }
      await newErrors();
      try {
        await verify();
        const before = await client.listWindows(target.pid);
        await client.clickToken(node.token);
        native.push(...await handleNewDialogs(nd, before, { fixtureFile }));
        sink.risky(f.target, f.route);
        f.confirmedBy = (await newErrors()).length ? "native input" : "bridge only";
      } catch (e) {
        if (e instanceof CuaBackgroundUnavailableError) { notes.push("background_unavailable: Cua could not send input without taking focus. No foreground fallback was used."); break; }
        throw e;
      }
    }
    const bgBlocked = notes.some((n) => n.startsWith("background_unavailable"));
    try {
      if (!bgBlocked) {
        native.push(...await resizeCheck(nd));
        native.push(await titleBarCheck(nd));
        if (cfg.cuaDriver?.testClose === true) native.push(await closeCheck(nd)); // last: it closes the app
        else native.push({ name: "title-bar Close", status: "skipped", detail: "Not pressed: cuaDriver.testClose is off." });
      }
    } catch (e) {
      if (e instanceof CuaBackgroundUnavailableError) notes.push("background_unavailable: Cua could not send input without taking focus. No foreground fallback was used.");
      else native.push({ name: "native checks", status: "failed", detail: (e as Error).message.split("\n")[0] ?? "failed" });
    } finally {
      rmSync(fixtureFile, { force: true });
    }
    notes.push("Minimize/restore is not driven: the driver can minimize but cannot restore a window without bring_to_front, which is blocked.");
    notes.push("Native dialogs are looked for only after native re-check clicks; a dialog opened some other way is not seen.");
    for (const c of native) notes.push(`${c.status.toUpperCase()}: ${c.name}: ${c.detail}`);
    const failed = native.filter((c) => c.status === "failed").length;
    const passed = native.filter((c) => c.status === "passed").length;
    const skipped = native.filter((c) => c.status === "skipped").length;
    if (bgBlocked && !passed && !failed) return { status: "skipped", reason: "background_unavailable: Cua could not send input without taking focus.", notes };
    return { status: failed ? "failed" : passed ? "passed" : "skipped", passed, failed, skipped, notes, ...(!passed && !failed ? { reason: "No native check could run." } : {}) };
  } finally {
    await client.close().catch(() => {});
  }
}

/** Seeded random walk: steps taken, and replays allowed while shortening a failing sequence. */
export const MONKEY_STEPS = 30;
export const MONKEY_SHRINK_TRIES = 8;

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Drops chunks of a failing sequence while it still fails. */
export async function shrinkSequence<T>(steps: T[], stillFails: (s: T[]) => Promise<boolean>, maxTries = MONKEY_SHRINK_TRIES): Promise<T[]> {
  let best = steps;
  let tries = 0;
  for (let size = Math.floor(best.length / 2); size >= 1 && tries < maxTries; size = Math.floor(size / 2)) {
    for (let at = 0; at < best.length && tries < maxTries; ) {
      const candidate = [...best.slice(0, at), ...best.slice(at + size)];
      if (!candidate.length) break;
      tries++;
      if (await stillFails(candidate)) best = candidate;
      else at += size;
    }
  }
  return best;
}

/**
 * Walks the app at random from the given seed. Only ordinary controls are used: pressing a save or
 * send button over and over would repeat a real write. The same seed on the same app gives the same walk.
 */
export async function monkeyLayer(
  explorer: Explorer,
  list: ForbiddenList,
  seed: number,
  failure: (f: Omit<FullQaFailure, "id">) => void,
  sleep: (ms: number) => Promise<void>,
  signal?: AbortSignal,
): Promise<LayerResult> {
  const rand = mulberry32(seed);
  const eligible = (e: SnapEl): boolean => !e.hidden && !isPassword(e) && e.type !== "file" && e.tag !== "select" && !/^https?:/i.test(e.href ?? "") && !!(e.ref || e.selector) && classifyRisk(e, list).risk === "ordinary";
  const cov: RouteCoverage = { route: "(random walk)", visited: true, found: 0, clicked: 0, notReached: [], failures: 0, overflow: {} };
  const start = (await explorer.snapshot()).route;
  await explorer.newErrors();
  const walked: { key: string; label: string }[] = [];

  const step = async (key: string): Promise<string[]> => {
    const snap = await explorer.snapshot();
    const el = dedupeControls(snap).find((e) => elKey(e) === key && eligible(e));
    if (!el) return [];
    await explorer.useControl(el);
    await sleep(SETTLE_MS);
    return explorer.newErrors();
  };

  let taken = 0;
  for (let i = 0; i < MONKEY_STEPS; i++) {
    if (signal?.aborted) return { status: "blocked", reason: "The run was stopped.", passed: taken };
    const options = dedupeControls(await explorer.snapshot()).filter(eligible).sort((a, b) => elKey(a).localeCompare(elKey(b)));
    if (!options.length) break;
    const el = options[Math.floor(rand() * options.length)]!;
    walked.push({ key: elKey(el), label: elLabel(el) });
    const errors = await step(elKey(el));
    taken++;
    if (!errors.length) continue;
    const minimal = await shrinkSequence([...walked], async (seq) => {
      await explorer.goTo(start);
      await explorer.newErrors();
      for (const s of seq) if ((await step(s.key)).length) return true;
      return false;
    });
    cov.failures++;
    failure({ phase: "monkey", title: `Random walk causes an error after "${elLabel(el)}"`, route: cov.route, target: elLabel(el), expected: "No new errors", actual: errors[0]!, severity: "medium", seed, reproSteps: [`Start on ${start || "the first screen"}`, ...minimal.map((s) => `Click "${s.label}"`)] });
    return { status: "failed", passed: taken - 1, failed: 1, notes: [`Seed ${seed}. Repro shortened to ${minimal.length} step(s).`] };
  }
  return taken ? { status: "passed", passed: taken, notes: [`Seed ${seed}. Only ordinary controls are used in the walk.`] } : skippedLayer("No ordinary control was available for a random walk.");
}
