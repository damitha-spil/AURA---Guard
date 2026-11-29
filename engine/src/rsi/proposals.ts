// SPIL REO — RSI R4: Proposal Synthesizer, Approval Gate & Improvement Memory.
// Diagnoses recurring failure clusters into bounded L1/L2 proposals, maintains a
// deduplicated RSI memory ledger so failed/rolled-back ideas are not retried, and
// activates approved L1/L2 artifacts safely under <dataDir>/rsi/active/.

import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, posix, resolve, sep } from "node:path";
import { maskDeep } from "../qa/safe-out.ts";
import type { GuardConfig } from "../types.ts";
import { clusterFailureOutcomes } from "./outcomes.ts";
import { listRsiVersions, registerRsiVersion, setActiveRsiVersion } from "./experiments.ts";
import {
  assertAllowedRsiTarget,
  type RsiLevel,
  type RsiMemoryEntry,
  type RsiProposal,
  type RsiProposalStatus,
} from "./types.ts";

/** Hard cap on persisted improvement proposals to bound disk usage. */
export const MAX_RSI_PROPOSALS = 100;

/** Hard cap on persisted RSI memory entries to bound disk usage and scans. */
export const MAX_RSI_MEMORY = 200;

const VALID_LEVELS: ReadonlySet<RsiLevel> = new Set<RsiLevel>(["L1", "L2"]);
const VALID_MEMORY_OUTCOMES: ReadonlySet<RsiMemoryEntry["outcome"]> = new Set([
  "worked",
  "failed",
  "rolled_back",
]);
const MAX_LCS_CELLS = 40_000;
const MAX_EXTRACT_PATTERNS = 3;
const MAX_PATTERN_CHARS = 120;

export interface CreateRsiProposalInput {
  level: RsiLevel;
  target: string;
  title: string;
  diagnosis: string;
  prediction: string;
  candidateContent: string;
  baselineContent?: string;
}

export interface RecordRsiMemoryInput {
  target: string;
  title: string;
  outcome: RsiMemoryEntry["outcome"];
  summary: string;
  fingerprint?: string;
}

export interface DiagnoseOptions {
  target?: string;
  level?: RsiLevel;
  minCount?: number;
}

function proposalsFile(dataDir: string): string {
  return join(dataDir, "rsi", "proposals.json");
}

function memoryFile(dataDir: string): string {
  return join(dataDir, "rsi", "memory.json");
}

function activeDir(dataDir: string): string {
  return resolve(dataDir, "rsi", "active");
}

function readJsonArray<T>(file: string): T[] {
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function writeJsonArray<T>(file: string, items: T[]): T[] {
  mkdirSync(dirname(file), { recursive: true });
  const masked = maskDeep(items);
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(masked, null, 2), "utf8");
    renameSync(tmp, file);
  } catch (e) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      // Ignore temp cleanup failure so the write error surfaces.
    }
    throw e;
  }
  return masked;
}

function normalizeTarget(relPath: string): string {
  assertAllowedRsiTarget(relPath);
  const slashed = relPath.trim().replace(/\\/g, "/");
  return posix.normalize(slashed).replace(/^(?:\.\/)+/, "");
}

function slugify(raw: string): string {
  const s = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return s || "general";
}

/** Deterministic fingerprint shared across diagnosis, decision, and rollback memory. */
export function computeRsiFingerprint(target: string, titleOrRule: string): string {
  const key = `${target.trim().toLowerCase()}::${titleOrRule.trim().toLowerCase()}`;
  return createHash("sha256").update(key, "utf8").digest("hex").slice(0, 16);
}

/** Resolves a validated relative RSI target into `<dataDir>/rsi/active/` without allowing escapes. */
export function resolveActiveArtifactPath(dataDir: string, target: string): string {
  const clean = normalizeTarget(target);
  const root = activeDir(dataDir);
  const candidate = resolve(root, clean);
  if (!candidate.startsWith(root + sep)) {
    throw new Error(`RSI active artifact path escapes active root: "${target}".`);
  }
  if (existsSync(candidate) && statSync(candidate).isDirectory()) {
    const fallback = `${candidate}.md`;
    if (!fallback.startsWith(root + sep)) {
      throw new Error(`RSI active artifact path escapes active root: "${target}".`);
    }
    return fallback;
  }
  return candidate;
}

