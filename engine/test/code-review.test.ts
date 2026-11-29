// Code Review Studio: whole-branch read-only scanning, multi-engine orchestration,
// official provider sign-in/sign-up URLs, encrypted keys, confirmGate, and export.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { SecretBackend } from "../src/brain/keystore.ts";
import { exportFile } from "../src/reports/export.ts";
import { listBranchTree, listCodeReviewRuns, readBranchBlobView, runComprehensiveCodeReview } from "../src/review/branch-review.ts";
import { configureReviewProvider, OFFICIAL_REVIEW_AUTH_URLS, startOfficialReviewAuth } from "../src/review/providers-hub.ts";
import { COOKIE_NAME, createGuardServer } from "../src/server/server.ts";
import { fixtureUiDir, seed, tmpCfg } from "./chat-helpers.ts";

function makeMemorySecrets(): { store: Map<string, string>; backend: (id: string) => SecretBackend } {
  const store = new Map<string, string>();
  const backend = (id: string): SecretBackend => ({
    name: "dpapi",
    available: async () => true,
    exists: async () => store.has(id),
    set: async (s) => { store.set(id, s); },
    get: async () => store.get(id) ?? null,
    remove: async () => { store.delete(id); },
  });
  return { store, backend };
}

function initTwoBranchRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "reo-rev-repo-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
  const put = (rel: string, content: string) => {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, "utf8");
  };
  git("init", "-b", "main");
  git("config", "user.email", "qa@example.com");
  git("config", "user.name", "QA Tester");
  put("src/index.ts", "export function greet(name: string) {\n  return `Hello ${name}`;\n}\n");
  git("add", "-A");
  git("commit", "-m", "initial main");

  git("checkout", "-b", "feature/auth");
  put("src/auth.ts", "export function login(sqlQuery: string) {\n  return eval(sqlQuery);\n}\n");
  put(".env", "SECRET_TOKEN=super-secret-value-1234567890\n");
  git("add", "-A");
  git("commit", "-m", "add auth feature");

  // Stay on main! REO must inspect feature/auth without checking it out.
  git("checkout", "main");
  return dir;
}

test("whole-branch review reads non-checked-out branch via Git objects and withholds secret files", async () => {
  const repoDir = initTwoBranchRepo();
  const cfg = tmpCfg();
  cfg.repos = [{ id: "sample", path: repoDir }];
  const mem = makeMemorySecrets();
  await mem.backend("coderabbit").set("cr-test-key-123456789012345");
  await mem.backend("sonarcloud").set("squ_test-key-123456789012345");
  configureReviewProvider(cfg.dataDir, "sonarcloud", { enabled: true, organization: "acme", projectKey: "acme_sample" });

  let sentPrompt = "";
  try {
    const tree = await listBranchTree(repoDir, "feature/auth");
    assert.ok(tree.files.some((f) => f.path === "src/auth.ts"));
    assert.ok(tree.files.some((f) => f.path === ".env" && f.secret));

    // Reading .env via blob view is blocked.
    await assert.rejects(readBranchBlobView(cfg, "sample", "feature/auth", ".env"), /protected credential/);
    const blob = await readBranchBlobView(cfg, "sample", "feature/auth", "src/auth.ts");
    assert.match(blob.lines.join("\n"), /eval\(sqlQuery\)/);

    const report = await runComprehensiveCodeReview(
      cfg,
      seed(),
      {
        repoId: "sample",
        branch: "feature/auth",
        mode: "whole-branch",
        depth: "quick",
        engines: ["reo-ai", "reo-tier0-suite", "coderabbit", "sonarcloud"],
      },
      {
        complete: async (req) => {
          sentPrompt = req.user;
          return {
            model: "gemini-4-carbon-low",
            usage: { input_tokens: 100, output_tokens: 50 },
            text: JSON.stringify({
              summary: "Reviewed feature/auth and spotted unsafe eval.",
              architectureNotes: ["Auth module executes dynamic input"],
              findings: [
                {
                  severity: "critical",
                  category: "security",
                  file: "src/auth.ts",
                  line: 2,
                  title: "Dynamic eval execution",
                  message: "eval(sqlQuery) allows arbitrary code execution.",
                  why: "Untrusted strings reach eval.",
                  suggestion: "Remove eval and parse parameters safely.",
                },
              ],
            }),
          };
        },
        providers: {
          secretsFor: mem.backend,
          cliPathFor: (id) => (id === "coderabbit" ? "coderabbit.exe" : null),
          runCli: async (bin, args) => {
            if (args[0] === "review") {
              return {
                code: 0,
                stderr: "",
                stdout: JSON.stringify({
                  findings: [
                    {
                      severity: "high",
                      category: "bug",
                      file: "src/auth.ts",
                      line: 1,
                      title: "Misleading parameter name",
                      message: "sqlQuery passed to eval.",
                    },
                  ],
                }),
              };
            }
            return { code: 0, stdout: `${bin} 1.0.0`, stderr: "" };
          },
          fetchFn: async (url) => {
            if (String(url).includes("sonarcloud.io")) {
              return new Response(
                JSON.stringify({
                  issues: [
                    {
                      rule: "typescript:S1523",
                      severity: "CRITICAL",
                      type: "VULNERABILITY",
                      component: "acme_sample:src/auth.ts",
                      line: 2,
                      message: "Make sure dynamic code execution is safe.",
                    },
                  ],
                }),
                { status: 200, headers: { "Content-Type": "application/json" } },
              );
            }
            return new Response("{}", { status: 404 });
          },
        },
      },
    );

    // Confirm HEAD stayed on main!
    const currentHead = execFileSync("git", ["-C", repoDir, "rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8" }).trim();
    assert.equal(currentHead, "main");

    // .env secret value was never sent to AI.
    assert.ok(!sentPrompt.includes("super-secret-value"));
    assert.equal(report.withheldFiles, 1);
    assert.equal(report.verdict, "BLOCK");
    assert.ok(report.findings.some((f) => f.sourceEngine === "REO AI" && f.file === "src/auth.ts"));
    assert.ok(report.findings.some((f) => f.sourceEngine === "CodeRabbit"));
    assert.ok(report.findings.some((f) => f.sourceEngine === "SonarCloud"));
    assert.equal(listCodeReviewRuns(cfg.dataDir, "sample").length, 1);

    // Export saved code review to Word, Excel, CSV, and PDF.
    for (const format of ["docx", "xlsx", "csv", "pdf"] as const) {
      const exported = await exportFile(cfg, { kind: "code-review", format, runId: report.runId });
      assert.ok(exported.base64.length > 20, `expected non-empty ${format} export`);
    }
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
    rmSync(cfg.root, { recursive: true, force: true });
  }
});

