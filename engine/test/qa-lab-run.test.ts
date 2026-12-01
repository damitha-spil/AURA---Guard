// The whole QA Lab run with fakes: a fake process that changes the app's data folder, a fake QA MCP app and a
// temporary data folder. The app's data must be back exactly as it was in every case, including a crash, a Stop
// and an app that never becomes ready. No real app, build or network is used.

import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { GUARD_ROOT } from "../src/config.ts";
import type { SnapEl } from "../src/qa/full-qa-types.ts";
import { analyzeRepo } from "../src/qa/lab/lab-learn.ts";
import type { RepoSnapshot } from "../src/qa/lab/lab-learn.ts";
import type { ChildLike } from "../src/qa/lab/lab-process.ts";
import { getLabReport, getLabTerminal, listLabRuns } from "../src/qa/lab/lab-report.ts";
import { buildManifest, listPendingRestores } from "../src/qa/lab/lab-restore.ts";
import { LabBusy, runQaLab } from "../src/qa/lab/lab-run.ts";
import type { LabDeps } from "../src/qa/lab/lab-run.ts";
import type { LabEvent } from "../src/qa/lab/lab-types.ts";
import type { GuardConfig } from "../src/types.ts";

function snapshot(): RepoSnapshot {
  const files: Record<string, string> = {
    "package.json": JSON.stringify({ scripts: { dev: "cargo tauri dev" } }),
    "src/router.ts": 'export const ROUTES = ["home", "settings"] as const;\n',
    "src/copy.ts": 'export const w = { title: "Welcome home" };\n',
    "docs/qa.md": "# QA\n\nThe QA MCP of the dev app listens on http://127.0.0.1:4555/mcp.\n",
    "AGENTS.md": "# Rules\n\n- Never write to the ERP without approval.\n",
    "src-tauri/tauri.conf.json": JSON.stringify({ productName: "Demo App", identifier: "com.example.demo" }),
  };
  return { repoName: "demo", repoPath: mkdtempSync(join(tmpdir(), "reo-run-repo-")), commit: "a".repeat(40), dirty: false, dirtyHash: "", files: Object.keys(files), read: (p) => files[p] ?? null };
}

class FakeChild extends EventEmitter {
  pid = 99;
  stdout = new PassThrough();
  stderr = new PassThrough();
  kill(): boolean { return true; }
  end(code: number | null = 0): void { this.emit("exit", code, null); }
}

interface Rig { cfg: GuardConfig; data: string; deps: LabDeps; events: LabEvent[]; clicked: string[]; spawned: string[][]; child: () => FakeChild | null; appWrites: () => void }