/** Writes or removes an active L1/L2 artifact strictly inside `<dataDir>/rsi/active/`. */
export function syncActiveArtifact(dataDir: string, target: string, content: string | null): string | null {
  const filePath = resolveActiveArtifactPath(dataDir, target);
  if (content === null || content === "") {
    if (existsSync(filePath)) rmSync(filePath, { force: true });
    return null;
  }
  mkdirSync(dirname(filePath), { recursive: true });
  const maskedText = maskDeep(content);
  const tmp = `${filePath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, maskedText, "utf8");
    renameSync(tmp, filePath);
  } catch (e) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      // Ignore cleanup error.
    }
    throw e;
  }
  return filePath;
}

/** Produces a compact line-by-line unified-style diff preview between baseline and candidate text. */
export function computeLineDiff(baseline: string, candidate: string): string {
  const a = baseline === "" ? [] : baseline.split(/\r?\n/);
  const b = candidate === "" ? [] : candidate.split(/\r?\n/);

  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;

  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA -= 1;
    endB -= 1;
  }

  const out: string[] = [];
  for (let i = 0; i < start; i += 1) out.push(`  ${a[i] ?? ""}`);

  const midA = a.slice(start, endA + 1);
  const midB = b.slice(start, endB + 1);

  if (midA.length * midB.length <= MAX_LCS_CELLS && midA.length > 0 && midB.length > 0) {
    const m = midA.length;
    const n = midB.length;
    const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
    for (let i = m - 1; i >= 0; i -= 1) {
      const row = dp[i]!;
      const nextRow = dp[i + 1]!;
      for (let j = n - 1; j >= 0; j -= 1) {
        row[j] =
          midA[i] === midB[j] ? 1 + (nextRow[j + 1] ?? 0) : Math.max(nextRow[j] ?? 0, row[j + 1] ?? 0);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        out.push(`  ${midA[i] ?? ""}`);
        i += 1;
        j += 1;
      } else if ((dp[i + 1]?.[j] ?? 0) >= (dp[i]?.[j + 1] ?? 0)) {
        out.push(`- ${midA[i] ?? ""}`);
        i += 1;
      } else {
        out.push(`+ ${midB[j] ?? ""}`);
        j += 1;
      }
    }
    while (i < m) {
      out.push(`- ${midA[i] ?? ""}`);
      i += 1;
    }
    while (j < n) {
      out.push(`+ ${midB[j] ?? ""}`);
      j += 1;
    }
  } else {
    for (const line of midA) out.push(`- ${line}`);
    for (const line of midB) out.push(`+ ${line}`);
  }

  for (let i = endA + 1; i < a.length; i += 1) out.push(`  ${a[i] ?? ""}`);
  return out.join("\n");
}

/** Lists persisted RSI proposals (newest first), optionally filtered by status. */
export function listRsiProposals(dataDir: string, status?: RsiProposalStatus): RsiProposal[] {
  const all = readJsonArray<RsiProposal>(proposalsFile(dataDir));
  return status ? all.filter((p) => p.status === status) : all;
}

/** Looks up a persisted RSI proposal by ID. */
export function getRsiProposal(dataDir: string, id: string): RsiProposal | null {
  return readJsonArray<RsiProposal>(proposalsFile(dataDir)).find((p) => p.id === id) ?? null;
}

/** Lists persisted RSI memory entries (newest first), optionally filtered by outcome. */
export function listRsiMemory(dataDir: string, outcome?: RsiMemoryEntry["outcome"]): RsiMemoryEntry[] {
  const all = readJsonArray<RsiMemoryEntry>(memoryFile(dataDir));
  return outcome ? all.filter((m) => m.outcome === outcome) : all;
}

/**
 * Records an RSI memory entry (`worked`, `failed`, or `rolled_back`), deduplicating
 * by `fingerprint` so the latest outcome for a given fingerprint replaces older entries.
 */
export function recordRsiMemory(dataDir: string, input: RecordRsiMemoryInput): RsiMemoryEntry {
  if (!VALID_MEMORY_OUTCOMES.has(input.outcome)) {
    throw new Error(`Invalid RSI memory outcome: "${String(input.outcome)}".`);
  }
  const target = String(input.target ?? "").trim();
  const title = String(input.title ?? "").trim();
  const fingerprint =
    typeof input.fingerprint === "string" && input.fingerprint.trim()
      ? input.fingerprint.trim()
      : computeRsiFingerprint(target, title);

  const entry: RsiMemoryEntry = {
    id: `mem_${randomBytes(6).toString("hex")}`,
    createdAt: new Date().toISOString(),
    target,
    title,
    outcome: input.outcome,
    summary: String(input.summary ?? "").trim(),
    fingerprint,
  };

  const existing = readJsonArray<RsiMemoryEntry>(memoryFile(dataDir)).filter(
    (m) => m.fingerprint !== entry.fingerprint,
  );
  const saved = writeJsonArray(memoryFile(dataDir), [entry, ...existing].slice(0, MAX_RSI_MEMORY));
  return saved[0] ?? maskDeep(entry);
}

/** Attaches a completed experiment ID to a persisted proposal. */
export function attachExperimentToProposal(
  dataDir: string,
  proposalId: string,
  experimentId: string,
): RsiProposal | null {
  const all = readJsonArray<RsiProposal>(proposalsFile(dataDir));
  const idx = all.findIndex((p) => p.id === proposalId);
  if (idx < 0) return null;
  const updated: RsiProposal = { ...all[idx]!, experimentId };
  all[idx] = updated;
  const saved = writeJsonArray(proposalsFile(dataDir), all);
  return saved[idx] ?? maskDeep(updated);
}

/** Marks any approved proposal associated with `candidateVersionId` as `rolled_back`. */
export function markProposalRolledBack(
  dataDir: string,
  candidateVersionId: string,
  reason?: string,
): RsiProposal | null {
  const all = readJsonArray<RsiProposal>(proposalsFile(dataDir));
  const idx = all.findIndex((p) => p.candidateVersionId === candidateVersionId && p.status === "approved");
  if (idx < 0) return null;
  const current = all[idx]!;
  const updated: RsiProposal = {
    ...current,
    status: "rolled_back",
    decidedAt: new Date().toISOString(),
    ...(reason && reason.trim() ? { decisionNote: reason.trim() } : current.decisionNote ? { decisionNote: current.decisionNote } : {}),
  };
  all[idx] = updated;
  const saved = writeJsonArray(proposalsFile(dataDir), all);
  return saved[idx] ?? maskDeep(updated);
}

/**
 * Validates target and level (L1/L2 only), computes a line-by-line diffPreview,
 * registers baseline/candidate RsiVersions, and persists a `proposed` RsiProposal.
 */
export function createRsiProposal(dataDir: string, input: CreateRsiProposalInput): RsiProposal {
  if (!VALID_LEVELS.has(input.level)) {
    throw new Error(`Invalid RSI proposal level: "${String(input.level)}". Only L1 and L2 are allowed.`);
  }
  const target = normalizeTarget(input.target);
  const title = String(input.title ?? "").trim();
  const diagnosis = String(input.diagnosis ?? "").trim();
  const prediction = String(input.prediction ?? "").trim();
  const candidateContent = String(input.candidateContent ?? "");
  if (!title) throw new Error("Proposal title is required.");
  if (!diagnosis) throw new Error("Proposal diagnosis is required.");
  if (!prediction) throw new Error("Proposal prediction is required.");
  if (!candidateContent.trim()) throw new Error("Proposal candidateContent is required.");

  const safeCandidate = maskDeep(candidateContent);
  const existingVersions = listRsiVersions(dataDir, target);
  const activeBaseline = existingVersions.find((v) => v.active);

  const baselineVersion =
    activeBaseline ??
    registerRsiVersion(dataDir, {
      level: input.level,
      target,
      label: `${title} (baseline)`,
      content: maskDeep(String(input.baselineContent ?? "")),
      parentVersionId: null,
      active: false,
    });

  const candidateVersion = registerRsiVersion(dataDir, {
    level: input.level,
    target,
    label: title,
    content: safeCandidate,
    parentVersionId: baselineVersion.id,
    active: false,
  });

  const proposal: RsiProposal = {
    id: `prop_${randomBytes(6).toString("hex")}`,
    createdAt: new Date().toISOString(),
    level: input.level,
    target,
    title,
    diagnosis,
    prediction,
    diffPreview: computeLineDiff(baselineVersion.content, safeCandidate),
    candidateContent: safeCandidate,
    baselineVersionId: baselineVersion.id,
    candidateVersionId: candidateVersion.id,
    experimentId: null,
    status: "proposed",
  };

  const existing = readJsonArray<RsiProposal>(proposalsFile(dataDir));
  const saved = writeJsonArray(proposalsFile(dataDir), [proposal, ...existing].slice(0, MAX_RSI_PROPOSALS));
  return saved[0] ?? maskDeep(proposal);
}

function sanitizeDirectiveValue(raw: string): string {
  return raw
    .replace(/[\r\n]+/g, " ")
    .replace(/`/g, "")
    .trim()
    .slice(0, MAX_PATTERN_CHARS);
}

