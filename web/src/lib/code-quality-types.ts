// Shapes and pure helpers for the Code Quality screen. The types copy the engine's response shapes
// (engine/src/quality/*.ts and engine/src/server/code-quality-routes.ts). This file has no imports, so the
// engine test suite can load it directly. Nothing here guesses: a missing or unknown value stays unknown.

// ---- Shapes copied from the engine ---------------------------------------------------------------

export type SectionStatus = "measured" | "partial" | "not_measured" | "failed";
export type AdapterStatus = "measured" | "partial" | "not_measured" | "failed" | "skipped";
export type AdapterClass = "A" | "B" | "C";
export type GateResult = "pass" | "fail" | "incomplete";
export type GateReasonResult = "pass" | "fail" | "incomplete" | "info";
export type FindingCategory = "bug" | "security" | "maintainability" | "performance" | "architecture" | "testing" | "dependency";
export type FindingSeverity = "critical" | "high" | "medium" | "low" | "info" | "unknown";
export type FindingStatus = "new" | "accepted" | "fixed" | "rejected" | "false_positive" | "suppressed";
export type SettableStatus = Exclude<FindingStatus, "fixed">;
export type FindingSourceKind = "tool" | "model";
export type DefectSeverity = "critical" | "high" | "medium" | "low";

export interface Section<T> {
  status: SectionStatus;
  note: string;
  durationMs: number;
  value: T | null;
}

export interface PackageEntry {
  ecosystem: "npm" | "cargo" | "nuget";
  name: string;
  version: string;
  licence: string | null;
  dev: boolean | null;
  source: string;
}

export interface LicenceSummary {
  known: number;
  unknown: number;
  byLicence: { licence: string; count: number }[];
  review: PackageEntry[];
}

export interface PackagesValue {
  status: SectionStatus;
  packages: PackageEntry[];
  licences: LicenceSummary;
}

export interface ChurnHotspot {
  path: string;
  touches: number;
  fixupCommits: number;
  totalChurn: number;
}

export interface TrajectoryValue {
  status: "measured" | "partial" | "not_measured";
  riskLevel: "low" | "medium" | "high";
  commitsAnalyzed: number;
  churnHotspots: ChurnHotspot[];
  notes: string[];
}

export interface FunctionMetric {
  file: string;
  name: string;
  line: number;
  endLine: number;
  lines: number;
  cyclomatic: number;
  maxNesting: number;
}

export interface DuplicateBlock {
  hash: string;
  lines: number;
  places: { file: string; line: number; endLine: number }[];
}

export interface CodeMetrics {
  status: "measured" | "partial" | "not_measured";
  filesMeasured: number;
  filesUnsupported: number;
  codeLines: number;
  functions: FunctionMetric[];
  functionCount: number;
  complexOver: number;
  longOver: number;
  duplicatedLines: number;
  duplicatedPct: number | null;
  duplicates: DuplicateBlock[];
  notes: string[];
}

export interface ProfileItem {
  name: string;
  evidence: string[];
}

export interface RepoProfile {
  status: "measured" | "partial" | "not_measured";
  languages: { name: string; files: number }[];
  frameworks: ProfileItem[];
  packageManagers: ProfileItem[];
  buildTools: ProfileItem[];
  testTools: ProfileItem[];
  linters: ProfileItem[];
  ci: ProfileItem[];
  projects: { path: string; kind: string }[];
  notes: string[];
}

export interface CoverageFile {
  file: string;
  found: number;
  hit: number;
  pct: number;
}

export interface CoverageResult {
  status: "measured" | "partial" | "not_measured";
  linesFound: number;
  linesHit: number;
  pct: number | null;
  files: CoverageFile[];
  notes: string[];
}

export interface GateReason {
  check: string;
  result: GateReasonResult;
  why: string;
}

export interface GateOutcome {
  result: GateResult;
  reasons: GateReason[];
}

export interface AdapterSummary {
  id: string;
  class: AdapterClass | null;
  network: boolean;
  status: AdapterStatus;
  toolVersion: string | null;
  filesMeasured: number;
  findings: number;
  notes: string[];
  durationMs: number;
}

export interface FindingsSummary {
  total: number;
  open: number;
  added: number;
  stillPresent: number;
  fixed: number;
  reopened: number;
  notChecked: number;
  folded: number;
  merged: number;
}

