// Quality findings model (plan phase 1E): identity, merging, lifecycle, recheck, status rules.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ALSO_REPORTED_MAX,
  CONTRIBUTORS_MAX,
  FILES_MEASURED_PER_RUN_MAX,
  FINDINGS_PER_SET_MAX,
  REASON_MAX,
  RUNS_PER_SCAN_MAX,
  TITLE_MAX,
  DESCRIPTION_MAX,
  buildFindings,
  fingerprintOf,
  fromReviewFinding,
  mergeDuplicates,
  reconcile,
  setStatus,
} from "../src/quality/findings.ts";
import type { Finding, FindingDraft, ScanRun } from "../src/quality/findings.ts";
import type { UnifiedReviewFinding } from "../src/review/branch-review.ts";

const AT = "2026-11-29T10:00:00.000Z";
const LATER = "2026-11-30T10:00:00.000Z";

function draft(over: Partial<FindingDraft> = {}): FindingDraft {
  return {
    repoId: "aura",
    branch: "main",
    source: "semgrep",
    sourceKind: "tool",
    toolVersion: "1.0.0",
    ruleId: "rule.one",
    category: "security",
    severity: "high",
    confidence: 0.8,
    title: "Unsafe eval",
    description: "eval of input",
    file: "src/a.ts",
    line: 10,
    endLine: null,
    evidence: "eval(input)",
    recommendation: "Remove eval",
    ...over,
  };
}

function one(over: Partial<FindingDraft> = {}, at = AT): Finding {
  return buildFindings([draft(over)], at).findings[0]!;
}

function scanRun(over: Partial<ScanRun> = {}): ScanRun {
  return { source: "semgrep", toolVersion: "1.0.0", status: "measured", filesMeasured: ["src/a.ts"], ...over };
}

// ---------- fingerprint identity ----------

test("fingerprintOf is a stable sha256 hex string", () => {
  const input = { repoId: "aura", source: "semgrep", ruleId: "r1", title: "t", file: "a.ts", evidence: "x" };
  const fp = fingerprintOf(input);
  assert.match(fp, /^[0-9a-f]{64}$/);
  assert.equal(fingerprintOf(input), fp);
});

test("line number is not part of identity, so moved code keeps its fingerprint", () => {
  const a = one({ line: 10 });
  const b = one({ line: 240 });
  assert.equal(a.fingerprint, b.fingerprint);
});

test("tool version is not part of identity, so an upgrade keeps the finding", () => {
  assert.equal(one({ toolVersion: "1.0.0" }).fingerprint, one({ toolVersion: "2.0.0" }).fingerprint);
});

test("path separators and a leading ./ are normalised", () => {
  const win = one({ file: "src\\sub\\a.ts" });
  const posix = one({ file: "./src/sub/a.ts" });
  assert.equal(win.fingerprint, posix.fingerprint);
  assert.equal(win.file, "src/sub/a.ts");
});

test("whitespace inside evidence is normalised", () => {
  assert.equal(one({ evidence: "a  =   b" }).fingerprint, one({ evidence: "a = b" }).fingerprint);
});

test("changed evidence is a different finding", () => {
  assert.notEqual(one({ evidence: "eval(input)" }).fingerprint, one({ evidence: "eval(other)" }).fingerprint);
});

test("different file or different source or different repo gives a different fingerprint", () => {
  const base = one().fingerprint;
  assert.notEqual(one({ file: "src/b.ts" }).fingerprint, base);
  assert.notEqual(one({ source: "codacy" }).fingerprint, base);
  assert.notEqual(one({ repoId: "other" }).fingerprint, base);
});

test("with a rule id, a changed title keeps the fingerprint", () => {
  assert.equal(one({ title: "Unsafe eval" }).fingerprint, one({ title: "Eval is unsafe" }).fingerprint);
});

test("without a rule id, the normalised title is used: case and spacing do not matter, wording does", () => {
  const base = one({ ruleId: null, title: "Unsafe eval" }).fingerprint;
  assert.equal(one({ ruleId: null, title: "  UNSAFE   eval " }).fingerprint, base);
  assert.notEqual(one({ ruleId: null, title: "Eval is unsafe" }).fingerprint, base);
});

test("identical occurrences in one file get distinct stable ordinals", () => {
  const drafts = [draft({ line: 3 }), draft({ line: 9 })];
  const first = buildFindings(drafts, AT).findings;
  const again = buildFindings(drafts, AT).findings;
  assert.notEqual(first[0]!.fingerprint, first[1]!.fingerprint);
  assert.equal(first[0]!.fingerprint, again[0]!.fingerprint);
  assert.equal(first[1]!.fingerprint, again[1]!.fingerprint);
});

test("documented limit: removing an earlier identical occurrence shifts later ones to its identity", () => {
  const both = buildFindings([draft({ line: 3 }), draft({ line: 9 })], AT).findings;
  const onlySecond = buildFindings([draft({ line: 9 })], AT).findings;
  assert.equal(onlySecond[0]!.fingerprint, both[0]!.fingerprint);
});

test("fingerprintOf rejects a negative or fractional ordinal", () => {
  const input = { repoId: "aura", source: "s", ruleId: "r", title: "t", file: null, evidence: null };
  assert.throws(() => fingerprintOf(input, -1), RangeError);
  assert.throws(() => fingerprintOf(input, 1.5), RangeError);
});

// ---------- buildFindings ----------

