// SPIL REO — One findings model for code quality checks (plan phase 1E).
// Pure: no filesystem, process, network or model. A finding is a claim made by a tool or a model.
// A defect is filed by a person in defects/store.ts. Nothing here creates a defect.

import { createHash } from "node:crypto";
import type { UnifiedReviewFinding } from "../review/branch-review.ts";

// ---- Named limits. Text over a limit is cut and reported in `limits`, never dropped silently. ----

/** Titles are one-line labels. Longer text means a tool put a whole message in the title. */
export const TITLE_MAX = 300;
/** Descriptions are stored with every finding; this keeps saved scans bounded. */
export const DESCRIPTION_MAX = 4_000;
/** Code evidence is a snippet. Fingerprints hash the same capped text, so identity stays bounded. */
export const EVIDENCE_MAX = 2_000;
/** A recommendation is a short fix hint, not a patch. */
export const RECOMMENDATION_MAX = 2_000;
/** Repo paths are short. Anything longer is not a path. */
export const PATH_MAX = 500;
/** Rule and advisory ids are short tokens such as "CVE-2024-1234" or "semgrep.rule.id". */
export const RULE_ID_MAX = 200;
/** A source is a tool or model name. */
export const SOURCE_MAX = 80;
/** A tool version string such as "1.2.3" or a commit id. */
export const VERSION_MAX = 80;
/** A repo id is a short name from local config. */
export const REPO_ID_MAX = 120;
/** A branch name. Long names are not usual; the cap keeps stored records bounded. */
export const BRANCH_MAX = 200;
/** A reason is one or two sentences a person writes when they reject, suppress or mark a false positive. */
export const REASON_MAX = 500;
/**
 * Contributors kept on one merged finding: its primary plus up to 10 other sources. Past this the
 * set is cut, reported, and the finding is flagged contributorsCapped and never fixed automatically,
 * because the identity of a dropped contributor is no longer known to the finding.
 */
export const CONTRIBUTORS_MAX = 11;
/** alsoReportedBy is derived from contributors (all sources but the primary's), so it cannot exceed this. */
export const ALSO_REPORTED_MAX = CONTRIBUTORS_MAX - 1;
/**
 * Findings per scan or merge. Above this the set is refused, not cut: a partial comparison
 * could mark findings "fixed" that were only left out.
 */
export const FINDINGS_PER_SET_MAX = 10_000;
/** Runs per scan. Runs past this are ignored, so their findings become not checked, never fixed. */
export const RUNS_PER_SCAN_MAX = 50;
/**
 * Files one run may list as measured. Files past this are not counted as measured, so findings
 * in them are not checked, never fixed.
 */
export const FILES_MEASURED_PER_RUN_MAX = 20_000;

export type FindingCategory = "bug" | "security" | "maintainability" | "performance" | "architecture" | "testing" | "dependency";
export type FindingSeverity = "critical" | "high" | "medium" | "low" | "info" | "unknown";
export type FindingStatus = "new" | "accepted" | "fixed" | "rejected" | "false_positive" | "suppressed";
/** Statuses a person may set. "fixed" is left out: only a measured scan can set it. */
export type SettableStatus = Exclude<FindingStatus, "fixed">;
export type FindingSourceKind = "tool" | "model";
export type ScanRunStatus = "measured" | "partial" | "failed" | "skipped";

/** One source's claim that makes up a finding. A merged finding has one per source. */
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
  /** Branch the scan read. Findings of another branch are never compared with this scan. Not part of the fingerprint. */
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
  /** Other sources that agree. Derived from contributors. */
  alsoReportedBy: string[];
  /** Every source claim behind this finding, primary first. Matching uses any of their fingerprints. */
  contributors: FindingContributor[];
  /** True when contributors were cut at CONTRIBUTORS_MAX. Such a finding is never fixed automatically. */
  contributorsCapped: boolean;
  firstSeen: string;
  lastSeen: string;
  statusReason: string | null;
  /**
   * When the status last changed (ISO time). Not in the plan's field list: a status change
   * needs a time, and lastSeen would be the wrong one.
   */
  statusAt: string | null;
}

/** What a tool or model reported, before identity is assigned. Build with buildFindings. */
export type FindingDraft = Omit<
  Finding,
  | "id"
  | "fingerprint"
  | "status"
  | "reopened"
  | "alsoReportedBy"
  | "contributors"
  | "contributorsCapped"
  | "firstSeen"
  | "lastSeen"
  | "statusReason"
  | "statusAt"
>;

/** One place where text or a list was cut to a named limit. */
export interface LimitHit {
  where: string;
  field: string;
  max: number;
  length: number;
}