export interface FindingContributor {
  source: string;
  sourceKind: FindingSourceKind;
  toolVersion: string | null;
  file: string | null;
  fingerprint: string;
}

export interface Finding {
  id: string;
  fingerprint: string;
  repoId: string;
  branch: string;
  source: string;
  sourceKind: FindingSourceKind;
  toolVersion: string | null;
  ruleId: string | null;
  category: FindingCategory;
  severity: FindingSeverity;
  confidence: number | null;
  title: string;
  description: string;
  file: string | null;
  line: number | null;
  endLine: number | null;
  evidence: string | null;
  recommendation: string | null;
  status: FindingStatus;
  reopened: boolean;
  alsoReportedBy: string[];
  contributors: FindingContributor[];
  contributorsCapped: boolean;
  firstSeen: string;
  lastSeen: string;
  statusReason: string | null;
  statusAt: string | null;
}

export interface QualitySnapshot {
  id: string;
  repoId: string;
  branch: string;
  commitSha: string | null;
  worktree: boolean;
  createdAt: string;
  profile: Section<RepoProfile>;
  metrics: Section<CodeMetrics>;
  packages: Section<PackagesValue>;
  coverage: Section<CoverageResult>;
  trajectory: Section<TrajectoryValue>;
  adapters: AdapterSummary[];
  findings: FindingsSummary;
  gate: GateOutcome;
  truncated: boolean;
  reasons: string[];
  limits: { where: string; field: string; max: number; length: number }[];
  timings: { totalMs: number; gitCalls: number; listMs: number; readMs: number };
}

/** The list form of a snapshot (GET /api/code-quality/snapshots and the scan's "result" event). */
export interface SnapshotSummary {
  id: string;
  repoId: string;
  branch: string;
  commitSha: string | null;
  worktree: boolean;
  createdAt: string;
  gate: GateResult;
  openFindings: number;
  truncated: boolean;
}

export interface AdapterInfo {
  id: string;
  class: AdapterClass;
  network: boolean;
  description: string;
  availability: "available" | "unavailable";
  note: string;
}

/** Body of PATCH /api/code-quality/findings/:id. */
export interface FindingPatchRequest {
  repoId: string;
  /** The stored history key of the finding shown. Only this branch's copy changes. */
  branch: string;
  status: SettableStatus;
  reason?: string;
}

/** One NDJSON line from POST /api/code-quality/scan. */
export interface ScanStepEvent {
  type: "step";
  engine: string;
  status: string;
}

// ---- Screen state ---------------------------------------------------------------------------------

/** The four states the screen shows. Each one has an icon and a word; none is shown by colour alone. */
export type QualityState = "passed" | "failed" | "partial" | "not_measured";

/** A value that was loaded from the engine, or why it was not. */
export type Loaded<T> =
  | { kind: "loading" }
  | { kind: "ready"; value: T }
  | { kind: "empty"; message: string }
  | { kind: "error"; message: string; damaged: boolean };

export interface ScanState {
  /** The repo and branch this scan was started for. */
  key: string;
  repoId: string;
  branch: string;
  running: boolean;
  steps: { engine: string; status: string }[];
  message: string | null;
  error: string | null;
  /** True once the person pressed Cancel. */
  cancelled: boolean;
  /** True once the engine sent the saved snapshot. */
  saved: boolean;
}

// ---- Pure helpers ---------------------------------------------------------------------------------

/** Joins a repo id and a branch into one key. A changed key means the selection changed. */
export const selectionKey = (repoId: string, branch: string): string => `${repoId}\u0000${branch}`;

/** The words for a section, check or scan step. "measured" says it ran, not that its figures are good. */
export function statusWord(status: string | null | undefined): string {
  if (status === "measured") return "Measured";
  if (status === "failed") return "Failed";
  if (status === "partial") return "Partial";
  if (status === "skipped") return "Not measured (skipped)";
  return "Not measured";
}

/** A section or adapter status as a screen state, which picks the icon and colour. */
export function stateOfStatus(status: string | null | undefined): QualityState {
  if (status === "measured") return "passed";
  if (status === "failed") return "failed";
  if (status === "partial") return "partial";
  return "not_measured";
}

/** The gate result as a screen state. "incomplete" is shown as Partial: some required checks did not finish. */
export function stateOfGate(result: GateResult | null | undefined): QualityState {
  if (result === "pass") return "passed";
  if (result === "fail") return "failed";
  if (result === "incomplete") return "partial";
  return "not_measured";
}