test("buildFindings sets the starting lifecycle: new, not reopened, no others, first and last seen now", () => {
  const f = one();
  assert.equal(f.status, "new");
  assert.equal(f.reopened, false);
  assert.deepEqual(f.alsoReportedBy, []);
  assert.equal(f.firstSeen, AT);
  assert.equal(f.lastSeen, AT);
  assert.equal(f.statusReason, null);
  assert.equal(f.statusAt, null);
  assert.equal(f.id, `fnd-${f.fingerprint.slice(0, 16)}`);
});

test("buildFindings cuts an over-long title and reports it in limits", () => {
  const long = "x".repeat(TITLE_MAX + 50);
  const built = buildFindings([draft({ title: long })], AT);
  assert.equal(built.findings[0]!.title.length, TITLE_MAX);
  assert.deepEqual(built.limits, [{ where: "draft 1", field: "title", max: TITLE_MAX, length: TITLE_MAX + 50 }]);
});

test("buildFindings reports over-long description; short text reports nothing", () => {
  const built = buildFindings([draft({ description: "d".repeat(DESCRIPTION_MAX + 1) })], AT);
  assert.equal(built.findings[0]!.description.length, DESCRIPTION_MAX);
  assert.equal(built.limits.length, 1);
  assert.equal(built.limits[0]!.field, "description");
  assert.deepEqual(buildFindings([draft()], AT).limits, []);
});

test("buildFindings sanitises line, endLine and confidence without throwing", () => {
  const f = one({ line: 0, endLine: 2.5, confidence: 1.5 });
  assert.equal(f.line, null);
  assert.equal(f.endLine, null);
  assert.equal(f.confidence, null);
  assert.equal(one({ confidence: 0.4 }).confidence, 0.4);
});

test("buildFindings turns an empty file into null and normalises a path", () => {
  assert.equal(one({ file: null }).file, null);
  assert.equal(one({ file: "   " }).file, null);
  assert.equal(one({ file: "\\x\\y.ts" }).file, "x/y.ts");
});

test("buildFindings refuses a draft with no title", () => {
  assert.throws(() => buildFindings([draft({ title: "   " })], AT), /needs a repo, a branch, a source and a title/);
});

test("buildFindings refuses a set over the findings limit rather than cutting it", () => {
  const many = Array.from({ length: FINDINGS_PER_SET_MAX + 1 }, () => draft());
  assert.throws(() => buildFindings(many, AT), RangeError);
});

test("buildFindings does not change its inputs", () => {
  const drafts = [draft({ file: "src\\a.ts" })];
  const before = structuredClone(drafts);
  buildFindings(drafts, AT);
  assert.deepEqual(drafts, before);
});

// ---------- fromReviewFinding ----------

test("fromReviewFinding maps a review finding, keeps the source kind from the caller, and folds why into the description", () => {
  const review: UnifiedReviewFinding = {
    id: "ai-0-1",
    sourceEngine: "REO AI",
    severity: "medium",
    category: "style",
    file: "src/x.ts",
    line: 4,
    endLine: 6,
    title: "Long name",
    message: "Name is long.",
    why: "Hard to read.",
    suggestion: "Shorten it.",
    codeSnippet: "const aVeryLongName = 1;",
    ruleId: "naming",
    confidence: 0.7,
  };
  const d = fromReviewFinding(review, { repoId: "aura", branch: "main", sourceKind: "model", toolVersion: null });
  assert.equal(d.source, "REO AI");
  assert.equal(d.sourceKind, "model");
  assert.equal(d.toolVersion, null);
  assert.equal(d.category, "maintainability");
  assert.equal(d.file, "src/x.ts");
  assert.equal(d.line, 4);
  assert.equal(d.endLine, 6);
  assert.equal(d.evidence, "const aVeryLongName = 1;");
  assert.equal(d.recommendation, "Shorten it.");
  assert.equal(d.ruleId, "naming");
  assert.equal(d.confidence, 0.7);
  assert.equal(d.description, "Name is long.\n\nWhy: Hard to read.");
});

test("fromReviewFinding turns an empty file path into null", () => {
  const review = { sourceEngine: "REO Architecture", severity: "medium", category: "architecture", file: "", line: null, title: "t", message: "m" } as UnifiedReviewFinding;
  const built = buildFindings([fromReviewFinding(review, { repoId: "aura", branch: "main", sourceKind: "tool", toolVersion: "1" })], AT);
  assert.equal(built.findings[0]!.file, null);
  assert.equal(built.findings[0]!.category, "architecture");
});

// ---------- mergeDuplicates ----------

test("merge: a tool and a model reporting the same file, line, category and title become one finding", () => {
  const tool = one({ severity: "medium", source: "semgrep" });
  const model = one({ severity: "critical", source: "REO AI", sourceKind: "model", toolVersion: null, ruleId: null, evidence: null, title: "unsafe EVAL" });
  const { findings, merged } = mergeDuplicates([tool, model]);
  assert.equal(findings.length, 1);
  assert.equal(merged, 1);
  assert.equal(findings[0]!.source, "semgrep");
  assert.deepEqual(findings[0]!.alsoReportedBy, ["REO AI"]);
});

test("merge: a model finding never raises a tool finding's severity", () => {
  const tool = one({ severity: "medium" });
  const model = one({ severity: "critical", source: "REO AI", sourceKind: "model", toolVersion: null, ruleId: null, evidence: null });
  const { findings } = mergeDuplicates([model, tool]);
  assert.equal(findings.length, 1);
  assert.equal(findings[0]!.sourceKind, "tool");
  assert.equal(findings[0]!.severity, "medium");
});

