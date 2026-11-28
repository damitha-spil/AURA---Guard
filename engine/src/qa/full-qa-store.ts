// Saved Full QA runs: <dataDir>/qa/full/<runId>/result.json and report.md. Local only, never in git.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FullQaResult } from "./full-qa-types.ts";
import { maskDeep } from "./safe-out.ts";

const RUN_ID = /^fq-[a-z0-9]{6,12}-[a-f0-9]{6}$/;
export const isFullQaRunId = (id: string): boolean => RUN_ID.test(id);
export const MAX_LISTED_RUNS = 50;

const root = (dataDir: string): string => join(dataDir, "qa", "full");

export function fullQaRunDir(dataDir: string, runId: string): string {
  if (!isFullQaRunId(runId)) throw new Error("Invalid Full QA run id.");
  return join(root(dataDir), runId);
}

/** A smaller copy for the chat file and the card. The saved run keeps everything. */
export function compactFullQa(r: FullQaResult, maxChars = 200_000): FullQaResult {
  let keep = 150;
  for (;;) {
    const small: FullQaResult = {
      ...r,
      actions: r.actions.slice(-keep),
      actionsDropped: r.actionsDropped + Math.max(0, r.actions.length - keep),
      routes: r.routes.map((c) => ({ ...c, notReached: c.notReached.slice(0, Math.ceil(keep / 10)) })),
      failures: r.failures.slice(0, Math.max(10, Math.ceil(keep / 3))),
      hidden: r.hidden.slice(0, keep),
      a11y: r.a11y.slice(0, Math.ceil(keep / 3)),
      security: r.security.slice(0, Math.ceil(keep / 3)),
      riskyClicks: r.riskyClicks.slice(0, keep * 2),
    };
    if (keep <= 5 || JSON.stringify(small).length <= maxChars) return small;
    keep = Math.floor(keep / 2);
  }
}

/** The chat message text that goes with the card. */
export function fullQaSummary(r: FullQaResult): string {
  const skipped = r.phases.filter((p) => p.status === "skipped" || p.status === "blocked");
  const connect = r.phases.find((p) => p.id === "connect");
  return [
    `Full QA of ${r.app}: ${r.verdict}.`,
    connect && connect.status !== "passed" ? connect.reason ?? "" : `${r.coverage.clicked} of ${r.coverage.found} controls used, ${r.failures.length} failure(s), ${r.riskyClicks.length} risky click(s).`,
    skipped.length ? `Layers that did not run: ${skipped.map((p) => p.title).join(", ")}.` : "",
    `Run ${r.runId}.`,
  ].filter(Boolean).join("\n");
}

export function renderFullQaReport(r: FullQaResult): string {
  const cell = (s: string): string => s.replace(/[|\r\n]+/g, " ").slice(0, 300);
  const out: string[] = [
    `# Full QA of ${r.app}: ${r.verdict}`, "", r.notice, "",
    `Run ${r.runId}, started ${r.startedAt}, ${Math.round(r.durationMs / 1000)} s. Monkey seed ${r.seed}.`, "",
    "## Layers", "", "| Layer | Status | Passed | Failed | Skipped | Blocked | Why |", "|---|---|---|---|---|---|---|",
    ...r.phases.map((p) => `| ${p.title} | ${p.status} | ${p.counts.passed} | ${p.counts.failed} | ${p.counts.skipped} | ${p.counts.blocked} | ${cell(p.reason ?? "")} |`),
    "", "## Coverage", "", `Found ${r.coverage.found} controls, used ${r.coverage.clicked}, not reached ${r.coverage.notReached}.`, "",
    ...r.routes.flatMap((c) => [`- ${c.route || "(first screen)"}: ${c.clicked}/${c.found} used, ${c.failures} failures`, ...c.notReached.map((n) => `  - not reached: ${cell(n.label)} (${cell(n.reason)})`)]),
    "", "## Failures", "",
    ...(r.failures.length ? r.failures.map((f) => `- [${f.severity}] ${cell(f.title)}. Expected: ${cell(f.expected)}. Actual: ${cell(f.actual)}${f.confirmedBy ? ` (${f.confirmedBy})` : ""}`) : ["None recorded."]),
    "", "## Flaky (failed, then passed on retry)", "", ...(r.flaky.length ? r.flaky.map((f) => `- ${cell(f)}`) : ["None."]),
    "", "## Risky clicks that were made (check what they changed or sent)", "",
    ...(r.riskyClicks.length ? r.riskyClicks.map((c) => `- ${cell(c.label)} on ${c.route} [${c.risk}, ${c.via}] ${cell(c.reason ?? "")}`) : ["None."]),
    "", "## Every action", "",
    ...r.actions.map((a) => `${a.seq}. ${a.kind} "${cell(a.target)}" on ${a.route} via ${a.via}: ${a.status}${a.risk && a.risk !== "ordinary" ? ` [${a.risk}]` : ""}${a.force ? " [forced]" : ""}`),
    ...(r.actionsDropped ? [`(${r.actionsDropped} more actions were not kept.)`] : []),
    "", "## Hidden controls", "", ...(r.hidden.length ? r.hidden.map((h) => `- ${cell(h.label)} on ${h.route}: ${h.outcome}${h.via ? ` by ${h.via}` : ""}`) : ["None reported."]),
    "", "## Accessibility", "", ...(r.a11y.length ? r.a11y.map((a) => `- [${a.impact}] ${a.rule} on ${a.route}: ${cell(a.detail)} (${a.source})`) : ["No findings recorded. See the layer table for whether this ran."]),
    "", "## Security and code quality", "", ...(r.security.length ? r.security.map((s) => `- [${s.severity}] ${s.tool}: ${cell(s.detail)}`) : ["No findings recorded. See the layer table for whether this ran."]),
    "", "## Tool readiness", "", ...r.readiness.map((t) => `- ${t.label}: ${t.status}${t.howToEnable ? `. ${t.howToEnable}` : ""}`), "",
  ];
  return out.join("\n");
}

export function saveFullQaRun(dataDir: string, result: FullQaResult): string {
  const dir = fullQaRunDir(dataDir, result.runId);
  mkdirSync(dir, { recursive: true });
  const safe = maskDeep(result);
  writeFileSync(join(dir, "result.json"), JSON.stringify(safe, null, 2), "utf8");
  writeFileSync(join(dir, "report.md"), renderFullQaReport(safe), "utf8");
  return dir;
}

export function getFullQaRun(dataDir: string, runId: string): FullQaResult | null {
  if (!isFullQaRunId(runId)) return null;
  const file = join(root(dataDir), runId, "result.json");
  if (!existsSync(file)) return null;
  try { return JSON.parse(readFileSync(file, "utf8")) as FullQaResult; } catch { return null; }
}

export interface FullQaRunSummary { runId: string; app: string; startedAt: string; verdict: string; failures: number }

export function listFullQaRuns(dataDir: string): FullQaRunSummary[] {
  if (!existsSync(root(dataDir))) return [];
  return readdirSync(root(dataDir)).filter(isFullQaRunId)
    .map((id) => getFullQaRun(dataDir, id))
    .filter((r): r is FullQaResult => r !== null)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .slice(0, MAX_LISTED_RUNS)
    .map((r) => ({ runId: r.runId, app: r.app, startedAt: r.startedAt, verdict: r.verdict, failures: r.failures.length }));
}
