// QA Lab HTTP routes: they need the launch token, a run needs the owner's confirmation first, and restore and
// status answer from the saved markers. The app connection is a fake.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GUARD_ROOT } from "../src/config.ts";
import { analyzeRepo } from "../src/qa/lab/lab-learn.ts";
import { createGuardServer, COOKIE_NAME } from "../src/server/server.ts";
import { fixtureUiDir, seed, tmpCfg } from "./chat-helpers.ts";
import { sampleScenario } from "./lab-sample-scenarios.ts";

const TOKEN = "l".repeat(48);

test("QA Lab routes: token needed, confirm before a run, stream events, saved runs, fixtures, restore and status", async () => {
  const cfg = tmpCfg();
  const db = seed();
  const repoPath = mkdtempSync(join(tmpdir(), "reo-lab-route-"));
  const snap = { repoName: "demo", repoPath, commit: "b".repeat(40), dirty: false, dirtyHash: "", files: ["README.md"], read: () => "# Demo\n\nThe QA MCP is at http://127.0.0.1:4555/mcp.\n" };
  const server = createGuardServer(cfg, {
    token: TOKEN,
    uiDir: fixtureUiDir(),
    complete: async () => ({ text: "x", usage: { input_tokens: 1, output_tokens: 1 } }),
    openIndex: () => ({ db, release: () => {} }),
    runProcess: async () => ({ code: 0, stdout: "", stderr: "" }),
    commandTable: async () => new Set(["qa"]),
    backendInfo: async () => ({ wanted: "auto", picked: "claude-cli", label: "Claude plan" }),
    qaLab: {
      learn: async () => ({ ...analyzeRepo(snap, { root: GUARD_ROOT }), cached: false }),
      sleep: async () => {}, env: {}, probeCdp: async () => { throw new Error("no port"); },
      connectFn: async () => ({
        listTools: async () => ({ tools: ["ui_snapshot", "ui_click"].map((name) => ({ name })) }),
        callTool: async ({ name }) => (name === "ui_snapshot"
          ? { content: [], structuredContent: { route: "#/home", routes: [], elements: [{ ref: "e1", tag: "button", text: "Open", labelled: true }] } }
          : { content: [] }),
        close: async () => {},
      }),
    },
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const headers = { Cookie: `${COOKIE_NAME}=${TOKEN}`, "Content-Type": "application/json" };
  const post = (path: string, body: unknown) => fetch(base + path, { method: "POST", headers, body: JSON.stringify(body) });
  try {
    assert.equal((await fetch(`${base}/api/qa/lab/status`)).status === 200, false, "needs the launch token");
    const status = (await (await fetch(`${base}/api/qa/lab/status`, { headers })).json()) as { running: boolean; pending: unknown[] };
    assert.deepEqual(status, { running: false, pending: [] });

    const learn = await post("/api/qa/lab/learn", { repoPath: "relative/path" });
    assert.equal(learn.status, 400, "a relative path is refused");

    const fixtures = (await (await post("/api/qa/lab/fixtures", {})).json()) as { files: { name: string }[] };
    assert.ok(fixtures.files.some((f) => f.name === "sample-order.pdf"));

    const none = (await (await fetch(`${base}/api/qa/lab/scenarios?repoPath=${encodeURIComponent(repoPath)}`, { headers })).json()) as { found: boolean; scenarios: unknown[] };
    assert.equal(none.found, false, "a repo without a scenarios folder has none");
    mkdirSync(join(repoPath, "DEMO-scenarios"));
    writeFileSync(join(repoPath, "DEMO-scenarios", "one.json"), JSON.stringify(sampleScenario()));
    const scenarios = (await (await fetch(`${base}/api/qa/lab/scenarios?repoPath=${encodeURIComponent(repoPath)}`, { headers })).json()) as { found: boolean; scenarios: { id: string }[]; problems: unknown[] };
    assert.equal(scenarios.found, true);
    assert.ok(scenarios.scenarios.some((s) => s.id === "order-pdf-sample"));
    assert.deepEqual(scenarios.problems, []);

    // A run asks first, and the question names what happens.
    const body = { repoPath, startApp: false, mcpUrl: "http://127.0.0.1:4555/mcp", flowIds: [] };
    const ask = await post("/api/qa/lab/run", body);
    assert.equal(ask.status, 409);
    const confirm = ((await ask.json()) as { confirm: { token: string; what: string; sends: string } }).confirm;
    assert.match(confirm.what, /already running/);
    assert.match(confirm.sends, /only ordinary controls are pressed/);
    const bad = await post("/api/qa/lab/run", { ...body, startApp: true, command: { argv: ["powershell", "-c", "x"] } });
    assert.equal(bad.status, 400, "a program that is not allowed is refused before any question");

    const text = await (await post("/api/qa/lab/run", { ...body, confirmToken: confirm.token })).text();
    const events = text.split("\n").filter(Boolean).map((l) => JSON.parse(l) as { kind: string; report?: { runId: string; attached: boolean; verdict: string } });
    assert.equal(events[0]!.kind, "start");
    assert.ok(events.some((e) => e.kind === "phase"));
    const done = events.at(-1)!;
    assert.equal(done.kind, "done");
    assert.equal(done.report!.attached, true);

    const list = (await (await fetch(`${base}/api/qa/lab/runs`, { headers })).json()) as { runs: { runId: string }[] };
    assert.equal(list.runs[0]!.runId, done.report!.runId);
    const one = (await (await fetch(`${base}/api/qa/lab/runs/${done.report!.runId}`, { headers })).json()) as { report: { runId: string } };
    assert.equal(one.report.runId, done.report!.runId);
    assert.equal((await fetch(`${base}/api/qa/lab/runs/..%2Fx`, { headers })).status, 404);
    assert.equal((await post("/api/qa/lab/restore", { runId: "lab-nothing-aaaaaa" })).status, 404);
    assert.equal((await post("/api/qa/lab/stop", {})).status, 200);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
