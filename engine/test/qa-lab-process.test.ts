// QA Lab phase 2: the process supervisor with a fake child, plus one real short-lived node child.
// No app is started. Lines are masked, states follow markers, a crash and Stop are reported.

import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { ProcessSupervisor, WITHHELD_LINE, childEnv, loadMarkers, validateCommand, waitUntilReady } from "../src/qa/lab/lab-process.ts";
import type { ChildLike } from "../src/qa/lab/lab-process.ts";
import { GUARD_ROOT } from "../src/config.ts";

class FakeChild extends EventEmitter {
  pid = 4242;
  stdout = new PassThrough();
  stderr = new PassThrough();
  killed = false;
  kill(): boolean { this.killed = true; return true; }
  end(code: number | null = 0): void { this.emit("exit", code, null); }
}
const asChild = (c: FakeChild): ChildLike => c as unknown as ChildLike;
const markers = loadMarkers(GUARD_ROOT);
const tick = (): Promise<void> => new Promise((r) => setImmediate(r));

function setup() {
  const child = new FakeChild();
  const events: string[] = [];
  const killed: number[] = [];
  const sup = new ProcessSupervisor({
    markers,
    spawnFn: () => asChild(child),
    killTree: async (c) => { killed.push(c.pid!); child.end(1); },
    onEvent: (e) => { if (e.kind === "state") events.push(e.state); },
  });
  return { child, sup, events, killed };
}

test("only allowed programs run, as an argument list, and secret-like environment is removed", () => {
  assert.equal(validateCommand(["cargo", "tauri", "dev"]), null);
  assert.equal(validateCommand(["npm.cmd", "run", "dev"]), null);
  assert.match(validateCommand(["powershell", "-c", "x"])!, /not an allowed program/);
  assert.match(validateCommand(["C:\\tools\\cargo.exe"])!, /bare name/);
  assert.match(validateCommand([])!, /short list/);
  assert.match(validateCommand("cargo tauri dev")!, /short list/);
  const env = childEnv({ PATH: "p", MY_API_KEY: "k", GITHUB_TOKEN: "t", DB_PASSWORD: "x", SERVICE_PAT: "y", CARGO_BUILD_JOBS: "4" });
  assert.equal(env["PATH"], "p");
  assert.equal(env["MY_API_KEY"], undefined);
  assert.equal(env["GITHUB_TOKEN"], undefined);
  assert.equal(env["DB_PASSWORD"], undefined);
  assert.equal(env["SERVICE_PAT"], undefined);
  assert.equal(env["CARGO_BUILD_JOBS"], "4", "the owner's value wins");
  assert.equal(childEnv({})["CARGO_BUILD_JOBS"], "1", "memory-safe default");
});

test("lines are split, colours removed, and a secret in the output is withheld before it is shown or saved", async () => {
  const dir = mkdtempSync(join(tmpdir(), "reo-proc-"));
  const logFile = join(dir, "terminal.log");
  const child = new FakeChild();
  const sup = new ProcessSupervisor({ markers, spawnFn: () => asChild(child), logFile });
  sup.start(["cargo", "tauri", "dev"], dir, {}, {});
  child.stdout.write("\u001b[32m   Compiling\u001b[0m aura v0.1\nsecond ");
  child.stdout.write("line\r\n");
  child.stderr.write("token ghp_" + "Ab3dE6gH9jK2mN5pQ8sT1vW4yZ7bC0eF3hJ6\n");
  await tick();
  const texts = sup.lines.map((l) => l.text);
  assert.ok(texts.includes("   Compiling aura v0.1"), JSON.stringify(texts));
  assert.ok(texts.includes("second line"));
  assert.ok(texts.includes(WITHHELD_LINE), "the secret line was replaced");
  assert.ok(!readFileSync(logFile, "utf8").includes("ghp_"), "and never written to the log");
  child.end(0);
});