export const STATE_WORD: Record<QualityState, string> = {
  passed: "Passed",
  failed: "Failed",
  partial: "Partial",
  not_measured: "Not measured",
};

/** Gate reasons grouped by result. Every reason lands in exactly one group. */
export function groupGateReasons(reasons: readonly GateReason[]): Record<GateReasonResult, GateReason[]> {
  const out: Record<GateReasonResult, GateReason[]> = { fail: [], incomplete: [], info: [], pass: [] };
  for (const r of reasons) out[r.result].push(r);
  return out;
}

/** Reasons of one group, gathered under the check that gave them, in first-seen order. */
export function groupByCheck(reasons: readonly GateReason[]): { check: string; whys: string[] }[] {
  const by = new Map<string, string[]>();
  for (const r of reasons) by.set(r.check, [...(by.get(r.check) ?? []), r.why]);
  return [...by].map(([check, whys]) => ({ check, whys }));
}

export interface NotMeasuredItem {
  area: string;
  state: QualityState;
  word: string;
  why: string[];
}

const SECTION_LABELS: Record<"profile" | "metrics" | "packages" | "coverage" | "trajectory", string> = {
  profile: "Repository profile",
  metrics: "Code measures",
  packages: "Packages and licences",
  coverage: "Coverage",
  trajectory: "Change history",
};

/** Section notes the engine writes that only say the step ran. They are not reasons. */
const PLACEHOLDER_NOTE = / done\.$|^Packages read\.$|^Coverage read\.$/;

/**
 * The fixed notes metrics.ts adds to every result to say how it measures. They are not why something is
 * partial, so reason lists leave them out. The Figures section still shows them.
 */
const METHOD_NOTE = /^(?:Figures are approximate: |Cyclomatic = |Functions are found from |Duplication: exact match|Only the files passed in |JSX: text between )/;

/** The notes that can explain a result. When only method notes exist, they are kept so something is shown. */
export function reasonNotes(notes: readonly string[]): string[] {
  const real = notes.filter((n) => !METHOD_NOTE.test(n));
  return real.length ? real : [...notes];
}

/**
 * Why a section is not fully measured. The engine's section note is often only "Metrics done.", so the
 * notes of the section's value and the scan's truncation reasons are used too.
 */
export function sectionReasons(s: Pick<QualitySnapshot, "truncated" | "reasons">, sec: Section<unknown>): string[] {
  const own = (sec.value as { notes?: unknown } | null)?.notes;
  const notes = Array.isArray(own) ? own.filter((n): n is string => typeof n === "string") : [];
  const note = PLACEHOLDER_NOTE.test(sec.note) ? "" : sec.note;
  const cut = sec.status === "partial" && s.truncated ? ["The scan was truncated: some code was not read.", ...s.reasons] : [];
  const all = reasonNotes([...new Set([note, ...cut, ...notes].filter((x) => x.trim()))]);
  return all.length ? all : ["No reason was recorded."];
}

/** What the latest scan did not measure, and why. Every section and check that is not fully measured is listed. */
export function notMeasuredItems(s: QualitySnapshot): NotMeasuredItem[] {
  const out: NotMeasuredItem[] = [];
  (Object.keys(SECTION_LABELS) as (keyof typeof SECTION_LABELS)[]).forEach((k) => {
    const sec = s[k];
    if (sec.status === "measured") return;
    out.push({ area: SECTION_LABELS[k], state: stateOfStatus(sec.status), word: statusWord(sec.status), why: sectionReasons(s, sec) });
  });
  for (const a of s.adapters) {
    if (a.status === "measured") continue;
    out.push({ area: `Check: ${a.id}`, state: stateOfStatus(a.status), word: statusWord(a.status), why: a.notes.length ? reasonNotes(a.notes) : ["No reason was recorded."] });
  }
  return out;
}

/** The code figures, or null. A not-measured or failed section can hold zeros that mean nothing. */
export function usableMetrics(s: QualitySnapshot): CodeMetrics | null {
  return s.metrics.status === "measured" || s.metrics.status === "partial" ? s.metrics.value : null;
}

/**
 * How far the finding counts can be trusted. "none": the findings step failed, or no check measured
 * anything, so a zero would be false. "partial": at least one check did not fully run.
 */
