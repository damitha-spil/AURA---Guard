// Pure helpers of the Code Quality screen (web/src/lib/code-quality-types.ts): how engine results become
// screen states, the finding filters, and the rules that keep "unknown" from looking like a pass. A few
// checks compare the screen's constants and wording with the engine's own source and lists.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { POLICY_CHECKS } from "../src/quality/gate.ts";
import { isCoveragePath, vendoredPath } from "../src/quality/source.ts";
import { REASON_MAX, setStatus, type Finding } from "../src/quality/findings.ts";
import { measureCode } from "../src/quality/metrics.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

// Loaded by path: web/ is outside the engine's TypeScript project.
const q = (await import(pathToFileURL(join(import.meta.dirname, "..", "..", "web", "src", "lib", "code-quality-types.ts")).href)) as Any;

const finding = (over: Partial<Finding> = {}): Finding => ({
  id: "fnd-1",
  fingerprint: "f1",
  repoId: "sample",
  branch: "main",
  source: "ast-grep",
  sourceKind: "tool",
  toolVersion: "1",
  ruleId: "r",
  category: "bug",
  severity: "medium",
  confidence: null,
  title: "A title",
  description: "d",
  file: "src/a.ts",
  line: 1,
  endLine: null,
  evidence: null,
  recommendation: null,
  status: "new",
  reopened: false,
  alsoReportedBy: [],
  contributors: [],
  contributorsCapped: false,
  firstSeen: "2026-01-01T00:00:00.000Z",
  lastSeen: "2026-01-01T00:00:00.000Z",
  statusReason: null,
  statusAt: null,
  ...over,
});

const section = (status: string, note = "Done.", value: unknown = null) => ({ status, note, durationMs: 1, value });
const adapter = (id: string, status: string, notes: string[] = []) => ({ id, class: "B", network: false, status, toolVersion: null, filesMeasured: 0, findings: 0, notes, durationMs: 1 });

const snapshot = (over: Any = {}): Any => ({
  truncated: false,
  reasons: [],
  profile: section("measured", "Profile done."),
  metrics: section("measured", "Metrics done."),
  packages: section("measured", "Packages read."),
  coverage: section("measured", "Coverage read."),
  trajectory: section("measured", "Trajectory done."),
  adapters: POLICY_CHECKS.map((id) => adapter(id, "measured")),
  gate: { result: "pass", reasons: [] },
  findings: { open: 0, total: 0, added: 0, fixed: 0 },
  ...over,
});

test("states: only measured and pass read as passed; unknown and skipped are not measured", () => {
  assert.equal(q.stateOfStatus("measured"), "passed");
  assert.equal(q.stateOfStatus("partial"), "partial");
  assert.equal(q.stateOfStatus("failed"), "failed");
  for (const s of ["not_measured", "skipped", "unknown", "", null, undefined, "ok"]) assert.equal(q.stateOfStatus(s), "not_measured", String(s));
  assert.equal(q.stateOfGate("pass"), "passed");
  assert.equal(q.stateOfGate("fail"), "failed");
  assert.equal(q.stateOfGate("incomplete"), "partial");
  assert.equal(q.stateOfGate(undefined), "not_measured");
  assert.equal(q.statusWord("measured"), "Measured");
  assert.equal(q.statusWord("skipped"), "Not measured (skipped)");
});

test("percentages: a missing figure is never 0% or 100%", () => {
  for (const v of [null, undefined, Number.NaN]) assert.equal(q.percentText(v), "Not measured");
  assert.equal(q.percentText(0), "0.0%");
});

test("gate reasons: every reason is kept, grouped by result and then by check", () => {
  const reasons = [
    { check: "semgrep", result: "incomplete", why: "one" },
    { check: "ast-grep", result: "fail", why: "two" },
    { check: "semgrep", result: "incomplete", why: "three" },
    { check: "x", result: "info", why: "four" },
    { check: "measure-code", result: "pass", why: "five" },
  ];
  const g = q.groupGateReasons(reasons);
  assert.equal(g.fail.length + g.incomplete.length + g.info.length + g.pass.length, reasons.length);
  assert.deepEqual(q.groupByCheck(g.incomplete), [{ check: "semgrep", whys: ["one", "three"] }]);
});

test("not measured: the engine's 'done' note is not shown as a reason", () => {
  const s = snapshot({
    truncated: true,
    reasons: ["A cap was reached."],
    metrics: section("partial", "Metrics done.", { notes: ["Figures are approximate."] }),
    coverage: section("not_measured", "No coverage report was given.", { notes: ["No coverage report was given."] }),
    adapters: [adapter("semgrep", "skipped", ["It is off unless the request opts in."]), adapter("dead-code", "measured")],
  });
  const items = q.notMeasuredItems(s);
  assert.deepEqual(items.map((i: Any) => i.area), ["Code measures", "Coverage", "Check: semgrep"]);
  assert.ok(!items[0].why.includes("Metrics done."));
  assert.ok(items[0].why.includes("A cap was reached."));
  assert.ok(items[0].why.includes("Figures are approximate."), "a short note of another wording is kept");
  assert.deepEqual(items[1].why, ["No coverage report was given."]);
  assert.equal(items[2].word, "Not measured (skipped)");
  assert.deepEqual(q.sectionReasons(s, section("partial", "Profile done.")).length > 0, true);
  assert.deepEqual(q.sectionReasons({ truncated: false, reasons: [] }, section("partial", "Profile done.")), ["No reason was recorded."]);
});

