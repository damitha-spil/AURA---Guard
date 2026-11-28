import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { openDb } from "../src/index/db.ts";
import { buildServer } from "../src/mcp/server.ts";
import { executeReoTool } from "../src/tools/execute.ts";
import type { GuardConfig } from "../src/types.ts";
import { MAX_REPORT_CHARS, MAX_REPORTED_RISKY_CLICKS, fullQaRunReport, fullQaRunStatus } from "../src/qa/full-qa-readonly.ts";
// Planted key-shaped value: the masking detector must catch it. The public AWS docs example is skipped as fake.
import { isFullQaRunId, saveFullQaRun } from "../src/qa/full-qa-store.ts";
import type { FullQaResult } from "../src/qa/full-qa-types.ts";

const RUN_A = "fq-abc123-0a1b2c";
const RUN_B = "fq-def456-3d4e5f";

function fixture(runId: string, startedAt: string, over: Partial<FullQaResult> = {}): FullQaResult {
  const base = {
    runId, app: "Example App", startedAt, finishedAt: startedAt, durationMs: 42_000,
    verdict: "failed", notice: "Clicks in this run are real.",
    phases: [
      { id: "connect", title: "Connect", status: "passed", counts: { passed: 1, failed: 0, skipped: 0, blocked: 0 }, durationMs: 5 },
      { id: "explore", title: "Explore", status: "failed", counts: { passed: 3, failed: 1, skipped: 0, blocked: 0 }, durationMs: 9 },
      { id: "selenium", title: "Selenium suites", status: "skipped", reason: "Selenium driver not installed.", counts: { passed: 0, failed: 0, skipped: 1, blocked: 0 }, durationMs: 0 },
    ],
    totals: { passed: 4, failed: 1, skipped: 1, blocked: 0 },
    actions: [{ seq: 1, phase: "explore", kind: "click", route: "#/home", target: "Open", via: "bridge", status: "passed", durationMs: 3, detail: "" }],
    actionsDropped: 0,
    routes: [], coverage: { found: 2, clicked: 2, notReached: 0 },
    failures: [{ id: "f1", phase: "explore", title: "Save shows error", route: "#/form", target: "Save", expected: "saved", actual: "error 500", severity: "high" }],
    flaky: [], hidden: [], a11y: [], security: [],
    riskyClicks: [{ label: "Delete item", route: "#/list", risk: "risky", reason: "label matches delete", via: "bridge" }],
    readiness: [], seed: 7, screenshots: ["shots/secret.png"], artifacts: ["trace.zip"], defectIds: [], cancelled: false,
  } as unknown as FullQaResult;
  return { ...base, ...over };
}

function tempDataDir(): string {
  return mkdtempSync(join(tmpdir(), "fq-readonly-"));
}

/** Every file under dir with its size and mtime. Used to prove a read does not write. */
function snapshotTree(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else out.set(p, `${st.size}:${st.mtimeMs}`);
    }
  };
  walk(dir);
  return out;
}

const cfgFor = (dataDir: string): GuardConfig => ({ dataDir } as unknown as GuardConfig);

