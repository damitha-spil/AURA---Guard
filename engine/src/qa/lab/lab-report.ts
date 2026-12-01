// Saved QA Lab runs: <dataDir>/qa/lab/<runId>/{report.json, report.md, terminal.log, shots/, before/}. Local only,
// never in git. `before/` holds the copy of the app's data folder and is deleted after a verified restore.

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { maskDeep } from "../safe-out.ts";
import type { LabReport } from "./lab-types.ts";

const RUN_ID = /^lab-[a-z0-9]{6,12}-[a-f0-9]{6}$/;
export const isLabRunId = (id: string): boolean => RUN_ID.test(id);
export const MAX_LISTED_LAB_RUNS = 50;

export const labRoot = (dataDir: string): string => join(dataDir, "qa", "lab");
export function labRunDir(dataDir: string, runId: string): string {
  if (!isLabRunId(runId)) throw new Error("Invalid QA Lab run id.");
  return join(labRoot(dataDir), runId);
}

const cell = (s: string, n = 300): string => s.replace(/[|\r\n]+/g, " ").slice(0, n);
const pct = (n: number | null): string => (n === null ? "n/a" : `${Math.round(n * 100)}%`);

export function renderLabReport(r: LabReport): string {
  const ev = r.scenarios.summary;
  const out: string[] = [
    `# QA Lab: ${r.repoName} at ${r.commit.slice(0, 10)}${r.dirty ? " (uncommitted changes)" : ""}: ${r.verdict}`, "", r.notice, "",
    `Run ${r.runId}, started ${r.startedAt}, ${Math.round(r.durationMs / 1000)} s. ${r.attached ? "Attached to an app that was already running." : r.command ? `Ran \`${r.command.argv.join(" ")}\` (found in ${r.command.source}).` : ""}`, "",
    "## What REO understood about the repo first", "", r.understanding || "Not recorded.", "",
    "## Phases", "", "| Phase | Status | Seconds | Why |", "|---|---|---|---|",
    ...r.phases.map((p) => `| ${p.title} | ${p.status} | ${Math.round(p.durationMs / 1000)} | ${cell(p.reason ?? "")} |`),
    "", "## App restored", "",
    r.restore ? (r.restore.ok ? `Restored and verified: ${r.restore.folders.join(", ")}.` : `NOT fully restored. ${cell(r.restore.summary, 600)}`) : "Nothing was protected or restored (see the Protect phase).",
    ...(r.restore && !r.restore.ok ? r.restore.differences.slice(0, 30).map((d) => `- ${d.target}/${d.path || "?"}: ${d.kind}${d.detail ? ` (${cell(d.detail, 100)})` : ""}`) : []),
    "", "## Side effects that a file copy cannot undo", "", ...(r.residue.length ? r.residue.map((x) => `- ${cell(x, 400)}`) : ["None found."]),
    "", "## Terminal", "", `${r.process.lines} lines. ${r.process.exit ? `Exit code ${r.process.exit.code ?? "none"}.` : "The app was still running when it was stopped."}`, "",
    ...r.process.timeline.map((t) => `- ${new Date(t.at).toISOString().slice(11, 19)} ${t.state}: ${cell(t.reason, 160)}`),
    "", "### Errors, panics and crashes in the output", "", ...(r.process.findings.length ? r.process.findings.map((f) => `- [${f.kind}] ${cell(f.text, 240)}`) : ["None."]),
    "", "## Screens", "", "| Screen | Visited | Found | Pressed | Failures | Words seen | Not pressed |", "|---|---|---|---|---|---|---|",
    ...r.screens.map((s) => `| ${cell(s.route || "(first screen)", 60)} | ${s.visited ? "yes" : "no"} | ${s.found} | ${s.used} | ${s.failures} | ${s.wordsSeen.length}/${s.wordsSeen.length + s.wordsMissing.length} | ${s.notPressed.length} |`),
    "", "## Flows", "",
    ...(r.flows.length ? r.flows.flatMap((f) => [`### ${cell(f.title, 120)}: ${f.status === "reached-approval" ? "reached approval, not approved" : f.status}`, ...(f.reason ? [`${cell(f.reason, 300)}`] : []), ...f.steps.map((s) => `- ${s.status} ${cell(s.label, 100)}: ${cell(s.detail, 200)}`), ""]) : ["No flow ran."]),
    "## Scenarios", "",
    ...(ev ? [`${ev.passed} passed, ${ev.failed} failed, ${ev.skipped} not checked. Pass rate ${pct(ev.passRate)}${ev.previous ? ` (last run ${pct(ev.previous.passRate)})` : " (no earlier run to compare)"}.`, "",
      ...(ev.newFailures.length ? ["New failures since the last run:", ...ev.newFailures.map((k) => `- ${cell(k, 200)}`), ""] : []),
      ...(ev.fixed.length ? ["Fixed since the last run:", ...ev.fixed.map((k) => `- ${cell(k, 200)}`), ""] : [])] : ["No scenario ran."]),
    ...r.scenarios.results.flatMap((w) => [`- ${w.scenarioId} / ${cell(w.wording, 60)} / ${w.model}: ${w.flowStatus}, ${pct(w.passRate)}`, ...w.criteria.filter((c) => c.status === "fail").map((c) => `  - fail ${c.id}: ${cell(c.detail, 220)}`), ...w.notes.slice(0, 3).map((n) => `  - ${cell(n, 200)}`)]),
    "", "## Failures", "", ...(r.failures.length ? r.failures.map((f) => `- [${f.severity}] ${cell(f.title)}. Expected: ${cell(f.expected)}. Actual: ${cell(f.actual)}${f.screenshot ? ` (picture: ${f.screenshot.split(/[\\/]/).pop()})` : ""}`) : ["None recorded."]),
    "", "## Console errors", "", ...(r.consoleErrors.length ? r.consoleErrors.map((e) => `- ${cell(e, 240)}`) : ["None seen."]),
    "", "## Learned data seen on screen", "", ...(r.bundledSeen.length ? r.bundledSeen.map((b) => `- ${cell(b.file, 80)}: ${b.seen}/${b.total} labels seen${b.missing.length ? `. Not seen: ${cell(b.missing.slice(0, 8).join(", "), 200)}` : ""}`) : ["Nothing to compare."]),
    "", "## Not covered", "", ...(r.notCovered.length ? r.notCovered.map((n) => `- ${cell(n.what, 160)}: ${cell(n.why, 300)}`) : ["Nothing recorded."]), "",
  ];
  return out.join("\n");
}