test("reasons: the engine's real method notes are left out, and the real reason stays", () => {
  const real = "Brackets did not balance in 1 file(s), so their figures are partial.";
  const measured = measureCode([{ path: "a.ts", text: "export function f(): number {\n  return 1;\n}\n" }]);
  assert.ok(measured.notes.length >= 5);
  assert.deepEqual(q.reasonNotes([...measured.notes, real]), [real], "every fixed note of metrics.ts is recognised");
  assert.deepEqual(q.reasonNotes(measured.notes), measured.notes, "nothing but method notes: they are kept");
});

test("plain words: only the status code in an engine sentence is changed", () => {
  assert.equal(q.plainReason("Check is not_measured: off."), "Check is not measured: off.");
});

test("figures: zeros from checks that did not run are withheld", () => {
  assert.equal(q.usableMetrics(snapshot({ metrics: section("not_measured", "n", { codeLines: 0 }) })), null);
  assert.equal(q.usableMetrics(snapshot({ metrics: section("failed", "n", null) })), null);
  assert.ok(q.usableMetrics(snapshot({ metrics: section("partial", "n", { codeLines: 3 }) })));
  assert.equal(q.findingCountsState(snapshot()), "full");
  assert.equal(q.findingCountsState(snapshot({ adapters: [adapter("a", "measured"), adapter("b", "skipped")] })), "partial");
  assert.equal(q.findingCountsState(snapshot({ truncated: true })), "partial");
  assert.equal(q.findingCountsState(snapshot({ adapters: [adapter("a", "skipped"), adapter("b", "failed")] })), "none");
  assert.equal(q.findingCountsState(snapshot({ gate: { result: "incomplete", reasons: [{ check: "findings", result: "incomplete", why: "x" }] } })), "none");
});

test("filters: each field filters on its own and together; all means no filter", () => {
  const list = [
    finding({ id: "a", severity: "high", category: "security", source: "semgrep" }),
    finding({ id: "b", severity: "unknown", category: "dependency", source: "dependency-cves", status: "accepted" }),
    finding({ id: "c", severity: "high", category: "bug", source: "reviewer", sourceKind: "model" }),
  ];
  const ids = (over: Any): string[] => q.filterFindings(list, { ...q.EMPTY_FILTERS, ...over }).map((f: Finding) => f.id);
  assert.deepEqual(ids({}), ["a", "b", "c"]);
  assert.deepEqual(ids({ severity: "high" }), ["a", "c"]);
  assert.deepEqual(ids({ status: "accepted" }), ["b"]);
  assert.deepEqual(ids({ category: "security" }), ["a"]);
  assert.deepEqual(ids({ source: "reviewer" }), ["c"]);
  assert.deepEqual(ids({ kind: "model" }), ["c"]);
  assert.deepEqual(ids({ severity: "high", kind: "tool" }), ["a"]);
  assert.deepEqual(q.securityFindings(list).map((f: Finding) => f.id), ["a", "b"]);
  assert.deepEqual(q.findingSources(list), ["dependency-cves", "reviewer", "semgrep"]);
});

test("findings: AI is labelled, confidence is separate, fixed cannot be chosen, reasons match the engine", () => {
  assert.match(q.sourceLabel({ source: "m", sourceKind: "model" }), /^AI review/);
  assert.match(q.sourceLabel({ source: "t", sourceKind: "tool" }), /^Tool/);
  assert.equal(q.confidenceText(null), "Confidence not given");
  assert.equal(q.confidenceText(0.5), "Confidence 50%");
  assert.ok(!q.SETTABLE_STATUSES.includes("fixed"));
  for (const status of q.SETTABLE_STATUSES) {
    const withoutReason = (): unknown => setStatus(finding(), status, null, "2026-01-02T00:00:00.000Z");
    if (q.statusNeedsReason(status)) assert.throws(withoutReason, status);
    else assert.doesNotThrow(withoutReason, status);
  }
  assert.equal(REASON_MAX, 500, "the reason box uses the same limit");
  assert.equal(q.defectSeverityFor({ severity: "unknown" }), null);
  assert.equal(q.defectSeverityFor({ severity: "info" }), "low");
  assert.equal(q.defectSeverityFor({ severity: "critical" }), "critical");
});

