// HTTP routes for /api/qa/lab/*: learn a repo, make sample files, run the QA Lab (NDJSON), stop it, restore the
// app's data after an interrupted run, and read saved runs. Mounted behind server.ts's cookie, Host and Origin
// checks. A run needs the owner's confirmation of the exact command; no model can reach these routes.

import type { IncomingMessage, ServerResponse } from "node:http";
import { isAbsolute, resolve } from "node:path";
import type { HeavyLock } from "../chat/commands.ts";
import { listLearnedCache, learnRepo } from "../qa/lab/lab-learn.ts";
import { writeFixtures } from "../qa/lab/lab-fixtures.ts";
import { validateCommand } from "../qa/lab/lab-process.ts";
import { getLabReport, getLabTerminal, isLabRunId, listLabRuns } from "../qa/lab/lab-report.ts";
import { backupMissing, listPendingRestores, restoreRun } from "../qa/lab/lab-restore.ts";
import { LabBusy, isLabRunning, runQaLab } from "../qa/lab/lab-run.ts";
import type { LabDeps, LabRunOptions } from "../qa/lab/lab-run.ts";
import { setActiveLabStop, stopActiveLab } from "../qa/lab/lab-stop.ts";
import { findScenariosDir, loadScenarios } from "../qa/lab/scenario-library.ts";
import type { GuardConfig } from "../types.ts";
import { HttpError, readJson, sendJson } from "./http.ts";

export interface QaLabRouteContext {
  req: IncomingMessage;
  res: ServerResponse;
  path: string;
  method: string;
  cfg: GuardConfig;
  lock: HeavyLock;
  confirmGate: (res: ServerResponse, body: Record<string, unknown>, a: { action: string; what: string; where: string; sends: unknown }) => boolean;
  /** Tests inject fakes (process, MCP, learner). */
  deps?: LabDeps | undefined;
}

const str = (v: unknown, max = 500): string | undefined => (typeof v === "string" && v.trim() && v.length <= max && !v.includes("\0") ? v.trim() : undefined);
const strList = (v: unknown, max = 30): string[] | undefined => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length <= 300).slice(0, max) : undefined);

function repoPathFrom(cfg: GuardConfig, body: Record<string, unknown>): string {
  const id = str(body["repoId"], 100);
  if (id) {
    const r = cfg.repos.find((x) => x.id === id);
    if (!r) throw new HttpError(404, "No such repository in the settings.");
    return r.path;
  }
  const p = str(body["repoPath"], 400);
  if (!p || !isAbsolute(p)) throw new HttpError(400, "Give a repository from the list, or an absolute folder path.");
  return resolve(p);
}