test("official provider auth launches server-allowlisted URLs / CLI OAuth and server enforces confirmGate", async () => {
  const cfg = tmpCfg();
  const repoDir = initTwoBranchRepo();
  cfg.repos = [{ id: "sample", path: repoDir }];
  const mem = makeMemorySecrets();
  const launched: Array<{ cmd: string; args: string[] }> = [];

  const TOKEN = "r".repeat(48);
  const server = createGuardServer(cfg, {
    token: TOKEN,
    uiDir: fixtureUiDir(),
    openIndex: () => ({ db: seed(), release: () => {} }),
    complete: async () => ({
      text: JSON.stringify({ summary: "ok", architectureNotes: [], findings: [] }),
      usage: { input_tokens: 10, output_tokens: 5 },
    }),
    codeReviewProviders: {
      secretsFor: mem.backend,
      launch: async (cmd, args) => { launched.push({ cmd, args }); },
      fetchFn: async () => new Response(JSON.stringify({ user: { email: "dev@example.com" } }), { status: 200 }),
    },
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const headers = { Cookie: `${COOKIE_NAME}=${TOKEN}`, "Content-Type": "application/json" };

  try {
    // Official web signup launches exact hardcoded CodeRabbit URL (no arbitrary client URL accepted).
    const signup = await startOfficialReviewAuth(cfg, "coderabbit", "web-signup", {
      launch: async (cmd, args) => { launched.push({ cmd, args }); },
    });
    assert.equal(signup.url, OFFICIAL_REVIEW_AUTH_URLS.coderabbit!["web-signup"]!.us);
    assert.equal(launched.length, 1);

    // Save API key via HTTP -> never echoed back in GET /providers, and test verifies via mocked fetch.
    const keyRes = await fetch(`${base}/api/code-review/providers/coderabbit/key`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ key: "cr-agentic-key-12345678901234" }),
    });
    assert.equal(keyRes.status, 200);
    const keyJson = (await keyRes.json()) as { providers: Array<{ id: string; keySource: string | null }> };
    assert.equal(keyJson.providers.find((p) => p.id === "coderabbit")?.keySource, "stored");
    assert.ok(!JSON.stringify(keyJson).includes("cr-agentic-key-12345678901234"));

    const testRes = await fetch(`${base}/api/code-review/providers/coderabbit/test`, { method: "POST", headers, body: "{}" });
    assert.equal(testRes.status, 200);
    const testJson = (await testRes.json()) as { ok: boolean; account: string };
    assert.equal(testJson.ok, true);
    assert.equal(testJson.account, "dev@example.com");

    // External review engine triggers confirmGate 409 first, then succeeds with confirmToken.
    const firstRun = await fetch(`${base}/api/code-review/run`, {
      method: "POST",
      headers,
      body: JSON.stringify({ repoId: "sample", branch: "main", mode: "whole-branch", engines: ["coderabbit"] }),
    });
    assert.equal(firstRun.status, 409);
    const ask = (await firstRun.json()) as { confirm: { token: string } };
    assert.ok(ask.confirm.token);

    const confirmedRun = await fetch(`${base}/api/code-review/run`, {
      method: "POST",
      headers,
      body: JSON.stringify({ repoId: "sample", branch: "main", mode: "whole-branch", engines: ["coderabbit"], confirmToken: ask.confirm.token }),
    });
    assert.equal(confirmedRun.status, 200);
  } finally {
    await new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); });
    rmSync(repoDir, { recursive: true, force: true });
    rmSync(cfg.root, { recursive: true, force: true });
  }
});
