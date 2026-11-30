// Full app QA: the chat detector, the UI explorer against a fake app, phases that skip and carry on,
// cancel, the old snapshot format, storage ids, suite fixes and monkey/healing helpers. Everything is
// mocked: no app, browser or network is used.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectFullQa } from "../src/chat/full-qa-intent.ts";
import { listDefects } from "../src/defects/store.ts";
import { upsertExternalMcpServer } from "../src/plugins/mcp-hub.ts";
import type { McpConnectFn } from "../src/plugins/mcp-hub.ts";
import { runAppMcpQaSuite } from "../src/qa/app-mcp-qa.ts";
import { FullQaBusy, runFullAppQa, securityLayerResult } from "../src/qa/full-qa.ts";
import type { FullQaDeps } from "../src/qa/full-qa.ts";
import { findEdgeDriver, mulberry32, shrinkSequence } from "../src/qa/full-qa-layers.ts";
import { compactFullQa, fullQaRunDir, getFullQaRun, isFullQaRunId, listFullQaRuns } from "../src/qa/full-qa-store.ts";
import { classifyRisk, parseSnapshot } from "../src/qa/full-qa-types.ts";
import type { FullQaEvent, SnapEl } from "../src/qa/full-qa-types.ts";
import { safeQaScreenshotPath } from "../src/qa/harness_api.ts";
import { loadForbidden } from "../src/qa/safety.ts";
import { healSelector } from "../src/qa/selector-heal.ts";
import type { GuardConfig } from "../src/types.ts";

function makeCfg(): GuardConfig {
  const dir = mkdtempSync(join(tmpdir(), "reo-full-qa-"));
  return { root: dir, dataDir: join(dir, "data"), vaultDir: join(dir, "vault"), repos: [], busyProcesses: [] };
}