export interface FingerprintInput {
  repoId: string;
  source: string;
  ruleId: string | null;
  title: string;
  file: string | null;
  evidence: string | null;
}

/** One check a scan ran. Only a measured run can prove that a finding is gone. */
export interface ScanRun {
  source: string;
  toolVersion: string | null;
  status: ScanRunStatus;
  /** Repo paths the run actually read. Paths are compared after normalising separators. */
  filesMeasured: string[];
}

export interface ScanInfo {
  /** The repo and branch this scan covered. Findings of any other repo or branch are left alone. */
  repoId: string;
  branch: string;
  at: string;
  runs: ScanRun[];
  /**
   * Repo paths known to have been deleted in this scan. A tool finding only in these files is
   * fixed with the reason "file removed". A file that is merely not measured is not deleted.
   */
  deletedFiles?: string[];
}

export interface BuildResult {
  findings: Finding[];
  limits: LimitHit[];
}

export interface MergeResult {
  findings: Finding[];
  /** Number of findings folded into another one. */
  merged: number;
  limits: LimitHit[];
}

export interface ReconcileResult {
  findings: Finding[];
  /** New in this scan. */
  added: number;
  /** Seen in the previous scan and again now, with no change in status. */
  stillPresent: number;
  /** Newly marked fixed in this scan. */
  fixed: number;
  /** Fixed before and seen again now; now "new" with reopened=true. */
  reopened: number;
  /** Absent or ambiguous, but no measured run can prove it is gone. Left unchanged. */
  notChecked: number;
  /** Earlier findings folded into a survivor because a later scan merged them. */
  folded: number;
  limits: LimitHit[];
}

export interface ReviewAdapterContext {
  repoId: string;
  branch: string;
  sourceKind: FindingSourceKind;
  /** Tool version, or null for a model. */
  toolVersion: string | null;
}

const SEVERITY_RANK: Record<FindingSeverity, number> = {
  critical: 5,
  high: 4,
  medium: 3,
  low: 2,
  info: 1,
  unknown: 0,
};

/** Statuses a person keeps when a finding is absent. A finding with one of these is never marked fixed. */
const KEPT_WHEN_ABSENT: ReadonlySet<FindingStatus> = new Set<FindingStatus>(["rejected", "false_positive", "suppressed"]);

/** Statuses that need a reason. */
const NEEDS_REASON: ReadonlySet<SettableStatus> = new Set<SettableStatus>(["rejected", "false_positive", "suppressed"]);

const CATEGORY_FROM_REVIEW: Record<UnifiedReviewFinding["category"], FindingCategory> = {
  bug: "bug",
  security: "security",
  architecture: "architecture",
  performance: "performance",
  maintainability: "maintainability",
  style: "maintainability",
};

const ADVISORY_ID = /\b(CVE-\d{4}-\d{4,}|GHSA(?:-[23456789cfghjmpqrvwx]{4}){3})\b/i;
const PACKAGE_AT_VERSION = /(@?[a-z0-9][\w.-]*(?:\/[\w.-]+)?)@\d/i;

function squash(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/** Repo path with forward slashes and no leading "./" or "/". Case is kept. */
function normPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^(\.\/)+/, "").replace(/^\/+/, "").trim();
}

/** Source names are compared without case or extra spaces. */
function sourceKey(s: string): string {
  return squash(s).toLowerCase();
}

function versionKey(v: string | null): string | null {
  if (v === null) return null;
  const t = v.trim();
  return t ? t : null;
}

function idOf(fingerprint: string): string {
  return `fnd-${fingerprint.slice(0, 16)}`;
}

function assertSetSize(n: number, what: string): void {
  if (n > FINDINGS_PER_SET_MAX) {
    throw new RangeError(
      `${what} has ${n} findings; the limit is ${FINDINGS_PER_SET_MAX}. The set is refused, not cut, because a partial comparison could mark findings fixed wrongly.`,
    );
  }
}

function assertTime(at: string, what: string): void {
  if (Number.isNaN(Date.parse(at))) throw new RangeError(`${what} must be an ISO time.`);
}

function clip(value: string, max: number, where: string, field: string, limits: LimitHit[]): string {
  if (value.length <= max) return value;
  limits.push({ where, field, max, length: value.length });
  return value.slice(0, max);
}

function optionalText(value: string | null, max: number, where: string, field: string, limits: LimitHit[]): string | null {
  if (value === null) return null;
  const t = value.trim();
  if (!t) return null;
  return clip(t, max, where, field, limits);
}

/**
 * Identity of a finding. Hashes repo, source, rule id (or the normalised title when there is no
 * rule), normalised path and normalised code/evidence. The line number is not part of it, so code
 * that moves within a file keeps its identity. Tool version is not part of it either, so a tool
 * upgrade does not look like a new finding. `ordinal` tells apart identical occurrences in one
 * file; see buildFindings.
 */
