// Read-only views of saved Full QA runs for the AI tools qa_full_run_status and qa_full_run_report.
// These functions never start, stop or change a run, and never write a file. Starting a run stays
// an owner action in REO code (docs/adr/002-full-qa-real-clicks.md). Models get no run-start tool.

import { maskOutgoing } from "../mask/mask.ts";
import { isFullQaRunning } from "./full-qa.ts";
import { getFullQaRun, isFullQaRunId, listFullQaRuns } from "./full-qa-store.ts";
import type { FullQaResult, PhaseStatus } from "./full-qa-types.ts";
import { maskDeep } from "./safe-out.ts";

/**
 * Hard cap on the report text a model receives. Tool results go back into a chat step, which has a
 * small context budget, so the summary stays short. The full report stays on disk for the owner.
 * The section limits below are sized so a realistic worst case fits under this cap, so the risky-click
 * list (the audit trail) is not the part that gets cut.
 */
export const MAX_REPORT_CHARS = 16_000;
/** Failures listed in the report. The rest are counted. */
export const MAX_REPORTED_FAILURES = 15;
/** Longest text kept for one field of a failure line. */
export const MAX_FAILURE_FIELD_CHARS = 100;
/** Risky clicks listed by name. The count is always given. The owner asked for the first 20. */
export const MAX_REPORTED_RISKY_CLICKS = 20;
/** Longest label, route and reason kept for one risky click. */
export const MAX_RISKY_FIELD_CHARS = 80;
/** Skipped or blocked layers listed with their reasons. */
export const MAX_REPORTED_SKIPPED = 20;
/** Longest text kept for one field (a label, expected or actual value) in the summary. */
const MAX_FIELD_CHARS = 200;
const WITHHELD_REPORT = "[report withheld: it looked like a secret]";

export type FullQaStatusValue = "running" | "done" | "cancelled" | "failed" | "none";

export interface FullQaPhaseCounts { id: string; title: string; status: PhaseStatus; passed: number; failed: number; skipped: number }

export interface FullQaRunStatus {
  status: FullQaStatusValue;
  runId: string | null;
  app: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  verdict: string | null;
  totals: { passed: number; failed: number; skipped: number; flaky: number } | null;
  phases: FullQaPhaseCounts[];
  note: string;
}

/** Lifecycle of a saved run. A run with failures found is "done" (its verdict says "failed"). */
export function savedRunStatus(r: FullQaResult): Exclude<FullQaStatusValue, "running" | "none"> {
  if (r.cancelled || r.verdict === "cancelled") return "cancelled";
  if (r.verdict === "blocked") return "failed";
  return "done";
}

/**
 * Status of the latest saved Full QA run. `running` is injectable for tests; the default reads the
 * in-memory flag from full-qa.ts. Only saved runs are read from disk.
 */
export function fullQaRunStatus(dataDir: string, running: boolean = isFullQaRunning()): FullQaRunStatus {
  if (running) {
    return {
      status: "running", runId: null, app: null, startedAt: null, finishedAt: null, verdict: null, totals: null, phases: [],
      note: "A Full QA run is in progress. Its record is saved when it finishes, so its id is not known yet.",
    };
  }
  const latest = listFullQaRuns(dataDir)[0];
  const r = latest ? getFullQaRun(dataDir, latest.runId) : null;
  if (!r) {
    return {
      status: "none", runId: null, app: null, startedAt: null, finishedAt: null, verdict: null, totals: null, phases: [],
      note: "No Full QA run has been saved yet.",
    };
  }
  const flaky = Array.isArray(r.flaky) ? r.flaky.length : 0;
  return {
    status: savedRunStatus(r),
    runId: r.runId,
    app: r.app,
    startedAt: r.startedAt,
    finishedAt: r.finishedAt || null,
    verdict: r.verdict,
    totals: { passed: r.totals.passed, failed: r.totals.failed, skipped: r.totals.skipped, flaky },
    phases: r.phases.map((p) => ({ id: p.id, title: p.title, status: p.status, passed: p.counts.passed, failed: p.counts.failed, skipped: p.counts.skipped })),
    note: "Read-only status of the latest saved run. Full details are in qa_full_run_report.",
  };
}