test("run id validation rejects path characters and traversal", () => {
  assert.equal(isFullQaRunId("../x"), false);
  assert.equal(isFullQaRunId("..\\x"), false);
  assert.equal(isFullQaRunId("fq-abc123-0a1b2c/../../secrets"), false);
  assert.equal(isFullQaRunId(RUN_A), true);

  const dataDir = tempDataDir();
  try {
    const r = fullQaRunReport(dataDir, "../x");
    assert.ok("error" in r, "report must refuse a traversal id");
    assert.ok("error" in fullQaRunReport(dataDir, 42));
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("status for no saved runs is 'none', and 'running' while a run is active", () => {
  const dataDir = tempDataDir();
  try {
    const none = fullQaRunStatus(dataDir, false);
    assert.equal(none.status, "none");
    assert.equal(none.runId, null);
    assert.deepEqual(none.phases, []);

    const busy = fullQaRunStatus(dataDir, true);
    assert.equal(busy.status, "running");
    assert.equal(busy.runId, null);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("status reports the latest saved run with phase counts and no trace, screenshots or actions", async () => {
  const dataDir = tempDataDir();
  try {
    saveFullQaRun(dataDir, fixture(RUN_A, "2026-11-01T10:00:00.000Z"));
    saveFullQaRun(dataDir, fixture(RUN_B, "2026-11-02T10:00:00.000Z", { verdict: "cancelled", cancelled: true }));

    const s = fullQaRunStatus(dataDir, false);
    assert.equal(s.runId, RUN_B, "latest by start time");
    assert.equal(s.status, "cancelled");
    assert.deepEqual(s.totals, { passed: 4, failed: 1, skipped: 1, flaky: 0 });
    assert.equal(s.phases[1]?.failed, 1);

    const json = JSON.stringify(await executeReoTool(cfgFor(dataDir), "qa_full_run_status", {}));
    assert.ok(!json.includes("secret.png"), "no screenshot paths");
    assert.ok(!json.includes("trace.zip"), "no artifacts");
    assert.ok(!json.includes('"actions"'), "no action trace");
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("report output is capped and lists at most 20 risky clicks", () => {
  const dataDir = tempDataDir();
  try {
    const failures = Array.from({ length: 300 }, (_, i) => ({
      id: `f${i}`, phase: "explore", title: `Failure ${i} ${"x".repeat(400)}`, route: "#/r", target: `t${i}`,
      expected: "e".repeat(500), actual: "a".repeat(500), severity: "medium",
    }));
    const riskyClicks = Array.from({ length: 150 }, (_, i) => ({ label: `Risky ${i}`, route: "#/r", risk: "risky", via: "bridge" }));
    // The layer table has no count limit, so 300 layers force the global cap.
    const phases = Array.from({ length: 300 }, (_, i) => ({
      id: "explore", title: `Layer ${i} ${"y".repeat(80)}`, status: "passed", counts: { passed: 1, failed: 0, skipped: 0, blocked: 0 }, durationMs: 1,
    }));
    saveFullQaRun(dataDir, fixture(RUN_A, "2026-11-01T10:00:00.000Z", { failures, riskyClicks, phases } as Partial<FullQaResult>));

    const r = fullQaRunReport(dataDir, RUN_A);
    assert.ok("markdown" in r);
    assert.ok(r.markdown.length <= MAX_REPORT_CHARS, `capped, got ${r.markdown.length}`);
    assert.equal(r.truncated, true);
    assert.match(r.markdown, /Report cut at the size limit/);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("a realistic worst case fits the cap with failures and risky clicks intact", () => {
  const dataDir = tempDataDir();
  try {
    const failures = Array.from({ length: 300 }, (_, i) => ({
      id: `f${i}`, phase: "explore", title: `Failure ${i} ${"x".repeat(400)}`, route: "#/r", target: `t${i}`,
      expected: "e".repeat(500), actual: "a".repeat(500), severity: "medium",
    }));
    const riskyClicks = Array.from({ length: 150 }, (_, i) => ({ label: `Risky ${i} ${"z".repeat(300)}`, route: "#/r", risk: "risky", via: "bridge", reason: "r".repeat(300) }));
    saveFullQaRun(dataDir, fixture(RUN_A, "2026-11-01T10:00:00.000Z", { failures, riskyClicks } as Partial<FullQaResult>));
    const r = fullQaRunReport(dataDir, RUN_A);
    assert.ok("markdown" in r);
    assert.equal(r.truncated, false, `should fit, got ${r.markdown.length} chars`);
    assert.match(r.markdown, /Failures \(300\)/);
    assert.match(r.markdown, /Risky clicks \(150 in total\)/);
    assert.equal(r.markdown.split("\n").filter((l) => l.startsWith("- Risky ")).length, MAX_REPORTED_RISKY_CLICKS);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("report masks secrets and keeps the phase and skipped-reason summary", () => {
  const dataDir = tempDataDir();
  try {
    // Built at run time so secret scanners do not read this fake key as a real one.
    const key = ["AKIA", "Q7W3RT5LMNPX2YHD"].join("");
    saveFullQaRun(dataDir, fixture(RUN_A, "2026-11-01T10:00:00.000Z", {
      failures: [{ id: "f1", phase: "explore", title: `Leaks ${key}`, route: "#/x", target: "y", expected: "none", actual: key, severity: "high" }],
    } as Partial<FullQaResult>));
    const r = fullQaRunReport(dataDir, RUN_A);
    assert.ok("markdown" in r);
    assert.ok(!r.markdown.includes(key), "raw key must not appear");
    assert.match(r.markdown, /Selenium driver not installed\./);
    assert.match(r.markdown, /\| Explore \| failed \| 3 \| 1 \| 0 \|/);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("neither tool writes to disk", async () => {
  const dataDir = tempDataDir();
  try {
    saveFullQaRun(dataDir, fixture(RUN_A, "2026-11-01T10:00:00.000Z"));
    mkdirSync(join(dataDir, "qa", "full", RUN_A), { recursive: true });
    const before = snapshotTree(dataDir);
    await executeReoTool(cfgFor(dataDir), "qa_full_run_status", {});
    await executeReoTool(cfgFor(dataDir), "qa_full_run_report", { runId: RUN_A });
    await executeReoTool(cfgFor(dataDir), "qa_full_run_report", { runId: "../x" });
    assert.deepEqual(snapshotTree(dataDir), before);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("both tools are registered and no run-start tool exists in the MCP server", async () => {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const server = buildServer(openDb(":memory:"), "dev");
  const client = new Client({ name: "t", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const names = (await client.listTools()).tools.map((t) => t.name);
  assert.ok(names.includes("qa_full_run_status"));
  assert.ok(names.includes("qa_full_run_report"));
  assert.ok(!names.some((n) => /^qa_full_(run)?_?(start|stop|cancel|run)$/.test(n)), "no tool starts or stops a run");
  for (const t of (await client.listTools()).tools.filter((x) => x.name.startsWith("qa_full_run_"))) {
    assert.match(t.description ?? "", /read-only/i, `${t.name} must say it is read-only`);
  }
});

test("report lists exactly the first 20 risky clicks and counts the rest", () => {
  const dataDir = tempDataDir();
  try {
    const riskyClicks = Array.from({ length: 150 }, (_, i) => ({ label: `Risky ${i}`, route: "#/r", risk: "risky", via: "bridge" }));
    saveFullQaRun(dataDir, fixture(RUN_A, "2026-11-01T10:00:00.000Z", { riskyClicks } as Partial<FullQaResult>));
    const r = fullQaRunReport(dataDir, RUN_A);
    assert.ok("markdown" in r);
    assert.equal(r.truncated, false);
    assert.match(r.markdown, /Risky clicks \(150 in total\)/);
    const listed = r.markdown.split("\n").filter((l) => l.startsWith("- Risky "));
    assert.equal(listed.length, MAX_REPORTED_RISKY_CLICKS);
    assert.match(r.markdown, /130 more risky clicks not listed/);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
