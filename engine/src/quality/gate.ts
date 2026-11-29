// Quality gate (plan phase 2A). Pure: no filesystem, git, network or model.
// Verdicts: pass, fail or incomplete. The required checks are a fixed policy, not whatever a request
// named: a missing, not-requested or not-measured check makes the gate incomplete. "Unknown is never a
// pass". Model findings only advise. There is no score.

import type { Finding } from "./findings.ts";

/** How a check finished. "unknown" is what a caller reports when it has no answer. */
export type GateCheckStatus = "measured" | "partial" | "not_measured" | "failed" | "skipped" | "unknown";

export interface GateCheck {
  /** Adapter id, as in the policy list below. */
  check: string;
  status: GateCheckStatus;
  /** Advisories from this check whose severity could not be read. Any count above 0 is incomplete. */
  unknownSeverity?: number;
  /** Short reason from the check, shown when the check is not measured. */
  note?: string;
}

/**
 * The checks every full scan must measure. Fixed here, not chosen per request: an offline scan that
 * skips the network checks is honestly incomplete. Network checks are measured only when requested.
 */
export const POLICY_CHECKS: readonly string[] = [
  "measure-code",
  "ast-grep",
  "arch-boundaries",
  "dead-code",
  "gitleaks-history",
  "semgrep",
  "dependency-cves",
];

export interface GateInput {
  findings: readonly Finding[];
  checks: readonly GateCheck[];
}

export type GateResult = "pass" | "fail" | "incomplete";

export interface GateReason {
  check: string;
  result: "pass" | "fail" | "incomplete" | "info";
  why: string;
}

export interface GateOutcome {
  result: GateResult;
  reasons: GateReason[];
}

/** Most fail reasons listed one by one. The rest are counted in one line. Reason: keeps the answer short. */
export const GATE_FAIL_REASONS_MAX = 50;

/** Open statuses. A finding that is fixed, suppressed, rejected or a false positive does not count. */
const OPEN: ReadonlySet<string> = new Set(["new", "accepted"]);
const BLOCKING: ReadonlySet<string> = new Set(["critical", "high"]);

export function isOpenBlocking(f: Finding): boolean {
  return f.sourceKind === "tool" && OPEN.has(f.status) && BLOCKING.has(f.severity);
}

export function evaluateGate(input: GateInput): GateOutcome {
  const reasons: GateReason[] = [];
  const blocking = input.findings.filter(isOpenBlocking);

  blocking.slice(0, GATE_FAIL_REASONS_MAX).forEach((f) => {
    reasons.push({
      check: f.source,
      result: "fail",
      why: `${f.severity} finding open: ${f.title}${f.file ? ` (${f.file}${f.line ? `:${f.line}` : ""})` : ""}`,
    });
  });
  if (blocking.length > GATE_FAIL_REASONS_MAX) {
    reasons.push({ check: "findings", result: "fail", why: `${blocking.length - GATE_FAIL_REASONS_MAX} more critical or high findings are open.` });
  }

  // Every policy check must be present and measured.
  for (const id of POLICY_CHECKS) {
    const c = input.checks.find((x) => x.check === id);
    if (!c) {
      reasons.push({ check: id, result: "incomplete", why: "Not requested for this scan, so not measured." });
      continue;
    }
    if (c.status !== "measured") {
      reasons.push({ check: id, result: "incomplete", why: `Check is ${c.status}${c.note ? `: ${c.note}` : "."}` });
    }
    if ((c.unknownSeverity ?? 0) > 0) {
      reasons.push({ check: id, result: "incomplete", why: `${c.unknownSeverity} advisory(ies) have an unknown severity.` });
    }
  }
  // The findings step itself must have worked: a damaged store or a failed reconcile is never a pass.
  const findingsStep = input.checks.find((c) => c.check === "findings");
  if (findingsStep && findingsStep.status !== "measured") {
    reasons.push({ check: "findings", result: "incomplete", why: `Findings were not reconciled: ${findingsStep.note ?? findingsStep.status}.` });
  }
  for (const f of input.findings) {
    if (f.sourceKind === "tool" && OPEN.has(f.status) && f.severity === "unknown") {
      reasons.push({ check: f.source, result: "incomplete", why: `Open finding needs review (severity unknown): ${f.title}` });
    }
  }

  for (const c of input.checks) {
    if (!(POLICY_CHECKS as readonly string[]).includes(c.check)) {
      reasons.push({ check: c.check, result: "info", why: `Not part of the policy; check is ${c.status}.` });
    }
  }
  const model = input.findings.filter((f) => f.sourceKind === "model" && OPEN.has(f.status)).length;
  if (model > 0) reasons.push({ check: "model review", result: "info", why: `${model} open model suggestion(s). They advise only and do not change the gate.` });

  const result: GateResult = blocking.length > 0 ? "fail" : reasons.some((r) => r.result === "incomplete") ? "incomplete" : "pass";
  if (result === "pass") {
    for (const id of POLICY_CHECKS) reasons.push({ check: id, result: "pass", why: "Measured, with no open critical or high finding." });
  }
  return { result, reasons };
}