test("merge: two tools agreeing keep the highest severity", () => {
  const low = one({ severity: "low", source: "semgrep" });
  const high = one({ severity: "high", source: "codacy", evidence: "eval(input)" });
  const { findings } = mergeDuplicates([low, high]);
  assert.equal(findings.length, 1);
  assert.equal(findings[0]!.severity, "high");
  assert.deepEqual(findings[0]!.alsoReportedBy, ["semgrep"]);
});

test("merge: two model findings with no tool keep the higher model severity", () => {
  const a = one({ severity: "low", source: "REO AI", sourceKind: "model", toolVersion: null, ruleId: null, evidence: null });
  const b = one({ severity: "high", source: "Greptile", sourceKind: "model", toolVersion: null, ruleId: null, evidence: null });
  const { findings } = mergeDuplicates([a, b]);
  assert.equal(findings.length, 1);
  assert.equal(findings[0]!.severity, "high");
});

test("merge: nearby lines are not merged", () => {
  const a = one({ line: 10, source: "semgrep" });
  const b = one({ line: 11, source: "codacy", evidence: "eval(input)" });
  assert.equal(mergeDuplicates([a, b]).findings.length, 2);
});

test("merge: same location but a different category is not merged", () => {
  const a = one({ category: "security", source: "semgrep" });
  const b = one({ category: "bug", source: "codacy", evidence: "eval(input)" });
  assert.equal(mergeDuplicates([a, b]).findings.length, 2);
});

test("merge: two findings from the same source are never merged", () => {
  const a = one({ line: 3, evidence: "eval(a)" });
  const b = one({ line: 3, evidence: "eval(b)" });
  assert.equal(mergeDuplicates([a, b]).findings.length, 2);
});

test("merge: the same advisory id and package from two sources is merged", () => {
  const sca = one({
    source: "REO Dependency SCA",
    ruleId: "CVE-2024-1111",
    title: "CVE-2024-1111: lodash@4.17.0",
    file: null,
    line: null,
    evidence: null,
    category: "dependency",
    severity: "high",
  });
  const osv = one({
    source: "OSV",
    ruleId: null,
    title: "lodash@4.17.0 is affected by CVE-2024-1111",
    file: null,
    line: null,
    evidence: null,
    category: "security",
    severity: "medium",
    toolVersion: "2.0",
  });
  const { findings } = mergeDuplicates([sca, osv]);
  assert.equal(findings.length, 1);
  assert.equal(findings[0]!.severity, "high");
  assert.deepEqual(findings[0]!.alsoReportedBy, ["OSV"]);
});

test("merge: the same advisory id but a different package is not merged", () => {
  const a = one({ source: "REO Dependency SCA", ruleId: "CVE-2024-1111", title: "CVE-2024-1111: lodash@4.17.0", file: null, line: null, evidence: null, category: "dependency" });
  const b = one({ source: "OSV", ruleId: "CVE-2024-1111", title: "CVE-2024-1111: minimist@1.2.0", file: null, line: null, evidence: null, category: "dependency", toolVersion: "2" });
  assert.equal(mergeDuplicates([a, b]).findings.length, 2);
});

test("merge: the same advisory and package from one source is not merged", () => {
  const a = one({ source: "REO Dependency SCA", ruleId: "CVE-2024-1111", title: "CVE-2024-1111: lodash@4.17.0", file: null, line: null, evidence: null, category: "dependency" });
  const b = one({ source: "REO Dependency SCA", ruleId: "CVE-2024-1111", title: "CVE-2024-1111: lodash@4.17.0 again", file: null, line: null, evidence: "other", category: "dependency" });
  assert.equal(mergeDuplicates([a, b]).findings.length, 2);
});

test("merge: more contributors than the limit are cut, reported, and the finding is marked capped", () => {
  const total = CONTRIBUTORS_MAX + 1;
  const sources = Array.from({ length: total }, (_, i) => `tool-${String(i).padStart(2, "0")}`);
  const list = sources.map((s) => one({ source: s, evidence: "eval(input)" }));
  const { findings, limits } = mergeDuplicates(list);
  assert.equal(findings.length, 1);
  assert.equal(findings[0]!.contributors.length, CONTRIBUTORS_MAX);
  assert.equal(findings[0]!.contributorsCapped, true);
  assert.equal(findings[0]!.alsoReportedBy.length, ALSO_REPORTED_MAX);
  assert.deepEqual(limits, [{ where: `finding ${findings[0]!.id}`, field: "contributors", max: CONTRIBUTORS_MAX, length: total }]);
});

test("merge: inputs are not changed", () => {
  const a = one({ severity: "low", source: "semgrep" });
  const b = one({ severity: "high", source: "codacy", evidence: "eval(input)" });
  const before = structuredClone([a, b]);
  mergeDuplicates([a, b]);
  assert.deepEqual([a, b], before);
});

test("merge: findings that merge with nothing come back unchanged", () => {
  const a = one({ source: "semgrep", line: 1 });
  const { findings, merged } = mergeDuplicates([a]);
  assert.equal(merged, 0);
  assert.deepEqual(findings, [a]);
});

// ---------- reconcile ----------

test("reconcile: a tool finding absent from a measured run of the same tool and version, on the same file, becomes fixed", () => {
  const prev = one();
  const result = reconcile([prev], [], { repoId: "aura", branch: "main", at: LATER, runs: [scanRun()] });
  assert.equal(result.fixed, 1);
  assert.equal(result.notChecked, 0);
  assert.equal(result.findings[0]!.status, "fixed");
  assert.equal(result.findings[0]!.statusAt, LATER);
  assert.equal(result.findings[0]!.id, prev.id);
});