interface FakeOptions { stop?: string; staleOnce?: string; noDiagnostics?: boolean }
/** A tiny app: two routes, a dialog, a hidden button, a risky one, a run-ending one and a password box. */
function fakeApp(o: FakeOptions = {}) {
  const calls: { name: string; args: Record<string, any> }[] = [];
  const clicked: string[] = [];
  const state = { route: "#/home", dialog: false, seq: 0, errors: [] as { seq: number; level: string; source: string; text: string }[], stale: o.staleOnce, connections: 0, closed: 0 };
  const el = (ref: string, text: string, extra: Partial<SnapEl> = {}): SnapEl => ({ ref, tag: "button", testId: ref, text, labelled: true, ...extra });
  const elements = (): SnapEl[] => {
    if (state.dialog) return [el("dlg-ok", "Details tab", { inDialog: true })];
    if (state.route !== "#/home") return [el("boom", "Refresh list")];
    return [
      el("out", "Sign out"), el("save", "Save order"), el("open", "Open details"),
      el("ghost", "Ghost action", { hidden: true, hiddenReason: "display none" }),
      el("pw", "", { tag: "input", type: "password", ariaLabel: "Password" }),
      el("find", "", { tag: "input", type: "text", ariaLabel: "Find" }),
      { ref: "anon", tag: "button", labelled: false },
    ];
  };
  const names = ["ui_snapshot", "ui_click", "ui_type", "ui_press", "ui_clear", "ui_navigate", "ui_begin_run", "ui_end_run", ...(o.noDiagnostics ? [] : ["ui_diagnostics"])];
  const connectFn: McpConnectFn = async () => {
    state.connections++;
    return {
      listTools: async () => ({ tools: names.map((name) => ({ name, description: "" })) }),
      callTool: async ({ name, arguments: args = {} }) => {
        calls.push({ name, args });
        const ok = { content: [{ type: "text", text: "ok" }] };
        if (name === "ui_snapshot") return { content: [{ type: "text", text: "" }], structuredContent: { route: state.route, title: "App", routes: ["#/home", "#/list"], dialogOpen: state.dialog, count: 0, truncated: false, elements: elements(), duplicateIds: state.route === "#/list" ? ["row"] : [] } };
        if (name === "ui_navigate") { state.route = "#/" + String(args["url"]).replace(/^#?\/?/, ""); state.dialog = false; return ok; }
        if (name === "ui_press") { state.dialog = false; return ok; }
        if (name === "ui_diagnostics") return { content: [], structuredContent: { seq: state.seq, entries: state.errors.filter((e) => e.seq > Number(args["sinceSeq"] ?? -1)) } };
        if (name === "ui_click") {
          const ref = String(args["ref"]);
          if (state.stale === ref) { state.stale = undefined; return { isError: true, content: [{ type: "text", text: "stale ref" }] }; }
          if (o.stop === ref) return { content: [], structuredContent: { cancelled: true } };
          clicked.push(ref + (args["force"] ? ":force" : ""));
          if (ref === "open") state.dialog = true;
          if (ref === "boom") state.errors.push({ seq: ++state.seq, level: "error", source: "window", text: "TypeError: list is undefined" });
          return ok;
        }
        return ok;
      },
      close: async () => { state.closed++; },
    };
  };
  return { connectFn, calls, clicked, state };
}

const quiet: FullQaDeps = { sleep: async () => {}, env: {}, probeCdp: async () => { throw new Error("no debugging port in tests"); }, probeCua: async () => ({ available: false, command: "cua-driver", version: null }) };
function saveServer(cfg: GuardConfig, url = "http://127.0.0.1:4555/mcp"): string {
  return upsertExternalMcpServer(cfg.dataDir, { name: "Sample App Dev", transport: "http", url }).id;
}

test("the detector fires on explicit full-QA requests only", () => {
  for (const [text, app] of [
    ["do full QA test on AURA", "aura"], ["full QA on aura", null], ["run full QA on aura", "aura"], ["run full selenium and playwright tests on AURA", "aura"],
    ["test the whole aura app", "aura"], ["Can you do a complete QA of the Aura app?", "aura"], ["please run end-to-end tests on aura", "aura"],
  ] as [string, string | null][]) {
    if (app === null) continue;
    assert.equal(detectFullQa(text)?.app, app, text);
  }
  for (const text of [
    "how do I do full QA on Aura?", "How can we run full tests on aura", "don't run full QA on aura", "do not do full QA on AURA", "QA PR 12", "run full tests on PR #12",
    "do full QA on this branch", "what is full QA on aura", "test this change", "run full QA", "QA the latest change", "the full QA on aura failed yesterday", "/qa run",
  ]) assert.equal(detectFullQa(text), null, text);
});

test("the short command with no verb is a request too", () => {
  assert.equal(detectFullQa("full QA on aura failed yesterday"), null);
  assert.equal(detectFullQa("full QA on aura")?.app, "aura");
});

test("naming a whole app asks for the full run", () => {
  for (const text of ["QA the Aura app", "please test the aura app"]) assert.equal(detectFullQa(text)?.app, "aura", text);
  for (const text of ["test this app", "QA the app", "don't QA the Aura app", "how do I test the aura app", "test the login screen in the aura app"]) assert.equal(detectFullQa(text), null, text);
});

test("risk words order and flag, they do not block", () => {
  const list = loadForbidden(makeCfg().root);
  const risk = (e: Partial<SnapEl>): string => classifyRisk({ tag: "button", ...e }, list).risk;
  assert.equal(risk({ text: "Open details" }), "ordinary");
  assert.equal(risk({ text: "Save order" }), "risky");
  assert.equal(risk({ ariaLabel: "Send" }), "risky");
  assert.equal(risk({ testId: "delete-row", text: "x" }), "risky");
  assert.equal(risk({}), "risky");
  assert.equal(risk({ text: "Sign out" }), "run-ending");
  assert.equal(risk({ testId: "mcp-disconnect" }), "run-ending");
});

test("a full run clicks everything in risk order, uses refs, never types passwords, and skips layers honestly", async () => {
  const cfg = makeCfg();
  saveServer(cfg);
  const app = fakeApp({ staleOnce: "save" });
  const events: FullQaEvent[] = [];
  try {
    const r = await runFullAppQa(cfg, { app: "sample", seed: 7, onProgress: (e) => events.push(e) }, { ...quiet, connectFn: app.connectFn, layers: { monkey: async () => ({ status: "skipped", reason: "not in this test" }) } });
    assert.equal(app.state.connections, 1, "one connection for the whole run");
    assert.equal(app.state.closed, 1);
    const order = app.clicked;
    assert.ok(order.indexOf("open") < order.indexOf("save"), order.join());
    assert.equal(order.at(-1), "out", "the run-ending control is last");
    assert.ok(order.includes("save") && order.includes("anon") && order.includes("dlg-ok"), order.join());
    assert.ok(order.includes("ghost:force"));
    assert.ok(app.calls.filter((c) => c.name === "ui_click").every((c) => typeof c.args["ref"] === "string"));
    assert.ok(!app.calls.some((c) => c.args["ref"] === "pw"));
    assert.ok(app.calls.some((c) => c.name === "ui_type" && c.args["ref"] === "find"));
    assert.ok(app.calls.some((c) => c.name === "ui_press" && c.args["key"] === "Escape"));
    assert.equal(app.calls.at(-1)?.name, "ui_end_run");
    assert.ok(r.hidden.some((h) => h.outcome === "force-only"));
    assert.ok(r.riskyClicks.some((c) => c.label === "Save order") && r.riskyClicks.some((c) => c.risk === "run-ending"));
    assert.equal(r.verdict, "failed");
    assert.ok(r.failures.some((f) => f.phase === "explore" && /list is undefined/.test(f.actual)));
    const phase = (id: string) => r.phases.find((p) => p.id === id)!;
    assert.equal(r.phases.length, 11);
    for (const id of ["suites", "playwright", "deep", "selenium", "cua", "security", "api"]) {
      assert.equal(phase(id).status, "skipped", id);
      assert.ok(phase(id).reason, id);
    }
    assert.match(phase("playwright").reason!, /remote-debugging-port/);
    assert.equal(phase("a11y").status, "failed");
    assert.ok(r.a11y.some((a) => a.rule === "duplicate-id"));
    assert.ok(r.coverage.notReached >= 1);
    assert.ok(r.defectIds.length > 0 && listDefects(cfg.dataDir).length === new Set(r.defectIds).size);
    assert.equal(events[0]?.kind, "start");
    assert.equal(events.at(-1)?.kind, "done");
    // saved, listed and safe ids
    assert.ok(isFullQaRunId(r.runId), r.runId);
    assert.equal(getFullQaRun(cfg.dataDir, r.runId)?.verdict, "failed");
    assert.equal(listFullQaRuns(cfg.dataDir)[0]?.runId, r.runId);
    assert.match(readFileSync(join(fullQaRunDir(cfg.dataDir, r.runId), "report.md"), "utf8"), /Risky clicks/);
    assert.ok(JSON.stringify(compactFullQa(r, 20_000)).length <= 20_000);
  } finally {
    rmSync(cfg.root, { recursive: true, force: true });
  }
});

test("security layer: a check that was not measured or only partly measured is never a pass", () => {
  const measured = { name: "Dead code", status: "measured" as const, bad: [], note: "", unknownCount: 0 };
  const clean = securityLayerResult([measured]);
  assert.equal(clean.status, "passed");

  const partial = securityLayerResult([measured, { name: "Static analysis", status: "partial", bad: [], note: "Stopped at the cap.", unknownCount: 0 }]);
  assert.equal(partial.status, "skipped");
  assert.equal(partial.passed, 1);
  assert.equal(partial.skipped, 1);
  assert.match(partial.reason!, /Static analysis: partial/);

  const notMeasured = securityLayerResult([{ name: "Secret history scan", status: "not_measured", bad: [], note: "Not a git history.", unknownCount: 0 }]);
  assert.equal(notMeasured.status, "skipped");
  assert.equal(notMeasured.passed, 0);
  assert.match(notMeasured.reason!, /Secret history scan: not measured/);

  const unknown = securityLayerResult([{ name: "Dependency check", status: "measured", bad: [], note: "", unknownCount: 2 }]);
  assert.equal(unknown.status, "skipped");
  assert.match(unknown.reason!, /2 advisor(y|ies) with unknown severity/);

  const failing = securityLayerResult([{ name: "Dependency check", status: "partial", bad: ["CVE-1 (high)"], note: "", unknownCount: 0 }]);
  assert.equal(failing.status, "failed");

  assert.equal(securityLayerResult([]).status, "skipped");
});

test("storage refuses bad ids and screenshot paths stay inside a run's shots folder", () => {
  const cfg = makeCfg();
  for (const bad of ["..", "../x", "fq-1", "fq-abcdef-12345g", "fq-abcdef-123456/..", ""]) {
    assert.equal(getFullQaRun(cfg.dataDir, bad), null, bad);
    assert.throws(() => fullQaRunDir(cfg.dataDir, bad));
  }
  const shots = join(fullQaRunDir(cfg.dataDir, "fq-abcdef-123456"), "shots");
  mkdirSync(shots, { recursive: true });
  writeFileSync(join(shots, "a.png"), "x");
  writeFileSync(join(shots, "..", "b.png"), "x");
  assert.ok(safeQaScreenshotPath(cfg, join(shots, "a.png")));
  assert.equal(safeQaScreenshotPath(cfg, join(shots, "..", "b.png")), null);
  rmSync(cfg.root, { recursive: true, force: true });
});

test("no app, or a server that is not on this computer, blocks the UI layers and says what to do", async () => {
  const cfg = makeCfg();
  const app = fakeApp();
  const none = await runFullAppQa(cfg, { app: "sample" }, { ...quiet, connectFn: app.connectFn });
  assert.equal(none.verdict, "blocked");
  assert.match(none.phases[0]!.reason!, /Connect & Discover/);
  assert.equal(none.phases[1]!.status, "blocked");
  saveServer(cfg, "http://example.invalid/mcp");
  const remote = await runFullAppQa(cfg, { app: "sample" }, { ...quiet, connectFn: app.connectFn });
  assert.match(remote.phases[0]!.reason!, /not on this computer/);
  assert.equal(app.state.connections, 0);
  rmSync(cfg.root, { recursive: true, force: true });
});

test("a layer that throws does not stop the rest; only one run at a time", async () => {
  const cfg = makeCfg();
  saveServer(cfg);
  const app = fakeApp({ noDiagnostics: true });
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const first = runFullAppQa(cfg, { app: "sample" }, { ...quiet, connectFn: app.connectFn, layers: { explore: async () => { await gate; throw new Error("explorer broke"); }, api: async () => ({ status: "passed", passed: 1 }) } });
  await assert.rejects(runFullAppQa(cfg, { app: "sample" }, quiet), FullQaBusy);
  release();
  const r = await first;
  assert.equal(r.phases[1]!.status, "failed");
  assert.match(r.phases[1]!.reason!, /explorer broke/);
  assert.equal(r.phases.at(-1)!.status, "passed");
  rmSync(cfg.root, { recursive: true, force: true });
});

test("Stop from REO or from the app ends the run; later layers are blocked", async () => {
  for (const from of ["reo", "app"]) {
    const cfg = makeCfg();
    saveServer(cfg);
    const app = fakeApp(from === "app" ? { stop: "open" } : {});
    const ctrl = new AbortController();
    const r = await runFullAppQa(cfg, { app: "sample", signal: ctrl.signal, onProgress: (e) => { if (from === "reo" && e.kind === "action" && e.action.kind === "click") ctrl.abort(); } }, { ...quiet, connectFn: app.connectFn });
    assert.equal(r.verdict, "cancelled", from);
    assert.equal(r.phases.find((p) => p.id === "security")!.status, "blocked");
    assert.ok(!app.clicked.includes("out"));
    assert.equal(app.calls.at(-1)?.name, "ui_end_run");
    rmSync(cfg.root, { recursive: true, force: true });
  }
});

test("CDP layers run through an injected attach and always detach", async () => {
  const cfg = makeCfg();
  saveServer(cfg);
  let detached = 0;
  const r = await runFullAppQa(cfg, { app: "sample" }, {
    ...quiet, connectFn: fakeApp().connectFn, env: { AURA_CDP_URL: "http://127.0.0.1:9222" }, probeCdp: async () => "Edge",
    attach: async () => ({ browser: {} as never, page: {} as never, detach: async () => { detached++; } }),
    playwright: async () => { throw new Error("page broke"); }, deep: async () => ({ status: "passed", passed: 1, axeRan: true }),
    selenium: async () => ({ status: "skipped", reason: "no driver" }),
  });
  assert.equal(detached, 2);
  assert.equal(r.phases.find((p) => p.id === "playwright")!.status, "failed");
  assert.equal(r.phases.find((p) => p.id === "deep")!.status, "passed");
  rmSync(cfg.root, { recursive: true, force: true });
});

test("the old text-only snapshot still parses and is explored by selector", async () => {
  const text = 'Route: #/x\n<button data-testid="a" aria-label="b">text</button>';
  const snap = parseSnapshot({ content: [{ type: "text", text }] });
  assert.equal(snap.route, "#/x");
  assert.equal(snap.legacy, true);
  assert.equal(snap.elements[0]!.selector, '[data-testid="a"]');
  const cfg = makeCfg();
  saveServer(cfg);
  const clicks: unknown[] = [];
  const r = await runFullAppQa(cfg, { app: "sample" }, {
    ...quiet,
    connectFn: async () => ({
      listTools: async () => ({ tools: [{ name: "ui_snapshot" }, { name: "ui_click" }] }),
      callTool: async ({ name, arguments: args }) => { if (name === "ui_click") clicks.push(args?.["selector"]); return { content: [{ type: "text", text }] }; },
      close: async () => {},
    }),
  });
  assert.ok(clicks.includes('[data-testid="a"]'));
  assert.equal(r.phases.find((p) => p.id === "explore")!.status, "passed");
  rmSync(cfg.root, { recursive: true, force: true });
});

test("suites: a thrown step files a defect, a retry that passes is flaky, a stale selector heals only when unambiguous", async () => {
  const cfg = makeCfg();
  const serverId = saveServer(cfg);
  let tries = 0;
  const r = await runAppMcpQaSuite(cfg, { suite: { name: "S", description: "", serverId, selectors: {}, steps: [
    { id: "1", action: "assert_visible", label: "throws" },
    { id: "2", action: "snapshot", label: "wobbly" },
    { id: "3", action: "click", label: "Open orders", target: '[data-testid="open-orders"]' },
  ] } }, {
    call: async (tool, args) => {
      if (tool === "ui_assert_visible") throw new Error("socket closed");
      if (tool === "ui_snapshot") {
        if (++tries === 1) return { isError: true, content: [{ type: "text", text: "busy" }] };
        return { content: [], structuredContent: { route: "#/", elements: [{ ref: "r9", tag: "button", testId: "open-orders-button" }] } };
      }
      if (tool === "ui_click" && !args["ref"]) return { isError: true, content: [{ type: "text", text: "element not found" }] };
      return { content: [{ type: "text", text: "ok" }] };
    },
  });
  assert.deepEqual(r.steps.map((s) => s.status), ["failed", "flaky", "passed"]);
  assert.equal(r.steps[2]!.healed?.to, '[data-testid="open-orders-button"]');
  assert.equal(r.ok, false);
  assert.equal(r.defectIds.length, 1);
  const two = parseSnapshot({ structuredContent: { elements: [{ ref: "a", tag: "button", testId: "open-orders-a" }, { ref: "b", tag: "button", testId: "open-orders-b" }] } });
  assert.equal(healSelector('[data-testid="open-orders"]', two), null);
  rmSync(cfg.root, { recursive: true, force: true });
});

test("the random walk is seeded, failing sequences shrink, and msedgedriver is found in the setup folder", async () => {
  const a = mulberry32(42);
  const b = mulberry32(42);
  assert.deepEqual([a(), a(), a()], [b(), b(), b()]);
  assert.deepEqual(await shrinkSequence([1, 2, 3, 4, 5, 6, 7, 8], async (s) => s.includes(6), 20), [6]);
  const cfg = makeCfg();
  const dir = join(cfg.root, "SPIL-REO", "qa-tools");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "msedgedriver.exe"), "x");
  assert.equal(findEdgeDriver({ PATH: "", LOCALAPPDATA: cfg.root }), join(dir, "msedgedriver.exe"));
  assert.equal(findEdgeDriver({ PATH: "" }), null);
  assert.ok(existsSync(cfg.root));
  rmSync(cfg.root, { recursive: true, force: true });
});

test("the monkey walk finds an error and reports a seeded repro", async () => {
  const cfg = makeCfg();
  saveServer(cfg);
  const app = fakeApp();
  app.state.route = "#/list";
  const r = await runFullAppQa(cfg, { app: "sample", seed: 3 }, { ...quiet, connectFn: app.connectFn, layers: { explore: async () => ({ status: "passed", passed: 1 }) } });
  // explore was replaced, so the monkey phase has no explorer state of its own to rely on
  const failure = r.failures.find((f) => f.phase === "monkey");
  assert.ok(failure, JSON.stringify(r.phases));
  assert.equal(failure.seed, 3);
  assert.ok((failure.reproSteps?.length ?? 0) >= 2);
  rmSync(cfg.root, { recursive: true, force: true });
});
