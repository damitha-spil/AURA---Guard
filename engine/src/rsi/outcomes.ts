// SPIL REO — RSI R1: Outcome Telemetry Store & Failure Clustering.
// Persists bounded, secret-masked review/QA outcomes and clusters recurring failures
// (false positives, rejections, missed bugs) by sourceEngine + ruleId for diagnosis.

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { maskDeep } from "../qa/safe-out.ts";
import type { OutcomeKind, RsiOutcome } from "./types.ts";

/** Hard cap on persisted RSI outcome events to keep disk size and clustering scans bounded. */
export const MAX_RSI_OUTCOMES = 1000;

const VALID_OUTCOME_KINDS: ReadonlySet<OutcomeKind> = new Set<OutcomeKind>([
  "accepted",
  "rejected",
  "false_positive",
  "missed_bug",
  "reverted",
]);

const FAILURE_KINDS: ReadonlySet<OutcomeKind> = new Set<OutcomeKind>([
  "false_positive",
  "rejected",
  "missed_bug",
]);

export interface RecordRsiOutcomeInput {
  kind: OutcomeKind;
  repoId: string;
  branch?: string;
  sourceEngine: string;
  ruleId: string;
  category?: string;
  file?: string;
  line?: number | null;
  title: string;
  detail?: string;
  reason?: string;
  versionId?: string;
}

export interface ListRsiOutcomesOptions {
  repoId?: string;
  kind?: OutcomeKind;
  versionId?: string;
}

export interface RsiOutcomeSummary {
  total: number;
  counts: Record<OutcomeKind, number>;
  precision: number;
  falsePositiveRate: number;
}

export type RsiFailureKind = "false_positive" | "rejected" | "missed_bug";

export interface RsiFailureCluster {
  key: string;
  sourceEngine: string;
  ruleId: string;
  count: number;
  kinds: Record<RsiFailureKind, number>;
  repoIds: string[];
  sampleTitles: string[];
  sampleReasons: string[];
  latestAt: string;
  outcomes: RsiOutcome[];
}

function outcomesFile(dataDir: string): string {
  return join(dataDir, "rsi", "outcomes.json");
}

function readOutcomes(dataDir: string): RsiOutcome[] {
  const file = outcomesFile(dataDir);
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return Array.isArray(parsed) ? (parsed as RsiOutcome[]) : [];
  } catch {
    return [];
  }
}

function writeOutcomes(dataDir: string, records: RsiOutcome[]): RsiOutcome[] {
  const file = outcomesFile(dataDir);
  mkdirSync(dirname(file), { recursive: true });
  const bounded = maskDeep(records.slice(0, MAX_RSI_OUTCOMES));
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(bounded, null, 2), "utf8");
  renameSync(tmp, file);
  return bounded;
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

/**
 * Records a single RSI outcome (accepted, rejected, false_positive, missed_bug, or reverted).
 * Masks all persisted fields with `maskDeep` and caps history at `MAX_RSI_OUTCOMES`.
 */
export function recordRsiOutcome(dataDir: string, input: RecordRsiOutcomeInput): RsiOutcome {
  if (!VALID_OUTCOME_KINDS.has(input.kind)) {
    throw new Error(`Invalid RSI outcome kind: "${String(input.kind)}".`);
  }
  const rec: RsiOutcome = {
    id: `out_${randomBytes(6).toString("hex")}`,
    createdAt: new Date().toISOString(),
    kind: input.kind,
    repoId: String(input.repoId ?? ""),
    branch: String(input.branch ?? ""),
    sourceEngine: String(input.sourceEngine ?? ""),
    ruleId: String(input.ruleId ?? ""),
    category: String(input.category ?? ""),
    file: String(input.file ?? ""),
    line: typeof input.line === "number" && Number.isFinite(input.line) ? Math.trunc(input.line) : null,
    title: String(input.title ?? ""),
    detail: String(input.detail ?? ""),
    reason: String(input.reason ?? ""),
    versionId: String(input.versionId ?? ""),
  };
  const existing = readOutcomes(dataDir);
  const saved = writeOutcomes(dataDir, [rec, ...existing]);
  return saved[0] ?? maskDeep(rec);
}