export function saveLabReport(dataDir: string, report: LabReport): string {
  const dir = labRunDir(dataDir, report.runId);
  mkdirSync(dir, { recursive: true });
  const safe = maskDeep(report);
  writeFileSync(join(dir, "report.json"), JSON.stringify(safe, null, 2), "utf8");
  writeFileSync(join(dir, "report.md"), renderLabReport(safe), "utf8");
  return dir;
}

export function getLabReport(dataDir: string, runId: string): LabReport | null {
  if (!isLabRunId(runId)) return null;
  const file = join(labRoot(dataDir), runId, "report.json");
  if (!existsSync(file)) return null;
  try { return JSON.parse(readFileSync(file, "utf8")) as LabReport; } catch { return null; }
}

export function getLabTerminal(dataDir: string, runId: string, tail = 400): string[] {
  if (!isLabRunId(runId)) return [];
  const file = join(labRoot(dataDir), runId, "terminal.log");
  if (!existsSync(file)) return [];
  try { return readFileSync(file, "utf8").split("\n").filter(Boolean).slice(-tail); } catch { return []; }
}

export interface LabRunSummary { runId: string; repoName: string; commit: string; startedAt: string; verdict: string; failures: number; restored: boolean | null }

export function listLabRuns(dataDir: string): LabRunSummary[] {
  if (!existsSync(labRoot(dataDir))) return [];
  return readdirSync(labRoot(dataDir)).filter(isLabRunId).map((id) => getLabReport(dataDir, id)).filter((r): r is LabReport => r !== null)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, MAX_LISTED_LAB_RUNS)
    .map((r) => ({ runId: r.runId, repoName: r.repoName, commit: r.commit.slice(0, 10), startedAt: r.startedAt, verdict: r.verdict, failures: r.failures.length, restored: r.restore ? r.restore.ok : null }));
}

/** The copy of the app's data is removed once a restore verified. A failed restore keeps it. */
export function deleteBackup(dataDir: string, runId: string): void {
  if (!isLabRunId(runId)) return;
  rmSync(join(labRoot(dataDir), runId, "before"), { recursive: true, force: true });
}
