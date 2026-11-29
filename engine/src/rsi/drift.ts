// SPIL REO — RSI R5: Post-Promotion Drift Watch & Reversible Rollback.
// Monitors active L1/L2 versions for post-promotion false-positive increases relative to
// their parent (or pre-promotion baseline) and supports 1-click rollback with memory logging.

import type { GuardConfig } from "../types.ts";
import { getRsiVersion, listRsiVersions, setActiveRsiVersion } from "./experiments.ts";
import { listRsiOutcomes, recordRsiOutcome, summarizeRsiOutcomes } from "./outcomes.ts";
import {
  computeRsiFingerprint,
  listRsiProposals,
  markProposalRolledBack,
  recordRsiMemory,
  syncActiveArtifact,
} from "./proposals.ts";
import {
  assertAllowedRsiTarget,
  type RsiLevel,
  type RsiMemoryEntry,
  type RsiOutcome,
  type RsiProposal,
  type RsiVersion,
} from "./types.ts";

/** Trigger a drift alert when post-promotion FP rate rises by at least +10 percentage points. */
export const DRIFT_FP_INCREASE_THRESHOLD = 0.1;

/** Minimum reviewed outcomes required for an active version before evaluating drift. */
export const DRIFT_MIN_OUTCOMES = 5;

export interface DriftAlert {
  id: string;
  versionId: string;
  parentVersionId: string | null;
  target: string;
  level: RsiLevel;
  currentFpRate: number;
  baselineFpRate: number;
  sampleCount: number;
  severity: "warning" | "critical";
  message: string;
  detectedAt: string;
  resolved: boolean;
}

export interface DriftCheckResult {
  checkedAt: string;
  alerts: DriftAlert[];
}

export interface RollbackRsiResult {
  rolledBackVersion: RsiVersion;
  restoredVersion: RsiVersion;
  outcome: RsiOutcome;
  memoryEntry: RsiMemoryEntry;
  proposal: RsiProposal | null;
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

function nonActiveBaselineFpRate(dataDir: string, excludeVersionId: string): number {
  const others = listRsiOutcomes(dataDir).filter((o) => o.versionId !== excludeVersionId);
  let accepted = 0;
  let falseOrRejected = 0;
  for (const o of others) {
    if (o.kind === "accepted") accepted += 1;
    else if (o.kind === "false_positive" || o.kind === "rejected") falseOrRejected += 1;
  }
  const reviewed = accepted + falseOrRejected;
  return reviewed > 0 ? round4(falseOrRejected / reviewed) : 0;
}

/**
 * Inspects all active `RsiVersion`s, compares each version's post-promotion false-positive
 * rate against its `parentVersionId` (or overall pre-promotion baseline if parent has no outcomes),
 * and reports drift alerts once `DRIFT_MIN_OUTCOMES` reviewed outcomes exist.
 */
export function checkRsiDrift(dataDir: string): DriftCheckResult {
  const checkedAt = new Date().toISOString();
  const activeVersions = listRsiVersions(dataDir).filter((v) => v.active);
  const alerts: DriftAlert[] = [];

  for (const active of activeVersions) {
    const current = summarizeRsiOutcomes(dataDir, active.id);
    const sampleCount = current.counts.accepted + current.counts.rejected + current.counts.false_positive;
    if (sampleCount < DRIFT_MIN_OUTCOMES) continue;

    let baselineFpRate = 0;
    if (active.parentVersionId) {
      const parentSummary = summarizeRsiOutcomes(dataDir, active.parentVersionId);
      const parentReviewed =
        parentSummary.counts.accepted + parentSummary.counts.rejected + parentSummary.counts.false_positive;
      baselineFpRate =
        parentReviewed > 0 ? parentSummary.falsePositiveRate : nonActiveBaselineFpRate(dataDir, active.id);
    } else {
      baselineFpRate = nonActiveBaselineFpRate(dataDir, active.id);
    }

    const currentFpRate = current.falsePositiveRate;
    const increase = round4(currentFpRate - baselineFpRate);
    if (increase + 1e-9 < DRIFT_FP_INCREASE_THRESHOLD) continue;

    const severity: DriftAlert["severity"] =
      increase >= DRIFT_FP_INCREASE_THRESHOLD * 2 || currentFpRate >= 0.5 ? "critical" : "warning";
    const basePct = (baselineFpRate * 100).toFixed(1);
    const currPct = (currentFpRate * 100).toFixed(1);

    alerts.push({
      id: `drift_${active.id}`,
      versionId: active.id,
      parentVersionId: active.parentVersionId,
      target: active.target,
      level: active.level,
      currentFpRate,
      baselineFpRate,
      sampleCount,
      severity,
      message: `False-positive rate on "${active.target}" rose from ${basePct}% to ${currPct}% across ${sampleCount} reviewed outcome(s).`,
      detectedAt: checkedAt,
      resolved: false,
    });
  }

  return { checkedAt, alerts };
}

/**
 * Rolls back `versionId` to its `parentVersionId`, updates the live artifact under
 * `<dataDir>/rsi/active/`, records a `"reverted"` outcome, and logs `"rolled_back"` in RSI memory.
 */
export function rollbackRsiVersion(
  cfg: GuardConfig,
  versionId: string,
  reason?: string,
): RollbackRsiResult {
  const current = getRsiVersion(cfg.dataDir, versionId);
  if (!current) {
    throw new Error(`RSI version not found: "${versionId}".`);
  }
  assertAllowedRsiTarget(current.target);
  if (!current.parentVersionId) {
    throw new Error(`RSI version "${versionId}" has no parentVersionId to roll back to.`);
  }

  const restored = setActiveRsiVersion(cfg.dataDir, current.parentVersionId);
  if (!restored) {
    throw new Error(`Parent RSI version not found: "${current.parentVersionId}".`);
  }

  syncActiveArtifact(cfg.dataDir, current.target, restored.content || null);

  const cleanReason =
    typeof reason === "string" && reason.trim()
      ? reason.trim()
      : `Rolled back version ${current.id} to ${restored.id} due to post-promotion regression.`;

  const linkedProposal = listRsiProposals(cfg.dataDir).find((p) => p.candidateVersionId === current.id);
  const updatedProposal = markProposalRolledBack(cfg.dataDir, current.id, cleanReason);
  const memoryTitle = linkedProposal?.title ?? (current.label || current.id);

  const outcome = recordRsiOutcome(cfg.dataDir, {
    kind: "reverted",
    repoId: "",
    sourceEngine: "rsi-drift",
    ruleId: current.target,
    category: current.level,
    title: `Rolled back ${current.label || current.id}`,
    detail: `Restored parent version ${restored.id} for target ${current.target}.`,
    reason: cleanReason,
    versionId: current.id,
  });

  const memoryEntry = recordRsiMemory(cfg.dataDir, {
    target: current.target,
    title: memoryTitle,
    outcome: "rolled_back",
    summary: cleanReason,
    fingerprint: computeRsiFingerprint(current.target, memoryTitle),
  });

  return {
    rolledBackVersion: { ...current, active: false },
    restoredVersion: restored,
    outcome,
    memoryEntry,
    proposal: updatedProposal,
  };
}