test("reconcile: a skipped run changes nothing and the finding counts as not checked", () => {
  const result = reconcile([one()], [], { repoId: "aura", branch: "main", at: LATER, runs: [scanRun({ status: "skipped", filesMeasured: [] })] });
  assert.equal(result.fixed, 0);
  assert.equal(result.notChecked, 1);
  assert.equal(result.findings[0]!.status, "new");
});

test("reconcile: a failed run and a partial run do not prove a fix", () => {
  for (const status of ["failed", "partial"] as const) {
    const result = reconcile([one()], [], { repoId: "aura", branch: "main", at: LATER, runs: [scanRun({ status })] });
    assert.equal(result.fixed, 0, status);
    assert.equal(result.notChecked, 1, status);
    assert.equal(result.findings[0]!.status, "new", status);
  }
});

test("reconcile: a changed tool version does not prove a fix", () => {
  const result = reconcile([one({ toolVersion: "1.0.0" })], [], { repoId: "aura", branch: "main", at: LATER, runs: [scanRun({ toolVersion: "2.0.0" })] });
  assert.equal(result.fixed, 0);
  assert.equal(result.notChecked, 1);
});

test("reconcile: a measured run from another source does not prove a fix", () => {
  const result = reconcile([one({ source: "semgrep" })], [], { repoId: "aura", branch: "main", at: LATER, runs: [scanRun({ source: "codacy" })] });
  assert.equal(result.fixed, 0);
  assert.equal(result.notChecked, 1);
});

test("reconcile: a run that did not measure the finding's file does not prove a fix", () => {
  const result = reconcile([one({ file: "src/a.ts" })], [], { repoId: "aura", branch: "main", at: LATER, runs: [scanRun({ filesMeasured: ["src/other.ts"] })] });
  assert.equal(result.fixed, 0);
  assert.equal(result.notChecked, 1);
});

test("reconcile: a file-less finding needs a measured run, and then becomes fixed", () => {
  const prev = one({ file: null, line: null });
  assert.equal(reconcile([prev], [], { repoId: "aura", branch: "main", at: LATER, runs: [scanRun({ status: "skipped" })] }).fixed, 0);
  assert.equal(reconcile([prev], [], { repoId: "aura", branch: "main", at: LATER, runs: [scanRun({ filesMeasured: [] })] }).fixed, 1);
});

test("reconcile: a finding with no tool version is never fixed, even by a measured run", () => {
  const result = reconcile([one({ toolVersion: null })], [], { repoId: "aura", branch: "main", at: LATER, runs: [scanRun({ toolVersion: null })] });
  assert.equal(result.fixed, 0);
  assert.equal(result.notChecked, 1);
});

test("reconcile: a model finding is never auto-fixed, even when a measured run lists its file", () => {
  const model = one({ sourceKind: "model", source: "REO AI", toolVersion: null, ruleId: null, evidence: null });
  const result = reconcile([model], [], { repoId: "aura", branch: "main", at: LATER, runs: [scanRun({ source: "REO AI", toolVersion: null })] });
  assert.equal(result.fixed, 0);
  assert.equal(result.notChecked, 1);
  assert.equal(result.findings[0]!.status, "new");
});

test("reconcile: a fixed finding seen again reopens as new with reopened=true", () => {
  const prev = { ...one(), status: "fixed" as const, statusAt: LATER };
  const now = one({}, LATER);
  const result = reconcile([prev], [now], { repoId: "aura", branch: "main", at: "2026-12-01T00:00:00.000Z", runs: [scanRun()] });
  assert.equal(result.reopened, 1);
  assert.equal(result.added, 0);
  assert.equal(result.findings.length, 1);
  const f = result.findings[0]!;
  assert.equal(f.status, "new");
  assert.equal(f.reopened, true);
  assert.equal(f.firstSeen, AT);
  assert.equal(f.statusAt, null);
});

test("reconcile: a human status survives reappearance", () => {
  const prev = { ...one(), status: "rejected" as const, statusReason: "Test helper only", statusAt: AT };
  const result = reconcile([prev], [one({}, LATER)], { repoId: "aura", branch: "main", at: LATER, runs: [] });
  assert.equal(result.stillPresent, 1);
  assert.equal(result.findings[0]!.status, "rejected");
  assert.equal(result.findings[0]!.statusReason, "Test helper only");
  assert.equal(result.findings[0]!.reopened, false);
});

test("reconcile: a human status is not changed by a measured absence", () => {
  const prev = { ...one(), status: "false_positive" as const, statusReason: "Not reachable", statusAt: AT };
  const result = reconcile([prev], [], { repoId: "aura", branch: "main", at: LATER, runs: [scanRun()] });
  assert.equal(result.fixed, 0);
  assert.equal(result.findings[0]!.status, "false_positive");
  assert.equal(result.findings[0]!.statusReason, "Not reachable");
});

test("reconcile: an accepted finding that a measured run no longer finds becomes fixed", () => {
  const prev = { ...one(), status: "accepted" as const };
  const result = reconcile([prev], [], { repoId: "aura", branch: "main", at: LATER, runs: [scanRun()] });
  assert.equal(result.fixed, 1);
  assert.equal(result.findings[0]!.status, "fixed");
});

test("reconcile: a new finding is added with first seen = this scan", () => {
  const now = one({}, LATER);
  const result = reconcile([], [now], { repoId: "aura", branch: "main", at: LATER, runs: [] });
  assert.equal(result.added, 1);
  assert.equal(result.findings[0]!.status, "new");
  assert.equal(result.findings[0]!.firstSeen, LATER);
});

