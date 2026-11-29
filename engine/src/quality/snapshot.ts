// Quality snapshot (plan phase 2A): one scan of one repo + branch.
//
// Sections: profile, metrics, packages and licences, coverage, trajectory, adapters, findings, gate.
// Each section runs on its own; a section that throws is failed and the rest still run. A section's
// status comes from its own value (partial stays partial), and a truncated source is partial.
// The findings update (reconcile + save) runs inside one serialised store update. A stop is honoured
// up to the first write, checked inside that write's serialised update; the scan then saves nothing.
// After the first write a stop is ignored: findings and snapshot are both saved and reported as saved.
// A findings save followed by a failed snapshot save is reported as such.

import { openRepo, WORKTREE } from "../repos/repos.ts";
import type { GuardConfig } from "../types.ts";
import { analyzeCommitTrajectory, type ChurnHotspot } from "../qe/trajectory.ts";
import { ADAPTERS, runAdapter, type AdapterClass, type AdapterContext, type AdapterRunResult, type AdapterStatus, type QualityAdapter } from "./adapters.ts";
import { buildFindings, mergeDuplicates, reconcile, type Finding, type FindingDraft, type LimitHit, type ScanRun, type ScanRunStatus } from "./findings.ts";
import { evaluateGate, POLICY_CHECKS, type GateCheck, type GateOutcome } from "./gate.ts";
import { measureCode, type CodeMetrics } from "./metrics.ts";
import { readProfile, type RepoProfile } from "./profile.ts";
import { licenceSummary, readPackages, type LicenceSummary, type PackageEntry } from "./supply-chain.ts";
import { readCoverage, type CoverageResult } from "./coverage.ts";
import { canonicalRef } from "./refs.ts";
import { headState, readSourceSet, type SourceSet } from "./source.ts";
import { appendSnapshot, snapshotId, updateFindings } from "./store.ts";

/** Adapters a default scan runs: offline ones only. Network adapters must be asked for by name or opted in. */
export const DEFAULT_ADAPTERS: readonly string[] = ["measure-code", "ast-grep", "arch-boundaries", "dead-code", "gitleaks-history"];

/** Days of commit history read for hotspots. Reason: bounds the history walk on a large repo. */
export const TRAJECTORY_LOOKBACK_DAYS = 90;

/** Raised when the findings were saved but the snapshot history could not be. The route reports it as a conflict. */
export class ScanSaveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScanSaveError";
  }
}

/** Raised when a stop is honoured. It is only raised while nothing of this scan has been written. */
class ScanStoppedError extends Error {
  constructor() {
    super("The scan was stopped before it finished. Nothing was saved.");
    this.name = "ScanStoppedError";
  }
}

function throwIfStopped(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new ScanStoppedError();
}

export interface ScanProgress {
  type: "step";
  /** Adapter id or section name. */
  engine: string;
  status: string;
}

export interface ScanOptions {
  /** Called as each adapter and section finishes. Used for the NDJSON progress stream. */
  onProgress?: (p: ScanProgress) => void;
  /** Adapter ids to run. Default: DEFAULT_ADAPTERS. Unknown ids and class C ids are reported, not run. */
  adapters?: string[];
  /** Opting in runs the matching network adapter (semgrep, dependency-cves) even when it is not named. */
  network?: { semgrep?: boolean; osv?: boolean };
}

export type SectionStatus = "measured" | "partial" | "not_measured" | "failed";

export interface Section<T> {
  status: SectionStatus;
  note: string;
  durationMs: number;
  value: T | null;
}