export function fingerprintOf(input: FingerprintInput, ordinal = 0): string {
  if (!Number.isInteger(ordinal) || ordinal < 0) throw new RangeError("ordinal must be a whole number from 0.");
  const rule = input.ruleId && squash(input.ruleId) ? `rule:${squash(input.ruleId).toLowerCase()}` : `title:${squash(input.title).toLowerCase()}`;
  const parts = [
    `repo:${squash(input.repoId).toLowerCase()}`,
    `source:${sourceKey(input.source)}`,
    rule,
    `file:${normPath(input.file ?? "")}`,
    `evidence:${squash(input.evidence ?? "")}`,
    `ordinal:${ordinal}`,
  ];
  return createHash("sha256").update(parts.join("\u001f")).digest("hex");
}

/** Identity without the ordinal. Findings with the same value are identical occurrences. */
function occurrenceKeyOf(f: Finding): string {
  return fingerprintOf({ repoId: f.repoId, source: f.source, ruleId: f.ruleId, title: f.title, file: f.file, evidence: f.evidence });
}

/**
 * Turns drafts from one scan into findings with identities.
 * Identical occurrences (same repo, source, rule, file and evidence) get ordinals 0, 1, 2... in the
 * order given. Limit: the ordinal follows list order, not line order. If an earlier identical
 * occurrence is removed, the later ones shift to a lower ordinal and take the old identity;
 * reconcile guards against a human status sliding across in that case. Tools should emit findings
 * in a stable order. Text over a named limit is cut and listed in `limits`.
 */
export function buildFindings(drafts: readonly FindingDraft[], at: string): BuildResult {
  assertSetSize(drafts.length, "Scan");
  assertTime(at, "at");
  const limits: LimitHit[] = [];
  const ordinals = new Map<string, number>();
  const findings: Finding[] = [];

  drafts.forEach((d, i) => {
    const where = `draft ${i + 1}`;
    const repoId = clip(d.repoId.trim(), REPO_ID_MAX, where, "repoId", limits);
    const branch = clip(d.branch.trim(), BRANCH_MAX, where, "branch", limits);
    const source = clip(d.source.trim(), SOURCE_MAX, where, "source", limits);
    const title = clip(squash(d.title), TITLE_MAX, where, "title", limits);
    if (!repoId || !branch || !source || !title) throw new Error(`${where}: a finding needs a repo, a branch, a source and a title.`);

    const toolVersion = optionalText(d.toolVersion, VERSION_MAX, where, "toolVersion", limits);
    const ruleId = optionalText(d.ruleId, RULE_ID_MAX, where, "ruleId", limits);
    const file = optionalText(d.file === null ? null : normPath(d.file), PATH_MAX, where, "file", limits);
    const evidence = optionalText(d.evidence, EVIDENCE_MAX, where, "evidence", limits);
    const recommendation = optionalText(d.recommendation, RECOMMENDATION_MAX, where, "recommendation", limits);
    const description = clip(d.description.trim(), DESCRIPTION_MAX, where, "description", limits);

    const identity = { repoId, source, ruleId, title, file, evidence };
    const baseKey = fingerprintOf(identity);
    const ordinal = ordinals.get(baseKey) ?? 0;
    ordinals.set(baseKey, ordinal + 1);
    const fingerprint = fingerprintOf(identity, ordinal);

    const confidence = d.confidence !== null && Number.isFinite(d.confidence) && d.confidence >= 0 && d.confidence <= 1 ? d.confidence : null;
    const line = d.line !== null && Number.isInteger(d.line) && d.line >= 1 ? d.line : null;
    const endLine = d.endLine !== null && Number.isInteger(d.endLine) && d.endLine >= 1 ? d.endLine : null;

    findings.push({
      id: idOf(fingerprint),
      fingerprint,
      repoId,
      branch,
      source,
      sourceKind: d.sourceKind,
      toolVersion,
      ruleId,
      category: d.category,
      severity: d.severity,
      confidence,
      title,
      description,
      file,
      line,
      endLine,
      evidence,
      recommendation,
      status: "new",
      reopened: false,
      alsoReportedBy: [],
      contributors: [{ source, sourceKind: d.sourceKind, toolVersion, file, fingerprint }],
      contributorsCapped: false,
      firstSeen: at,
      lastSeen: at,
      statusReason: null,
      statusAt: null,
    });
  });

  return { findings, limits };
}

/**
 * Maps one review finding (branch-review.ts) to a draft. Pure type mapping: call buildFindings
 * on the list of drafts to get identities. The caller says whether the source is a tool or a
 * model; the adapter does not guess from the engine name.
 */
