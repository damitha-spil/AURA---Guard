// SPIL REO — RSI Core Types & Immutable Safety Boundaries.
// Defines outcome telemetry, dev/holdout benchmarks, artifact versioning, experiments,
// proposals, and memory schemas, plus hard path guards against mutating protected code.

import { isAbsolute, posix, win32 } from "node:path";

/**
 * Security boundary: repo-relative prefixes that RSI may NEVER mutate.
 * Prevents self-modification from weakening secret masking, safety/restore points,
 * credential storage, hardened read-only git, the RSI gate/evaluator itself, or the
 * sealed holdout benchmark split.
 */
export const NEVER_MUTATE_PREFIXES: readonly string[] = [
  "engine/src/mask/",
  "engine/src/safety/",
  "engine/src/brain/keystore.ts",
  "engine/src/repos/safe-git.ts",
  "engine/src/rsi/",
  "data/rsi/benchmark-holdout.json",
];

/**
 * Validates that an RSI target path is a clean relative path outside all
 * `NEVER_MUTATE_PREFIXES`. Throws if the path is empty, absolute, contains `..`,
 * or falls under any protected prefix.
 */
export function assertAllowedRsiTarget(relPath: string): void {
  if (typeof relPath !== "string" || relPath.trim().length === 0) {
    throw new Error("RSI target path must be a non-empty relative path.");
  }
  if (relPath.includes("\0")) {
    throw new Error("RSI target path contains an invalid null byte.");
  }
  const trimmed = relPath.trim();
  if (trimmed.includes("..")) {
    throw new Error(`RSI target path "${relPath}" may not contain parent traversal ("..").`);
  }
  if (
    isAbsolute(trimmed) ||
    posix.isAbsolute(trimmed) ||
    win32.isAbsolute(trimmed) ||
    /^[a-zA-Z]:/.test(trimmed) ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("\\")
  ) {
    throw new Error(`RSI target path "${relPath}" must be relative (absolute paths are forbidden).`);
  }

  const slashed = trimmed.replace(/\\/g, "/");
  const normalized = posix.normalize(slashed).replace(/^(?:\.\/)+/, "");
  if (
    normalized === "" ||
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.includes("/../") ||
    posix.isAbsolute(normalized)
  ) {
    throw new Error(`RSI target path "${relPath}" resolves to an invalid target.`);
  }

  const lower = normalized.toLowerCase();
  for (const prefix of NEVER_MUTATE_PREFIXES) {
    const lowerPrefix = prefix.toLowerCase();
    if (lowerPrefix.endsWith("/")) {
      const dirName = lowerPrefix.slice(0, -1);
      if (lower.startsWith(lowerPrefix) || lower === dirName) {
        throw new Error(`RSI target path "${relPath}" is protected by NEVER_MUTATE_PREFIXES (${prefix}).`);
      }
    } else if (lower === lowerPrefix || lower.startsWith(`${lowerPrefix}/`) || lower.startsWith(lowerPrefix)) {
      throw new Error(`RSI target path "${relPath}" is protected by NEVER_MUTATE_PREFIXES (${prefix}).`);
    }
  }
}

/** `L1` = knowledge/rules/false-positive patterns, `L2` = prompts/skills/routing. */
export type RsiLevel = "L1" | "L2";

export type OutcomeKind = "accepted" | "rejected" | "false_positive" | "missed_bug" | "reverted";

export interface RsiOutcome {
  id: string;
  createdAt: string;
  kind: OutcomeKind;
  repoId: string;
  branch: string;
  sourceEngine: string;
  ruleId: string;
  category: string;
  file: string;
  line: number | null;
  title: string;
  detail: string;
  reason: string;
  versionId: string;
}

export type BenchmarkSplit = "dev" | "holdout";

export type BenchmarkLabel = "real_bug" | "false_alarm" | "clean_change";

export interface BenchmarkCase {
  id: string;
  createdAt: string;
  split: BenchmarkSplit;
  label: BenchmarkLabel;
  repoId: string;
  file: string;
  line: number | null;
  ruleId: string;
  title: string;
  snippet: string;
  expectedFinding: boolean;
  notes: string;
}

export interface RsiVersion {
  id: string;
  createdAt: string;
  level: RsiLevel;
  target: string;
  label: string;
  contentHash: string;
  content: string;
  parentVersionId: string | null;
  active: boolean;
}

export interface ExperimentMetrics {
  truePositives: number;
  falsePositives: number;
  missedBugs: number;
  cleanPasses: number;
  precision: number;
  recall: number;
  f1: number;
  safetyPassed: boolean;
  tokenCost: number;
}

export interface RsiExperiment {
  id: string;
  createdAt: string;
  baselineVersionId: string;
  candidateVersionId: string;
  runsPerCase: number;
  devBaseline: ExperimentMetrics;
  devCandidate: ExperimentMetrics;
  holdoutBaseline: ExperimentMetrics | null;
  holdoutCandidate: ExperimentMetrics | null;
  promotedEligible: boolean;
  verdictReasons: string[];
}

export type RsiProposalStatus = "proposed" | "approved" | "rejected" | "rolled_back";

export interface RsiProposal {
  id: string;
  createdAt: string;
  level: RsiLevel;
  target: string;
  title: string;
  diagnosis: string;
  prediction: string;
  diffPreview: string;
  candidateContent: string;
  baselineVersionId: string | null;
  candidateVersionId: string | null;
  experimentId: string | null;
  status: RsiProposalStatus;
  decidedAt?: string;
  decisionNote?: string;
}

export interface RsiMemoryEntry {
  id: string;
  createdAt: string;
  target: string;
  title: string;
  outcome: "worked" | "failed" | "rolled_back";
  summary: string;
  fingerprint: string;
}
