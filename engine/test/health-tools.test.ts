// Tool health and setup, with a mocked process runner. Nothing is installed or run for real.

import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createGuardServer, COOKIE_NAME } from "../src/server/server.ts";
import { checkTools, loadCatalog, resetToolsCache, validateSetupNames, SetupRefused } from "../src/health/tools.ts";
import type { HealthToolsDeps } from "../src/health/tools.ts";
import { fixtureUiDir, seed, tmpCfg } from "./chat-helpers.ts";

const TOKEN = "h".repeat(48);

test("the catalog lists required prerequisites and installable tools, and setup names are checked against it", () => {
  const cat = loadCatalog();
  assert.ok(cat.filter((c) => c.required).map((c) => c.name).includes("node"));
  assert.ok(cat.every((c) => c.purpose && c.note));
  assert.deepEqual(validateSetupNames(["gitleaks", "gitleaks"]), ["gitleaks"]);
  for (const bad of [[], ["node"], ["gitleaks; calc"], ["../x"], "gitleaks", [1]]) assert.throws(() => validateSetupNames(bad), SetupRefused);
});

test("checkTools reports states from a fake runner and caches", async () => {
  resetToolsCache();
  const cfg = tmpCfg();
  const calls: string[] = [];
  const deps: HealthToolsDeps = {
    exec: async (file, args) => { calls.push(`${file} ${args.join(" ")}`); return { code: 1, stdout: "" }; },
    env: { PATH: "" }, probeCua: async () => ({ available: false, command: "cua-driver", version: null }),
  };
  const a = await checkTools(cfg, deps);
  assert.equal(a.tools.find((t) => t.tool === "node")!.state, "installed");
  assert.equal(a.tools.find((t) => t.tool === "gitleaks")!.state, "missing");
  assert.ok(a.missingRequired.includes("webview2"));
  assert.ok(a.tools.every((t) => !t.file || !/[\\/]/.test(t.file)));
  const n = calls.length;
  await checkTools(cfg, deps);
  assert.equal(calls.length, n, "second call used the cache");
  await checkTools(cfg, deps, true);
  assert.ok(calls.length > n);
});

test("routes: tools need the token, setup rejects unknown names, streams steps, and one runs at a time", async () => {
  resetToolsCache();
  const cfg = tmpCfg();
  const runs: string[][] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const server = createGuardServer(cfg, {
    token: TOKEN, uiDir: fixtureUiDir(), complete: async () => ({ text: "x", usage: { input_tokens: 1, output_tokens: 1 } }),
    openIndex: () => ({ db: seed(), release: () => {} }), runProcess: async () => ({ code: 0, stdout: "", stderr: "" }), commandTable: async () => new Set(),
    backendInfo: async () => ({ wanted: "auto", picked: "claude-cli", label: "x" }),
    healthTools: {
      exec: async () => ({ code: 1, stdout: "" }), env: { PATH: "" }, probeCua: async () => ({ available: false, command: "cua-driver", version: null }),
      setup: async (argv, _cwd, onLine) => {
        runs.push(argv);
        onLine(JSON.stringify({ tool: "gitleaks", state: "running", note: "" }));
        await gate;
        onLine(JSON.stringify({ tool: "gitleaks", state: "installed", note: "" }));
        return { code: 0 };
      },
    },
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const headers = { Cookie: `${COOKIE_NAME}=${TOKEN}`, "Content-Type": "application/json" };
  try {
    assert.notEqual((await fetch(`${base}/api/health/tools`)).status, 200);
    const list = (await (await fetch(`${base}/api/health/tools`, { headers })).json()) as { tools: { tool: string }[] };
    assert.ok(list.tools.length > 5);
    const bad = await fetch(`${base}/api/health/setup`, { method: "POST", headers, body: JSON.stringify({ tools: ["gitleaks; calc"] }) });
    assert.equal(bad.status, 400);
    assert.equal(runs.length, 0);
    const first = fetch(`${base}/api/health/setup`, { method: "POST", headers: { ...headers, Accept: "application/x-ndjson" }, body: JSON.stringify({ tools: ["gitleaks"] }) });
    await new Promise((r) => setTimeout(r, 100));
    const second = await (await fetch(`${base}/api/health/setup`, { method: "POST", headers: { ...headers, Accept: "application/x-ndjson" }, body: JSON.stringify({ tools: ["gitleaks"] }) })).text();
    assert.match(second, /already running/);
    release();
    const events = (await (await first).text()).split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, any>);
    assert.deepEqual(events.filter((e) => e.type === "step").map((e) => e.state), ["running", "installed"]);
    assert.equal(events.at(-1)!.type, "done");
    assert.equal(runs.length, 1);
    assert.deepEqual(runs[0]!.slice(-2), ["-Only", "gitleaks"]);
  } finally {
    await new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); });
  }
});