export function fromReviewFinding(f: UnifiedReviewFinding, ctx: ReviewAdapterContext): FindingDraft {
  return {
    repoId: ctx.repoId,
    branch: ctx.branch,
    source: f.sourceEngine,
    sourceKind: ctx.sourceKind,
    toolVersion: ctx.toolVersion,
    ruleId: f.ruleId ?? null,
    category: CATEGORY_FROM_REVIEW[f.category],
    severity: f.severity,
    confidence: f.confidence ?? null,
    title: f.title,
    description: f.why ? `${f.message}\n\nWhy: ${f.why}` : f.message,
    file: f.file || null,
    line: f.line ?? null,
    endLine: f.endLine ?? null,
    evidence: f.codeSnippet ?? null,
    recommendation: f.suggestion ?? null,
  };
}

/** Advisory id and package from a dependency finding, or null when either is missing. */
function advisoryKey(f: Finding): string | null {
  const idText = [f.ruleId ?? "", f.title, f.description].find((t) => ADVISORY_ID.test(t));
  const pkgText = [f.title, f.description].find((t) => PACKAGE_AT_VERSION.test(t));
  if (!idText || !pkgText) return null;
  const id = ADVISORY_ID.exec(idText)?.[1]?.toUpperCase();
  const pkg = PACKAGE_AT_VERSION.exec(pkgText)?.[1]?.toLowerCase();
  return id && pkg ? `adv|${id}|${pkg}` : null;
}

/** Strong evidence that two findings are the same problem. Nearby lines are not evidence. */
function strongKeys(f: Finding): string[] {
  const scope = `${f.repoId}|${f.branch}|`;
  const keys: string[] = [];
  const adv = advisoryKey(f);
  if (adv) keys.push(scope + adv);
  if (f.file !== null && f.line !== null) {
    keys.push(`${scope}loc|${normPath(f.file)}|${f.line}|${f.category}|${squash(f.title).toLowerCase()}`);
  }
  return keys;
}

/** Tool findings rank above model findings; within each, higher severity ranks higher. */
function rankOf(f: Finding): number {
  return (f.sourceKind === "tool" ? 10 : 0) + SEVERITY_RANK[f.severity];
}

/**
 * Joins contributor lists: first list first, no repeats by fingerprint, cut at CONTRIBUTORS_MAX
 * (reported). alsoReportedBy is derived: the sources other than the primary's.
 */
function combineContributors(
  lists: FindingContributor[][],
  carriedCapped: boolean,
  primarySource: string,
  where: string,
  limits: LimitHit[],
): Pick<Finding, "contributors" | "contributorsCapped" | "alsoReportedBy"> {
  const seen = new Set<string>();
  const contributors: FindingContributor[] = [];
  let total = 0;
  for (const list of lists) {
    for (const c of list) {
      if (seen.has(c.fingerprint)) continue;
      seen.add(c.fingerprint);
      total++;
      if (contributors.length < CONTRIBUTORS_MAX) contributors.push(c);
    }
  }
  if (total > CONTRIBUTORS_MAX) limits.push({ where, field: "contributors", max: CONTRIBUTORS_MAX, length: total });
  const primaryKey = sourceKey(primarySource);
  const others = new Map<string, string>();
  for (const c of contributors) {
    const k = sourceKey(c.source);
    if (k !== primaryKey && !others.has(k)) others.set(k, c.source);
  }
  const alsoReportedBy = [...others.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, v]) => v)
    .slice(0, ALSO_REPORTED_MAX);
  return { contributors, contributorsCapped: carriedCapped || total > CONTRIBUTORS_MAX, alsoReportedBy };
}

/**
 * Merges findings from different sources that are the same problem. Merge only on strong evidence:
 * the same advisory id and package, or the same file, line, category and normalised title. Two
 * findings from one source are never merged. The merged finding keeps the primary's id and
 * fingerprint and lists every contributor. The primary is the highest-ranked finding, and a tool
 * beats a model, so a model finding never raises a tool finding's severity. Inputs are not changed.
 */