export interface AdapterSummary {
  id: string;
  /** Null for an id that is unknown to the registry or a policy check that was not requested. */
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

export interface PackagesValue {
  status: SectionStatus;
  packages: PackageEntry[];
  licences: LicenceSummary;
}

export interface TrajectoryValue {
  status: "measured" | "partial" | "not_measured";
  riskLevel: "low" | "medium" | "high";
  commitsAnalyzed: number;
  churnHotspots: ChurnHotspot[];
  notes: string[];
}

export interface QualitySnapshot {
  id: string;
  repoId: string;
  /** History key: the canonical branch name, a commit hash, or WORKTREE@branch. */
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
  /** True when any cap was reached or any wanted file could not be read, or a finding limit applied. */
  truncated: boolean;
  reasons: string[];
  limits: LimitHit[];
  timings: { totalMs: number; gitCalls: number; listMs: number; readMs: number };
}

export interface ScanResult {
  snapshot: QualitySnapshot;
  findings: Finding[];
}

function toRunStatus(s: AdapterStatus): ScanRunStatus {
  // not_measured means nothing was proven, so it counts as skipped: it can never prove a finding gone.
  return s === "not_measured" ? "skipped" : s;
}

async function section<T>(label: string, fn: () => T | Promise<T>): Promise<Section<T>> {
  const t0 = Date.now();
  try {
    const value = await fn();
    return { status: "measured", note: `${label} done.`, durationMs: Date.now() - t0, value };
  } catch (e) {
    return { status: "failed", note: e instanceof Error ? e.message : `${label} failed.`, durationMs: Date.now() - t0, value: null };
  }
}

function failed<T>(note: string): Section<T> {
  return { status: "failed", note, durationMs: 0, value: null };
}

/** A section's status is its value's status, and a truncated source makes a "measured" value partial. */
function statusFrom<T extends { status: string }>(s: Section<T>, truncated: boolean): Section<T> {
  if (!s.value) return s;
  let status = s.value.status as SectionStatus;
  if (truncated && status === "measured") status = "partial";
  return { ...s, status };
}

function emptySource(branch: string, sha: string | null, worktree: boolean, note: string): SourceSet {
  return {
    ref: branch,
    sha,
    worktree,
    listedPaths: [],
    sources: [],
    manifests: [],
    lockfiles: [],
    coverage: [],
    truncated: true,
    reasons: [note],
    skipped: {},
    timings: { gitCalls: 0, listMs: 0, readMs: 0 },
  };
}

/** Replaces local folder paths in any saved string with a fixed word. Absolute local paths never reach disk. */
export function scrubDeep<T>(value: T, roots: readonly string[]): T {
  const clean = (s: string): string => {
    let out = s;
    for (const r of roots) {
      if (!r) continue;
      out = out.split(r).join("<local-folder>");
      out = out.split(r.replace(/\\/g, "/")).join("<local-folder>");
    }
    return out;
  };
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return clean(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value) as T;
}

/**
 * Builds one snapshot and, unless the scan was stopped before the first write, saves it with its findings.
 * `branch` is any name the history key accepts: HEAD, a branch, a ref, a commit hash, or WORKTREE.
 */
export async function buildSnapshot(cfg: GuardConfig, repoId: string, branch: string, opts: ScanOptions = {}, signal?: AbortSignal): Promise<ScanResult> {
  const started = Date.now();
  const createdAt = new Date().toISOString();
  const repo = openRepo(cfg, repoId);
  const canon = await canonicalRef(repo.path, branch);
  const key = canon.key;
  const worktree = canon.worktree;
  const roots = [repo.path, cfg.dataDir, cfg.root].filter((r): r is string => typeof r === "string" && r.length > 0);
  const limits: LimitHit[] = [];
  const reasons: string[] = [];
  const progress = (engine: string, status: string): void => {
    try {
      opts.onProgress?.({ type: "step", engine, status });
    } catch {
      // A listener only reports. Its failure must not stop a scan between the two writes.
    }
  };

  // 1. Source set. If it fails, every section that needs it fails with the same note.
  let source: SourceSet | null = null;
  let sourceError = "";
  try {
    source = await readSourceSet(repo.path, worktree ? WORKTREE : canon.sha, signal);
  } catch (e) {
    sourceError = e instanceof Error ? e.message : "The source could not be read.";
  }
  const commitSha = worktree ? null : canon.sha;
  const cleanHead = commitSha !== null ? await isCleanHeadNow(repo.path, commitSha) : false;
  if (source) reasons.push(...source.reasons);
  const notRead = (label: string): string => (sourceError ? `${label} not run: ${sourceError}` : `${label} not run: the source was not read.`);
  const truncated = source?.truncated ?? true;

  // 2. Profile. Manifests are read as text, never run.
  const profile = source
    ? statusFrom(await section("Profile", () => readProfile({ paths: source!.listedPaths, manifests: source!.manifests, truncated: source!.truncated })), truncated)
    : failed<RepoProfile>(notRead("Profile"));
  progress("profile", profile.status);

  // 3. Metrics. The measure-code adapter reuses this result instead of measuring again.
  const metricsSection = source ? await section("Metrics", () => measureCode(source!.sources)) : failed<CodeMetrics>(notRead("Metrics"));
  const metrics = statusFrom(metricsSection, truncated);
  if (metrics.value && truncated) {
    metrics.value = { ...metrics.value, notes: [...metrics.value.notes, "The source read was truncated; figures cover the files read."] };
  }
  progress("metrics", metrics.status);

  // 4. Packages and licences from lock files.
  let packages: Section<PackagesValue>;
  if (!source) {
    packages = failed<PackagesValue>(notRead("Packages"));
  } else {
    const t0 = Date.now();
    try {
      const r = readPackages(source.lockfiles);
      packages = {
        status: truncated && r.status === "measured" ? "partial" : r.status,
        note: r.notes[0] ?? "Packages read.",
        durationMs: Date.now() - t0,
        value: { status: r.status, packages: r.packages, licences: licenceSummary(r.packages) },
      };
    } catch (e) {
      packages = failed<PackagesValue>(e instanceof Error ? e.message : "Packages failed.");
    }
  }

  // 5. Coverage from imported reports.
  let coverage: Section<CoverageResult>;
  if (!source) {
    coverage = failed<CoverageResult>(notRead("Coverage"));
  } else {
    const t0 = Date.now();
    try {
      const r = readCoverage(source.coverage);
      coverage = statusFrom({ status: r.status, note: r.notes[0] ?? "Coverage read.", durationMs: Date.now() - t0, value: r }, truncated);
    } catch (e) {
      coverage = failed<CoverageResult>(e instanceof Error ? e.message : "Coverage failed.");
    }
  }

  // 6. Trajectory hotspots from commit history, through the existing read-only analysis.
  const trajectory = await section("Trajectory", (): TrajectoryValue => {
    const r = analyzeCommitTrajectory(cfg, null, { repo: repoId, head: commitSha ?? "HEAD", lookbackDays: TRAJECTORY_LOOKBACK_DAYS });
    const status = r.commitsAnalyzed === 0 && r.status === "measured" ? "not_measured" : r.status;
    return { status, riskLevel: r.riskLevel, commitsAnalyzed: r.commitsAnalyzed, churnHotspots: r.churnHotspots, notes: r.notes };
  });
  if (trajectory.value) trajectory.status = trajectory.value.status;
  progress("trajectory", trajectory.status);

  // 7. Adapters. The policy checks are always present; a policy check that was not requested is not measured.
  const network = { semgrep: opts.network?.semgrep === true, osv: opts.network?.osv === true };
  const named = opts.adapters?.length ? opts.adapters : [...DEFAULT_ADAPTERS];
  const requested = [...new Set([...named, ...(network.semgrep ? ["semgrep"] : []), ...(network.osv ? ["dependency-cves"] : [])])];
  const byId = new Map<string, QualityAdapter>(ADAPTERS.map((a) => [a.id, a] as const));
  const runs: { id: string; adapter: QualityAdapter | null; result: AdapterRunResult; durationMs: number }[] = [];
  const stateBefore = await headState(repo.path);
  for (const id of requested) {
    const adapter = byId.get(id) ?? null;
    if (!adapter) {
      runs.push({
        id,
        adapter: null,
        durationMs: 0,
        result: { status: "not_measured", toolVersion: null, findings: [], filesMeasured: [], notes: ["Unknown adapter, or one that needs an owner decision (class C). Not run."] },
      });
      continue;
    }
    if (signal?.aborted) break;
    const t0 = Date.now();
    const ctx: AdapterContext = {
      cfg,
      repoId,
      repoPath: repo.path,
      branch: key,
      sha: commitSha,
      worktree,
      cleanHead,
      network,
      metrics: metrics.value ?? undefined,
      source: source ?? emptySource(key, commitSha, worktree, sourceError || "The source was not read."),
    };
    const result: AdapterRunResult = source
      ? await runAdapter(adapter, ctx, signal)
      : { status: "failed", toolVersion: null, findings: [], filesMeasured: [], notes: [notRead(adapter.id)] };
    runs.push({ id, adapter, result, durationMs: Date.now() - t0 });
    progress(id, result.status);
  }
  throwIfStopped(signal);

  // Class B scanners read the working folder at a later moment than the source read. If HEAD or the
  // worktree changed in between, their results may not match what was read: they are partial.
  const stateAfter = await headState(repo.path);
  if (stateBefore.head !== stateAfter.head || stateBefore.clean !== stateAfter.clean) {
    for (const r of runs) {
      if (r.adapter?.class !== "B" || r.result.status === "skipped") continue;
      if (r.result.status === "measured") r.result.status = "partial";
      r.result.filesMeasured = [];
      r.result.notes.push("HEAD or the worktree changed during the scan, so this result may not match the code that was read.");
    }
    reasons.push("HEAD or the worktree changed during the scan; working-folder checks are partial.");
  }

  // Policy checks that were not requested are recorded as not measured, so the gate says so.
  for (const id of POLICY_CHECKS) {
    if (!runs.some((r) => r.id === id)) {
      runs.push({
        id,
        adapter: null,
        durationMs: 0,
        result: { status: "not_measured", toolVersion: null, findings: [], filesMeasured: [], notes: ["Not requested for this scan. The policy requires it for a complete result."] },
      });
    }
  }

  // 8. Findings: identities and duplicate merging are pure; the reconcile and save are one serialised update.
  const drafts: FindingDraft[] = runs.flatMap((r) => r.result.findings);
  let findingsSection: Section<{ merged: number; counts: ReturnType<typeof reconcile> }>;
  let stored: Finding[] = [];
  let findingsOk = false;
  try {
    const built = buildFindings(drafts, createdAt);
    limits.push(...built.limits);
    const merged = mergeDuplicates(built.findings);
    limits.push(...merged.limits);
    const scan = {
      repoId,
      branch: key,
      at: createdAt,
      runs: runs.map((r): ScanRun => ({
        source: r.id,
        toolVersion: r.result.toolVersion,
        status: toRunStatus(r.result.status),
        filesMeasured: r.result.filesMeasured,
      })),
    };
    const out = await updateFindings(cfg.dataDir, repoId, key, (previous) => {
      const rec = reconcile(previous, merged.findings, scan);
      limits.push(...rec.limits);
      const next = { findings: scrubDeep(rec.findings, roots), result: { merged: merged.merged, counts: rec, findings: rec.findings } };
      // The store writes as soon as this returns, so this is the last moment a stop can save nothing.
      throwIfStopped(signal);
      return next;
    }, createdAt);
    stored = scrubDeep(out.findings, roots);
    findingsSection = { status: "measured", note: "Findings reconciled and saved.", durationMs: 0, value: { merged: out.merged, counts: out.counts } };
    findingsOk = true;
  } catch (e) {
    if (e instanceof ScanStoppedError) throw e;
    findingsSection = failed(e instanceof Error ? e.message : "Findings failed.");
  }
  progress("findings", findingsSection.status);

  // 9. Gate. Every policy check is required; a missing answer is never a pass.
  const gateChecks: GateCheck[] = runs.map((r) => ({
    check: r.id,
    status: r.result.status,
    unknownSeverity: r.result.findings.filter((f) => f.severity === "unknown").length,
    note: r.result.notes[0],
  }));
  if (!findingsOk) gateChecks.push({ check: "findings", status: "failed", note: findingsSection.note });
  const gate = evaluateGate({ findings: stored, checks: gateChecks });

  const counts = findingsSection.value?.counts;
  const findingsSummary: FindingsSummary = {
    total: stored.length,
    open: stored.filter((f) => f.status === "new" || f.status === "accepted").length,
    added: counts?.added ?? 0,
    stillPresent: counts?.stillPresent ?? 0,
    fixed: counts?.fixed ?? 0,
    reopened: counts?.reopened ?? 0,
    notChecked: counts?.notChecked ?? 0,
    folded: counts?.folded ?? 0,
    merged: findingsSection.value?.merged ?? 0,
  };

  if (limits.length > 0) reasons.push(`${limits.length} text or list limit(s) were applied to findings.`);
  const snapshot: QualitySnapshot = scrubDeep({
    id: snapshotId(createdAt, 0),
    repoId,
    branch: key,
    commitSha,
    worktree,
    createdAt,
    profile,
    metrics,
    packages,
    coverage,
    trajectory,
    adapters: runs.map((r) => ({
      id: r.id,
      class: r.adapter?.class ?? null,
      network: r.adapter?.network ?? false,
      status: r.result.status,
      toolVersion: r.result.toolVersion,
      filesMeasured: r.result.filesMeasured.length,
      findings: r.result.findings.length,
      notes: r.result.notes,
      durationMs: r.durationMs,
    })),
    findings: findingsSummary,
    gate,
    truncated: truncated || limits.length > 0,
    reasons,
    limits,
    timings: {
      totalMs: Date.now() - started,
      gitCalls: source?.timings.gitCalls ?? 0,
      listMs: source?.timings.listMs ?? 0,
      readMs: source?.timings.readMs ?? 0,
    },
  }, roots);

  // When the findings were written, the history follows even if a stop arrived since. When they were
  // not, the history is the first write, so a stop is still honoured immediately before it.
  try {
    await appendSnapshot(cfg.dataDir, snapshot, findingsOk ? undefined : () => throwIfStopped(signal));
  } catch (e) {
    if (e instanceof ScanStoppedError) throw e;
    const why = e instanceof Error ? e.message : "unknown error";
    throw new ScanSaveError(findingsOk
      ? `The findings were saved, but the scan history could not be saved: ${why}`
      : `The scan history could not be saved: ${why}`);
  }
  progress("saved", "measured");
  return { snapshot, findings: stored };
}

/** HEAD is the requested commit and the worktree is clean, read now. */
async function isCleanHeadNow(repoPath: string, sha: string): Promise<boolean> {
  const s = await headState(repoPath);
  return s.head === sha && s.clean;
}
