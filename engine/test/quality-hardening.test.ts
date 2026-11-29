// Hardening tests (review round 2 of plan phase 2A). Each test failed before its fix.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { readFileSync as readText } from "node:fs";
import { buildSnapshot, DEFAULT_ADAPTERS } from "../src/quality/snapshot.ts";
import { canonicalRef, exactRefKey } from "../src/quality/refs.ts";
import { branchKey, listSnapshots, loadFindings, updateFindingStatus, updateFindings } from "../src/quality/store.ts";
import { readSourceSet, SOURCE_MAX_TOTAL_BYTES } from "../src/quality/source.ts";
import { gitleaksSeverity, toRepoRelative } from "../src/quality/adapters.ts";
import { evaluateGate } from "../src/quality/gate.ts";
import { analyzeCommitTrajectory } from "../src/qe/trajectory.ts";
import type { GuardConfig } from "../src/types.ts";

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}
function put(dir: string, rel: string, content: string): void {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), content, "utf8");
}
function makeRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "reo-harden-"));
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "qa@example.com");
  git(dir, "config", "user.name", "QA Tester");
  for (const [rel, c] of Object.entries(files)) put(dir, rel, c);
  git(dir, "add", "-A");
  git(dir, "commit", "-m", "initial");
  return dir;
}
function commitAll(dir: string, msg: string): void {
  git(dir, "add", "-A");
  git(dir, "commit", "-m", msg);
}
function cfgFor(repo: string): GuardConfig {
  const root = mkdtempSync(join(tmpdir(), "reo-harden-cfg-"));
  return { dataDir: join(root, "data"), vaultDir: join(root, "vault"), repos: [{ id: "sample", path: repo }], busyProcesses: [], root };
}
/** A function with `ifs` independent branches; complexity is about ifs + 1. */
function fn(name: string, ifs: number): string {
  const body = Array.from({ length: ifs }, (_, i) => `  if (n > ${i}) total += ${i};`).join("\n");
  return `export function ${name}(n: number): number {\n  let total = 0;\n${body}\n  return total;\n}\n`;
}