export function mergeDuplicates(findings: readonly Finding[]): MergeResult {
  assertSetSize(findings.length, "Merge");
  const limits: LimitHit[] = [];
  const groups: number[][] = [];
  const groupSources: Array<Set<string>> = [];
  const groupKeys: Array<Set<string>> = [];
  const groupsByKey = new Map<string, number[]>();

  findings.forEach((f, i) => {
    const src = sourceKey(f.source);
    const keys = strongKeys(f);
    let target = -1;
    for (const k of keys) {
      for (const g of groupsByKey.get(k) ?? []) {
        if (!groupSources[g]!.has(src)) {
          target = g;
          break;
        }
      }
      if (target >= 0) break;
    }
    if (target < 0) {
      target = groups.length;
      groups.push([]);
      groupSources.push(new Set<string>());
      groupKeys.push(new Set<string>());
    }
    groups[target]!.push(i);
    groupSources[target]!.add(src);
    for (const k of keys) {
      if (groupKeys[target]!.has(k)) continue;
      groupKeys[target]!.add(k);
      const list = groupsByKey.get(k) ?? [];
      list.push(target);
      groupsByKey.set(k, list);
    }
  });

  const out: Finding[] = [];
  let merged = 0;
  for (const members of groups) {
    if (members.length === 1) {
      out.push(findings[members[0]!]!);
      continue;
    }
    const list = members.map((i) => findings[i]!);
    let primaryAt = 0;
    for (let j = 1; j < list.length; j++) {
      if (rankOf(list[j]!) > rankOf(list[primaryAt]!)) primaryAt = j;
    }
    const primary = list[primaryAt]!;
    const others = list.filter((_, j) => j !== primaryAt);
    const combined = combineContributors(
      [primary.contributors, ...others.map((m) => m.contributors)],
      list.some((m) => m.contributorsCapped),
      primary.source,
      `finding ${primary.id}`,
      limits,
    );
    merged += list.length - 1;
    out.push({
      ...primary,
      ...combined,
      firstSeen: list.map((m) => m.firstSeen).reduce((a, b) => (a < b ? a : b)),
      lastSeen: list.map((m) => m.lastSeen).reduce((a, b) => (a > b ? a : b)),
    });
  }
  return { findings: out, merged, limits };
}

function indexByFingerprint(list: readonly Finding[], what: string): void {
  const seen = new Set<string>();
  for (const f of list) {
    if (seen.has(f.fingerprint)) {
      throw new Error(`${what} has two findings with fingerprint ${f.fingerprint}. buildFindings gives each occurrence its own fingerprint.`);
    }
    seen.add(f.fingerprint);
  }
}

/** Every fingerprint a finding answers to: its own and each contributor's. */
function fingerprintsOf(f: Finding): string[] {
  return [f.fingerprint, ...f.contributors.map((c) => c.fingerprint)];
}

interface CheckedRun {
  source: string;
  toolVersion: string | null;
  status: ScanRunStatus;
  files: Set<string>;
}

function readRuns(runs: readonly ScanRun[], limits: LimitHit[]): CheckedRun[] {
  if (runs.length > RUNS_PER_SCAN_MAX) {
    limits.push({ where: "scan", field: "runs", max: RUNS_PER_SCAN_MAX, length: runs.length });
  }
  return runs.slice(0, RUNS_PER_SCAN_MAX).map((r, i) => {
    if (r.filesMeasured.length > FILES_MEASURED_PER_RUN_MAX) {
      limits.push({ where: `run ${i + 1} (${r.source})`, field: "filesMeasured", max: FILES_MEASURED_PER_RUN_MAX, length: r.filesMeasured.length });
    }
    return {
      source: sourceKey(r.source),
      toolVersion: versionKey(r.toolVersion),
      status: r.status,
      files: new Set(r.filesMeasured.slice(0, FILES_MEASURED_PER_RUN_MAX).map(normPath)),
    };
  });
}

/** One contributor is proven gone: a tool, with a version, and a measured run of it read its file. */
function contributorProvenAbsent(c: FindingContributor, runs: readonly CheckedRun[]): boolean {
  if (c.sourceKind !== "tool") return false;
  const version = versionKey(c.toolVersion);
  if (version === null) return false;
  const file = c.file === null ? null : normPath(c.file);
  const source = sourceKey(c.source);
  // Any run of this source that is not a measured run of this version could have covered the file,
  // so it blocks the fix. Conservative on purpose: a failed or skipped run is not silence.
  const ofSource = runs.filter((r) => r.source === source);
  if (ofSource.some((r) => r.status !== "measured" || r.toolVersion !== version)) return false;
  return ofSource.some((r) => file === null || r.files.has(file));
}

/**
 * A finding is proven gone only when every contributor is proven gone. A model's silence proves
 * nothing, and a capped finding has lost some contributors, so neither is ever fixed here.
 */
function provenAbsent(p: Finding, runs: readonly CheckedRun[]): boolean {
  if (p.contributorsCapped || p.contributors.length === 0) return false;
  return p.contributors.every((c) => contributorProvenAbsent(c, runs));
}

/** Every contributor is a tool whose file was deleted in this scan. */
function goneWithDeletedFile(p: Finding, deleted: ReadonlySet<string>): boolean {
  if (p.contributorsCapped || p.contributors.length === 0 || deleted.size === 0) return false;
  return p.contributors.every((c) => c.sourceKind === "tool" && c.file !== null && deleted.has(normPath(c.file)));
}