export function findingCountsState(s: QualitySnapshot): "full" | "partial" | "none" {
  if (s.gate.reasons.some((r) => r.check === "findings" && r.result === "incomplete")) return "none";
  if (!s.adapters.some((a) => a.status === "measured" || a.status === "partial")) return "none";
  return s.truncated || s.adapters.some((a) => a.status !== "measured") ? "partial" : "full";
}

/** The checks that did not fully run, out of the given ids (all checks when ids is not given). */
export function unfinishedChecks(s: QualitySnapshot, ids?: readonly string[]): AdapterSummary[] {
  return s.adapters.filter((a) => a.status !== "measured" && (!ids || ids.includes(a.id)));
}

/** True when the scan found Rust or C# code, whose figures come from a small lexer. */
export function hasApproximateLanguages(s: QualitySnapshot): boolean {
  return (s.profile.value?.languages ?? []).some((l) => l.name === "Rust" || l.name === "C#");
}

/** The engine's error text. Routes answer { error } as JSON; a stream error may carry the same JSON as text. */
export function errorTextOf(message: string | null | undefined): string {
  const raw = (message ?? "").trim();
  if (!raw) return "The request failed.";
  try {
    const v = JSON.parse(raw) as { error?: unknown } | null;
    if (v && typeof v.error === "string" && v.error.trim()) return v.error;
  } catch {
    // Not JSON: the text is the message.
  }
  return raw;
}

export const ALL = "all";

export interface FindingFilters {
  severity: string;
  status: string;
  category: string;
  source: string;
  kind: "all" | FindingSourceKind;
}

export const EMPTY_FILTERS: FindingFilters = { severity: ALL, status: ALL, category: ALL, source: ALL, kind: "all" };

/** Applies every filter. "all" means no filter on that field. */
export function filterFindings(list: readonly Finding[], f: FindingFilters): Finding[] {
  return list.filter(
    (x) =>
      (f.severity === ALL || x.severity === f.severity) &&
      (f.status === ALL || x.status === f.status) &&
      (f.category === ALL || x.category === f.category) &&
      (f.source === ALL || x.source === f.source) &&
      (f.kind === "all" || x.sourceKind === f.kind),
  );
}

/** Severity order for lists: most serious first. Unknown sorts after info, because it is not yet judged. */
export const SEVERITY_ORDER: readonly FindingSeverity[] = ["critical", "high", "medium", "low", "info", "unknown"];

export function severityRank(s: FindingSeverity): number {
  return SEVERITY_ORDER.indexOf(s);
}

export const SEVERITY_WORD: Record<FindingSeverity, string> = {
  critical: "Critical",
  high: "High",
  medium: "Medium",
  low: "Low",
  info: "Info",
  unknown: "Unknown (needs a person)",
};

export const STATUS_WORD: Record<FindingStatus, string> = {
  new: "New",
  accepted: "Accepted",
  fixed: "Fixed",
  rejected: "Rejected",
  false_positive: "False positive",
  suppressed: "Suppressed",
};

export const CATEGORY_WORD: Record<FindingCategory, string> = {
  bug: "Bug",
  security: "Security",
  maintainability: "Maintainability",
  performance: "Performance",
  architecture: "Architecture",
  testing: "Testing",
  dependency: "Dependency",
};

/** Statuses a person may set. "fixed" is set only by a later scan that measured the same place again. */
export const SETTABLE_STATUSES: readonly SettableStatus[] = ["new", "accepted", "rejected", "false_positive", "suppressed"];

/**
 * The defect severity a finding gets when filed. Unknown has none: a person must choose one, and the engine
 * refuses to guess. Info maps to low, as the engine does.
 */
export function defectSeverityFor(f: Pick<Finding, "severity">): DefectSeverity | null {
  if (f.severity === "unknown") return null;
  return f.severity === "info" ? "low" : f.severity;
}

/** Statuses that need a written reason, as the engine requires. */
export function statusNeedsReason(status: SettableStatus): boolean {
  return status === "rejected" || status === "false_positive" || status === "suppressed";
}

/** Model findings are labelled as AI. Tool findings say which tool. */
export function sourceLabel(f: Pick<Finding, "source" | "sourceKind">): string {
  return f.sourceKind === "model" ? `AI review (${f.source})` : `Tool (${f.source})`;
}

/** Confidence is kept apart from severity. A missing value is said to be missing, not shown as a number. */
export function confidenceText(c: number | null): string {
  if (c === null || !Number.isFinite(c)) return "Confidence not given";
  return `Confidence ${Math.round(c * 100)}%`;
}

