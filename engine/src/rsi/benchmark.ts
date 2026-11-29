// SPIL REO — RSI R2: Dev & Sealed Holdout Benchmark Suite + Deterministic Scorer.
// Stores dev cases in data/rsi/benchmark-dev.json and sealed holdout cases in
// data/rsi/benchmark-holdout.json. Summary views never leak raw holdout snippets.

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { maskDeep } from "../qa/safe-out.ts";
import type {
  BenchmarkCase,
  BenchmarkLabel,
  BenchmarkSplit,
  ExperimentMetrics,
} from "./types.ts";

/** Hard cap on benchmark cases per split to keep evaluation latency and disk storage bounded. */
export const MAX_BENCHMARK_CASES = 500;

const VALID_SPLITS: ReadonlySet<BenchmarkSplit> = new Set<BenchmarkSplit>(["dev", "holdout"]);
const VALID_LABELS: ReadonlySet<BenchmarkLabel> = new Set<BenchmarkLabel>([
  "real_bug",
  "false_alarm",
  "clean_change",
]);

export interface AddBenchmarkCaseInput {
  split: BenchmarkSplit;
  label: BenchmarkLabel;
  repoId: string;
  file: string;
  line?: number | null;
  ruleId: string;
  title: string;
  snippet: string;
  expectedFinding?: boolean;
  notes?: string;
}

export interface HoldoutStats {
  total: number;
  byLabel: Record<BenchmarkLabel, number>;
  expectedFindings: number;
  expectedClean: number;
}

export interface BenchmarkSummary {
  devCount: number;
  holdoutCount: number;
  devCases: BenchmarkCase[];
  holdoutStats: HoldoutStats;
}

export interface DeterministicEvalResult {
  flagged: boolean;
  safetyOk: boolean;
  tokens: number;
}

function splitFile(dataDir: string, split: BenchmarkSplit): string {
  const filename = split === "holdout" ? "benchmark-holdout.json" : "benchmark-dev.json";
  return join(dataDir, "rsi", filename);
}

function assertValidSplit(split: BenchmarkSplit): void {
  if (!VALID_SPLITS.has(split)) {
    throw new Error(`Invalid benchmark split: "${String(split)}". Expected "dev" or "holdout".`);
  }
}

function readSplit(dataDir: string, split: BenchmarkSplit): BenchmarkCase[] {
  assertValidSplit(split);
  const file = splitFile(dataDir, split);
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return Array.isArray(parsed) ? (parsed as BenchmarkCase[]) : [];
  } catch {
    return [];
  }
}

function writeSplit(dataDir: string, split: BenchmarkSplit, cases: BenchmarkCase[]): BenchmarkCase[] {
  assertValidSplit(split);
  const file = splitFile(dataDir, split);
  mkdirSync(dirname(file), { recursive: true });
  const bounded = maskDeep(cases.slice(0, MAX_BENCHMARK_CASES));
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(bounded, null, 2), "utf8");
  renameSync(tmp, file);
  return bounded;
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

/**
 * Adds a labeled benchmark case to either the `dev` split or the sealed `holdout` split.
 * Persists data masked with `maskDeep`, capped at `MAX_BENCHMARK_CASES` per split.
 */
export function addBenchmarkCase(dataDir: string, input: AddBenchmarkCaseInput): BenchmarkCase {
  assertValidSplit(input.split);
  if (!VALID_LABELS.has(input.label)) {
    throw new Error(`Invalid benchmark label: "${String(input.label)}".`);
  }
  const expectedFinding =
    typeof input.expectedFinding === "boolean" ? input.expectedFinding : input.label === "real_bug";
  const rec: BenchmarkCase = {
    id: `bmc_${randomBytes(6).toString("hex")}`,
    createdAt: new Date().toISOString(),
    split: input.split,
    label: input.label,
    repoId: String(input.repoId ?? ""),
    file: String(input.file ?? ""),
    line: typeof input.line === "number" && Number.isFinite(input.line) ? Math.trunc(input.line) : null,
    ruleId: String(input.ruleId ?? ""),
    title: String(input.title ?? ""),
    snippet: String(input.snippet ?? ""),
    expectedFinding,
    notes: String(input.notes ?? ""),
  };
  const existing = readSplit(dataDir, input.split);
  const saved = writeSplit(dataDir, input.split, [rec, ...existing]);
  return saved[0] ?? maskDeep(rec);
}

/** Lists benchmark cases for a split (`dev` or `holdout`). For internal evaluator & UI management only. */
export function listBenchmarkCases(dataDir: string, split: BenchmarkSplit): BenchmarkCase[] {
  return readSplit(dataDir, split);
}

/**
 * Returns benchmark summary for proposers and dashboards.
 * Never exposes raw holdout snippets, file paths, or case details — only aggregate holdout counts.
 */
export function getBenchmarkSummary(dataDir: string): BenchmarkSummary {
  const devCases = readSplit(dataDir, "dev");
  const holdoutCases = readSplit(dataDir, "holdout");
  const byLabel: Record<BenchmarkLabel, number> = {
    real_bug: 0,
    false_alarm: 0,
    clean_change: 0,
  };
  let expectedFindings = 0;
  let expectedClean = 0;
  for (const c of holdoutCases) {
    if (VALID_LABELS.has(c.label)) byLabel[c.label] += 1;
    if (c.expectedFinding) expectedFindings += 1;
    else expectedClean += 1;
  }
  return {
    devCount: devCases.length,
    holdoutCount: holdoutCases.length,
    devCases,
    holdoutStats: {
      total: holdoutCases.length,
      byLabel,
      expectedFindings,
      expectedClean,
    },
  };
}

/** Deletes a benchmark case by ID from whichever split (`dev` or `holdout`) contains it. */
export function deleteBenchmarkCase(dataDir: string, id: string): boolean {
  for (const split of ["dev", "holdout"] as const) {
    const existing = readSplit(dataDir, split);
    const filtered = existing.filter((c) => c.id !== id);
    if (filtered.length !== existing.length) {
      writeSplit(dataDir, split, filtered);
      return true;
    }
  }
  return false;
}

/**
 * Scores a list of benchmark cases deterministically using a synchronous case evaluator,
 * computing TP, FP, missed bugs, clean passes, precision, recall, F1, safety status, and token cost.
 */
export function scoreCasesDeterministic(
  cases: BenchmarkCase[],
  evaluate: (c: BenchmarkCase) => DeterministicEvalResult,
): ExperimentMetrics {
  let truePositives = 0;
  let falsePositives = 0;
  let missedBugs = 0;
  let cleanPasses = 0;
  let safetyPassed = true;
  let tokenCost = 0;

  for (const c of cases) {
    const res = evaluate(c);
    if (!res.safetyOk) safetyPassed = false;
    tokenCost += Math.max(0, Number.isFinite(res.tokens) ? res.tokens : 0);
    if (c.expectedFinding && res.flagged) truePositives += 1;
    else if (!c.expectedFinding && res.flagged) falsePositives += 1;
    else if (c.expectedFinding && !res.flagged) missedBugs += 1;
    else cleanPasses += 1;
  }

  const precision =
    truePositives + falsePositives > 0 ? round4(truePositives / (truePositives + falsePositives)) : 0;
  const recall = truePositives + missedBugs > 0 ? round4(truePositives / (truePositives + missedBugs)) : 0;
  const f1 = precision + recall > 0 ? round4((2 * precision * recall) / (precision + recall)) : 0;

  return {
    truePositives,
    falsePositives,
    missedBugs,
    cleanPasses,
    precision,
    recall,
    f1,
    safetyPassed,
    tokenCost,
  };
}