export async function handleQaLabRoute(c: QaLabRouteContext): Promise<boolean> {
  const { req, res, path, method, cfg } = c;
  if (!path.startsWith("/api/qa/lab")) return false;

  if (path === "/api/qa/lab/status" && method === "GET") {
    const pending = listPendingRestores(cfg.dataDir).map((p) => ({ runId: p.runId, createdAt: p.createdAt, folders: p.targets.map((t) => t.id), backupMissing: backupMissing(p) }));
    sendJson(res, 200, { running: isLabRunning(), pending });
    return true;
  }
  if (path === "/api/qa/lab/repos" && method === "GET") {
    sendJson(res, 200, { repos: cfg.repos.map((r) => ({ id: r.id, path: r.path })) });
    return true;
  }
  if (path === "/api/qa/lab/scenarios" && method === "GET") {
    // The scenarios belong to the target repo: ?repoId=... or ?repoPath=... (and optionally &scenariosDir=...).
    const q = new URL(req.url ?? "/", "http://x").searchParams;
    const found = repoPathFrom(cfg, { ...(q.get("repoId") ? { repoId: q.get("repoId") } : {}), ...(q.get("repoPath") ? { repoPath: q.get("repoPath") } : {}) });
    const dir = findScenariosDir(found, q.get("scenariosDir") ?? undefined);
    const l = loadScenarios(dir);
    sendJson(res, 200, { found: dir !== null, scenarios: l.scenarios.map((s) => ({ id: s.id, title: s.title, set: s.set, wordings: s.input.prompts.length, readOnly: s.readOnly, stop: s.stop })), problems: l.problems });
    return true;
  }
  if (path === "/api/qa/lab/learn" && method === "POST") {
    const body = await readJson(req);
    const repoPath = repoPathFrom(cfg, body);
    try {
      sendJson(res, 200, { learned: await learnRepo(cfg, repoPath, { force: body["force"] === true }), history: listLearnedCache(cfg.dataDir, repoPath) });
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message.split("\n")[0]! : "Could not read that repository.");
    }
    return true;
  }
  if (path === "/api/qa/lab/fixtures" && method === "POST") {
    const out = writeFixtures(cfg.root);
    sendJson(res, 200, { files: out.files.map((f) => ({ name: f.name, bytes: f.bytes, sha256: f.sha256 })) });
    return true;
  }
  if (path === "/api/qa/lab/runs" && method === "GET") {
    sendJson(res, 200, { runs: listLabRuns(cfg.dataDir) });
    return true;
  }
  const one = /^\/api\/qa\/lab\/runs\/([^/]+)(\/terminal)?$/.exec(path);
  if (one && method === "GET") {
    const id = one[1]!;
    if (!isLabRunId(id)) throw new HttpError(404, "No such QA Lab run.");
    if (one[2]) { sendJson(res, 200, { lines: getLabTerminal(cfg.dataDir, id) }); return true; }
    const report = getLabReport(cfg.dataDir, id);
    if (!report) throw new HttpError(404, "No such QA Lab run.");
    sendJson(res, 200, { report });
    return true;
  }
  if (path === "/api/qa/lab/stop" && method === "POST") {
    sendJson(res, 200, { stopping: stopActiveLab() });
    return true;
  }
  if (path === "/api/qa/lab/restore" && method === "POST") {
    const body = await readJson(req);
    const runId = str(body["runId"], 60);
    const pending = listPendingRestores(cfg.dataDir).find((p) => p.runId === runId);
    if (!runId || !pending) throw new HttpError(404, "There is nothing to restore for that run.");
    if (isLabRunning()) throw new HttpError(409, "A QA Lab run is going. Stop it first.");
    if (backupMissing(pending)) throw new HttpError(409, "The copy of the app's data for that run is gone, so it cannot be restored.");
    if (!c.confirmGate(res, body, { action: "qa-lab-restore", what: "Put the app's data back to how it was before the QA run", where: pending.targets.map((t) => t.id).join(", "), sends: { runId, folders: pending.targets.map((t) => t.id), note: "Files created by the run are deleted and changed files are replaced. The app must be closed." } })) return true;
    sendJson(res, 200, { result: await restoreRun(cfg.dataDir, pending) });
    return true;
  }
  if (path === "/api/qa/lab/run" && method === "POST") {
    const body = await readJson(req);
    const repoPath = repoPathFrom(cfg, body);
    const startApp = body["startApp"] !== false;
    const command = body["command"] && typeof body["command"] === "object" ? (body["command"] as { argv?: unknown; cwd?: unknown }) : undefined;
    const argv = command ? strList(command.argv, 20) : undefined;
    if (command && (!argv || validateCommand(argv))) throw new HttpError(400, validateCommand(argv) ?? "The command is not valid.");
    const commandId = str(body["commandId"], 40);
    const set = body["set"] === "quick" || body["set"] === "full" ? body["set"] : undefined;
    const options: Omit<LabRunOptions, "signal" | "onProgress"> = {
      repoPath, startApp,
      ...(commandId ? { commandId } : {}),
      ...(argv ? { command: { argv, ...(str(command?.cwd, 200) ? { cwd: str(command?.cwd, 200)! } : {}) } } : {}),
      ...(str(body["mcpUrl"], 300) ? { mcpUrl: str(body["mcpUrl"], 300)! } : {}),
      ...(set ? { set } : {}),
      ...(str(body["scenariosDir"], 200) ? { scenariosDir: str(body["scenariosDir"], 200)! } : {}),
      ...(strList(body["scenarioIds"]) ? { scenarioIds: strList(body["scenarioIds"])! } : {}),
      ...(strList(body["flowIds"]) ? { flowIds: strList(body["flowIds"])! } : {}),
      ...(strList(body["models"]) ? { models: strList(body["models"])! } : {}),
      ...(str(body["shapeServiceUrl"], 300) ? { shapeServiceUrl: str(body["shapeServiceUrl"], 300)! } : {}),
      ...(strList(body["reportDirs"], 5) ? { reportDirs: strList(body["reportDirs"], 5)! } : {}),
      ...(body["cleanReportDirs"] === true ? { cleanReportDirs: true } : {}),
      ...(body["allowUnprotected"] === true ? { allowUnprotected: true } : {}),
      ...(body["stopRunning"] === true ? { stopRunning: true } : {}),
    };
    // The owner confirms the exact command, folder and what the run may do before anything starts.
    let shown = command ? { argv, cwd: command.cwd ?? "." } : undefined;
    if (!shown && startApp) {
      try {
        const learned = await learnRepo(cfg, repoPath);
        const picked = commandId ? learned.runCommands.find((r) => r.id === commandId) : learned.runCommands[0];
        shown = picked ? { argv: picked.argv, cwd: picked.cwd } : undefined;
      } catch (e) { throw new HttpError(400, e instanceof Error ? e.message.split("\n")[0]! : "Could not read that repository."); }
      if (!shown) throw new HttpError(400, "No run command was found. Add one in the QA Lab.");
    }
    // What REO understood from the repo's docs is part of the question, so the owner sees it before anything starts.
    const understood = await learnRepo(cfg, repoPath).then((l) => ({ whatItIs: l.understanding.whatItIs, limits: l.understanding.rulesAndLimits.slice(0, 4) })).catch(() => undefined);
    if (!c.confirmGate(res, body, {
      action: "qa-lab-run",
      what: startApp ? (options.stopRunning ? "Stop programs running from this repo, then run this development command" : "Run this development command on this PC, then test the app it starts") + (options.stopRunning ? ", then test the app it starts" : "") : "Test the app that is already running",
      where: startApp ? `${(shown?.argv ?? []).join(" ")} in ${repoPath}` : "the app's local QA MCP",
      sends: { ...(shown ? { command: shown } : {}), ...(understood ? { understoodFirst: understood } : {}), ...(options.stopRunning ? { stopsFirst: "programs whose command line or file is inside this repo folder (for example cargo tauri dev and the app it built); never REO" } : {}), safeMode: "only ordinary controls are pressed; every approval stops the run", dataProtection: startApp ? "the app's data folder is copied before and restored after" : "none: attach mode", ...(options.set ? { scenarios: options.set } : {}) },
    })) return true;
    if (!c.lock.tryAcquire("qa-lab")) throw new HttpError(409, `${c.lock.running ?? "Another heavy job"} is still running.`);
    const ctrl = new AbortController();
    setActiveLabStop(ctrl);
    res.on("close", () => { if (!res.writableEnded) ctrl.abort(); });
    res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8" });
    try {
      await runQaLab(cfg, { ...options, signal: ctrl.signal, onProgress: (e) => { if (!res.writableEnded) res.write(JSON.stringify(e) + "\n"); } }, c.deps ?? {});
    } catch (e) {
      if (!res.writableEnded) res.write(JSON.stringify({ kind: "error", error: e instanceof LabBusy ? e.message : (e instanceof Error ? e.message.split("\n")[0] : "The QA Lab failed.") }) + "\n");
    } finally {
      setActiveLabStop(null);
      c.lock.release();
    }
    res.end();
    return true;
  }
  throw new HttpError(404, "No such QA Lab route.");
}