/** The sources present in a list, for the source filter. */
export function findingSources(list: readonly Finding[]): string[] {
  return [...new Set(list.map((f) => f.source))].sort();
}

/** The Security and Dependencies tab lists these two categories. */
export function securityFindings(list: readonly Finding[]): Finding[] {
  return list.filter((f) => f.category === "security" || f.category === "dependency");
}

export interface LicenceReviewRow {
  pkg: PackageEntry;
  why: "unknown" | "flagged";
}

/** Longest licence text the engine counts as known. Matches MAX_LICENCE_CHARS in supply-chain.ts. */
const LICENCE_MAX_CHARS = 256;

/**
 * Everything a person has to look at: packages with no readable licence, then those the engine flagged.
 * The engine's own review list holds only flagged known licences, so the unknown ones are added here.
 */
export function licenceReviewRows(v: PackagesValue): LicenceReviewRow[] {
  const unknown = v.packages.filter((p) => !p.licence || !p.licence.trim() || p.licence.length > LICENCE_MAX_CHARS);
  return [
    ...unknown.map((pkg): LicenceReviewRow => ({ pkg, why: "unknown" })),
    ...v.licences.review.map((pkg): LicenceReviewRow => ({ pkg, why: "flagged" })),
  ];
}

/** A licence that was not read is never shown as OK. */
export function licenceText(licence: string | null): string {
  return licence && licence.trim() ? licence : "Unknown licence";
}

/** Why the SBOM download is off, or null when it can be downloaded. Mirrors the engine's 404 rule. */
export function sbomBlockReason(latest: QualitySnapshot | null): string | null {
  if (!latest) return "No scan has been saved for this branch yet, so there is no SBOM.";
  const packages = latest.packages.value?.packages ?? [];
  if (packages.length === 0) return "The latest scan read no lock file, so there is no SBOM.";
  return null;
}

/**
 * The open-finding count of a saved snapshot in words. Only a passed, untruncated scan ran every required
 * check, so any other count may leave findings out and is marked. A zero from it is not "clean".
 */
export function trendCountText(p: Pick<TrendPoint, "openFindings" | "gate" | "truncated">): string {
  const base = `${p.openFindings} open`;
  return p.gate === "passed" && !p.truncated ? base : `${base} recorded (may be partial)`;
}

/** A saved time in this PC's time zone. Text that is not a time is shown as it is. */
export function timeText(iso: string, seconds = false): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const two = (n: number): string => String(n).padStart(2, "0");
  const text = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
  return seconds ? `${text}:${two(d.getSeconds())}` : text;
}

/** The engine writes status codes into some sentences. Only the code word is put into plain words. */
export function plainReason(why: string): string {
  return why.replace(/\bnot_measured\b/g, "not measured");
}

export interface TrendPoint {
  id: string;
  at: string;
  label: string;
  openFindings: number;
  gate: QualityState;
  truncated: boolean;
  commitSha: string | null;
  worktree: boolean;
}

/** Saved snapshots only, oldest first. Each point is a real saved value; nothing is interpolated. */
export function trendPoints(list: readonly SnapshotSummary[]): TrendPoint[] {
  return [...list]
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))
    .map((s) => ({
      id: s.id,
      at: s.createdAt,
      // With seconds: two bars with the same label would make the chart's hover text show the wrong one.
      label: timeText(s.createdAt, true),
      openFindings: s.openFindings,
      gate: stateOfGate(s.gate),
      truncated: s.truncated,
      commitSha: s.commitSha,
      worktree: s.worktree,
    }));
}

/** Files of languages whose figures come from a small lexer, not a compiler. Marked approximate on screen. */
export function isApproximateFile(path: string): boolean {
  return /\.(?:cs|rs)$/i.test(path);
}

/** Coverage percentage text. A missing figure is "Not measured", never 0% or 100%. */
export function percentText(pct: number | null | undefined): string {
  return pct === null || pct === undefined || !Number.isFinite(pct) ? "Not measured" : `${pct.toFixed(1)}%`;
}

