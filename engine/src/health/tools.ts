// Tool health and setup. One source of truth: scripts/qa-tools.json (the catalog and the pinned
// versions) and scripts/qa-setup.ps1 (the installer). This module reads the catalog, reports what is
// installed, and runs the script for names the catalog lists. It never installs by itself, never runs
// from a model or chat tool, and only the owner's click on the setup window or Health page starts it.
// Rows hold a file's base name, never a full path.

import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, delimiter, join } from "node:path";
import { GUARD_ROOT } from "../config.ts";
import { probeCuaDriver } from "../qa/cua_client.ts";
import { findEdgeDriver, findOnPath } from "../qa/full-qa-layers.ts";
import type { GuardConfig } from "../types.ts";

export interface CatalogItem { name: string; required: boolean; installable: boolean; command?: string; purpose: string; note: string }
export type ToolState = "installed" | "missing" | "outdated" | "failed";
export interface ToolRow {
  tool: string; required: boolean; installable: boolean; state: ToolState; version?: string; file?: string;
  purpose: string; note: string; fix: string; detail?: string;
}
export interface ToolsReport { checkedAt: string; tools: ToolRow[]; /** Required items missing: the first-run window shows. */ missingRequired: string[]; missingOptional: string[]; busy: boolean }

export type Exec = (file: string, args: string[], timeoutMs?: number) => Promise<{ code: number; stdout: string }>;
export type SetupRunner = (argv: string[], cwd: string, onLine: (line: string) => void, signal: AbortSignal) => Promise<{ code: number }>;

export interface HealthToolsDeps {
  exec?: Exec;
  setup?: SetupRunner;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  probeCua?: typeof probeCuaDriver;
  /** Where scripts/ lives (tests point this at a fixture). */
  scriptsDir?: string;
}

/** A check is reused this long unless the caller asks to re-check. */
export const TOOLS_CACHE_MS = 60_000;
const PROBE_MS = 5_000;
/** Most tool names one setup request may name. */
export const MAX_SETUP_TOOLS = 20;
export const MIN_NODE_MAJOR = 24;
const SETUP_COMMAND = "powershell -ExecutionPolicy Bypass -File scripts/qa-setup.ps1";

const defaultExec: Exec = (file, args, timeoutMs = PROBE_MS) =>
  new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 1 << 20 }, (err, stdout) => {
      resolve({ code: err ? (typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 1) : 0, stdout: String(stdout ?? "") });
    });
  });

export const defaultSetupRunner: SetupRunner = (argv, cwd, onLine, signal) =>
  new Promise((resolve) => {
    let buf = "";
    const child = execFile(argv[0]!, argv.slice(1), { cwd, windowsHide: true, signal, maxBuffer: 8 << 20 }, (err) => {
      if (buf.trim()) onLine(buf.trim());
      resolve({ code: err ? (typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 1) : 0 });
    });
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (d: string) => {
      buf += d;
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) onLine(line);
      }
    });
  });

export function loadCatalog(scriptsDir = join(GUARD_ROOT, "scripts")): CatalogItem[] {
  try {
    const j = JSON.parse(readFileSync(join(scriptsDir, "qa-tools.json"), "utf8")) as { catalog?: CatalogItem[] };
    return Array.isArray(j.catalog) ? j.catalog.filter((c) => c && typeof c.name === "string") : [];
  } catch {
    return [];
  }
}

const WEBVIEW_KEYS = [
  "HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
  "HKCU\\SOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
];
const major = (v: string): number => Number(/(\d+)/.exec(v)?.[1] ?? NaN);

let cache: { at: number; report: ToolsReport } | null = null;
export const resetToolsCache = (): void => { cache = null; };
let setupRunning = false;
export const isSetupRunning = (): boolean => setupRunning;