/**
 * Deleted files that stay deleted. A file that a run measured, or that still has a current finding,
 * is contradictory: it is treated as not deleted and reported in limits (field "deletedFiles",
 * max 0, length 1 mark a contradiction rather than a cap).
 */
function deletedFilesFor(scan: ScanInfo, runs: readonly CheckedRun[], current: readonly Finding[], limits: LimitHit[]): Set<string> {
  const currentFiles = new Set<string>();
  for (const c of current) {
    if (c.file !== null) currentFiles.add(normPath(c.file));
    for (const k of c.contributors) if (k.file !== null) currentFiles.add(normPath(k.file));
  }
  const out = new Set<string>();
  for (const raw of scan.deletedFiles ?? []) {
    const f = normPath(raw);
    if (!f) continue;
    const why: string[] = [];
    if (runs.some((r) => r.files.has(f))) why.push("measured by a run");
    if (currentFiles.has(f)) why.push("still has a current finding");
    if (why.length) limits.push({ where: `deleted file ${f}: ${why.join(" and ")}`, field: "deletedFiles", max: 0, length: 1 });
    else out.add(f);
  }
  return out;
}

/** Source, rule and file: the key used to pair a changed finding and to refuse a fix when a look-alike is still there. */
function pairKeyOf(f: Finding): string {
  return `${f.repoId.toLowerCase()}|${sourceKey(f.source)}|${f.ruleId ?? ""}|${f.file ?? ""}`;
}

/** Can be paired by evidence: one source, a rule id, not capped. */
function pairable(f: Finding): boolean {
  return f.ruleId !== null && f.contributors.length === 1 && !f.contributorsCapped;
}

/** The finding as current, keeping the previous identity and history. Used for fingerprint matches. */
function resume(p: Finding, c: Finding, extras: readonly Finding[], at: string, limits: LimitHit[]): Finding {
  const combined = combineContributors(
    [c.contributors, ...extras.map((x) => x.contributors), p.contributors],
    p.contributorsCapped || c.contributorsCapped || extras.some((x) => x.contributorsCapped),
    c.source,
    `finding ${p.id}`,
    limits,
  );
  return {
    ...c,
    ...combined,
    id: p.id,
    reopened: p.reopened,
    status: p.status,
    statusReason: p.statusReason,
    statusAt: p.statusAt,
    firstSeen: p.firstSeen,
    lastSeen: at,
  };
}

/**
 * Compares this scan with the previous one.
 * - Matching: a current finding matches a previous one when they share any fingerprint, its own or a
 *   contributor's. Then, among the still-unmatched, a single previous and a single current with the
 *   same repo, source, rule and file, both with one contributor, are taken as the same finding after
 *   an evidence edit. The new fingerprint and evidence are kept; id, firstSeen and human status
 *   carry over, except that rejected, false_positive and suppressed are reset to "new" with the old
 *   decision written in statusReason.
 * - Matched: stillPresent. A fixed finding seen again reopens as "new" with reopened=true.
 *   A human status (accepted, rejected, false_positive, suppressed) is kept.
 * - Only in the current scan: added.
 * - Only in the previous scan: marked "fixed" only when every contributor is a tool proven absent by
 *   a measured run of the same source and tool version (both non-null) that read its file, or when
 *   its file was deleted in this scan (reason "file removed"). Otherwise it is left unchanged and
 *   counted notChecked. Rejected, false_positive and suppressed findings stay as they are when absent.
 * - A look-alike still in the current scan (same source, rule and file) blocks a fix: notChecked.
 * - When identical occurrences in one file change in number and their statuses differ, survivors
 *   are set to "new" with an explanation and the missing ones are notChecked.
 * Inputs are not changed.
 */
