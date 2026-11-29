import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GuardConfig } from "../src/types.ts";
import { openDb, upsertDoc } from "../src/index/db.ts";
import { buildBugSheet, fingerprintDefect } from "../src/qa/defects.ts";
import { generateApiTestCases, parseOpenApiSpec, runOpenApiChecks } from "../src/qa/openapi.ts";
import { checkNetworkTraffic, runAllOracles } from "../src/qa/oracles.ts";
import { runSecurityProbes } from "../src/qa/security_probes.ts";
import { analyzeRefinementAndKbDrift } from "../src/qe/refine.ts";
import { analyzeCommitTrajectory } from "../src/qe/trajectory.ts";
import {
  mergeLeakFindings,
  parseGitleaksReport,
  parseOsvJson,
  readOsvRun,
  repoScanConfigFiles,
  secDependencyCves,
  secGitleaksHistory,
} from "../src/qa/devsecops_suite.ts";
import { qeArchBoundaries, qeDeadCodeScan, qeMutationScore, scanStatusFor, TIER0_MAX_SCAN_FILES } from "../src/qe/tier0_suite.ts";
import type { DiffResult } from "../src/review/diff.ts";

const ROOT = join(import.meta.dirname, "..", "..");

/** Sample osv-scanner JSON: one CVSS group score, one text label, one with no severity, one whose affected range names another package. */
const SAMPLE_OSV = JSON.stringify({
  results: [
    {
      source: { path: "/repo/package-lock.json", type: "lockfile" },
      packages: [
        {
          package: { name: "lodash", version: "4.17.15", ecosystem: "npm" },
          vulnerabilities: [
            {
              id: "GHSA-aaaa",
              aliases: ["CVE-2021-23337"],
              summary: "Command injection",
              database_specific: { severity: "HIGH" },
              affected: [{ package: { name: "lodash", ecosystem: "npm" }, ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "4.17.21" }] }] }],
            },
            {
              id: "GHSA-bbbb",
              summary: "No severity given",
              affected: [{ package: { name: "lodash" }, ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "4.17.19" }] }] }],
            },
            {
              id: "GHSA-cccc",
              summary: "Range names another package",
              database_specific: { severity: "MODERATE" },
              affected: [{ package: { name: "other" }, ranges: [{ events: [{ fixed: "9.9.9" }] }] }],
            },
          ],
          groups: [{ ids: ["GHSA-aaaa", "CVE-2021-23337"], max_severity: "9.8" }],
        },
        {
          package: { name: "axios", version: "1.2.0" },
          vulnerabilities: [
            {
              id: "GHSA-dddd",
              summary: "Two fixed events",
              affected: [{ package: { name: "axios" }, ranges: [{ events: [{ introduced: "0" }, { fixed: "1.6.0" }, { fixed: "1.5.1" }] }] }],
            },
          ],
        },
      ],
    },
  ],
});

test("OSV parser: severity from the CVSS group score or text label, fixed version from the matching package, unknown kept separate", () => {
  const parsed = parseOsvJson(SAMPLE_OSV);
  assert.ok(parsed);
  assert.equal(parsed.lockfilesScanned, 1);
  assert.equal(parsed.packagesChecked, 2);

  const known = new Map(parsed.vulnerabilities.map((v) => [v.id, v] as const));
  assert.equal(known.get("GHSA-aaaa")?.severity, "critical");
  assert.equal(known.get("GHSA-aaaa")?.fixedIn, "4.17.21");
  assert.equal(known.get("GHSA-cccc")?.severity, "medium");
  assert.equal(known.get("GHSA-cccc")?.fixedIn, null, "a range for another package must not supply a fixed version");

  const unknown = new Map(parsed.unknownSeverity.map((v) => [v.id, v] as const));
  assert.deepEqual([...unknown.keys()].sort(), ["GHSA-bbbb", "GHSA-dddd"]);
  assert.equal(unknown.get("GHSA-bbbb")?.fixedIn, "4.17.19");
  assert.equal(unknown.get("GHSA-dddd")?.fixedIn, "1.5.1", "lowest fixed version newer than the installed one");

  assert.ok(!parsed.vulnerabilities.some((v) => v.fixedIn === "latest"), "no placeholder fixed version");
  assert.ok(!parsed.vulnerabilities.some((v) => v.severity === "high" && v.id !== "GHSA-aaaa"), "no blanket high severity");
});

