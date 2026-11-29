// Quality snapshot and source reading (plan phase 2A): secret exclusion, links, branch vs worktree,
// clean vs dirty HEAD for class B, class C refusal, network adapters off, corrupt store, masking on disk,
// and human statuses surviving a second scan.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { WORKTREE } from "../src/repos/repos.ts";
import { ADAPTERS, assertRunnable, runAdapter, type QualityAdapter } from "../src/quality/adapters.ts";
import { buildSnapshot, DEFAULT_ADAPTERS, ScanSaveError } from "../src/quality/snapshot.ts";
import { branchKey, getSnapshot, listSnapshots, loadFindings, saveFindings, StoreCorruptError, updateFindingStatus } from "../src/quality/store.ts";
import { readSourceSet, readWorktreeFile } from "../src/quality/source.ts";
import type { Finding } from "../src/quality/findings.ts";
import type { GuardConfig } from "../src/types.ts";
import { fakeSecret } from "./chat-helpers.ts";

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function put(dir: string, rel: string, content: string): void {
  const full = join(dir, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
}

/** A temp repo on main with the given files committed. Generic names only. */
function makeRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "reo-quality-repo-"));
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "qa@example.com");
  git(dir, "config", "user.name", "QA Tester");
  for (const [rel, content] of Object.entries(files)) put(dir, rel, content);
  git(dir, "add", "-A");
  git(dir, "commit", "-m", "initial");
  return dir;
}

function commitFile(dir: string, rel: string, content: string, message: string): void {
  put(dir, rel, content);
  git(dir, "add", "-A");
  git(dir, "commit", "-m", message);
}

function cfgFor(repoDir: string): GuardConfig {
  const root = mkdtempSync(join(tmpdir(), "reo-quality-cfg-"));
  return { dataDir: join(root, "data"), vaultDir: join(root, "vault"), repos: [{ id: "sample", path: repoDir }], busyProcesses: [], root };
}

/** A function with 20 independent branches: cyclomatic complexity well above the limit of 15. */
function complexSource(): string {
  const body = Array.from({ length: 20 }, (_, i) => `  if (n > ${i}) total += ${i};`).join("\n");
  return `export function decide(n: number): number {\n  let total = 0;\n${body}\n  return total;\n}\n`;
}

const SIMPLE_SOURCE = "export function decide(n: number): number {\n  return n + 1;\n}\n";