function extractBacktickClues(texts: string[]): string[] {
  const clues: string[] = [];
  for (const text of texts) {
    for (const m of text.matchAll(/`([^`\r\n]{2,80})`/g)) {
      const val = sanitizeDirectiveValue(m[1] ?? "");
      if (val && !clues.includes(val)) clues.push(val);
      if (clues.length >= MAX_EXTRACT_PATTERNS) return clues;
    }
  }
  return clues;
}

function buildDiagnosedDraft(
  cluster: ReturnType<typeof clusterFailureOutcomes>[number],
  level: RsiLevel,
): {
  title: string;
  diagnosis: string;
  prediction: string;
  baselineContent: string;
  candidateContent: string;
} {
  const engine = cluster.sourceEngine || "review";
  const rule = cluster.ruleId || "general";
  const ruleLine = cluster.ruleId ? `rule: ${sanitizeDirectiveValue(cluster.ruleId)}` : "";
  const safeFiles = [...new Set(cluster.outcomes.map((o) => sanitizeDirectiveValue(o.file)).filter(Boolean))].slice(
    0,
    MAX_EXTRACT_PATTERNS,
  );
  const clues = extractBacktickClues([...cluster.sampleReasons, ...cluster.sampleTitles]);
  const titleHint = sanitizeDirectiveValue(cluster.sampleTitles[0] ?? cluster.sampleReasons[0] ?? "");

  const baselineLines = [
    `# Baseline ${level} configuration for ${engine} (${rule})`,
    ...(ruleLine ? [ruleLine] : []),
  ];

  if (level === "L1") {
    const suppressLines: string[] = [];
    for (const file of safeFiles) {
      suppressLines.push(`skip_file: ${file}`);
    }
    for (const clue of clues) {
      suppressLines.push(`suppress: ${clue}`);
    }
    if (suppressLines.length === 0 && titleHint) {
      suppressLines.push(`suppress: ${titleHint}`);
    }

    const fpCount = cluster.kinds.false_positive + cluster.kinds.rejected;
    const reasonPreview = cluster.sampleReasons[0]
      ? ` Common reviewer note: "${sanitizeDirectiveValue(cluster.sampleReasons[0])}".`
      : "";
    return {
      title: `Suppress false positives for ${rule} (${engine})`,
      diagnosis: `${engine} rule "${rule}" triggered ${cluster.count} failure outcome(s) (${fpCount} false-positive/rejected across ${cluster.repoIds.length || 1} repo(s)).${reasonPreview}`,
      prediction: `Reduce false-positive rate on "${rule}" by narrowing out known benign contexts while preserving recall on true defects.`,
      baselineContent: baselineLines.join("\n") + "\n",
      candidateContent: [
        `# L1 False-Positive Suppression: ${rule}`,
        `# Source engine: ${engine} (${cluster.count} failure outcomes)`,
        ...(ruleLine ? [ruleLine] : []),
        ...suppressLines,
        "",
        "## Guidance",
        `- Suppress benign matches for \`${rule}\` in reviewed non-production or explicitly safe patterns listed above.`,
      ].join("\n") + "\n",
    };
  }

  const matchLines: string[] = [];
  for (const clue of clues) {
    matchLines.push(`match: ${clue}`);
  }
  if (matchLines.length === 0 && titleHint) {
    matchLines.push(`match: ${titleHint}`);
  }
  const missedCount = cluster.kinds.missed_bug;
  const reasonPreview = cluster.sampleReasons[0]
    ? ` Missed-bug context: "${sanitizeDirectiveValue(cluster.sampleReasons[0])}".`
    : "";

  return {
    title: `Refine ${engine} review prompt for ${rule}`,
    diagnosis: `${engine} reported ${cluster.count} failure outcome(s) around "${rule}" (${missedCount} missed bug(s), ${cluster.kinds.false_positive + cluster.kinds.rejected} false/rejected).${reasonPreview}`,
    prediction: `Improve recall and precision on "${rule}" by clarifying review prompt boundaries and failure criteria.`,
    baselineContent: baselineLines.join("\n") + "\n",
    candidateContent: [
      `# L2 Review Prompt Refinement: ${engine} / ${rule}`,
      ...(ruleLine ? [ruleLine] : []),
      ...matchLines,
      "",
      "## Prompt Refinement",
      `- Inspect edge cases linked to \`${rule}\` (${cluster.sampleTitles.slice(0, 2).map(sanitizeDirectiveValue).join("; ") || "reported failures"}).`,
      "- Cite concrete file/line evidence in the diff and avoid speculative warnings outside changed lines.",
    ].join("\n") + "\n",
  };
}

