// Quality gate truth table (plan phase 2A): fixed policy, pass, fail and incomplete.
import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateGate, GATE_FAIL_REASONS_MAX, POLICY_CHECKS, type GateCheck } from "../src/quality/gate.ts";
import type { Finding, FindingSeverity, FindingSourceKind, FindingStatus } from "../src/quality/findings.ts";

function finding(over: { severity?: FindingSeverity; status?: FindingStatus; sourceKind?: FindingSourceKind; source?: string } = {}): Finding {
  return {
    id: `fnd-${Math.random().toString(16).slice(2, 10)}`,
    fingerprint: "f".repeat(64),
    repoId: "sample",
    branch: "main",
    source: over.source ?? "ast-grep",
    sourceKind: over.sourceKind ?? "tool",
    toolVersion: "builtin-structural-1",
    ruleId: "rule-a",
    category: "bug",
    severity: over.severity ?? "high",
    confidence: null,
    title: "Generic finding",
    description: "Generic description.",
    file: "src/a.ts",
    line: 3,
    endLine: null,
    evidence: null,
    recommendation: null,
    status: over.status ?? "new",
    reopened: false,
    alsoReportedBy: [],
    contributors: [],
    contributorsCapped: false,
    firstSeen: "2026-11-29T10:00:00.000Z",
    lastSeen: "2026-11-29T10:00:00.000Z",
    statusReason: null,
    statusAt: null,
  };
}

/** Every policy check measured: the only state that can pass. */
const allMeasured = (): GateCheck[] => POLICY_CHECKS.map((check) => ({ check, status: "measured" as const }));

test("gate: every policy check measured and nothing open at high or critical gives pass", () => {
  const out = evaluateGate({ findings: [finding({ severity: "medium" }), finding({ severity: "low" })], checks: allMeasured() });
  assert.equal(out.result, "pass");
});

test("gate: measure-code alone is incomplete: the rest of the policy was not requested", () => {
  const out = evaluateGate({ findings: [], checks: [{ check: "measure-code", status: "measured" }] });
  assert.equal(out.result, "incomplete");
  assert.ok(out.reasons.some((r) => r.check === "dependency-cves" && r.result === "incomplete"));
});

test("gate: an open critical or high tool finding fails, new or accepted", () => {
  for (const severity of ["critical", "high"] as const) {
    for (const status of ["new", "accepted"] as const) {
      const out = evaluateGate({ findings: [finding({ severity, status })], checks: allMeasured() });
      assert.equal(out.result, "fail", `${severity}/${status} should fail`);
    }
  }
});

test("gate: suppressed, false positive, rejected and fixed do not fail", () => {
  for (const status of ["suppressed", "false_positive", "rejected", "fixed"] as const) {
    const out = evaluateGate({ findings: [finding({ severity: "critical", status })], checks: allMeasured() });
    assert.equal(out.result, "pass", `${status} should not fail`);
  }
});

test("gate: a model finding only advises and never fails or incompletes the gate", () => {
  const out = evaluateGate({ findings: [finding({ severity: "critical", sourceKind: "model", source: "reo-ai" })], checks: allMeasured() });
  assert.equal(out.result, "pass");
  assert.ok(out.reasons.some((r) => r.result === "info" && /advise/.test(r.why)));
});

for (const status of ["partial", "not_measured", "failed", "skipped", "unknown"] as const) {
  test(`gate: a policy check that is ${status} gives incomplete, never pass`, () => {
    const checks = allMeasured().map((c) => (c.check === "dead-code" ? { ...c, status } : c));
    const out = evaluateGate({ findings: [], checks });
    assert.equal(out.result, "incomplete");
    assert.ok(out.reasons.some((r) => r.check === "dead-code" && r.result === "incomplete"));
  });
}

test("gate: a policy check with unknown-severity advisories gives incomplete", () => {
  const checks = allMeasured().map((c) => (c.check === "dependency-cves" ? { ...c, unknownSeverity: 2 } : c));
  assert.equal(evaluateGate({ findings: [], checks }).result, "incomplete");
});

test("gate: an open tool finding with unknown severity gives incomplete", () => {
  const out = evaluateGate({ findings: [finding({ severity: "unknown" })], checks: allMeasured() });
  assert.equal(out.result, "incomplete");
});

test("gate: a failing finding beats an incomplete check", () => {
  const checks = allMeasured().map((c) => (c.check === "semgrep" ? { ...c, status: "skipped" as const } : c));
  const out = evaluateGate({ findings: [finding({ severity: "high" })], checks });
  assert.equal(out.result, "fail");
  assert.ok(out.reasons.some((r) => r.result === "incomplete"), "the incomplete reason is still listed");
});

test("gate: a check outside the policy does not change the result", () => {
  const out = evaluateGate({ findings: [], checks: [...allMeasured(), { check: "extra", status: "skipped" }] });
  assert.equal(out.result, "pass");
  assert.ok(out.reasons.some((r) => r.check === "extra" && r.result === "info"));
});

test("gate: no checks at all is incomplete, not pass", () => {
  assert.equal(evaluateGate({ findings: [], checks: [] }).result, "incomplete");
});

test("gate: long lists of failing findings are capped with a count", () => {
  const many = Array.from({ length: GATE_FAIL_REASONS_MAX + 5 }, () => finding({ severity: "high" }));
  const out = evaluateGate({ findings: many, checks: allMeasured() });
  assert.equal(out.result, "fail");
  assert.equal(out.reasons.filter((r) => r.result === "fail").length, GATE_FAIL_REASONS_MAX + 1);
  assert.ok(out.reasons.some((r) => /5 more/.test(r.why)));
});

test("gate: there is no overall score field", () => {
  assert.deepEqual(Object.keys(evaluateGate({ findings: [], checks: allMeasured() })).sort(), ["reasons", "result"]);
});