test("reconcile: a finding still present keeps its first seen date and status", () => {
  const prev = one({}, AT);
  const result = reconcile([prev], [one({}, LATER)], { repoId: "aura", branch: "main", at: LATER, runs: [] });
  assert.equal(result.stillPresent, 1);
  assert.equal(result.added, 0);
  assert.equal(result.findings[0]!.firstSeen, AT);
  assert.equal(result.findings[0]!.lastSeen, LATER);
});

test("reconcile: a finding already fixed and still absent stays fixed and is not counted again", () => {
  const prev = { ...one(), status: "fixed" as const };
  const result = reconcile([prev], [], { repoId: "aura", branch: "main", at: LATER, runs: [scanRun()] });
  assert.equal(result.fixed, 0);
  assert.equal(result.notChecked, 0);
  assert.equal(result.findings[0]!.status, "fixed");
});

test("reconcile: inputs are not changed", () => {
  const prev = [one({}, AT)];
  const cur = [one({ line: 99, title: "Other" }, LATER)];
  const before = structuredClone([prev, cur]);
  reconcile(prev, cur, { repoId: "aura", branch: "main", at: LATER, runs: [scanRun()] });
  assert.deepEqual([prev, cur], before);
});

test("reconcile: two findings with the same fingerprint in one set are refused", () => {
  const f = one();
  assert.throws(() => reconcile([f, f], [], { repoId: "aura", branch: "main", at: LATER, runs: [] }), /two findings with fingerprint/);
});

test("reconcile: runs past the run limit are ignored, reported, and their findings are not checked", () => {
  const filler: ScanRun[] = Array.from({ length: RUNS_PER_SCAN_MAX }, () => scanRun({ source: "other" }));
  const runs = [...filler, scanRun()];
  const result = reconcile([one()], [], { repoId: "aura", branch: "main", at: LATER, runs });
  assert.equal(result.fixed, 0);
  assert.equal(result.notChecked, 1);
  assert.deepEqual(result.limits, [{ where: "scan", field: "runs", max: RUNS_PER_SCAN_MAX, length: RUNS_PER_SCAN_MAX + 1 }]);
});

test("reconcile: a file list past the per-run limit is reported; files past it are not checked", () => {
  const files = Array.from({ length: FILES_MEASURED_PER_RUN_MAX }, (_, i) => `gen/${i}.ts`);
  files.push("src/a.ts");
  const result = reconcile([one({ file: "src/a.ts" })], [], { repoId: "aura", branch: "main", at: LATER, runs: [scanRun({ filesMeasured: files })] });
  assert.equal(result.fixed, 0);
  assert.equal(result.notChecked, 1);
  assert.equal(result.limits.length, 1);
  assert.equal(result.limits[0]!.field, "filesMeasured");
});

test("reconcile: a previous set over the findings limit is refused, not cut", () => {
  const big = Array.from({ length: FINDINGS_PER_SET_MAX + 1 }, (_, i) => one({ line: i + 1 }));
  assert.throws(() => reconcile(big, [], { repoId: "aura", branch: "main", at: LATER, runs: [] }), RangeError);
});

// ---------- setStatus ----------

test("setStatus: rejected, false_positive and suppressed need a reason", () => {
  const f = one();
  for (const status of ["rejected", "false_positive", "suppressed"] as const) {
    assert.throws(() => setStatus(f, status, null, LATER), /needs a reason/, status);
    assert.throws(() => setStatus(f, status, "   ", LATER), /needs a reason/, status);
  }
});

test("setStatus: people cannot set fixed", () => {
  assert.throws(() => setStatus(one(), "fixed" as never, "done", LATER), /People cannot set it/);
});

test("setStatus: a reason sets statusReason and statusAt, and the input is not changed", () => {
  const f = one();
  const next = setStatus(f, "rejected", "  Test helper only  ", LATER);
  assert.equal(next.status, "rejected");
  assert.equal(next.statusReason, "Test helper only");
  assert.equal(next.statusAt, LATER);
  assert.equal(f.status, "new");
  assert.equal(f.statusReason, null);
});

test("setStatus: accepted needs no reason and stores null", () => {
  const next = setStatus(one(), "accepted", null, LATER);
  assert.equal(next.status, "accepted");
  assert.equal(next.statusReason, null);
});

test("setStatus: a reason over the limit is refused, not cut", () => {
  assert.throws(() => setStatus(one(), "suppressed", "r".repeat(REASON_MAX + 1), LATER), RangeError);
});

test("setStatus: a time that is not ISO is refused", () => {
  assert.throws(() => setStatus(one(), "accepted", null, "not a time"), RangeError);
});

test("setStatus: setting a status clears reopened", () => {
  const f = { ...one(), reopened: true };
  assert.equal(setStatus(f, "accepted", null, LATER).reopened, false);
});

// ---------- merged findings: every contributor must be accounted for ----------

function merged(list: Finding[]): Finding {
  const { findings } = mergeDuplicates(list);
  assert.equal(findings.length, 1);
  return findings[0]!;
}

/** semgrep (high, primary) and codacy (medium) report the same problem on the same line. */
function mergedPair(): Finding {
  return merged([one({ source: "semgrep", severity: "high" }), one({ source: "codacy", severity: "medium", evidence: "eval(input)" })]);
}

test("merge keeps one structured contributor per source, primary first", () => {
  const m = mergedPair();
  assert.deepEqual(
    m.contributors.map((c) => [c.source, c.sourceKind, c.toolVersion, c.file]),
    [
      ["semgrep", "tool", "1.0.0", "src/a.ts"],
      ["codacy", "tool", "1.0.0", "src/a.ts"],
    ],
  );
  assert.equal(new Set(m.contributors.map((c) => c.fingerprint)).size, 2);
  assert.equal(m.contributorsCapped, false);
  assert.deepEqual(m.alsoReportedBy, ["codacy"]);
});