const clip = (s: string | undefined, max = MAX_FIELD_CHARS): string => {
  const one = (s ?? "").replace(/[|\r\n]+/g, " ").replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 3)}...` : one;
};

/** Markdown summary of one saved run, capped at MAX_REPORT_CHARS. Returns an error when the run id is invalid or unknown. */
export function fullQaRunReport(dataDir: string, runId: unknown): { runId: string; markdown: string; truncated: boolean } | { error: string } {
  if (typeof runId !== "string" || !isFullQaRunId(runId)) return { error: "Invalid Full QA run id." };
  const r = getFullQaRun(dataDir, runId);
  if (!r) return { error: `No saved Full QA run with id ${runId}.` };

  // Only the fields below leave this function. No actions, screenshots, artifacts or traces.
  const summary = maskDeep({
    runId: r.runId, app: r.app, startedAt: r.startedAt, verdict: r.verdict, status: savedRunStatus(r),
    phases: r.phases.map((p) => ({ title: clip(p.title), status: p.status, reason: clip(p.reason), passed: p.counts.passed, failed: p.counts.failed, skipped: p.counts.skipped })),
    failures: r.failures.map((f) => ({
      severity: f.severity, title: clip(f.title, MAX_FAILURE_FIELD_CHARS), step: clip(`${f.route} ${f.target}`, MAX_FAILURE_FIELD_CHARS),
      expected: clip(f.expected, MAX_FAILURE_FIELD_CHARS), actual: clip(f.actual, MAX_FAILURE_FIELD_CHARS),
    })),
    flaky: r.flaky.map((f) => clip(f)),
    riskyClicks: r.riskyClicks.map((c) => ({
      label: clip(c.label, MAX_RISKY_FIELD_CHARS), route: clip(c.route, MAX_RISKY_FIELD_CHARS), risk: c.risk, via: c.via, reason: clip(c.reason, MAX_RISKY_FIELD_CHARS),
    })),
  });

  const lines: string[] = [
    `# Full QA of ${summary.app}: ${summary.verdict}`,
    `Run ${summary.runId}, status ${summary.status}, started ${summary.startedAt}. Read-only summary.`,
    "", "## Layers", "", "| Layer | Status | Passed | Failed | Skipped |", "|---|---|---|---|---|",
    ...summary.phases.map((p) => `| ${p.title} | ${p.status} | ${p.passed} | ${p.failed} | ${p.skipped} |`),
    "", `## Failures (${summary.failures.length})`, "",
    ...(summary.failures.length
      ? summary.failures.slice(0, MAX_REPORTED_FAILURES).map((f) => `- [${f.severity}] ${f.title}. Step: ${f.step}. Expected: ${f.expected}. Actual: ${f.actual}`)
      : ["None recorded."]),
    ...(summary.failures.length > MAX_REPORTED_FAILURES ? [`(${summary.failures.length - MAX_REPORTED_FAILURES} more failures not listed.)`] : []),
    "", "## Skipped or blocked layers", "",
    ...(() => {
      const skipped = summary.phases.filter((p) => p.status === "skipped" || p.status === "blocked");
      return skipped.length
        ? skipped.slice(0, MAX_REPORTED_SKIPPED).map((p) => `- ${p.title} (${p.status}): ${p.reason || "no reason recorded"}`)
        : ["None."];
    })(),
    "", `## Flaky (${summary.flaky.length})`, "", ...(summary.flaky.length ? summary.flaky.map((f) => `- ${f}`) : ["None."]),
    "", `## Risky clicks (${summary.riskyClicks.length} in total)`, "",
    ...(summary.riskyClicks.length
      ? summary.riskyClicks.slice(0, MAX_REPORTED_RISKY_CLICKS).map((c) => `- ${c.label} on ${c.route} [${c.risk}, ${c.via}]${c.reason ? `: ${c.reason}` : ""}`)
      : ["None."]),
    ...(summary.riskyClicks.length > MAX_REPORTED_RISKY_CLICKS ? [`(${summary.riskyClicks.length - MAX_REPORTED_RISKY_CLICKS} more risky clicks not listed. The owner's full report has them all.)`] : []),
  ];

  const masked = maskOutgoing(lines.join("\n"));
  const body = masked.ok ? masked.text : WITHHELD_REPORT;
  if (body.length <= MAX_REPORT_CHARS) return { runId: r.runId, markdown: body, truncated: false };
  const note = "\n(Report cut at the size limit. The owner's full report has the rest.)";
  return { runId: r.runId, markdown: body.slice(0, MAX_REPORT_CHARS - note.length) + note, truncated: true };
}