export function reconcile(previous: readonly Finding[], current: readonly Finding[], scan: ScanInfo): ReconcileResult {
  assertSetSize(previous.length, "Previous scan");
  assertSetSize(current.length, "Current scan");
  assertTime(scan.at, "scan.at");
  const limits: LimitHit[] = [];
  const runs = readRuns(scan.runs, limits);
  const inScope = (f: Finding): boolean => f.repoId === scan.repoId && f.branch === scan.branch;
  const scoped = previous.map(inScope);
  for (const c of current) {
    if (!inScope(c)) {
      throw new Error(`Current finding ${c.id} is from ${c.repoId}@${c.branch}, another repo or branch than this scan (${scan.repoId}@${scan.branch}).`);
    }
  }
  indexByFingerprint(previous.filter(inScope), "Previous scan");
  indexByFingerprint(current, "Current scan");
  const deleted = deletedFilesFor(scan, runs, current, limits);

  // 1. Link previous and current findings that share any fingerprint, into components.
  const np = previous.length;
  const parent = Array.from({ length: np + current.length }, (_, i) => i);
  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r]!;
    let y = x;
    while (parent[y] !== r) {
      const next = parent[y]!;
      parent[y] = r;
      y = next;
    }
    return r;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  };
  const firstNodeByFp = new Map<string, number>();
  const link = (fp: string, node: number): void => {
    const other = firstNodeByFp.get(fp);
    if (other === undefined) firstNodeByFp.set(fp, node);
    else union(other, node);
  };
  previous.forEach((p, i) => {
    if (scoped[i]) fingerprintsOf(p).forEach((fp) => link(fp, i));
  });
  current.forEach((c, j) => fingerprintsOf(c).forEach((fp) => link(fp, np + j)));

  const components = new Map<number, { prev: number[]; cur: number[] }>();
  for (let node = 0; node < parent.length; node++) {
    const root = find(node);
    let comp = components.get(root);
    if (!comp) {
      comp = { prev: [], cur: [] };
      components.set(root, comp);
    }
    if (node >= np) comp.cur.push(node - np);
    else if (scoped[node]) comp.prev.push(node);
  }

  const matchOf = new Array<number | null>(np).fill(null);
  const evidencePair = new Set<number>();
  const folded = new Set<number>();
  /** Current pieces that match the same previous finding beyond the first: folded into its contributors, never added. */
  const extrasOf = new Map<number, number[]>();
  const survivorGroup = new Map<number, number[]>();
  const unmatchedPrev: number[] = [];
  const unmatchedCur = new Set<number>();
  for (const comp of components.values()) {
    if (comp.prev.length && comp.cur.length) {
      const survivor = comp.prev[0]!;
      matchOf[survivor] = comp.cur[0]!;
      survivorGroup.set(survivor, comp.prev);
      for (const extra of comp.prev.slice(1)) folded.add(extra);
      if (comp.cur.length > 1) extrasOf.set(survivor, comp.cur.slice(1));
    } else if (comp.prev.length) {
      unmatchedPrev.push(...comp.prev);
    } else {
      for (const j of comp.cur) unmatchedCur.add(j);
    }
  }

  // 2. Evidence edit: one unmatched previous and one unmatched current with the same key.
  const prevByKey = new Map<string, number[]>();
  for (const i of unmatchedPrev) {
    const k = pairKeyOf(previous[i]!);
    prevByKey.set(k, [...(prevByKey.get(k) ?? []), i]);
  }
  const curByKey = new Map<string, number[]>();
  for (const j of unmatchedCur) {
    const k = pairKeyOf(current[j]!);
    curByKey.set(k, [...(curByKey.get(k) ?? []), j]);
  }
  for (const [k, ps] of prevByKey) {
    const cs = curByKey.get(k);
    if (ps.length !== 1 || !cs || cs.length !== 1) continue;
    const i = ps[0]!;
    const j = cs[0]!;
    if (!pairable(previous[i]!) || !pairable(current[j]!)) continue;
    matchOf[i] = j;
    evidencePair.add(i);
    unmatchedCur.delete(j);
  }
  const stillUnmatchedPrev = new Set(unmatchedPrev.filter((i) => matchOf[i] === null));
  const leftoverCurKeys = new Set([...unmatchedCur].map((j) => pairKeyOf(current[j]!)));

  // 3. Identical occurrences that changed in number while their statuses differ.
  const prevByOccurrence = new Map<string, number[]>();
  previous.forEach((p, i) => {
    if (!scoped[i]) return;
    const k = occurrenceKeyOf(p);
    prevByOccurrence.set(k, [...(prevByOccurrence.get(k) ?? []), i]);
  });
  const curCountByOccurrence = new Map<string, number>();
  for (const c of current) {
    const k = occurrenceKeyOf(c);
    curCountByOccurrence.set(k, (curCountByOccurrence.get(k) ?? 0) + 1);
  }
  const ambiguous = new Map<string, string>();
  for (const [k, idxs] of prevByOccurrence) {
    const nNow = curCountByOccurrence.get(k) ?? 0;
    if (nNow === 0 || nNow === idxs.length) continue;
    const statuses = [...new Set(idxs.map((i) => previous[i]!.status))];
    if (statuses.length < 2) continue;
    ambiguous.set(
      k,
      `Occurrences of this finding in one file changed from ${idxs.length} to ${nNow}; earlier statuses (${statuses.join(", ")}) may belong to a different occurrence. Decide again.`,
    );
  }

  // 4. Build the result, in previous order, then the added findings.
  const out: Finding[] = [];
  let stillPresent = 0;
  let fixed = 0;
  let reopened = 0;
  let notChecked = 0;
  for (let i = 0; i < np; i++) {
    const p = previous[i]!;
    if (!scoped[i]) {
      out.push(p);
      continue;
    }
    if (folded.has(i)) continue;
    const j = matchOf[i] ?? null;
    const extras = (extrasOf.get(i) ?? []).map((k) => current[k]!);
    const occurrence = occurrenceKeyOf(p);
    if (j !== null) {
      const c = current[j]!;
      let next: Finding;
      if (evidencePair.has(i)) {
        const carried = p.status;
        if (carried === "fixed") {
          reopened++;
          next = { ...c, id: p.id, status: "new", reopened: true, firstSeen: p.firstSeen, lastSeen: scan.at, statusReason: null, statusAt: null, contributors: c.contributors, contributorsCapped: c.contributorsCapped };
        } else if (KEPT_WHEN_ABSENT.has(carried)) {
          stillPresent++;
          next = {
            ...c,
            id: p.id,
            status: "new",
            reopened: p.reopened,
            firstSeen: p.firstSeen,
            lastSeen: scan.at,
            statusReason: `Was ${carried}${p.statusReason ? `: ${p.statusReason}` : ""}. The code around it changed, so this may be a new problem; the earlier decision was not carried over.`,
            statusAt: scan.at,
          };
        } else {
          stillPresent++;
          next = {
            ...c,
            id: p.id,
            status: carried,
            reopened: p.reopened,
            firstSeen: p.firstSeen,
            lastSeen: scan.at,
            statusReason: p.statusReason,
            statusAt: p.statusAt,
          };
        }
      } else if (p.status === "fixed") {
        reopened++;
        next = { ...resume(p, c, extras, scan.at, limits), status: "new", reopened: true, statusReason: null, statusAt: null };
      } else {
        stillPresent++;
        next = { ...resume(p, c, extras, scan.at, limits) };
      }
      const group = survivorGroup.get(i);
      if (group && group.length > 1) {
        const statuses = [...new Set(group.map((k) => previous[k]!.status))];
        if (statuses.length > 1) {
          next = {
            ...next,
            status: "new",
            statusReason: `Merged with earlier findings that had different statuses (${statuses.join(", ")}); decide again.`,
            statusAt: scan.at,
          };
        }
      }
      const why = ambiguous.get(occurrence);
      if (why !== undefined) next = { ...next, status: "new", statusReason: why, statusAt: scan.at };
      out.push(next);
      continue;
    }

    if (stillUnmatchedPrev.has(i)) {
      if (ambiguous.has(occurrence)) {
        notChecked++;
        out.push(p);
        continue;
      }
      if (p.status === "fixed" || KEPT_WHEN_ABSENT.has(p.status)) {
        out.push(p);
        continue;
      }
      if (leftoverCurKeys.has(pairKeyOf(p))) {
        notChecked++;
        out.push(p);
        continue;
      }
      if (goneWithDeletedFile(p, deleted)) {
        fixed++;
        out.push({ ...p, status: "fixed", statusReason: "file removed", statusAt: scan.at });
        continue;
      }
      if (provenAbsent(p, runs)) {
        fixed++;
        out.push({ ...p, status: "fixed", statusReason: null, statusAt: scan.at });
        continue;
      }
      notChecked++;
      out.push(p);
    }
  }

  let added = 0;
  for (const j of [...unmatchedCur].sort((a, b) => a - b)) {
    added++;
    out.push({ ...current[j]!, status: "new", reopened: false, firstSeen: scan.at, lastSeen: scan.at, statusReason: null, statusAt: null });
  }

  return { findings: out, added, stillPresent, fixed, reopened, notChecked, folded: folded.size, limits };
}

/**
 * Sets a status a person chose. Rejected, false_positive and suppressed need a reason.
 * "fixed" is refused: only reconcile sets it, from a measured scan. Setting a status clears
 * reopened. Returns a new finding.
 */
export function setStatus(finding: Finding, status: SettableStatus, reason: string | null, at: string): Finding {
  if ((status as FindingStatus) === "fixed") {
    throw new Error('A finding becomes "fixed" only when a later scan measures it. People cannot set it.');
  }
  assertTime(at, "at");
  const text = reason === null ? "" : reason.trim();
  if (NEEDS_REASON.has(status) && !text) throw new Error(`Status "${status}" needs a reason.`);
  if (text.length > REASON_MAX) {
    throw new RangeError(`The reason is ${text.length} characters; the limit is ${REASON_MAX}. Shorten it.`);
  }
  return { ...finding, status, reopened: false, statusReason: text ? text : null, statusAt: at };
}