test("a merged finding with a model contributor is never fixed, even when every tool is measured absent", () => {
  const m = merged([one({ source: "semgrep" }), one({ source: "REO AI", sourceKind: "model", toolVersion: null, ruleId: null, evidence: "eval(input)" })]);
  const r = reconcile([m], [], { repoId: "aura", branch: "main", at: LATER, runs: [scanRun()] });
  assert.equal(r.fixed, 0);
  assert.equal(r.notChecked, 1);
  assert.equal(r.findings[0]!.status, "new");
});

test("a merged finding is fixed only when every tool contributor is measured absent", () => {
  const r = reconcile([mergedPair()], [], { repoId: "aura", branch: "main", at: LATER, runs: [scanRun({ source: "semgrep" }), scanRun({ source: "codacy" })] });
  assert.equal(r.fixed, 1);
  assert.equal(r.findings[0]!.status, "fixed");
});

test("a merged finding stays not checked when one contributor's tool did not measure", () => {
  const r = reconcile([mergedPair()], [], {
    repoId: "aura", branch: "main", at: LATER,
    runs: [scanRun({ source: "semgrep" }), scanRun({ source: "codacy", status: "skipped", filesMeasured: [] })],
  });
  assert.equal(r.fixed, 0);
  assert.equal(r.notChecked, 1);
});

test("a capped merged finding is never fixed automatically", () => {
  const capped = { ...mergedPair(), contributorsCapped: true };
  const r = reconcile([capped], [], { repoId: "aura", branch: "main", at: LATER, runs: [scanRun({ source: "semgrep" }), scanRun({ source: "codacy" })] });
  assert.equal(r.fixed, 0);
  assert.equal(r.notChecked, 1);
});

test("a merged finding that comes back through one contributor alone keeps its id, status and contributors", () => {
  const prev = { ...mergedPair(), status: "rejected" as const, statusReason: "Known", statusAt: AT };
  const codacyOnly = one({ source: "codacy", severity: "medium", evidence: "eval(input)" }, LATER);
  const r = reconcile([prev], [codacyOnly], { repoId: "aura", branch: "main", at: LATER, runs: [] });
  assert.equal(r.findings.length, 1);
  assert.equal(r.added, 0);
  assert.equal(r.stillPresent, 1);
  const f = r.findings[0]!;
  assert.equal(f.id, prev.id);
  assert.equal(f.status, "rejected");
  assert.equal(f.statusReason, "Known");
  assert.deepEqual(f.contributors.map((c) => c.source), ["codacy", "semgrep"]);
});

test("the primary can change between scans without a duplicate", () => {
  const prev = mergedPair();
  const cur = merged([
    one({ source: "codacy", severity: "high", evidence: "eval(input)" }, LATER),
    one({ source: "semgrep", severity: "medium" }, LATER),
  ]);
  const r = reconcile([prev], [cur], { repoId: "aura", branch: "main", at: LATER, runs: [] });
  assert.equal(r.findings.length, 1);
  assert.equal(r.added, 0);
  assert.equal(r.findings[0]!.id, prev.id);
});

test("two earlier findings that a later scan merges become one, and differing decisions are explained", () => {
  const semgrepNew = one({ source: "semgrep", severity: "high" });
  const codacyRejected = { ...one({ source: "codacy", severity: "medium", evidence: "eval(input)" }), status: "rejected" as const, statusReason: "Not reachable", statusAt: AT };
  const cur = mergedPair();
  const r = reconcile([semgrepNew, codacyRejected], [cur], { repoId: "aura", branch: "main", at: LATER, runs: [] });
  assert.equal(r.findings.length, 1);
  assert.equal(r.folded, 1);
  assert.equal(r.added, 0);
  assert.equal(r.findings[0]!.status, "new");
  assert.match(r.findings[0]!.statusReason ?? "", /rejected/);
});

// ---------- evidence edits ----------

test("an evidence edit keeps id, human status and first seen; the fingerprint follows the new code", () => {
  const prev = { ...one({ evidence: "eval(a)" }, AT), status: "accepted" as const, statusReason: "Known risk", statusAt: AT };
  const cur = one({ evidence: "eval(b)", line: 12 }, LATER);
  const r = reconcile([prev], [cur], { repoId: "aura", branch: "main", at: LATER, runs: [] });
  assert.equal(r.findings.length, 1);
  assert.equal(r.added, 0);
  assert.equal(r.notChecked, 0);
  const f = r.findings[0]!;
  assert.equal(f.id, prev.id);
  assert.equal(f.status, "accepted");
  assert.equal(f.statusReason, "Known risk");
  assert.equal(f.firstSeen, AT);
  assert.equal(f.fingerprint, cur.fingerprint);
  assert.equal(f.evidence, "eval(b)");
});

test("an evidence edit does not carry over rejected, false_positive or suppressed; it is new with the old decision noted", () => {
  for (const status of ["rejected", "false_positive", "suppressed"] as const) {
    const prev = { ...one({ evidence: "eval(a)" }, AT), status, statusReason: "Not reachable", statusAt: AT };
    const r = reconcile([prev], [one({ evidence: "eval(b)" }, LATER)], { repoId: "aura", branch: "main", at: LATER, runs: [] });
    const f = r.findings[0]!;
    assert.equal(f.status, "new", status);
    assert.match(f.statusReason ?? "", new RegExp(status), status);
    assert.match(f.statusReason ?? "", /Not reachable/, status);
    assert.equal(f.id, prev.id, status);
  }
});