test("OSV parser: CVSS bands map 7.5 to high and 4.0 to medium; a zero score or unknown label is unknown", () => {
  const sample = JSON.stringify({
    results: [
      {
        source: { path: "p" },
        packages: [
          { package: { name: "a", version: "1.0.0" }, vulnerabilities: [{ id: "H" }], groups: [{ ids: ["H"], max_severity: "7.5" }] },
          { package: { name: "b", version: "1.0.0" }, vulnerabilities: [{ id: "M" }], groups: [{ ids: ["M"], max_severity: "4.0" }] },
          { package: { name: "c", version: "1.0.0" }, vulnerabilities: [{ id: "Z" }], groups: [{ ids: ["Z"], max_severity: "0.0" }] },
          { package: { name: "d", version: "1.0.0" }, vulnerabilities: [{ id: "L", database_specific: { severity: "LOW" } }, { id: "X", database_specific: { severity: "weird" } }] },
        ],
      },
    ],
  });
  const parsed = parseOsvJson(sample);
  assert.ok(parsed);
  const sev = new Map(parsed.vulnerabilities.map((v) => [v.id, v.severity] as const));
  assert.equal(sev.get("H"), "high");
  assert.equal(sev.get("M"), "medium");
  assert.equal(sev.get("L"), "low");
  assert.deepEqual(parsed.unknownSeverity.map((v) => v.id).sort(), ["X", "Z"]);
});

const CLEAN_OSV_ALL_PACKAGES = JSON.stringify({
  results: [{ source: { path: "/repo/package-lock.json", type: "lockfile" }, packages: [{ package: { name: "lodash", version: "4.17.21" }, vulnerabilities: [] }] }],
});

test("OSV run gate: clean, vulnerable and unknown --all-packages runs are usable; truncated, bad exit, empty or no-source runs are not", () => {
  const clean = readOsvRun(0, CLEAN_OSV_ALL_PACKAGES);
  assert.ok(clean, "a clean run with listed packages is usable");
  assert.equal(clean.lockfilesScanned, 1);
  assert.equal(clean.packagesChecked, 1);
  assert.equal(clean.vulnerabilities.length + clean.unknownSeverity.length, 0);

  const vulnerable = readOsvRun(1, SAMPLE_OSV);
  assert.ok(vulnerable, "exit 1 means vulnerabilities were found, which is a finished run");
  assert.ok(vulnerable.vulnerabilities.some((v) => v.id === "GHSA-aaaa" && v.severity === "critical"));

  const unknown = readOsvRun(1, SAMPLE_OSV);
  assert.ok(unknown?.unknownSeverity.some((v) => v.id === "GHSA-bbbb"));

  assert.equal(readOsvRun(0, SAMPLE_OSV.slice(0, 200)), null, "truncated JSON, as after a timeout or a buffer overflow, is not usable");
  assert.equal(readOsvRun(127, CLEAN_OSV_ALL_PACKAGES), null, "an error exit is not a result");
  assert.equal(readOsvRun(2, CLEAN_OSV_ALL_PACKAGES), null, "an unlisted exit code is not a result");
  assert.equal(readOsvRun(null, CLEAN_OSV_ALL_PACKAGES), null, "no exit code is not a result");
  assert.equal(readOsvRun(0, '{"results": []}'), null, "no listed source is not a measurement");
  assert.equal(readOsvRun(0, '{"results": [{"source": {"path": "x"}, "packages": []}]}'), null, "a source with no listed package is not a measurement");
  assert.equal(readOsvRun(0, ""), null, "an empty answer (old binary rejecting the flag) is not a result");
});

test("OSV parser: a clean run's default JSON has no sources, so it counts as nothing scanned, not as measured", () => {
  // osv-scanner 2.7.1 (checked offline) prints results: [] for a clean lockfile unless --all-packages is set.
  const parsed = parseOsvJson('{"results": []}');
  assert.ok(parsed);
  assert.equal(parsed.lockfilesScanned, 0);
  assert.equal(parsed.packagesChecked, 0);
  assert.equal(parsed.vulnerabilities.length + parsed.unknownSeverity.length, 0);
});