test("source read excludes secret-like files and never returns their text", async () => {
  const repo = makeRepo({
    "src/app.ts": "export const ok = true;\n",
    "package.json": JSON.stringify({ name: "sample", dependencies: { left: "1.0.0" } }),
    ".env": `API_TOKEN=${fakeSecret()}\n`,
  });
  try {
    const set = await readSourceSet(repo, "main");
    assert.ok(set.sources.some((s) => s.path === "src/app.ts"));
    assert.ok(set.manifests.some((m) => m.path === "package.json"), "package.json is read as a manifest");
    assert.ok(!set.sources.some((s) => s.path === ".env") && !set.listedPaths.includes(".env"));
    assert.equal(set.skipped.secret, 1);
    const everything = JSON.stringify(set);
    assert.ok(!everything.includes(fakeSecret()), "the secret value is not in the source set");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a tracked symlink entry is never followed and is reported as skipped", async () => {
  const repo = makeRepo({ "src/app.ts": "export const ok = true;\n" });
  try {
    // A symlink entry (mode 120000) written straight into the index: needs no privilege on Windows.
    const blob = execFileSync("git", ["-C", repo, "hash-object", "-w", "--stdin"], { input: "../outside", encoding: "utf8" }).trim();
    git(repo, "update-index", "--add", "--cacheinfo", `120000,${blob},src/link.ts`);
    git(repo, "commit", "-m", "add a link entry");
    const set = await readSourceSet(repo, "main");
    assert.ok(!set.sources.some((s) => s.path === "src/link.ts"));
    assert.ok((set.skipped.symlink ?? 0) >= 1);
    assert.ok(set.reasons.some((r) => /link/.test(r)));
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("worktree read refuses a path that leaves the repo through a link", (t) => {
  const repo = makeRepo({ "src/app.ts": "export const ok = true;\n" });
  const outside = mkdtempSync(join(tmpdir(), "reo-quality-outside-"));
  try {
    writeFileSync(join(outside, "secret-note.ts"), "export const leaked = 1;\n", "utf8");
    try {
      // A junction on Windows and a dir symlink elsewhere: neither needs administrator rights on Windows.
      symlinkSync(outside, join(repo, "linked"), process.platform === "win32" ? "junction" : "dir");
    } catch (e) {
      t.skip(`this machine cannot create a link: ${(e as Error).message}`);
      return;
    }
    const r = readWorktreeFile(repo, "linked/secret-note.ts", 1024);
    assert.deepEqual(r, { skip: "symlink" });
    // A normal file inside the repo is still read.
    assert.deepEqual(readWorktreeFile(repo, "src/app.ts", 1024), { text: "export const ok = true;\n" });
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("branch read uses the commit, worktree read uses the disk", async () => {
  const repo = makeRepo({ "src/app.ts": "export const version = 1;\n" });
  try {
    put(repo, "src/app.ts", "export const version = 2;\n");
    const onBranch = await readSourceSet(repo, "main");
    const onWorktree = await readSourceSet(repo, WORKTREE);
    assert.equal(onBranch.sources.find((s) => s.path === "src/app.ts")?.text, "export const version = 1;\n");
    assert.equal(onWorktree.sources.find((s) => s.path === "src/app.ts")?.text, "export const version = 2;\n");
    assert.equal(onWorktree.worktree, true);
    assert.equal(onBranch.worktree, false);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("class B runs on a clean HEAD at the requested commit, and is skipped for another branch or a dirty worktree", async () => {
  const repo = makeRepo({ "src/app.ts": SIMPLE_SOURCE });
  git(repo, "branch", "feature/other");
  // main moves ahead, so feature/other is a different commit from HEAD.
  commitFile(repo, "src/extra.ts", "export const extra = 1;\n", "second commit on main");
  const cfg = cfgFor(repo);
  try {
    const clean = await buildSnapshot(cfg, "sample", "main", { adapters: ["ast-grep"] });
    const astClean = clean.snapshot.adapters.find((a) => a.id === "ast-grep");
    assert.ok(astClean && astClean.status !== "skipped", `clean HEAD should run ast-grep, got ${astClean?.status}`);

    const other = await buildSnapshot(cfg, "sample", "feature/other", { adapters: ["ast-grep"] });
    const astOther = other.snapshot.adapters.find((a) => a.id === "ast-grep");
    assert.equal(astOther?.status, "skipped");
    assert.match(astOther?.notes.join(" ") ?? "", /working folder/);

    put(repo, "src/app.ts", "export const changed = true;\n");
    const dirty = await buildSnapshot(cfg, "sample", "main", { adapters: ["ast-grep"] });
    assert.equal(dirty.snapshot.adapters.find((a) => a.id === "ast-grep")?.status, "skipped");
    assert.equal(dirty.snapshot.gate.result, "incomplete", "a skipped required check is never a pass");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("class C adapters are refused by the registry and reported as not run", async () => {
  assert.throws(() => assertRunnable({ id: "eslint", class: "C" }), /class C/);
  const fake = { id: "eslint", class: "C", network: false, description: "x", detect: async () => ({ present: true, note: "" }), run: async () => { throw new Error("must not run"); } };
  await assert.rejects(runAdapter(fake as unknown as QualityAdapter, {} as never), /class C/);

  const repo = makeRepo({ "src/app.ts": SIMPLE_SOURCE });
  try {
    const out = await buildSnapshot(cfgFor(repo), "sample", "main", { adapters: ["eslint", "tsc"] });
    for (const a of out.snapshot.adapters) {
      assert.equal(a.status, "not_measured");
      assert.equal(a.class, null);
    }
    assert.equal(out.snapshot.gate.result, "incomplete");
    // The registry type leaves class C out on purpose; a cast checks the runtime list anyway.
    assert.ok(ADAPTERS.every((a) => (a.class as string) !== "C"));
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("network adapters are off by default and run only when the request opts in", async () => {
  assert.ok(!DEFAULT_ADAPTERS.includes("semgrep") && !DEFAULT_ADAPTERS.includes("dependency-cves"));
  const repo = makeRepo({ "src/app.ts": SIMPLE_SOURCE });
  try {
    const off = await buildSnapshot(cfgFor(repo), "sample", "main", { adapters: ["semgrep"] });
    const semgrep = off.snapshot.adapters.find((a) => a.id === "semgrep");
    assert.equal(semgrep?.status, "skipped");
    assert.match(semgrep?.notes.join(" ") ?? "", /off unless/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a damaged snapshot file is reported and never overwritten", async () => {
  const repo = makeRepo({ "src/app.ts": SIMPLE_SOURCE });
  const cfg = cfgFor(repo);
  try {
    await buildSnapshot(cfg, "sample", "main", { adapters: ["measure-code"] });
    const file = join(cfg.dataDir, "code-quality", "snapshots", `${branchKey("sample", "main")}.json`);
    writeFileSync(file, "{not json", "utf8");
    assert.throws(() => listSnapshots(cfg.dataDir, "sample", "main"), StoreCorruptError);
    // The findings are saved first; the history write then fails and is reported as such, not hidden.
    await assert.rejects(buildSnapshot(cfg, "sample", "main", { adapters: ["measure-code"] }), (e: unknown) => {
      assert.ok(e instanceof ScanSaveError, `expected ScanSaveError, got ${String(e)}`);
      assert.match((e as Error).message, /findings were saved/);
      assert.match((e as Error).message, /damaged/);
      return true;
    });
    assert.equal(readFileSync(file, "utf8"), "{not json", "the damaged file is left for a person to move aside");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a damaged findings file fails the findings section and the gate is not a pass", async () => {
  const repo = makeRepo({ "src/app.ts": SIMPLE_SOURCE });
  const cfg = cfgFor(repo);
  try {
    await buildSnapshot(cfg, "sample", "main", { adapters: ["measure-code"] });
    const file = join(cfg.dataDir, "code-quality", "findings", `${branchKey("sample", "main")}.json`);
    writeFileSync(file, "[[[", "utf8");
    const out = await buildSnapshot(cfg, "sample", "main", { adapters: ["measure-code"] });
    assert.equal(out.snapshot.findings.open, 0);
    assert.ok(out.snapshot.gate.reasons.some((r) => r.check === "findings" && r.result === "incomplete"));
    assert.equal(readFileSync(file, "utf8"), "[[[");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("saved findings and snapshots are masked on disk", async () => {
  const repo = makeRepo({ "src/app.ts": SIMPLE_SOURCE });
  const cfg = cfgFor(repo);
  const secret = fakeSecret();
  try {
    const poisoned: Finding = {
      id: "fnd-0123456789abcdef",
      fingerprint: "a".repeat(64),
      repoId: "sample",
      branch: "main",
      source: "ast-grep",
      sourceKind: "tool",
      toolVersion: "builtin-structural-1",
      ruleId: "rule-x",
      category: "security",
      severity: "high",
      confidence: null,
      title: "Credential in code",
      description: `Found ${secret} in a comment.`,
      file: "src/app.ts",
      line: 1,
      endLine: null,
      evidence: secret,
      recommendation: null,
      status: "new",
      reopened: false,
      alsoReportedBy: [],
      contributors: [],
      contributorsCapped: false,
      firstSeen: "2026-11-29T10:00:00.000Z",
      lastSeen: "2026-11-29T10:00:00.000Z",
      statusReason: null,
      statusAt: null,
    };
    await saveFindings(cfg.dataDir, "sample", "main", [poisoned], "2026-11-29T10:00:00.000Z");
    const file = join(cfg.dataDir, "code-quality", "findings", `${branchKey("sample", "main")}.json`);
    const raw = readFileSync(file, "utf8");
    assert.ok(!raw.includes(secret), "the raw secret must not reach the disk");
    assert.ok(raw.includes("Credential in code"));
    const back = loadFindings(cfg.dataDir, "sample", "main");
    assert.ok(!JSON.stringify(back).includes(secret));
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a human status survives a second scan of unchanged code", async () => {
  const repo = makeRepo({ "src/complex.ts": complexSource() });
  const cfg = cfgFor(repo);
  try {
    const first = await buildSnapshot(cfg, "sample", "main", { adapters: ["measure-code"] });
    const complexity = first.findings.find((f) => f.title.startsWith("Complex function"));
    assert.ok(complexity, "the 20-branch function is reported");
    const rejected = await updateFindingStatus(cfg.dataDir, "sample", "main", complexity.id, "rejected", "Intended: a lookup table", "2026-11-30T09:00:00.000Z");
    assert.equal(rejected?.status, "rejected");

    const second = await buildSnapshot(cfg, "sample", "main", { adapters: ["measure-code"] });
    const again = second.findings.find((f) => f.id === complexity.id);
    assert.ok(again, "same identity on the second scan");
    assert.equal(again.status, "rejected");
    assert.equal(again.statusReason, "Intended: a lookup table");
    assert.ok(!second.snapshot.gate.reasons.some((r) => r.result === "fail"), "a rejected finding does not fail the gate");
    assert.equal(listSnapshots(cfg.dataDir, "sample", "main").length, 2, "both scans are in the capped history");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a finding is fixed only when a later measured scan of the same file no longer finds it", async () => {
  const repo = makeRepo({ "src/complex.ts": complexSource() });
  const cfg = cfgFor(repo);
  try {
    const first = await buildSnapshot(cfg, "sample", "main", { adapters: ["measure-code"] });
    const complexity = first.findings.find((f) => f.title.startsWith("Complex function"));
    assert.ok(complexity);
    commitFile(repo, "src/complex.ts", SIMPLE_SOURCE, "simplify");
    const second = await buildSnapshot(cfg, "sample", "main", { adapters: ["measure-code"] });
    const gone = second.findings.find((f) => f.id === complexity.id);
    assert.equal(gone?.status, "fixed");
    assert.equal(second.snapshot.findings.fixed, 1);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a stopped scan throws and saves nothing", async () => {
  const repo = makeRepo({ "src/app.ts": SIMPLE_SOURCE });
  const cfg = cfgFor(repo);
  const ac = new AbortController();
  ac.abort();
  try {
    await assert.rejects(buildSnapshot(cfg, "sample", "main", { adapters: ["measure-code"] }, ac.signal), /stopped/);
    assert.equal(listSnapshots(cfg.dataDir, "sample", "main").length, 0);
    assert.equal(getSnapshot(cfg.dataDir, "sample", "qs-none-0000"), null);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a cancel that lands after the findings are written still saves the snapshot and reports it saved", async () => {
  const repo = makeRepo({ "src/complex.ts": complexSource() });
  const cfg = cfgFor(repo);
  const ac = new AbortController();
  const steps: string[] = [];
  try {
    // The "findings" step is reported right after the findings file is written.
    const out = await buildSnapshot(cfg, "sample", "main", {
      adapters: ["measure-code"],
      onProgress: (p) => {
        steps.push(p.engine);
        if (p.engine === "findings") ac.abort();
      },
    }, ac.signal);
    assert.ok(ac.signal.aborted, "the cancel landed during the save");
    assert.ok(loadFindings(cfg.dataDir, "sample", "main").length > 0);
    assert.deepEqual(listSnapshots(cfg.dataDir, "sample", "main").map((s) => s.id), [out.snapshot.id]);
    assert.equal(steps.at(-1), "saved");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a progress listener that fails after the first write does not leave a half-saved scan", async () => {
  const repo = makeRepo({ "src/complex.ts": complexSource() });
  const cfg = cfgFor(repo);
  try {
    await buildSnapshot(cfg, "sample", "main", {
      adapters: ["measure-code"],
      onProgress: (p) => {
        if (p.engine === "findings") throw new Error("the listener failed");
      },
    });
    assert.equal(listSnapshots(cfg.dataDir, "sample", "main").length, 1);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("when the findings could not be written, a cancel before the history write saves nothing", async () => {
  const repo = makeRepo({ "src/app.ts": SIMPLE_SOURCE });
  const cfg = cfgFor(repo);
  try {
    await buildSnapshot(cfg, "sample", "main", { adapters: ["measure-code"] });
    const file = join(cfg.dataDir, "code-quality", "findings", `${branchKey("sample", "main")}.json`);
    writeFileSync(file, "[[[", "utf8");
    const ac = new AbortController();
    await assert.rejects(
      buildSnapshot(cfg, "sample", "main", { adapters: ["measure-code"], onProgress: (p) => { if (p.engine === "findings") ac.abort(); } }, ac.signal),
      /stopped before it finished\. Nothing was saved/,
    );
    assert.equal(listSnapshots(cfg.dataDir, "sample", "main").length, 1, "only the first scan is in the history");
    assert.equal(readFileSync(file, "utf8"), "[[[");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