test("evidence edit with two earlier findings with the same rule and file: no match, both not checked, new one added", () => {
  const p1 = one({ evidence: "eval(a)", line: 3 });
  const p2 = one({ evidence: "eval(b)", line: 9 });
  const r = reconcile([p1, p2], [one({ evidence: "eval(c)" }, LATER)], { repoId: "aura", branch: "main", at: LATER, runs: [scanRun()] });
  assert.equal(r.fixed, 0);
  assert.equal(r.notChecked, 2);
  assert.equal(r.added, 1);
  assert.equal(r.findings.length, 3);
});

test("evidence edit with one earlier finding and two current ones with the same rule and file: no match, earlier not checked", () => {
  const r = reconcile([one({ evidence: "eval(a)" })], [one({ evidence: "eval(c)", line: 3 }, LATER), one({ evidence: "eval(d)", line: 9 }, LATER)], {
    repoId: "aura", branch: "main", at: LATER,
    runs: [scanRun()],
  });
  assert.equal(r.fixed, 0);
  assert.equal(r.notChecked, 1);
  assert.equal(r.added, 2);
});

test("a finding with no rule id is never paired by evidence; an unmatched current with the same key blocks fixed", () => {
  const prev = one({ ruleId: null, evidence: "eval(a)" });
  const r = reconcile([prev], [one({ ruleId: null, evidence: "eval(b)" }, LATER)], { repoId: "aura", branch: "main", at: LATER, runs: [scanRun()] });
  assert.equal(r.fixed, 0);
  assert.equal(r.notChecked, 1);
  assert.equal(r.added, 1);
});

test("a current finding from another source does not block a fix", () => {
  const r = reconcile([one({ source: "semgrep", evidence: "eval(a)" })], [one({ source: "codacy", evidence: "eval(b)" }, LATER)], {
    repoId: "aura", branch: "main", at: LATER,
    runs: [scanRun({ source: "semgrep" })],
  });
  assert.equal(r.fixed, 1);
  assert.equal(r.added, 1);
});

// ---------- identical occurrences that drop in number ----------

test("when identical occurrences drop and their statuses differ, no status slides to another occurrence", () => {
  const both = buildFindings([draft({ line: 3 }), draft({ line: 9 })], AT).findings;
  const prev = [{ ...both[0]!, status: "rejected" as const, statusReason: "Test helper", statusAt: AT }, both[1]!];
  const only = buildFindings([draft({ line: 9 })], LATER).findings;
  const r = reconcile(prev, only, { repoId: "aura", branch: "main", at: LATER, runs: [scanRun()] });
  assert.equal(r.fixed, 0);
  assert.equal(r.notChecked, 1);
  assert.equal(r.findings.length, 2);
  const survivor = r.findings.find((f) => f.fingerprint === both[0]!.fingerprint)!;
  assert.equal(survivor.status, "new");
  assert.match(survivor.statusReason ?? "", /changed/);
  const missing = r.findings.find((f) => f.fingerprint === both[1]!.fingerprint)!;
  assert.equal(missing.status, "new");
});

test("when identical occurrences drop and all statuses are equal, the missing one is fixed as usual", () => {
  const both = buildFindings([draft({ line: 3 }), draft({ line: 9 })], AT).findings;
  const only = buildFindings([draft({ line: 9 })], LATER).findings;
  const r = reconcile(both, only, { repoId: "aura", branch: "main", at: LATER, runs: [scanRun()] });
  assert.equal(r.fixed, 1);
  assert.equal(r.notChecked, 0);
  const survivor = r.findings.find((f) => f.fingerprint === both[0]!.fingerprint)!;
  assert.equal(survivor.statusReason, null);
});

// ---------- deleted files ----------

test("a tool finding in a deleted file is fixed with the reason 'file removed'", () => {
  const r = reconcile([one()], [], { repoId: "aura", branch: "main", at: LATER, runs: [], deletedFiles: ["src/a.ts"] });
  assert.equal(r.fixed, 1);
  assert.equal(r.findings[0]!.status, "fixed");
  assert.equal(r.findings[0]!.statusReason, "file removed");
});

test("deleted file paths are normalised before comparison", () => {
  const r = reconcile([one({ file: "src/a.ts" })], [], { repoId: "aura", branch: "main", at: LATER, runs: [], deletedFiles: ["./src\\a.ts"] });
  assert.equal(r.fixed, 1);
});

test("a model finding in a deleted file is not fixed", () => {
  const model = one({ source: "REO AI", sourceKind: "model", toolVersion: null, ruleId: null, evidence: null });
  const r = reconcile([model], [], { repoId: "aura", branch: "main", at: LATER, runs: [], deletedFiles: ["src/a.ts"] });
  assert.equal(r.fixed, 0);
  assert.equal(r.notChecked, 1);
});

test("a file merely missing from filesMeasured is not fixed, even when another file was deleted", () => {
  const r = reconcile([one()], [], { repoId: "aura", branch: "main", at: LATER, runs: [scanRun({ filesMeasured: [] })], deletedFiles: ["src/other.ts"] });
  assert.equal(r.fixed, 0);
  assert.equal(r.notChecked, 1);
});

// ---------- scope: repo and branch isolation ----------

test("a previous finding of another repo is returned untouched, never counted fixed or not checked", () => {
  const prev = one({ repoId: "other" });
  const r = reconcile([prev], [], { repoId: "aura", branch: "main", at: LATER, runs: [scanRun()] });
  assert.deepEqual(r.findings, [prev]);
  assert.equal(r.fixed, 0);
  assert.equal(r.notChecked, 0);
});

