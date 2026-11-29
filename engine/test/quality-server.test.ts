// Code quality through the real server (plan phase 2A, review round 2): session cookie, Origin and
// Host checks, a real scan, and the heavy-job lock free afterwards.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import type { AddressInfo } from "node:net";
import { COOKIE_NAME, createGuardServer } from "../src/server/server.ts";
import { fixtureUiDir, seed, tmpCfg } from "./chat-helpers.ts";

test("code-quality scan over the real server: no cookie 401, wrong origin 403, real scan 200, lock free after", async () => {
  const repo = mkdtempSync(join(tmpdir(), "reo-quality-srv-"));
  execFileSync("git", ["-C", repo, "init", "-b", "main"], { stdio: "ignore" });
  mkdirSync(dirname(join(repo, "src", "a.ts")), { recursive: true });
  writeFileSync(join(repo, "src", "a.ts"), "export const a = 1;\n", "utf8");
  execFileSync("git", ["-C", repo, "add", "-A"], { stdio: "ignore" });
  execFileSync("git", ["-C", repo, "-c", "user.email=qa@example.com", "-c", "user.name=QA", "commit", "-m", "init"], { stdio: "ignore" });

  const cfg = tmpCfg();
  cfg.repos = [{ id: "sample", path: repo }];
  const TOKEN = "q".repeat(48);
  const server = createGuardServer(cfg, {
    token: TOKEN,
    uiDir: fixtureUiDir(),
    openIndex: () => ({ db: seed(), release: () => {} }),
    complete: async () => ({ text: "{}", usage: { input_tokens: 1, output_tokens: 1 } }),
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  const body = JSON.stringify({ repoId: "sample", branch: "main", adapters: ["measure-code"] });
  try {
    const none = await fetch(`${base}/api/code-quality/scan`, { method: "POST", headers: { "Content-Type": "application/json" }, body });
    assert.equal(none.status, 401);

    const wrongOrigin = await fetch(`${base}/api/code-quality/scan`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `${COOKIE_NAME}=${TOKEN}`, Origin: "http://evil.example" },
      body,
    });
    assert.equal(wrongOrigin.status, 403);

    const ok = await fetch(`${base}/api/code-quality/scan`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `${COOKIE_NAME}=${TOKEN}`, Origin: base },
      body,
    });
    assert.equal(ok.status, 200, await ok.clone().text());
    const out = (await ok.json()) as { snapshot: { gate: { result: string }; branch: string } };
    assert.equal(out.snapshot.branch, "main");
    assert.notEqual(out.snapshot.gate.result, "pass", "one measured check is never a pass");

    // The lock is free again: a second scan is accepted, not refused as busy.
    const again = await fetch(`${base}/api/code-quality/scan`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `${COOKIE_NAME}=${TOKEN}`, Origin: base },
      body,
    });
    assert.equal(again.status, 200);
  } finally {
    await new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); });
    rmSync(repo, { recursive: true, force: true });
    rmSync(cfg.root, { recursive: true, force: true });
  }
});