function rig(o: { ready?: boolean; crashOnStart?: boolean; abortAfterSnapshots?: number; ctrl?: AbortController; busy?: string[]; noData?: boolean } = {}): Rig {
  const dir = mkdtempSync(join(tmpdir(), "reo-run-"));
  const cfg: GuardConfig = { root: GUARD_ROOT, dataDir: join(dir, "reo"), vaultDir: join(dir, "vault"), repos: [], busyProcesses: ["cargo"] };
  const data = join(dir, "x", "y", "com.example.demo");
  mkdirSync(join(data, "agents"), { recursive: true });
  writeFileSync(join(data, "config.json"), '{"theme":"dark"}');
  writeFileSync(join(data, "secrets.enc.json"), Buffer.from([9, 8, 7, 0, 255]));
  writeFileSync(join(data, "memory.db"), "original chat");
  const clicked: string[] = [];
  const spawned: string[][] = [];
  const events: LabEvent[] = [];
  let child: FakeChild | null = null;
  let snaps = 0;
  const appWrites = (): void => {
    writeFileSync(join(data, "config.json"), '{"theme":"changed by app"}');
    writeFileSync(join(data, "orders.db"), "new orders file");
    mkdirSync(join(data, "workspace"), { recursive: true });
    writeFileSync(join(data, "workspace", "tmp.txt"), "x");
  };
  const els = (route: string): SnapEl[] => (route === "#/home"
    ? [{ ref: "nav", tag: "a", href: "#/settings", text: "Settings", labelled: true }, { ref: "ok", tag: "button", text: "Show tips", labelled: true }, { ref: "out", tag: "button", text: "Sign out", labelled: true }]
    : [{ ref: "back", tag: "button", text: "Back", labelled: true }]);
  let route = "#/home";
  const deps: LabDeps = {
    learn: async () => ({ ...analyzeRepo(snapshot(), { root: GUARD_ROOT }), cached: false }),
    spawnFn: (program, args) => {
      spawned.push([program, ...args]);
      child = new FakeChild();
      appWrites();
      const c = child;
      setImmediate(() => {
        c.stderr.write("   Compiling demo v0.1\n");
        if (o.crashOnStart) { c.stderr.write("thread 'main' panicked at src/main.rs:1:1:\n"); setImmediate(() => c.end(101)); }
        else c.stderr.write("[qa-mcp] listening on http://127.0.0.1:4555/mcp\n");
      });
      return c as unknown as ChildLike;
    },
    killTree: async () => { child?.end(1); },
    connectFn: async () => {
      if (o.ready === false || !child) throw new Error("connection refused");
      return {
        listTools: async () => ({ tools: ["ui_snapshot", "ui_click", "ui_type", "ui_navigate", "ui_press", "ui_diagnostics", "ui_begin_run", "ui_end_run"].map((name) => ({ name })) }),
        callTool: async ({ name, arguments: a = {} }) => {
          if (name === "ui_snapshot") {
            snaps++;
            if (o.abortAfterSnapshots !== undefined && snaps > o.abortAfterSnapshots) o.ctrl?.abort();
            return { content: [], structuredContent: { route, routes: ["#/home", "#/settings"], dialogOpen: false, count: 0, truncated: false, elements: els(route), duplicateIds: [] } };
          }
          if (name === "ui_navigate") route = "#/" + String(a["url"]).replace(/^#?\/?/, "");
          if (name === "ui_click") clicked.push(String(a["ref"]));
          return { content: [{ type: "text", text: "ok" }], structuredContent: { seq: 0, entries: [] } };
        },
        close: async () => {},
      };
    },
    // Yields to the event loop so the fake process can write its lines between polls.
    sleep: () => new Promise<void>((r) => setImmediate(r)),
    env: {},
    probeCdp: async () => { throw new Error("no debugging port in tests"); },
    busy: async (names) => (names.length && o.busy ? o.busy : []),
    lowMemory: () => false,
    ...(o.noData ? {} : { appDirs: [{ id: "data", root: data }] }),
    readyTimeoutMs: 20_000,
  };
  return { cfg, data, deps, events, clicked, spawned, child: () => child, appWrites };
}

const run = (r: Rig, extra: Partial<Parameters<typeof runQaLab>[1]> = {}, ctrl?: AbortController) =>
  runQaLab(r.cfg, { repoPath: "ignored-by-fake-learn", startApp: true, flowIds: ["order-attach-and-match-shapes"], readyTimeoutMs: 20_000, ...(ctrl ? { signal: ctrl.signal } : {}), onProgress: (e) => r.events.push(e), ...extra }, r.deps);

test("a full run: starts the app, checks screens in safe mode, blocks the attach flow, restores the data and writes the report", async () => {
  const r = rig();
  const before = (await buildManifest(r.data)).entries;
  const report = await run(r);
  const status = Object.fromEntries(report.phases.map((p) => [p.id, p.status]));
  assert.equal(status["learn"], "passed");
  assert.equal(status["protect"], "passed");
  assert.equal(status["start"], "passed", JSON.stringify(report.phases));
  assert.equal(status["connect"], "passed");
  assert.equal(status["screens"], "passed", JSON.stringify(report.phases.find((p) => p.id === "screens")));
  assert.equal(status["flows"], "blocked", "the attach step has no way to run without the debugging port");
  assert.equal(status["scenarios"], "skipped");
  assert.equal(status["restore"], "passed");
  assert.deepEqual(r.spawned[0], ["cargo", "tauri", "dev"]);
  assert.ok(r.clicked.includes("ok") || r.clicked.includes("nav"), "an ordinary control was pressed");
  assert.ok(!r.clicked.includes("out"), "Sign out was not pressed in safe mode");
  assert.ok(report.screens.some((s) => s.route.includes("home") && s.visited));
  assert.ok(report.screens.some((s) => s.notPressed.some((n) => /Sign out/.test(n.label))));
  assert.ok(report.flows.length === 1 && report.flows[0]!.status === "blocked");
  assert.ok(report.notCovered.some((n) => /dev:qa|ui_set_files/.test(n.why)), JSON.stringify(report.notCovered));
  assert.ok(report.notCovered.some((n) => /800, 1100 and 1440/.test(n.what)));
  assert.equal(report.restore?.ok, true, report.restore?.summary ?? "");
  assert.deepEqual((await buildManifest(r.data)).entries, before, "the app's data is exactly as it was");
  assert.equal(readFileSync(join(r.data, "config.json"), "utf8"), '{"theme":"dark"}');
  assert.equal(existsSync(join(r.data, "orders.db")), false);
  assert.equal(listPendingRestores(r.cfg.dataDir).length, 0);
  assert.equal(report.verdict, "incomplete");
  assert.ok(report.process.timeline.some((t) => t.state === "ready"));
  assert.ok(getLabTerminal(r.cfg.dataDir, report.runId).some((l) => l.includes("Compiling demo")));
  assert.equal(getLabReport(r.cfg.dataDir, report.runId)?.runId, report.runId);
  assert.equal(listLabRuns(r.cfg.dataDir)[0]?.restored, true);
  assert.ok(existsSync(join(r.cfg.dataDir, "qa", "lab", report.runId, "report.md")));
  assert.equal(existsSync(join(r.cfg.dataDir, "qa", "lab", report.runId, "before")), false, "the copy is deleted after a verified restore");
  assert.ok(r.events.some((e) => e.kind === "line") && r.events.some((e) => e.kind === "state") && r.events.at(-1)!.kind === "done");
});

test("an app that panics and exits before it is ready: the report names the panic and the data is still restored", async () => {
  const r = rig({ crashOnStart: true, ready: false });
  const report = await run(r);
  const start = report.phases.find((p) => p.id === "start")!;
  assert.equal(start.status, "blocked");
  assert.match(start.reason!, /ended before it was ready/);
  assert.ok(report.process.findings.some((f) => f.kind === "panic"));
  assert.ok(report.process.findings.some((f) => f.kind === "crash"));
  assert.equal(report.restore?.ok, true);
  assert.equal(readFileSync(join(r.data, "config.json"), "utf8"), '{"theme":"dark"}');
  assert.equal(report.verdict, "failed", "a panic is a failure, not just 'blocked'");
});

test("an app that never answers: blocked with the reason, nothing left behind", async () => {
  const r = rig({ ready: false });
  const report = await run(r, { readyTimeoutMs: 10 });
  assert.equal(report.phases.find((p) => p.id === "start")!.status, "blocked");
  assert.match(report.phases.find((p) => p.id === "start")!.reason!, /not ready after/);
  assert.equal(report.restore?.ok, true);
  assert.equal(existsSync(join(r.data, "orders.db")), false);
});

test("Stop in the middle of the screens: the run is cancelled, the app is stopped and its data is restored", async () => {
  const ctrl = new AbortController();
  const r = rig({ abortAfterSnapshots: 3, ctrl });
  const report = await run(r, {}, ctrl);
  assert.equal(report.verdict, "cancelled");
  assert.equal(report.cancelled, true);
  const restore = report.phases.find((p) => p.id === "restore")!;
  assert.equal(restore.status, "passed", "restoring is not skipped by a Stop");
  assert.equal(report.restore?.ok, true);
  assert.equal(readFileSync(join(r.data, "config.json"), "utf8"), '{"theme":"dark"}');
  assert.equal(existsSync(join(r.data, "workspace")), false);
  assert.equal(r.child() !== null && report.process.exit !== null, true, "the process was ended");
});

test("stop the running copy first: what runs from the repo is stopped, then the run goes on", async () => {
  const r = rig({ busy: ["cargo"] });
  let busyNow = true;
  const stoppedIn: string[] = [];
  r.deps.busy = async (names) => (names.length && busyNow && names.includes("cargo") ? ["cargo"] : []);
  r.deps.stopIn = async (folder) => { stoppedIn.push(folder); busyNow = false; return ["cargo.exe", "personal-agent.exe"]; };
  const report = await run(r, { stopRunning: true });
  const protect = report.phases.find((p) => p.id === "protect")!;
  assert.equal(protect.status, "passed", JSON.stringify(protect));
  assert.equal(stoppedIn.length, 1);
  assert.match((protect.notes ?? []).join(" "), /Stopped the running copy first: cargo\.exe, personal-agent\.exe/);

  const without = rig({ busy: ["cargo"] });
  without.deps.stopIn = async () => { throw new Error("must not stop without the option"); };
  const blocked = await run(without);
  assert.match(blocked.phases.find((p) => p.id === "protect")!.reason!, /Stop the running copy, then start it/);
});

test("refused up front: a build is running, the app is already open, or its data folder is unknown", async () => {
  const busy = rig({ busy: ["cargo"] });
  const a = await run(busy);
  assert.equal(a.phases.find((p) => p.id === "protect")!.status, "blocked");
  assert.match(a.phases.find((p) => p.id === "protect")!.reason!, /cargo.*running/);
  assert.equal(busy.spawned.length, 0, "nothing was started");
  assert.equal(readFileSync(join(busy.data, "config.json"), "utf8"), '{"theme":"dark"}');
  assert.equal(a.restore, null);

  const none = rig({ noData: true });
  const b = await run(none);
  assert.match(b.phases.find((p) => p.id === "protect")!.reason!, /data folder was not found/);
  assert.equal(none.spawned.length, 0);
  const allowed = await run(rig({ noData: true }), { allowUnprotected: true });
  assert.equal(allowed.phases.find((p) => p.id === "protect")!.status, "skipped");
  assert.equal(allowed.phases.find((p) => p.id === "start")!.status, "passed");
});

test("attach mode starts nothing, protects nothing, and says so", async () => {
  const r = rig();
  const spawnedBefore = r.spawned.length;
  // The fake only answers once its process exists, so give it one the way a person would have started it.
  const first = r.deps.spawnFn!("cargo", ["tauri", "dev"], { cwd: ".", env: {} });
  void first;
  const report = await run(r, { startApp: false });
  assert.equal(r.spawned.length, spawnedBefore + 1, "REO itself spawned nothing");
  assert.equal(report.attached, true);
  assert.equal(report.phases.find((p) => p.id === "protect")!.status, "skipped");
  assert.equal(report.phases.find((p) => p.id === "start")!.status, "passed", "it attached to the running app");
  assert.equal(report.restore, null);
});

test("only one run at a time", async () => {
  const r = rig();
  const first = run(r);
  await assert.rejects(() => run(rig()), LabBusy);
  await first;
});