test("licences: unknown ones are on the review list with the flagged ones", () => {
  const pkg = (name: string, licence: string | null) => ({ ecosystem: "npm", name, version: "1.0.0", licence, dev: null, source: "package-lock.json" });
  const packages = [pkg("a", "MIT"), pkg("b", null), pkg("c", "  "), pkg("d", "GPL-3.0-only"), pkg("e", "x".repeat(300))];
  const rows = q.licenceReviewRows({ status: "measured", packages, licences: { known: 2, unknown: 3, byLicence: [], review: [packages[3]] } });
  assert.deepEqual(rows.map((r: Any) => [r.pkg.name, r.why]), [["b", "unknown"], ["c", "unknown"], ["e", "unknown"], ["d", "flagged"]]);
  assert.equal(q.licenceText(null), "Unknown licence");
});

test("SBOM: off with a reason when there is no scan or no package", () => {
  assert.match(q.sbomBlockReason(null), /No scan/);
  assert.match(q.sbomBlockReason(snapshot({ packages: section("not_measured", "n", { packages: [] }) })), /no lock file/);
  assert.equal(q.sbomBlockReason(snapshot({ packages: section("measured", "n", { packages: [{}] }) })), null);
});

test("trend: only saved snapshots, oldest first, and counts of incomplete scans are marked", () => {
  const s = (id: string, createdAt: string, gate: string, openFindings: number, truncated = false) => ({ id, createdAt, gate, openFindings, truncated, commitSha: null, worktree: true });
  const points = q.trendPoints([s("b", "2026-01-03T00:00:00.000Z", "incomplete", 0), s("a", "2026-01-01T00:00:00.000Z", "pass", 2)]);
  assert.deepEqual(points.map((p: Any) => p.id), ["a", "b"]);
  assert.equal(q.trendCountText(points[0]), "2 open");
  assert.match(q.trendCountText(points[1]), /may be partial/);
  assert.match(q.trendCountText({ gate: "passed", truncated: true, openFindings: 0 }), /may be partial/);
  assert.deepEqual(q.trendPoints([]), []);
});

test("scan stream: steps, result, errors, busy, a dropped connection and cancel", () => {
  const start = q.newScanState("sample", "main");
  const step = q.applyScanEvent(start, { type: "step", engine: "metrics", status: "partial" });
  assert.deepEqual(step.steps, [{ engine: "metrics", status: "partial" }]);
  assert.equal(q.endScan(q.applyScanEvent(step, { type: "result" }), null).error, null);
  assert.match(q.endScan(step, null).error, /connection ended/);
  // A refused request arrives as the engine's JSON error text.
  const busy = q.applyScanEvent(start, { type: "error", message: JSON.stringify({ error: "code-quality-scan is still running. Try again when it finishes." }) });
  assert.match(busy.error, /^The engine is busy\. code-quality-scan/);
  const declined = q.endScan(q.applyScanEvent(start, { type: "error", error: q.CANCEL_SENT, message: q.CANCEL_SENT }), null);
  assert.equal(declined.error, null);
  assert.equal(declined.message, q.CANCEL_SENT);
  const cancelled = q.endScan({ ...step, cancelled: true }, "This operation was aborted");
  assert.equal(cancelled.error, null);
  assert.match(cancelled.message, /cancelled/i);
  // The cancel may reach the engine after it began saving, so the screen must not promise that nothing was saved.
  assert.match(cancelled.message, /already begun saving/);
  assert.match(cancelled.message, /Reload to see what was saved/);
  assert.equal(cancelled.running, false);
  assert.equal(q.errorTextOf("plain words"), "plain words");
});

test("coverage wording matches what the engine picks up and skips", () => {
  const text = q.COVERAGE_PICKUP.join(" ");
  assert.ok(isCoveragePath("reports/lcov.info") && isCoveragePath("a/my-cobertura.xml") && !isCoveragePath("a/coverage.xml"));
  const listed = /at any depth: (.+?)\. So the usual/.exec(text)![1]!.split(/, | and /);
  for (const dir of listed) assert.ok(vendoredPath(`${dir}/lcov.info`), `${dir} is skipped by the engine`);
  const engine = readFileSync(join(import.meta.dirname, "..", "src", "quality", "source.ts"), "utf8");
  const dirs = [.../VENDORED_DIRS[^[]+\[([^\]]+)\]/.exec(engine)![1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
  assert.deepEqual([...listed].sort(), dirs.sort(), "every skipped folder is named");
});

test("network scanners are the two the engine can opt into, and each says what leaves the PC", () => {
  assert.deepEqual(q.NETWORK_SCANNERS.map((n: Any) => n.id), ["semgrep", "osv"]);
  for (const n of q.NETWORK_SCANNERS) assert.match(n.sentence, /send|sends/);
});

test("approximate figures: Rust and C# are marked", () => {
  assert.ok(q.isApproximateFile("a/b.rs") && q.isApproximateFile("a/B.cs") && !q.isApproximateFile("a/b.ts"));
  assert.ok(q.hasApproximateLanguages(snapshot({ profile: section("measured", "n", { languages: [{ name: "C#", files: 1 }] }) })));
  assert.ok(!q.hasApproximateLanguages(snapshot({ profile: section("failed", "n", null) })));
});