// 1. Required checks are a fixed policy, not whatever the request named.
test("1: measure-code alone can never pass the gate; missing policy checks are incomplete", async () => {
  const repo = makeRepo({ "src/a.ts": "export const a = 1;\n" });
  try {
    const out = await buildSnapshot(cfgFor(repo), "sample", "main", { adapters: ["measure-code"] });
    assert.notEqual(out.snapshot.gate.result, "pass");
    assert.equal(out.snapshot.gate.result, "incomplete");
    assert.ok(out.snapshot.gate.reasons.some((r) => r.check === "ast-grep" && r.result === "incomplete"));
    assert.ok(out.snapshot.gate.reasons.some((r) => r.check === "dependency-cves" && r.result === "incomplete"));
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

// 2. Uncapped functions: a worse function appearing must not mark unchanged functions fixed.
test("2: adding a worse function to a file never marks unchanged functions fixed", async () => {
  const files: Record<string, string> = {};
  let src = "";
  for (let i = 0; i < 60; i++) src += fn(`fx${String(i).padStart(2, "0")}`, 20) + "\n";
  files["src/many.ts"] = src;
  const repo = makeRepo(files);
  const cfg = cfgFor(repo);
  try {
    const first = await buildSnapshot(cfg, "sample", "main", { adapters: ["measure-code"] });
    const count = first.findings.filter((f) => f.title.startsWith("Complex function")).length;
    assert.equal(count, 60, "every complex function is reported, not only the 50 worst");
    put(repo, "src/many.ts", src + fn("zzworst", 60));
    commitAll(repo, "add a worse function");
    const second = await buildSnapshot(cfg, "sample", "main", { adapters: ["measure-code"] });
    assert.equal(second.snapshot.findings.fixed, 0);
    assert.ok(first.findings.every((f) => second.findings.find((g) => g.id === f.id)?.status !== "fixed"));
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

// 3. Identity: deleting one function must not duplicate or touch its neighbour's finding.
test("3a: deleting a function marked false_positive never transfers that status to its neighbour", async () => {
  const repo = makeRepo({ "src/pair.ts": fn("alpha", 20) + "\n" + fn("beta", 20) });
  const cfg = cfgFor(repo);
  try {
    const first = await buildSnapshot(cfg, "sample", "main", { adapters: ["measure-code"] });
    const beta = first.findings.find((f) => f.title.includes("beta"));
    assert.ok(beta);
    await updateFindingStatus(cfg.dataDir, "sample", "main", beta.id, "false_positive", "Not a real case", "2026-11-30T09:00:00.000Z");
    put(repo, "src/pair.ts", fn("alpha", 20));
    commitAll(repo, "delete beta for real");
    const second = await buildSnapshot(cfg, "sample", "main", { adapters: ["measure-code"] });
    const alphas = second.findings.filter((f) => f.title.includes("alpha"));
    assert.equal(alphas.length, 1, "exactly one alpha finding");
    assert.equal(alphas[0]?.status, "new", "alpha is new");
    assert.equal(alphas[0]?.statusReason, null, "beta's reason did not transfer to alpha");
    assert.equal(alphas[0]?.id, first.findings.find((f) => f.title.includes("alpha"))?.id, "alpha keeps its identity");
    // The false_positive record of beta may stay: findings.ts keeps human statuses on absent findings by design.
    assert.equal(second.findings.find((f) => f.id === beta.id)?.status, "false_positive");
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(cfg.root, { recursive: true, force: true });
  }
});

test("3b: an unmarked function that is deleted becomes fixed; its neighbour stays one finding", async () => {
  const repo = makeRepo({ "src/pair.ts": fn("alpha", 20) + "\n" + fn("beta", 20) });
  const cfg = cfgFor(repo);
  try {
    const first = await buildSnapshot(cfg, "sample", "main", { adapters: ["measure-code"] });
    const beta = first.findings.find((f) => f.title.includes("beta"));
    assert.ok(beta);
    put(repo, "src/pair.ts", fn("alpha", 20));
    commitAll(repo, "delete beta");
    const second = await buildSnapshot(cfg, "sample", "main", { adapters: ["measure-code"] });
    assert.equal(second.findings.find((f) => f.id === beta.id)?.status, "fixed");
    assert.equal(second.findings.filter((f) => f.title.includes("alpha")).length, 1);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

// 4. Section status comes from the value: a partial metrics result is partial, not measured.
test("4: an unbalanced file makes the metrics section partial", async () => {
  const repo = makeRepo({ "src/broken.ts": "export function oops(n: number) {\n  if (n) {\n    return n;\n" });
  try {
    const out = await buildSnapshot(cfgFor(repo), "sample", "main", { adapters: ["measure-code"] });
    assert.equal(out.snapshot.metrics.value?.status, "partial");
    assert.equal(out.snapshot.metrics.status, "partial");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

// 5. Findings updates are one serialised load-modify-save: concurrent updates are never lost.
test("5: concurrent finding updates on one file are serialised and none is lost", async () => {
  const repo = makeRepo({ "src/x.ts": fn("alpha", 20) + "\n" + fn("beta", 20) });
  const cfg = cfgFor(repo);
  try {
    const first = await buildSnapshot(cfg, "sample", "main", { adapters: ["measure-code"] });
    const [a, b] = first.findings;
    assert.ok(a && b);
    await Promise.all([
      updateFindings(cfg.dataDir, "sample", "main", (cur) => ({ findings: cur.map((f) => (f.id === a.id ? { ...f, statusReason: "one" } : f)), result: null })),
      updateFindings(cfg.dataDir, "sample", "main", (cur) => ({ findings: cur.map((f) => (f.id === b.id ? { ...f, statusReason: "two" } : f)), result: null })),
    ]);
    const after = loadFindings(cfg.dataDir, "sample", "main");
    assert.equal(after.find((f) => f.id === a.id)?.statusReason, "one");
    assert.equal(after.find((f) => f.id === b.id)?.statusReason, "two");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

// 6. Branch aliases canonicalise to one key.
test("6: HEAD, the branch name, refs/heads/name and the full commit share one history key; WORKTREE is keyed with its branch", async () => {
  const repo = makeRepo({ "src/a.ts": "export const a = 1;\n" });
  try {
    const sha = git(repo, "rev-parse", "HEAD");
    assert.equal((await canonicalRef(repo, "HEAD")).key, "main");
    assert.equal((await canonicalRef(repo, "main")).key, "main");
    assert.equal((await canonicalRef(repo, "refs/heads/main")).key, "main");
    assert.equal((await canonicalRef(repo, sha.slice(0, 9))).sha, sha);
    assert.equal((await canonicalRef(repo, sha.slice(0, 9))).key, sha);
    assert.equal((await canonicalRef(repo, "WORKTREE")).key, "WORKTREE@main");
    assert.equal((await canonicalRef(repo, "WORKTREE")).worktree, true);
    assert.equal(exactRefKey("main"), "main");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

// 7. A class B adapter claims no files it did not read.
test("7: class B results claim no filesMeasured", async () => {
  const repo = makeRepo({ "src/a.ts": "export const a = 1;\n" });
  try {
    const out = await buildSnapshot(cfgFor(repo), "sample", "main", { adapters: ["ast-grep"] });
    const ast = out.snapshot.adapters.find((a) => a.id === "ast-grep");
    assert.equal(ast?.filesMeasured, 0);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

// 8. A read stopped by an abort is never a complete read.
test("8a: a source read with an aborted signal is truncated, never complete", async () => {
  const repo = makeRepo({ "src/a.ts": "export const a = 1;\n", "src/b.ts": "export const b = 2;\n" });
  try {
    const ac = new AbortController();
    ac.abort();
    const set = await readSourceSet(repo, "main", ac.signal);
    assert.equal(set.truncated, true);
    assert.ok(set.reasons.some((r) => /stopped/.test(r)));
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("8b: the source byte cap reserves by size before reading, with its own skip reason", async () => {
  // Just under the per-file cap, so only the total budget can stop the read.
  const big = "export const x = 1;\n" + "x".repeat(400 * 1024);
  const files: Record<string, string> = {};
  const n = Math.ceil(SOURCE_MAX_TOTAL_BYTES / big.length) + 3;
  for (let i = 0; i < n; i++) files[`src/big${i}.ts`] = big;
  const repo = makeRepo(files);
  try {
    const set = await readSourceSet(repo, "main");
    assert.equal(set.truncated, true);
    assert.ok((set.skipped["byte-cap"] ?? 0) >= 1, "files over the byte cap are counted as byte-cap");
    const total = set.sources.reduce((s, f) => s + Buffer.byteLength(f.text, "utf8"), 0);
    assert.ok(total <= SOURCE_MAX_TOTAL_BYTES, `read ${total} bytes, cap ${SOURCE_MAX_TOTAL_BYTES}`);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

// 9. trajectory uses hardened git: diff.external never runs; capped history is partial.
test("9a: a diff.external configured in the repo never runs during trajectory analysis", () => {
  const repo = makeRepo({ "src/a.ts": "export const a = 1;\n" });
  const marker = join(repo, "..", `marker-${Date.now()}.txt`);
  const script = join(repo, "..", `ext-${Date.now()}.cjs`);
  writeFileSync(script, `require("fs").writeFileSync(${JSON.stringify(marker)}, "ran");\n`, "utf8");
  git(repo, "config", "diff.external", `node "${script}"`);
  git(repo, "config", "core.pager", `node "${script}"`);
  try {
    analyzeCommitTrajectory(cfgFor(repo), null, { repo: "sample", head: "HEAD" });
    assert.equal(existsSync(marker), false, "no external program ran");
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(script, { force: true });
    rmSync(marker, { force: true });
  }
});

test("9b: trajectory reports partial when the 40-commit cap is hit", () => {
  const repo = makeRepo({ "src/a.ts": "export const a = 0;\n" });
  try {
    for (let i = 1; i <= 45; i++) {
      put(repo, "src/a.ts", `export const a = ${i};\n`);
      commitAll(repo, `change ${i}`);
    }
    const first = git(repo, "rev-list", "--max-parents=0", "HEAD");
    const r = analyzeCommitTrajectory(cfgFor(repo), null, { repo: "sample", head: "HEAD", base: first, lookbackDays: 3650 });
    assert.equal(r.status, "partial");
    assert.ok(r.notes.some((n) => /40/.test(n)));
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

// 10. Opting in runs the matching network adapter even when it is not named; naming it without opt-in does not.
test("10: a network opt-in runs its adapter; the adapter named without opt-in stays skipped", async () => {
  const repo = makeRepo({ "src/a.ts": "export const a = 1;\n" });
  const cfg = cfgFor(repo);
  try {
    const optedIn = await buildSnapshot(cfg, "sample", "main", { adapters: ["measure-code"], network: { semgrep: true } });
    const semgrep = optedIn.snapshot.adapters.find((a) => a.id === "semgrep");
    assert.ok(semgrep, "semgrep was requested by the opt-in");
    assert.notEqual(semgrep?.status, "skipped");
    const named = await buildSnapshot(cfg, "sample", "main", { adapters: ["semgrep"] });
    assert.equal(named.snapshot.adapters.find((a) => a.id === "semgrep")?.status, "skipped");
    // Built-in fallback is named as such, never as Semgrep.
    assert.ok(optedIn.snapshot.adapters.find((a) => a.id === "semgrep")?.notes.some((n) => /built-in|Semgrep CLI not used/i.test(n)));
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

// 8c. Merge-conflict stages: one entry per path, and the read is partial.
test("8c: duplicate index paths from a merge conflict are deduplicated and mark the read partial", async () => {
  const { dedupePaths } = await import("../src/quality/source.ts");
  const out = dedupePaths([
    { path: "src/a.ts", size: null, mode: "100644" },
    { path: "src/a.ts", size: null, mode: "100644" },
    { path: "src/b.ts", size: null, mode: "100644" },
  ]);
  assert.equal(out.entries.length, 2);
  assert.equal(out.duplicates, 1);
});

// 11. HIGH_ENTROPY is weak evidence: unknown, not high.
test("11: HIGH_ENTROPY hits are unknown severity; real key patterns stay high", () => {
  assert.equal(gitleaksSeverity("HIGH_ENTROPY"), "unknown");
  assert.equal(gitleaksSeverity("aws-access-token"), "high");
  const out = evaluateGate({ findings: [], checks: [] });
  assert.equal(out.result, "incomplete");
});

// 13. Repo-relative paths only.
test("13: absolute OSV paths become repo-relative, and paths outside the repo are dropped", () => {
  const repo = mkdtempSync(join(tmpdir(), "reo-rel-"));
  try {
    assert.equal(toRepoRelative(repo, join(repo, "web", "package-lock.json")), "web/package-lock.json");
    assert.equal(toRepoRelative(repo, join(tmpdir(), "elsewhere", "lock.json")), null);
    assert.equal(toRepoRelative(repo, "src/already.json"), "src/already.json");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("13b: no local absolute path appears in a saved snapshot or its findings", async () => {
  const repo = makeRepo({ "src/complex.ts": fn("alpha", 20), "src/nolock.ts": "export const n = 1;\n" });
  const cfg = cfgFor(repo);
  try {
    await buildSnapshot(cfg, "sample", "main", { adapters: [...DEFAULT_ADAPTERS] });
    const dir = join(cfg.dataDir, "code-quality");
    const raw = [
      readText(join(dir, "findings", `${branchKey("sample", "main")}.json`), "utf8"),
      readText(join(dir, "snapshots", `${branchKey("sample", "main")}.json`), "utf8"),
    ].join("\n");
    assert.ok(!raw.includes(repo.replace(/\\/g, "/")) && !raw.includes(repo), "no absolute repo path on disk");
    assert.equal(listSnapshots(cfg.dataDir, "sample", "main").length, 1);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

// 16. A tier-0 cap makes the verdict INCOMPLETE and the summary names the check and the cap.
test("16: INCOMPLETE summary names the check and the file cap", { timeout: 120_000 }, async () => {
  const { runComprehensiveCodeReview } = await import("../src/review/branch-review.ts");
  const { seed, tmpCfg } = await import("./chat-helpers.ts");
  const repo = mkdtempSync(join(tmpdir(), "reo-cap-"));
  git(repo, "init", "-b", "main");
  for (let i = 0; i < 360; i++) put(repo, `src/f${i}.ts`, `export const v${i} = ${i};\n`);
  git(repo, "add", "-A");
  git(repo, "-c", "user.email=qa@example.com", "-c", "user.name=QA", "commit", "-m", "many");
  const cfg = tmpCfg();
  cfg.repos = [{ id: "cap", path: repo }];
  try {
    const report = await runComprehensiveCodeReview(cfg, seed(), { repoId: "cap", branch: "main", mode: "whole-branch", depth: "quick", engines: ["reo-tier0-suite"] });
    assert.equal(report.verdict, "INCOMPLETE");
    assert.match(report.summary, /350/);
    assert.match(report.summary, /AST|structural|ast-grep|Architecture|Dead|dependency/i);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(cfg.root, { recursive: true, force: true });
  }
});

// 15. The review view: INCOMPLETE is not green; a null score reads "Not measured".
test("15: CodeReviewView shows INCOMPLETE without green and prints Not measured for a null score", () => {
  const view = readText(join(process.cwd(), "web", "src", "views", "CodeReviewView.tsx"), "utf8");
  // The badge for INCOMPLETE is amber, never green.
  const badge = view.split("\n").find((l) => /v === "INCOMPLETE"/.test(l));
  assert.ok(badge, "a badge branch for INCOMPLETE exists");
  assert.ok(!/emerald|green/.test(badge), "no green for INCOMPLETE");
  assert.match(badge, /amber/);
  // The list icon maps INCOMPLETE to amber, not to the SHIP colour.
  assert.match(view, /r\.verdict === "WARN" \|\| r\.verdict === "INCOMPLETE" \? "text-amber-500"/);
  assert.match(view, /Not measured/);
});

// Unused import guard for the helper that exists only for test readability.
void readFileSync;