/**
 * Reads clustered failure outcomes and RSI memory, skips fingerprints that previously
 * `failed` or `rolled_back` (or already have an open `proposed` draft), and creates
 * ONE focused L1/L2 improvement proposal.
 */
export function diagnoseAndPropose(cfg: GuardConfig, opts?: DiagnoseOptions): RsiProposal | null {
  if (opts?.level !== undefined && !VALID_LEVELS.has(opts.level)) {
    throw new Error(`Invalid RSI level: "${String(opts.level)}". Only L1 and L2 are allowed.`);
  }
  const customTarget = opts?.target !== undefined && opts.target.trim() !== "" ? normalizeTarget(opts.target) : null;
  const minCount = typeof opts?.minCount === "number" && Number.isFinite(opts.minCount) ? Math.max(1, Math.trunc(opts.minCount)) : 1;

  const clusters = clusterFailureOutcomes(cfg.dataDir);
  if (clusters.length === 0) return null;

  const memory = listRsiMemory(cfg.dataDir);
  const blockedMemory = memory.filter((m) => m.outcome === "failed" || m.outcome === "rolled_back");
  const blockedFingerprints = new Set(blockedMemory.map((m) => m.fingerprint));
  const blockedKeys = new Set(
    blockedMemory.map((m) => computeRsiFingerprint(m.target, m.title)),
  );
  const openProposals = listRsiProposals(cfg.dataDir, "proposed");
  const openKeys = new Set(openProposals.map((p) => computeRsiFingerprint(p.target, p.title)));

  for (const cluster of clusters) {
    if (cluster.count < minCount) continue;
    const level: RsiLevel =
      opts?.level ??
      (cluster.kinds.missed_bug > cluster.kinds.false_positive + cluster.kinds.rejected ? "L2" : "L1");

    const engineSlug = slugify(cluster.sourceEngine || "review");
    const ruleSlug = slugify(cluster.ruleId || "general");
    const target =
      customTarget ??
      (level === "L1" ? `rsi/rules/${engineSlug}-${ruleSlug}.md` : `rsi/prompts/${engineSlug}-${ruleSlug}.md`);

    const draft = buildDiagnosedDraft(cluster, level);
    const proposalFp = computeRsiFingerprint(target, draft.title);
    const clusterFp = computeRsiFingerprint(cluster.sourceEngine, cluster.ruleId);

    if (
      blockedFingerprints.has(proposalFp) ||
      blockedFingerprints.has(clusterFp) ||
      blockedKeys.has(proposalFp) ||
      openKeys.has(proposalFp)
    ) {
      continue;
    }

    return createRsiProposal(cfg.dataDir, {
      level,
      target,
      title: draft.title,
      diagnosis: draft.diagnosis,
      prediction: draft.prediction,
      candidateContent: draft.candidateContent,
      baselineContent: draft.baselineContent,
    });
  }

  return null;
}