test("states follow the output: building, error, ready only after the MCP answers, rebuilding, panic", async () => {
  const { child, sup, events } = setup();
  sup.start(["cargo", "tauri", "dev"], tmpdir(), {}, {});
  child.stderr.write("   Compiling aura v0.1\n");
  await tick();
  assert.equal(sup.state, "building");
  child.stderr.write("error[E0425]: cannot find value `x`\n");
  await tick();
  assert.equal(sup.state, "error");
  assert.equal(sup.findings.at(-1)!.kind, "error");
  child.stderr.write("   Compiling aura v0.1\n");
  child.stderr.write("[aura-qa-mcp] Dev QA MCP server listening on http://127.0.0.1:4321/mcp\n");
  await tick();
  assert.equal(sup.readyHint, true);
  assert.notEqual(sup.state, "ready", "a log line alone is not ready");
  sup.markReady("MCP answered");
  assert.equal(sup.state, "ready");
  child.stderr.write("   Compiling aura v0.1\n");
  await tick();
  assert.equal(sup.state, "rebuilding");
  child.stderr.write("thread 'main' panicked at src/lib.rs:10:5:\n");
  await tick();
  assert.equal(sup.findings.some((f) => f.kind === "panic"), true);
  assert.deepEqual(events.slice(0, 3), ["starting", "building", "error"]);
  child.end(101);
  await sup.waitExit();
  assert.equal(sup.state, "crashed");
  assert.equal(sup.findings.some((f) => f.kind === "crash"), true);
});

test("Stop ends the process tree and reports stopped, not crashed", async () => {
  const { child, sup, killed } = setup();
  sup.start(["node", "x.js"], tmpdir(), {}, {});
  const r = await sup.stop(2000);
  assert.equal(r.ended, true);
  assert.deepEqual(killed, [4242]);
  assert.equal(sup.state, "stopped");
  assert.equal(sup.findings.some((f) => f.kind === "crash"), false);
  assert.equal(child.killed, false, "the tree kill was used, not a plain kill");
});

test("waitUntilReady: ready when the probe answers, fails on a crash or timeout and names the first error", async () => {
  const a = setup();
  a.sup.start(["node", "x"], tmpdir(), {}, {});
  let n = 0;
  const ok = await waitUntilReady(a.sup, async () => ++n >= 3, { timeoutMs: 10_000, intervalMs: 1, sleep: async () => {} });
  assert.deepEqual(ok, { ok: true });
  assert.equal(a.sup.state, "ready");

  const b = setup();
  b.sup.start(["node", "x"], tmpdir(), {}, {});
  b.child.stderr.write("error: could not compile `aura`\n");
  await tick();
  const timeout = await waitUntilReady(b.sup, async () => false, { timeoutMs: 5, intervalMs: 5, sleep: async () => {} });
  assert.equal(timeout.ok, false);
  assert.match((timeout as { reason: string }).reason, /could not compile/);

  const c = setup();
  c.sup.start(["node", "x"], tmpdir(), {}, {});
  c.child.end(1);
  await tick();
  const crashed = await waitUntilReady(c.sup, async () => false, { timeoutMs: 1000, intervalMs: 1, sleep: async () => {} });
  assert.equal(crashed.ok, false);
  assert.match((crashed as { reason: string }).reason, /ended before it was ready/);
});

test("a real child process: output is streamed and Stop ends it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "reo-real-"));
  const sup = new ProcessSupervisor({ markers });
  sup.start(["node", "-e", "console.log('Compiling demo'); console.error('listening on http://127.0.0.1:1/mcp'); setInterval(() => {}, 1000)"], dir);
  const t0 = Date.now();
  while (sup.lines.length < 2 && Date.now() - t0 < 15_000) await new Promise((r) => setTimeout(r, 50));
  assert.ok(sup.lines.some((l) => l.text.includes("Compiling demo")), JSON.stringify(sup.lines));
  assert.equal(sup.readyHint, true);
  const r = await sup.stop(15_000);
  assert.equal(r.ended, true);
  assert.equal(sup.state, "stopped");
});