/** Lists persisted RSI outcomes (newest first), optionally filtered by repoId, kind, and/or versionId. */
export function listRsiOutcomes(dataDir: string, opts?: ListRsiOutcomesOptions): RsiOutcome[] {
  const all = readOutcomes(dataDir);
  if (!opts) return all;
  return all.filter((o) => {
    if (opts.repoId !== undefined && opts.repoId !== "" && o.repoId !== opts.repoId) return false;
    if (opts.kind !== undefined && o.kind !== opts.kind) return false;
    if (opts.versionId !== undefined && opts.versionId !== "" && o.versionId !== opts.versionId) return false;
    return true;
  });
}

/**
 * Summarizes RSI outcomes into per-kind counts, precision (`accepted / reviewedFindings`),
 * false-positive rate (`(false_positive + rejected) / reviewedFindings`), and total count.
 */
export function summarizeRsiOutcomes(dataDir: string, versionId?: string): RsiOutcomeSummary {
  const items = listRsiOutcomes(dataDir, versionId !== undefined ? { versionId } : undefined);
  const counts: Record<OutcomeKind, number> = {
    accepted: 0,
    rejected: 0,
    false_positive: 0,
    missed_bug: 0,
    reverted: 0,
  };
  for (const item of items) {
    if (VALID_OUTCOME_KINDS.has(item.kind)) {
      counts[item.kind] += 1;
    }
  }
  const reviewedFindings = counts.accepted + counts.rejected + counts.false_positive;
  const precision = reviewedFindings > 0 ? round4(counts.accepted / reviewedFindings) : 0;
  const falsePositiveRate =
    reviewedFindings > 0 ? round4((counts.false_positive + counts.rejected) / reviewedFindings) : 0;
  return {
    total: items.length,
    counts,
    precision,
    falsePositiveRate,
  };
}

/**
 * Groups failure outcomes (`false_positive`, `rejected`, `missed_bug`) by `sourceEngine + ruleId`,
 * sorted descending by failure count.
 */
export function clusterFailureOutcomes(dataDir: string): RsiFailureCluster[] {
  const items = readOutcomes(dataDir);
  const map = new Map<string, RsiFailureCluster>();

  for (const o of items) {
    if (!FAILURE_KINDS.has(o.kind)) continue;
    const failureKind = o.kind as RsiFailureKind;
    const sourceEngine = o.sourceEngine || "";
    const ruleId = o.ruleId || "";
    const key = `${sourceEngine}::${ruleId}`;

    let cluster = map.get(key);
    if (!cluster) {
      cluster = {
        key,
        sourceEngine,
        ruleId,
        count: 0,
        kinds: { false_positive: 0, rejected: 0, missed_bug: 0 },
        repoIds: [],
        sampleTitles: [],
        sampleReasons: [],
        latestAt: o.createdAt,
        outcomes: [],
      };
      map.set(key, cluster);
    }

    cluster.count += 1;
    cluster.kinds[failureKind] += 1;
    cluster.outcomes.push(o);
    if (o.createdAt > cluster.latestAt) cluster.latestAt = o.createdAt;
    if (o.repoId && !cluster.repoIds.includes(o.repoId)) cluster.repoIds.push(o.repoId);
    if (o.title && cluster.sampleTitles.length < 5 && !cluster.sampleTitles.includes(o.title)) {
      cluster.sampleTitles.push(o.title);
    }
    if (o.reason && cluster.sampleReasons.length < 5 && !cluster.sampleReasons.includes(o.reason)) {
      cluster.sampleReasons.push(o.reason);
    }
  }

  return [...map.values()].sort(
    (a, b) => b.count - a.count || b.latestAt.localeCompare(a.latestAt) || a.key.localeCompare(b.key),
  );
}