/**
 * Human decision gate for an RsiProposal.
 * - `approved`: activates `candidateVersionId`, writes a safe L1/L2 artifact under `<dataDir>/rsi/active/`,
 *   and records `worked` in RSI memory.
 * - `rejected`: marks the proposal `rejected` and records `failed` in RSI memory so it will not be retried.
 */
export function decideRsiProposal(
  cfg: GuardConfig,
  id: string,
  decision: "approved" | "rejected",
  note?: string,
): RsiProposal | null {
  if (decision !== "approved" && decision !== "rejected") {
    throw new Error(`Invalid proposal decision: "${String(decision)}". Expected "approved" or "rejected".`);
  }

  const all = readJsonArray<RsiProposal>(proposalsFile(cfg.dataDir));
  const idx = all.findIndex((p) => p.id === id);
  if (idx < 0) return null;

  const existing = all[idx]!;
  if (existing.status !== "proposed") {
    throw new Error(`Proposal "${id}" has already been ${existing.status}.`);
  }

  const cleanNote = typeof note === "string" && note.trim() ? note.trim() : undefined;
  const fp = computeRsiFingerprint(existing.target, existing.title);

  if (decision === "approved") {
    assertAllowedRsiTarget(existing.target);
    if (!VALID_LEVELS.has(existing.level)) {
      throw new Error(`Cannot approve proposal "${id}" with invalid level "${String(existing.level)}".`);
    }
    if (!existing.candidateVersionId) {
      throw new Error(`Proposal "${id}" is missing candidateVersionId.`);
    }
    const activated = setActiveRsiVersion(cfg.dataDir, existing.candidateVersionId);
    if (!activated) {
      throw new Error(`Candidate RSI version "${existing.candidateVersionId}" was not found.`);
    }
    syncActiveArtifact(cfg.dataDir, existing.target, activated.content);
    recordRsiMemory(cfg.dataDir, {
      target: existing.target,
      title: existing.title,
      outcome: "worked",
      summary: cleanNote ?? existing.prediction ?? "Approved and promoted to active L1/L2 artifact.",
      fingerprint: fp,
    });
  } else {
    recordRsiMemory(cfg.dataDir, {
      target: existing.target,
      title: existing.title,
      outcome: "failed",
      summary: cleanNote ?? "Rejected by human reviewer; do not re-propose.",
      fingerprint: fp,
    });
  }

  const updated: RsiProposal = {
    ...existing,
    status: decision,
    decidedAt: new Date().toISOString(),
    ...(cleanNote ? { decisionNote: cleanNote } : {}),
  };
  all[idx] = updated;
  const saved = writeJsonArray(proposalsFile(cfg.dataDir), all);
  return saved[idx] ?? maskDeep(updated);
}