test("a previous finding of another branch is returned untouched", () => {
  const prev = one({ branch: "feature" });
  const r = reconcile([prev], [], { repoId: "aura", branch: "main", at: LATER, runs: [scanRun()] });
  assert.deepEqual(r.findings, [prev]);
  assert.equal(r.fixed, 0);
  assert.equal(r.notChecked, 0);
});

test("a previous finding of another branch does not match a current finding with the same content", () => {
  const r = reconcile([one({ branch: "feature" })], [one({})], { repoId: "aura", branch: "main", at: LATER, runs: [] });
  assert.equal(r.added, 1);
  assert.equal(r.stillPresent, 0);
  assert.equal(r.findings.length, 2);
});

test("a current finding from another repo throws", () => {
  assert.throws(() => reconcile([], [one({ repoId: "other" })], { repoId: "aura", branch: "main", at: LATER, runs: [] }), /another repo or branch/);
});

test("a current finding from another branch throws", () => {
  assert.throws(() => reconcile([], [one({ branch: "feature" })], { repoId: "aura", branch: "main", at: LATER, runs: [] }), /another repo or branch/);
});

test("a deleted file does not affect a finding of another repo", () => {
  const prev = one({ repoId: "other" });
  const r = reconcile([prev], [], { repoId: "aura", branch: "main", at: LATER, runs: [], deletedFiles: ["src/a.ts"] });
  assert.deepEqual(r.findings, [prev]);
  assert.equal(r.fixed, 0);
});

test("the branch is not part of the fingerprint; it is a field, set by buildFindings", () => {
  assert.equal(one({ branch: "main" }).fingerprint, one({ branch: "feature" }).fingerprint);
  assert.equal(one({ branch: "feature" }).branch, "feature");
});

test("buildFindings refuses a draft with no branch", () => {
  assert.throws(() => buildFindings([draft({ branch: "  " })], AT), /needs a repo, a source and a title|branch/);
});

// ---------- conflicting runs for one source ----------

test("a measured and a failed run of the same source and version do not prove a fix", () => {
  const r = reconcile([one()], [], { repoId: "aura", branch: "main", at: LATER, runs: [scanRun(), scanRun({ status: "failed", filesMeasured: [] })] });
  assert.equal(r.fixed, 0);
  assert.equal(r.notChecked, 1);
});

test("a measured run and a partial run of the same source do not prove a fix", () => {
  const r = reconcile([one()], [], { repoId: "aura", branch: "main", at: LATER, runs: [scanRun(), scanRun({ status: "partial" })] });
  assert.equal(r.fixed, 0);
});

test("two measured runs of one source with different versions do not prove a fix", () => {
  const r = reconcile([one({ toolVersion: "1.0.0" })], [], {
    repoId: "aura",
    branch: "main",
    at: LATER,
    runs: [scanRun({ toolVersion: "1.0.0" }), scanRun({ toolVersion: "2.0.0" })],
  });
  assert.equal(r.fixed, 0);
  assert.equal(r.notChecked, 1);
});

test("a conflicting run of another source does not block the fix", () => {
  const r = reconcile([one({ source: "semgrep" })], [], {
    repoId: "aura",
    branch: "main",
    at: LATER,
    runs: [scanRun({ source: "semgrep" }), scanRun({ source: "codacy", status: "failed", filesMeasured: [] })],
  });
  assert.equal(r.fixed, 1);
});

// ---------- split: one previous finding, several current pieces ----------

test("a merged finding that comes back as two separate pieces keeps one record, adds nothing, and keeps the status", () => {
  const prev = { ...mergedPair(), status: "rejected" as const, statusReason: "Known", statusAt: AT };
  const a = one({ source: "semgrep", severity: "high" }, LATER);
  const b = one({ source: "codacy", severity: "medium", evidence: "eval(input)", line: 40 }, LATER);
  const r = reconcile([prev], [a, b], { repoId: "aura", branch: "main", at: LATER, runs: [] });
  assert.equal(r.findings.length, 1);
  assert.equal(r.added, 0);
  assert.equal(r.stillPresent, 1);
  const f = r.findings[0]!;
  assert.equal(f.id, prev.id);
  assert.equal(f.status, "rejected");
  assert.equal(f.statusReason, "Known");
  assert.deepEqual(f.contributors.map((c) => c.source).sort(), ["codacy", "semgrep"]);
});

// ---------- contradictory deletion ----------

test("a file listed as deleted and also measured by a run is not deleted; the contradiction is reported", () => {
  const r = reconcile([one()], [], { repoId: "aura", branch: "main", at: LATER, runs: [scanRun()], deletedFiles: ["src/a.ts"] });
  assert.equal(r.findings[0]!.statusReason, null);
  assert.equal(r.fixed, 1);
  assert.equal(r.limits.length, 1);
  assert.equal(r.limits[0]!.field, "deletedFiles");
});

test("a file listed as deleted that still has a current finding is not deleted; the contradiction is reported", () => {
  const r = reconcile([one({ file: "src/a.ts" })], [one({ file: "src/a.ts", ruleId: "rule.two" }, LATER)], {
    repoId: "aura",
    branch: "main",
    at: LATER,
    runs: [],
    deletedFiles: ["src/a.ts"],
  });
  assert.equal(r.findings.filter((f) => f.statusReason === "file removed").length, 0);
  assert.equal(r.limits.length, 1);
  assert.equal(r.limits[0]!.field, "deletedFiles");
});