/** Where a coverage report is picked up. Matches engine/src/quality/source.ts (isCoveragePath, VENDORED_DIRS, secret and size rules). */
export const COVERAGE_PICKUP: readonly string[] = [
  "The file must be named lcov.info (LCOV), or be an .xml file with cobertura in its name (Cobertura).",
  "For a branch or commit it must be committed. For working changes it must be tracked by Git: untracked files are not read.",
  "It is skipped inside these folders, at any depth: node_modules, vendor, dist, build, target, bin, obj, out, coverage, .next, .venv, venv, __pycache__, .turbo and .cache. So the usual coverage/lcov.info is not picked up.",
  "A report over 8 MiB is not read. REO never runs your tests to make a report.",
];

/**
 * What the hotspot list covers. Matches analyzeCommitTrajectory in engine/src/qe/trajectory.ts: it caps the
 * day window at 30 and the history at 40 commits, whatever the snapshot asks for.
 */
export const HOTSPOT_RULE =
  "A file is listed when at least 3 commits touched it, or 2 fix-up commits. Only a short stretch of history is read: the commits after origin/development up to the scanned commit, or only the latest commit when there is no such branch. If that gives none, commits from the last 30 days are used. At most 40 commits are read.";

/** Mutation testing is not run by REO: it would execute the repository's tests. The screen shows no score. */
export const MUTATION_NOTE =
  "Not run. Mutation testing would run this repository's test suite, which REO does not do. There is no mutation score.";

/** Text for a network scanner, saying what leaves this PC. Matches the commands in qa/devsecops_suite.ts. */
export const NETWORK_SCANNERS: readonly { id: "semgrep" | "osv"; label: string; sentence: string }[] = [
  {
    id: "semgrep",
    label: "Semgrep",
    sentence: "If the Semgrep tool is installed, it scans on this PC with its automatic rule setting: it contacts the Semgrep service to fetch rules and can send it usage data about the project. If it is not installed, REO's built-in rules run and nothing is sent.",
  },
  {
    id: "osv",
    label: "OSV",
    sentence: "If the osv-scanner tool is installed, it sends details of your dependencies (package names, versions and possibly commit hashes) to the online OSV database. If it is not installed, a short built-in list is checked and nothing is sent.",
  },
];

// ---- Scan progress ----------------------------------------------------------------------------------

export const CANCEL_SENT = "Cancelled. Nothing was sent.";

export function newScanState(repoId: string, branch: string): ScanState {
  return { key: selectionKey(repoId, branch), repoId, branch, running: true, steps: [], message: null, error: null, cancelled: false, saved: false };
}

/** Adds one NDJSON event from the scan stream to the state. Unknown events change nothing. */
export function applyScanEvent(s: ScanState, ev: Record<string, unknown>): ScanState {
  if (ev["type"] === "step" && typeof ev["engine"] === "string" && typeof ev["status"] === "string") {
    return { ...s, steps: [...s.steps, { engine: ev["engine"], status: ev["status"] }] };
  }
  if (ev["type"] === "result") return { ...s, saved: true, message: "Scan finished. The new snapshot is saved." };
  if (ev["type"] === "error") {
    const raw = typeof ev["message"] === "string" ? ev["message"] : typeof ev["error"] === "string" ? ev["error"] : "";
    const text = errorTextOf(raw);
    if (text === CANCEL_SENT) return { ...s, message: CANCEL_SENT };
    if (/is still running/.test(text)) return { ...s, error: `The engine is busy. ${text}` };
    return { ...s, error: text };
  }
  return s;
}

/** The final state when the stream ends, however it ended. */
export function endScan(s: ScanState, failure: string | null): ScanState {
  if (s.cancelled && !s.saved) {
    // The result never reaches a cancelled request, so this cannot say whether the engine saved the scan.
    return {
      ...s,
      running: false,
      error: null,
      message:
        "Scan cancelled. If the engine had not already begun saving, it stops after the step it is running and saves nothing. If it had already begun saving, it finishes and keeps the scan. Reload to see what was saved. It may answer busy until then.",
    };
  }
  if (failure) return { ...s, running: false, error: failure };
  if (!s.saved && !s.error && !s.message) return { ...s, running: false, error: "The connection ended before the scan finished. Reload to see what was saved." };
  return { ...s, running: false };
}

/** Sorts functions worst first: higher cyclomatic complexity, then longer. */
export function worstFunctions(list: readonly FunctionMetric[], max: number): FunctionMetric[] {
  return [...list].sort((a, b) => b.cyclomatic - a.cyclomatic || b.lines - a.lines).slice(0, max);
}