test("OSV parser: failed, truncated or non-osv output returns null so the built-in fallback is used", () => {
  assert.equal(parseOsvJson(""), null);
  assert.equal(parseOsvJson('{"results": ['), null);
  assert.equal(parseOsvJson('{"packages": []}'), null);
  assert.equal(parseOsvJson("[]"), null);
});

test("Tier 0 and dependency checks on an empty folder report not_measured, never a pass", async () => {
  const dir = mkdtempSync(join(tmpdir(), "guard-empty-"));
  const cfg: GuardConfig = { root: dir, dataDir: join(dir, "data"), vaultDir: join(dir, "vault"), repos: [], busyProcesses: [] };
  try {
    const dead = await qeDeadCodeScan(cfg, { targetDir: dir });
    assert.equal(dead.status, "not_measured");

    const bounds = await qeArchBoundaries(cfg, { targetDir: dir });
    assert.equal(bounds.status, "not_measured");
    assert.equal(bounds.ok, null);

    const mut = await qeMutationScore(cfg, { targetDir: dir });
    assert.equal(mut.status, "not_measured");
    assert.equal(mut.mutationScorePct, null);
    assert.equal(mut.assertionEstimatePct, null);

    const cves = await secDependencyCves(cfg, { targetDir: dir, recordDefects: false });
    assert.equal(cves.status, "not_measured");
    assert.equal(cves.releaseGate, "NOT_MEASURED");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Dependency gate: a lockfile checked only against the built-in list is never a PASS", async () => {
  const dir = mkdtempSync(join(tmpdir(), "guard-lock-"));
  const cfg: GuardConfig = { root: dir, dataDir: join(dir, "data"), vaultDir: join(dir, "vault"), repos: [], busyProcesses: [] };
  try {
    writeFileSync(join(dir, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages: { "node_modules/lodash": { version: "4.17.21" } } }));
    const cves = await secDependencyCves(cfg, { targetDir: dir, recordDefects: false });
    if (cves.engine === "builtin-sca") {
      assert.equal(cves.status, "partial");
      assert.equal(cves.releaseGate, "NEEDS_REVIEW");
    }
    assert.notEqual(cves.releaseGate, "NOT_MEASURED");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Scan status: measured below the file cap, partial at the cap, not_measured with no files or no repo", () => {
  assert.equal(scanStatusFor(true, 10, TIER0_MAX_SCAN_FILES).status, "measured");
  assert.equal(scanStatusFor(true, TIER0_MAX_SCAN_FILES, TIER0_MAX_SCAN_FILES).status, "partial");
  assert.equal(scanStatusFor(true, 0, TIER0_MAX_SCAN_FILES).status, "not_measured");
  assert.equal(scanStatusFor(false, 0, TIER0_MAX_SCAN_FILES).status, "not_measured");
});

const PLANTED_KEY = "sk-ant-api03-Qx9mK2pL8vW4zR7nT5yB";

function makeGitRepo(dir: string): void {
  execFileSync("git", ["init", "-q", dir], { windowsHide: true });
  execFileSync("git", ["-C", dir, "config", "user.email", "qa@spil.local"], { windowsHide: true });
  execFileSync("git", ["-C", dir, "config", "user.name", "QA Bot"], { windowsHide: true });
}

test("Gitleaks history: the built-in scan finds the planted key whatever the gitleaks CLI says, merges without duplicates, and never prints the value", async () => {
  const dir = mkdtempSync(join(tmpdir(), "guard-leak-"));
  const cfg: GuardConfig = { root: dir, dataDir: join(dir, "data"), vaultDir: join(dir, "vault"), repos: [], busyProcesses: [] };
  try {
    makeGitRepo(dir);
    writeFileSync(join(dir, "config.ts"), `export const k = "${PLANTED_KEY}";\n`);
    execFileSync("git", ["-C", dir, "add", "config.ts"], { windowsHide: true });
    execFileSync("git", ["-C", dir, "commit", "-q", "-m", "add config"], { windowsHide: true });

    const leaks = await secGitleaksHistory(cfg, { targetDir: dir });
    assert.equal(leaks.commitsScanned, 1);
    assert.ok(leaks.findings.some((f) => f.file === "config.ts"), "built-in rules must find the planted key");
    const keys = leaks.findings.map((f) => `${f.file}:${f.line}`);
    assert.equal(new Set(keys).size, keys.length, "one finding per file and line");
    assert.notEqual(leaks.status, "not_measured");
    assert.ok(!JSON.stringify(leaks).includes(PLANTED_KEY), "raw secret must not appear in output");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Gitleaks history: a folder that is not a git history is not_measured, even when it holds a secret file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "guard-nogit-"));
  const cfg: GuardConfig = { root: dir, dataDir: join(dir, "data"), vaultDir: join(dir, "vault"), repos: [], busyProcesses: [] };
  try {
    writeFileSync(join(dir, "config.ts"), `export const k = "${PLANTED_KEY}";\n`);
    const leaks = await secGitleaksHistory(cfg, { targetDir: dir });
    assert.equal(leaks.status, "not_measured");
    assert.equal(leaks.commitsScanned, 0);
    assert.equal(leaks.leaksFound, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Gitleaks history: a repo .gitleaksignore makes the result partial and the note names the file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "guard-ignore-"));
  const cfg: GuardConfig = { root: dir, dataDir: join(dir, "data"), vaultDir: join(dir, "vault"), repos: [], busyProcesses: [] };
  try {
    makeGitRepo(dir);
    writeFileSync(join(dir, "readme.md"), "# clean\n");
    execFileSync("git", ["-C", dir, "add", "readme.md"], { windowsHide: true });
    execFileSync("git", ["-C", dir, "commit", "-q", "-m", "docs"], { windowsHide: true });
    writeFileSync(join(dir, ".gitleaksignore"), "abcdef\n");

    const leaks = await secGitleaksHistory(cfg, { targetDir: dir });
    assert.equal(leaks.status, "partial");
    assert.match(leaks.note, /\.gitleaksignore/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Repo scan config files: names every repo-supplied ignore or config file that exists", () => {
  const dir = mkdtempSync(join(tmpdir(), "guard-cfgfiles-"));
  try {
    writeFileSync(join(dir, ".semgrepignore"), "vendor/\n");
    writeFileSync(join(dir, "osv-scanner.toml"), "[[IgnoredVulns]]\n");
    assert.deepEqual(repoScanConfigFiles(dir, [".semgrepignore", ".gitleaks.toml", "osv-scanner.toml"]), [".semgrepignore", "osv-scanner.toml"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Gitleaks parsing and merge: CLI JSON is redacted, and CLI and built-in hits on one file and line appear once", () => {
  const cliJson = JSON.stringify([{ Commit: "abcdef1234567890", File: "config.ts", StartLine: 1, RuleID: "generic-api-key", Secret: PLANTED_KEY }]);
  const cli = parseGitleaksReport(cliJson);
  assert.ok(cli);
  assert.equal(cli.length, 1);
  assert.ok(!JSON.stringify(cli).includes(PLANTED_KEY));
  assert.equal(cli[0]!.redactedPreview, "sk-a***REDACTED***");
  assert.equal(parseGitleaksReport("not json"), null);
  assert.equal(parseGitleaksReport('{"not": "a list"}'), null);

  const builtin = [
    { commitSha: "abcdef123456", file: "config.ts", line: 1, secretKind: "anthropic-key", redactedPreview: "sk-a***REDACTED***" },
    { commitSha: "abcdef123456", file: "config.ts", line: 2, secretKind: "anthropic-key", redactedPreview: "sk-a***REDACTED***" },
  ];
  const merged = mergeLeakFindings(cli, builtin);
  assert.equal(merged.length, 2);
  assert.equal(merged.filter((f) => f.file === "config.ts" && f.line === 1).length, 1);
});

test("QE Pillar 1: analyzeCommitTrajectory detects churn hotspots, pivots, scope drift, and cross-author overlaps", () => {
  const cfg: GuardConfig = { root: ROOT, dataDir: join(ROOT, "data"), vaultDir: join(ROOT, "vault"), repos: [], busyProcesses: [] };
  const rep = analyzeCommitTrajectory(cfg, null, {
    repo: "spil-aura",
    commitsOverride: [
      { sha: "aaa111", authorHash: "a1", date: "2026-11-26", subject: "wip: try1 orders", files: [{ path: "apps/aura-ui/orders.tsx", added: 20, removed: 5 }, { path: "apps/aura-ui/old-helper.ts", added: 10, removed: 0 }] },
      { sha: "bbb222", authorHash: "a2", date: "2026-11-26", subject: "fix orders layout", files: [{ path: "apps/aura-ui/orders.tsx", added: 15, removed: 10 }, { path: "crates/core/auth.rs", added: 5, removed: 2 }] },
      { sha: "ccc333", authorHash: "a1", date: "2026-11-26", subject: "fixup orders again", files: [{ path: "apps/aura-ui/orders.tsx", added: 8, removed: 4 }, { path: "docs/readme.md", added: 2, removed: 0 }, { path: "scripts/build.mjs", added: 3, removed: 1 }] },
    ],
    finalFilesOverride: ["apps/aura-ui/orders.tsx"],
  });

  assert.equal(rep.riskLevel, "high");
  assert.equal(rep.churnHotspots[0]!.path, "apps/aura-ui/orders.tsx");
  assert.equal(rep.churnHotspots[0]!.touches, 3);
  assert.equal(rep.crossAuthorOverlaps[0]!.distinctAuthors, 2);
  assert.ok(rep.pivotSignals.some((p) => p.includes("old-helper.ts")));
  assert.equal(rep.scopeAtomicityOk, false);
});

test("QE Pillar 5: analyzeRefinementAndKbDrift detects deep nesting, duplicate lines, magic numbers, and undocumented files", () => {
  const cfg: GuardConfig = { root: ROOT, dataDir: join(ROOT, "data"), vaultDir: join(ROOT, "vault"), repos: [], busyProcesses: [] };
  const db = openDb(":memory:");
  upsertDoc(db, { kind: "note", ref: "rule-1", title: "Existing rule", body: "rules", hash: "1", status: "active", audience: "internal_dev" });

  const diffOverride: DiffResult = {
    base: "a",
    head: "b",
    baseSha: "111",
    headSha: "222",
    skipped: [],
    files: [
      {
        path: "apps/aura-ui/NewModule.tsx",
        oldPath: null,
        status: "added",
        added: [10, 11, 12, 13],
        removed: [],
        addedLines: [
          { line: 10, text: "            if (deepNestedCondition) { return true; }" },
          { line: 11, text: "const timeout = 5000;" },
          { line: 12, text: "processOrderPayloadAndValidateTotals(row, ctx, true);" },
          { line: 13, text: "processOrderPayloadAndValidateTotals(row, ctx, true);" },
        ],
        hunks: [{ oldStart: 10, oldLines: 0, newStart: 10, newLines: 4, header: "" }],
        patch: "",
        patchTruncated: false,
      },
    ],
  };

  const rep = analyzeRefinementAndKbDrift(cfg, db, { repo: "spil-aura", diffOverride });
  const kinds = new Set(rep.refinements.map((r) => r.kind));
  assert.ok(kinds.has("deep-nesting"));
  assert.ok(kinds.has("magic-number"));
  assert.ok(kinds.has("duplicate-logic"));
  assert.ok(rep.undocumentedPatterns.includes("apps/aura-ui/NewModule.tsx"));
  assert.equal(rep.proposedVaultDrafts.length, 1);
  db.close();
});

test("QA Pillar 2 & 3: OpenAPI checks, Security Probes, and Network Traffic Oracle enforce local-only safety", async () => {
  const cfg: GuardConfig = { root: ROOT, dataDir: join(ROOT, "data"), vaultDir: join(ROOT, "vault"), repos: [], busyProcesses: [] };
  const spec = JSON.stringify({
    paths: {
      "/api/status": { get: { operationId: "getStatus", responses: { "200": { description: "ok" } } } },
      "/api/orders": { post: { operationId: "createOrder", requestBody: {}, responses: { "201": { description: "created" } } } },
    },
  });
  const endpoints = parseOpenApiSpec(spec);
  assert.equal(endpoints.length, 2);
  const cases = generateApiTestCases(endpoints);
  assert.ok(cases.length >= 4);

  // Remote hosts MUST be refused
  await assert.rejects(() => runOpenApiChecks(cfg, { specText: spec, baseUrl: "https://evil.example.com" }), /non-local host/);
  await assert.rejects(() => runSecurityProbes(cfg, { baseUrl: "https://evil.example.com" }), /non-local host/);

  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("svg")) {
      return new Response("<html>escaped &lt;svg&gt;</html>", {
        status: 200,
        headers: { "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'self'" },
      });
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'self'" },
    });
  };

  const oa = await runOpenApiChecks(cfg, { specText: spec, baseUrl: "http://127.0.0.1:4310", fetchFn: fakeFetch });
  assert.equal(oa.passed, 2);
  assert.equal(oa.failed, 0);
  assert.ok(oa.skipped >= 2); // POST /api/orders not auto-executed

  const sec = await runSecurityProbes(cfg, { baseUrl: "http://127.0.0.1:4310", fetchFn: fakeFetch });
  assert.equal(sec.ok, true);
  assert.ok(sec.passed >= 5);

  const netHits = checkNetworkTraffic([
    { url: "http://127.0.0.1:4310/api/orders", method: "GET", status: 500 },
    { url: "http://127.0.0.1:4310/api/slow", method: "GET", status: 200, ms: 4200 },
  ]);
  assert.equal(netHits.length, 2);
  const combined = runAllOracles({ width: 800, networkEvents: [{ url: "http://127.0.0.1/x", method: "GET", status: 502 }] });
  assert.equal(combined.ok, false);
});

test("QA Pillar 4: Defect fingerprinting deduplicates reruns and builds Bug Sheets (JSON/MD/CSV)", () => {
  const fp1 = fingerprintDefect({ journey: "orders", step: "open 12345", actual: "HTTP 500 at 98765" });
  const fp2 = fingerprintDefect({ journey: "orders", step: "open 99999", actual: "HTTP 500 at 11111" });
  assert.equal(fp1, fp2);

  const dir = mkdtempSync(join(tmpdir(), "guard-bugs-"));
  try {
    mkdirSync(join(dir, "data", "qa", "runs"), { recursive: true });
    mkdirSync(join(dir, "qa"), { recursive: true });
    writeFileSync(join(dir, "qa", "forbidden-actions.json"), readFileSync(join(ROOT, "qa", "forbidden-actions.json"), "utf8"));
    const runJson = {
      version: 1,
      id: "20261126-dup-bugs",
      generatedAt: "2026-11-26T15:00:00Z",
      department: { id: "spil-aura", name: "SPIL AURA" },
      request: "QA",
      summary: "Summary",
      assumption: null,
      correction: null,
      target: { kind: "latest", label: "HEAD", fromConversation: false, description: null, pr: null, repos: [], skipped: [] },
      risk: { level: "high", reasons: [] },
      areas: [],
      cases: [],
      regressionChecklist: [],
      notCovered: [],
      questions: [],
      evidence: { uiChange: true, needed: [] },
      checkCommands: [],
      journeys: { available: 1, offer: { runnable: true, blocked: false, targetReachable: true, note: "", safety: { checked: 1, passed: 1 } } },
      run: {
        status: "failed",
        runs: [{ journeyId: "j1", status: "failed", defects: 2 }],
        defects: [
          { journeyId: "j1", step: "click Orders", width: 800, expected: "opens", actual: "IPC error 1001", screenshot: null },
          { journeyId: "j1", step: "click Orders", width: 1100, expected: "opens", actual: "IPC error 2002", screenshot: null },
        ],
      },
      context: { files: 1, areas: 1, commits: 1, dependents: 0, coChange: 0, notes: 0, journeys: 1, hasDiff: true, hasGraph: false, changedFiles: [] },
      artifacts: { markdownPath: null, jsonPath: null },
      modelUsed: false,
      modelNote: "offline",
      backend: null,
      timings: { designSeconds: 0.1, totalSeconds: 0.2 },
    };
    writeFileSync(join(dir, "data", "qa", "runs", "20261126-dup-bugs.json"), JSON.stringify(runJson));

    const cfg: GuardConfig = { root: dir, dataDir: join(dir, "data"), vaultDir: join(dir, "vault"), repos: [], busyProcesses: [] };
    const sheet = buildBugSheet(cfg, "20261126-dup-bugs");
    assert.ok(sheet);
    assert.equal(sheet.totalRawDefects, 2);
    assert.equal(sheet.uniqueBugs, 1);
    assert.equal(sheet.bugs[0]!.occurrences, 2);
    assert.deepEqual(sheet.bugs[0]!.widths, [800, 1100]);
    assert.ok(existsSync(sheet.paths.jsonPath));
    assert.ok(existsSync(sheet.paths.markdownPath));
    assert.ok(existsSync(sheet.paths.csvPath));
    assert.match(sheet.prWarningMarkdown, /SPIL REO PR Warning/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