export async function checkTools(cfg: GuardConfig, deps: HealthToolsDeps = {}, recheck = false): Promise<ToolsReport> {
  const now = (deps.now ?? Date.now)();
  if (!recheck && cache && now - cache.at < TOOLS_CACHE_MS) return { ...cache.report, busy: setupRunning };
  const exec = deps.exec ?? defaultExec;
  const env = deps.env ?? process.env;
  const catalog = loadCatalog(deps.scriptsDir);
  const root = cfg.root;
  const toolDir = env["LOCALAPPDATA"] ? join(env["LOCALAPPDATA"], "SPIL-REO", "qa-tools") : "";
  const onPath = (cmd: string): string | null =>
    findOnPath([`${cmd}.exe`, `${cmd}.cmd`, cmd], env) ?? (toolDir ? [`${cmd}.exe`, cmd].map((n) => join(toolDir, n)).find((p) => existsSync(p)) ?? null : null);
  let webview = "";
  for (const key of WEBVIEW_KEYS) {
    const r = await exec("reg", ["query", key, "/v", "pv"]);
    const v = /pv\s+REG_SZ\s+(\S+)/.exec(r.stdout)?.[1];
    if (v) { webview = v; break; }
  }

  const rows: ToolRow[] = [];
  for (const item of catalog) {
    const row: ToolRow = {
      tool: item.name, required: item.required, installable: item.installable, state: "missing", purpose: item.purpose, note: item.note,
      fix: item.installable ? `Install it from the setup window, or run ${SETUP_COMMAND} -Only ${item.name}` : item.note,
    };
    try {
      if (item.name === "node") {
        row.version = process.version;
        row.state = major(process.version) >= MIN_NODE_MAJOR ? "installed" : "outdated";
        if (row.state === "outdated") row.fix = `Install Node ${MIN_NODE_MAJOR} or later.`;
      } else if (item.name === "webview2") {
        if (webview) { row.state = "installed"; row.version = webview; } else row.fix = "Install the Microsoft Edge WebView2 Evergreen runtime.";
      } else if (item.name === "npm") {
        const have = ["playwright-core", "selenium-webdriver", "axe-core"].every((p) => existsSync(join(GUARD_ROOT, "node_modules", p)));
        const checkout = existsSync(join(GUARD_ROOT, "package.json")) && existsSync(join(GUARD_ROOT, "engine", "src"));
        row.state = have ? "installed" : "missing";
        if (!have && !checkout) { row.installable = false; row.fix = "Only a source checkout installs npm packages."; }
      } else if (item.name === "msedgedriver") {
        const path = findEdgeDriver(env);
        if (path) {
          row.file = basename(path);
          const v = /(\d+(?:\.\d+){1,3})/.exec((await exec(path, ["--version"])).stdout)?.[1];
          if (v) row.version = v;
          row.state = !webview || !v || major(v) === major(webview) ? "installed" : "outdated";
          if (row.state === "outdated") { row.detail = `driver ${v} does not match WebView2 ${webview}`; row.fix = `Install again: ${SETUP_COMMAND} -Only msedgedriver`; }
        }
      } else if (item.name === "cua-driver") {
        const p = await (deps.probeCua ?? probeCuaDriver)(cfg).catch(() => ({ available: false, version: null as string | null }));
        if (p.available) {
          row.state = "installed";
          if (p.version) row.version = p.version;
          const status = await exec("cua-driver", ["status"]);
          const doctor = await exec("cua-driver", ["doctor"]);
          row.detail = `status ${status.code === 0 ? "ok" : "not reachable (REO does not need a daemon)"}; doctor ${doctor.code === 0 ? "ok" : "reports problems"}`;
        }
      } else if (item.command) {
        const path = onPath(item.command);
        if (path) {
          row.state = "installed";
          row.file = basename(path);
          const v = /(\d+(?:\.\d+){1,3})/.exec((await exec(path, ["--version"])).stdout)?.[1];
          if (v) row.version = v;
        }
      }
    } catch {
      row.state = "failed";
    }
    rows.push(row);
  }
  const report: ToolsReport = {
    checkedAt: new Date(now).toISOString(), tools: rows, busy: setupRunning,
    missingRequired: rows.filter((r) => r.required && r.state !== "installed").map((r) => r.tool),
    missingOptional: rows.filter((r) => !r.required && r.installable && r.state !== "installed").map((r) => r.tool),
  };
  cache = { at: now, report };
  return report;
}

export type SetupEvent =
  | { type: "step"; tool: string; state: string; note: string }
  | { type: "done"; code: number; restartNeeded: boolean; report: ToolsReport }
  | { type: "error"; message: string };

export class SetupRefused extends Error {}

/** Names the setup may be given: only installable catalog entries. */
export function validateSetupNames(names: unknown, scriptsDir?: string): string[] {
  if (!Array.isArray(names) || !names.length) throw new SetupRefused("Pick at least one tool.");
  if (names.length > MAX_SETUP_TOOLS) throw new SetupRefused("Too many tools in one request.");
  const allowed = new Set(loadCatalog(scriptsDir).filter((c) => c.installable).map((c) => c.name));
  const picked = [...new Set(names.map(String))];
  const bad = picked.find((n) => !allowed.has(n));
  if (bad !== undefined) throw new SetupRefused("That tool is not in the setup list.");
  return picked;
}

/** Runs the setup script for the named tools. One at a time; the signal cancels it. */
export async function runSetup(cfg: GuardConfig, names: string[], onEvent: (e: SetupEvent) => void, signal: AbortSignal, deps: HealthToolsDeps = {}): Promise<void> {
  if (setupRunning) throw new SetupRefused("A setup is already running.");
  setupRunning = true;
  try {
    const script = join(deps.scriptsDir ?? join(GUARD_ROOT, "scripts"), "qa-setup.ps1");
    const argv = ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, "-Json", "-Only", names.join(",")];
    let restartNeeded = false;
    const { code } = await (deps.setup ?? defaultSetupRunner)(argv, cfg.root, (line) => {
      try {
        const o = JSON.parse(line) as { tool?: unknown; state?: unknown; note?: unknown };
        if (typeof o.tool === "string" && typeof o.state === "string") {
          const note = typeof o.note === "string" ? o.note.slice(0, 300) : "";
          if (o.state === "failed" && /new terminal/i.test(note)) restartNeeded = true;
          onEvent({ type: "step", tool: o.tool, state: o.state, note });
        }
      } catch { /* the script may print other lines */ }
    }, signal);
    // Installs change PATH for new programs only. Read it again so this engine sees the new tools.
    const exec = deps.exec ?? defaultExec;
    const env = deps.env ?? process.env;
    const p = await exec("powershell.exe", ["-NoProfile", "-Command", "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')"]);
    // An installed REO keeps its bundled Node first.
    if (p.code === 0 && p.stdout.trim()) env["PATH"] = [env["REO_NODE_DIR"], p.stdout.trim()].filter(Boolean).join(delimiter);
    cache = null;
    onEvent({ type: "done", code, restartNeeded, report: await checkTools(cfg, deps, true) });
  } finally {
    setupRunning = false;
  }
}
