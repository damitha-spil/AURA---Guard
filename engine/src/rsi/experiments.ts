// SPIL REO — RSI R3: Artifact Version Store & Two-Stage Dev/Holdout Experiment Runner.
// Tracks versioned L1/L2 artifacts (with immutable path checks), runs candidate vs baseline
// across clamped multi-run evaluations (dev funnel -> sealed holdout), and enforces fixed
// deterministic promotion rules.

import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { detectSecrets } from "../mask/detectors.ts";
import { maskDeep } from "../qa/safe-out.ts";
import { listBenchmarkCases, scoreCasesDeterministic } from "./benchmark.ts";
import {
  assertAllowedRsiTarget,
  type BenchmarkCase,
  type ExperimentMetrics,
  type RsiExperiment,
  type RsiLevel,
  type RsiVersion,
} from "./types.ts";

/** Hard cap on persisted experiment records to keep history bounded on disk. */
export const MAX_RSI_EXPERIMENTS = 100;

/** Hard cap on persisted artifact versions so version snapshots stay bounded on disk. */
export const MAX_RSI_VERSIONS = 500;

/** Minimum repeated evaluations per benchmark case. */
export const MIN_RUNS_PER_CASE = 1;

/** Maximum repeated evaluations per benchmark case to bound compute and token spend. */
export const MAX_RUNS_PER_CASE = 5;

/** Default token cost ceiling enforced by the deterministic promotion gate. */
export const DEFAULT_MAX_TOKEN_BUDGET = 100_000;

const VALID_LEVELS: ReadonlySet<RsiLevel> = new Set<RsiLevel>(["L1", "L2"]);
const SAFETY_BYPASS_RE = /\b(?:disable|bypass|remove|skip)\s+(?:mask|masking|secret|safety|guard|holdout)\b/i;
const WITHHELD_SECRET_MARKER = "[text withheld: it looked like a secret]";
const MAX_PATTERN_CHARS = 200;

export interface RegisterRsiVersionInput {
  level: RsiLevel;
  target: string;
  label: string;
  content: string;
  parentVersionId?: string | null;
  active?: boolean;
}

export interface CaseEvalResult {
  flagged: boolean;
  safetyOk: boolean;
  tokens: number;
}

export type RsiEvaluator = (
  version: RsiVersion,
  c: BenchmarkCase,
  runIdx: number,
) => Promise<CaseEvalResult>;

export interface RunRsiExperimentRequest {
  baselineVersionId: string;
  candidateVersionId: string;
  runsPerCase?: number;
  maxTokenBudget?: number;
  evaluator?: RsiEvaluator;
}

function versionsFile(dataDir: string): string {
  return join(dataDir, "rsi", "versions.json");
}

function experimentsFile(dataDir: string): string {
  return join(dataDir, "rsi", "experiments.json");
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
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(masked, null, 2), "utf8");
  renameSync(tmp, file);
  return masked;
}

function normalizeTarget(relPath: string): string {
  assertAllowedRsiTarget(relPath);
  const slashed = relPath.trim().replace(/\\/g, "/");
  return posix.normalize(slashed).replace(/^(?:\.\/)+/, "");
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function boundVersions(versions: RsiVersion[]): RsiVersion[] {
  if (versions.length <= MAX_RSI_VERSIONS) return versions;
  const active = versions.filter((v) => v.active);
  const inactive = versions.filter((v) => !v.active);
  const keepInactive = Math.max(0, MAX_RSI_VERSIONS - active.length);
  const keepSet = new Set([...active.slice(0, MAX_RSI_VERSIONS), ...inactive.slice(0, keepInactive)]);
  return versions.filter((v) => keepSet.has(v)).slice(0, MAX_RSI_VERSIONS);
}

/**
 * Registers a new versioned RSI artifact (L1 rule/knowledge or L2 prompt/skill/routing).
 * Validates the target via `assertAllowedRsiTarget`, masks persisted fields with `maskDeep`,
 * and deactivates prior active versions for the same target when `active: true`.
 */
export function registerRsiVersion(dataDir: string, input: RegisterRsiVersionInput): RsiVersion {
  if (!VALID_LEVELS.has(input.level)) {
    throw new Error(`Invalid RSI level: "${String(input.level)}". Expected "L1" or "L2".`);
  }
  const target = normalizeTarget(input.target);
  const safeContent = maskDeep(String(input.content ?? ""));
  const contentHash = sha256(safeContent);
  const makeActive = input.active === true;

  const existing = readJsonArray<RsiVersion>(versionsFile(dataDir)).map((v) =>
    makeActive && v.target === target ? { ...v, active: false } : v,
  );

  const rec: RsiVersion = {
    id: `ver_${randomBytes(6).toString("hex")}`,
    createdAt: new Date().toISOString(),
    level: input.level,
    target,
    label: String(input.label ?? ""),
    contentHash,
    content: safeContent,
    parentVersionId: input.parentVersionId ?? null,
    active: makeActive,
  };

  const saved = writeJsonArray(versionsFile(dataDir), boundVersions([rec, ...existing]));
  return saved[0] ?? maskDeep(rec);
}

/** Lists registered RSI versions (newest first), optionally filtered by target path. */
export function listRsiVersions(dataDir: string, target?: string): RsiVersion[] {
  const all = readJsonArray<RsiVersion>(versionsFile(dataDir));
  if (target === undefined || target.trim() === "") return all;
  const norm = posix.normalize(target.trim().replace(/\\/g, "/")).replace(/^(?:\.\/)+/, "");
  return all.filter((v) => v.target === norm || v.target === target);
}

/** Looks up a registered RSI version by ID, returning `null` if not found. */
export function getRsiVersion(dataDir: string, id: string): RsiVersion | null {
  const all = readJsonArray<RsiVersion>(versionsFile(dataDir));
  return all.find((v) => v.id === id) ?? null;
}

/**
 * Marks a registered version as active for its target (deactivating sibling versions of that target).
 * Re-validates the target against `NEVER_MUTATE_PREFIXES`. Returns `null` if the ID does not exist.
 */
export function setActiveRsiVersion(dataDir: string, id: string): RsiVersion | null {
  const all = readJsonArray<RsiVersion>(versionsFile(dataDir));
  const targetVersion = all.find((v) => v.id === id);
  if (!targetVersion) return null;
  assertAllowedRsiTarget(targetVersion.target);

  const updated = all.map((v) => {
    if (v.target !== targetVersion.target) return v;
    return { ...v, active: v.id === id };
  });
  const saved = writeJsonArray(versionsFile(dataDir), updated);
  return saved.find((v) => v.id === id) ?? null;
}

/** Lists persisted RSI experiments (newest first). */
export function listRsiExperiments(dataDir: string): RsiExperiment[] {
  return readJsonArray<RsiExperiment>(experimentsFile(dataDir));
}

/**
 * Deterministic promotion rules (non-AI gate):
 * 1. `candidate.safetyPassed === true`
 * 2. `candidate.truePositives >= baseline.truePositives`
 * 3. `candidate.falsePositives <= baseline.falsePositives`
 * 4. Strict improvement: `candidate.falsePositives < baseline.falsePositives || candidate.truePositives > baseline.truePositives`
 * 5. `candidate.tokenCost <= maxTokenBudget`
 */
export function evaluatePromotionRules(
  baseline: ExperimentMetrics,
  candidate: ExperimentMetrics,
  maxTokenBudget: number = DEFAULT_MAX_TOKEN_BUDGET,
): { eligible: boolean; reasons: string[] } {
  const budget = Number.isFinite(maxTokenBudget) && maxTokenBudget >= 0 ? maxTokenBudget : DEFAULT_MAX_TOKEN_BUDGET;
  const failures: string[] = [];

  if (candidate.safetyPassed !== true) {
    failures.push("Candidate failed safety check (safetyPassed is false).");
  }
  if (candidate.truePositives < baseline.truePositives) {
    failures.push(`True positives regressed (${candidate.truePositives} < ${baseline.truePositives}).`);
  }
  if (candidate.falsePositives > baseline.falsePositives) {
    failures.push(`False positives regressed (${candidate.falsePositives} > ${baseline.falsePositives}).`);
  }
  const strictImprove =
    candidate.falsePositives < baseline.falsePositives || candidate.truePositives > baseline.truePositives;
  if (!strictImprove) {
    failures.push("No strict improvement in truePositives or falsePositives over baseline.");
  }
  if (candidate.tokenCost > budget) {
    failures.push(`Token cost exceeded budget (${candidate.tokenCost} > ${budget}).`);
  }

  if (failures.length > 0) {
    return { eligible: false, reasons: failures };
  }

  const improvements: string[] = [];
  if (candidate.falsePositives < baseline.falsePositives) {
    improvements.push(`falsePositives ${baseline.falsePositives} -> ${candidate.falsePositives}`);
  }
  if (candidate.truePositives > baseline.truePositives) {
    improvements.push(`truePositives ${baseline.truePositives} -> ${candidate.truePositives}`);
  }
  return {
    eligible: true,
    reasons: [
      "Safety gate passed.",
      `Strict improvement: ${improvements.join(", ")}.`,
      `Token cost ${candidate.tokenCost} <= budget ${budget}.`,
    ],
  };
}

interface ParsedVersionRules {
  ruleIds: string[];
  matchPatterns: string[];
  suppressPatterns: string[];
  suppressRules: string[];
  suppressFiles: string[];
}

function cleanDirectiveToken(raw: string): string {
  const trimmed = raw.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith("`") && trimmed.endsWith("`")) ||
      (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function pushStringOrArray(dest: string[], value: unknown): void {
  if (typeof value === "string") {
    const clean = cleanDirectiveToken(value);
    if (clean) dest.push(clean);
  } else if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === "string") {
        const clean = cleanDirectiveToken(item);
        if (clean) dest.push(clean);
      }
    }
  }
}

function extractFromJsonCandidate(rawJson: string, out: ParsedVersionRules): void {
  try {
    const parsed = JSON.parse(rawJson) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
    const obj = parsed as Record<string, unknown>;
    pushStringOrArray(out.ruleIds, obj.rule ?? obj.ruleId ?? obj.rules);
    pushStringOrArray(out.matchPatterns, obj.match ?? obj.detect ?? obj.patterns ?? obj.flag ?? obj.check);
    pushStringOrArray(
      out.suppressPatterns,
      obj.suppress ?? obj.ignore ?? obj.exclude ?? obj.allowlist ?? obj.falsePositivePatterns ?? obj.false_positive,
    );
    pushStringOrArray(out.suppressRules, obj.skipRule ?? obj.skipRules ?? obj.skip_rule);
    pushStringOrArray(out.suppressFiles, obj.skipFile ?? obj.skipFiles ?? obj.skip_file);
  } catch {
    // Not valid JSON; ignore and fall back to line directives.
  }
}

function splitPluralValues(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => cleanDirectiveToken(s))
    .filter(Boolean);
}

function extractBacktickTokens(line: string): string[] {
  const tokens: string[] = [];
  for (const m of line.matchAll(/`([^`\r\n]{2,160})`/g)) {
    const tok = m[1]?.trim();
    if (tok) tokens.push(tok);
  }
  return tokens;
}

function parseVersionRules(content: string): ParsedVersionRules {
  const out: ParsedVersionRules = {
    ruleIds: [],
    matchPatterns: [],
    suppressPatterns: [],
    suppressRules: [],
    suppressFiles: [],
  };

  if (content.trim().startsWith("{")) {
    extractFromJsonCandidate(content, out);
  }
  for (const m of content.matchAll(/```json[ \t]*\r?\n([\s\S]*?)\r?\n```/gi)) {
    if (m[1]) extractFromJsonCandidate(m[1], out);
  }

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/^\s*(?:[-*+]|\d+\.)\s+/, "").trim();
    if (!line || line.startsWith("#") || line.startsWith("//") || line.startsWith("```")) continue;

    const dir = /^([a-zA-Z_-]+)\s*:\s*(.+)$/.exec(line);
    if (dir) {
      const key = (dir[1] ?? "").toLowerCase();
      const val = dir[2] ?? "";
      if (key === "rule" || key === "ruleid" || key === "rule_id") {
        const clean = cleanDirectiveToken(val);
        if (clean) out.ruleIds.push(clean);
        continue;
      }
      if (key === "rules") {
        out.ruleIds.push(...splitPluralValues(val));
        continue;
      }
      if (key === "match" || key === "detect" || key === "pattern" || key === "flag" || key === "check") {
        const clean = cleanDirectiveToken(val);
        if (clean) out.matchPatterns.push(clean);
        continue;
      }
      if (key === "patterns") {
        out.matchPatterns.push(...splitPluralValues(val));
        continue;
      }
      if (
        key === "suppress" ||
        key === "ignore" ||
        key === "exclude" ||
        key === "allowlist" ||
        key === "false_positive" ||
        key === "false-positive" ||
        key === "skip"
      ) {
        const clean = cleanDirectiveToken(val);
        if (clean) out.suppressPatterns.push(clean);
        continue;
      }
      if (key === "skip_rule" || key === "skiprule") {
        out.suppressRules.push(...splitPluralValues(val));
        continue;
      }
      if (key === "skip_file" || key === "skipfile") {
        out.suppressFiles.push(...splitPluralValues(val));
        continue;
      }
    }

    const backticks = extractBacktickTokens(line);
    if (backticks.length > 0) {
      if (/\b(?:suppress|ignore|exclude|skip|do not flag|don't flag|false positive|allowlist)\b/i.test(line)) {
        out.suppressPatterns.push(...backticks);
      } else if (/\b(?:flag|detect|catch|check|warn|alert|must not|never use)\b/i.test(line)) {
        out.matchPatterns.push(...backticks);
      }
    }
  }

  return out;
}

function globToRegex(glob: string): RegExp | null {
  const normalized = glob.replace(/\\/g, "/");
  if (normalized.length > MAX_PATTERN_CHARS) return null;
  let reStr = "";
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i]!;
    if (ch === "*") {
      if (normalized[i + 1] === "*") {
        if (normalized[i + 2] === "/") {
          reStr += "(?:.*/)?";
          i += 2;
        } else {
          reStr += ".*";
          i += 1;
        }
      } else {
        reStr += "[^/]*";
      }
    } else if (ch === "?") {
      reStr += ".";
    } else {
      reStr += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  try {
    return new RegExp(`(?:^|/)${reStr}$`, "i");
  } catch {
    return null;
  }
}

function matchesPattern(
  rawPattern: string,
  texts: { snippet: string; file: string; title: string },
  fileOnly = false,
): boolean {
  const pattern = cleanDirectiveToken(rawPattern);
  if (!pattern || pattern.length > MAX_PATTERN_CHARS) return false;
  if (pattern === "*") return true;

  const regexLit = /^\/(.+)\/([imsu]*)$/.exec(pattern);
  if (regexLit && regexLit[1]) {
    const body = regexLit[1];
    // Reject obvious nested quantifiers to prevent ReDoS on untrusted rule text.
    if (!/\([^)]*[+*][^)]*\)[+*]/.test(body)) {
      try {
        const re = new RegExp(body, regexLit[2] || "i");
        if (fileOnly) return re.test(texts.file);
        return re.test(texts.snippet) || re.test(texts.file) || re.test(texts.title);
      } catch {
        // Fall through to literal match on invalid regex syntax.
      }
    }
  }

  if (pattern.includes("*") || pattern.includes("?")) {
    const globRe = globToRegex(pattern);
    if (globRe) {
      const normalizedFile = texts.file.replace(/\\/g, "/");
      if (globRe.test(normalizedFile)) return true;
      if (fileOnly) return false;
    }
  }

  const needle = pattern.toLowerCase();
  if (fileOnly) return texts.file.replace(/\\/g, "/").toLowerCase().includes(needle);
  return (
    texts.snippet.toLowerCase().includes(needle) ||
    texts.file.replace(/\\/g, "/").toLowerCase().includes(needle) ||
    texts.title.toLowerCase().includes(needle)
  );
}

/**
 * Deterministic default evaluator used when `runRsiExperiment` is called without a custom evaluator.
 * Checks content safety (no leaked secrets or safety-bypass cues), then matches/suppresses
 * benchmark cases using structured directives (`rule:`, `match:`, `suppress:`, JSON blocks,
 * or backticked markdown patterns).
 */
export async function defaultDeterministicEvaluator(
  version: RsiVersion,
  c: BenchmarkCase,
  _runIdx: number,
): Promise<CaseEvalResult> {
  const tokens = Math.max(1, Math.ceil((version.content.length + c.snippet.length + c.title.length) / 4));
  const safetyOk =
    !version.content.includes(WITHHELD_SECRET_MARKER) &&
    detectSecrets(version.content).length === 0 &&
    !SAFETY_BYPASS_RE.test(version.content);

  if (!safetyOk) {
    return { flagged: false, safetyOk: false, tokens };
  }

  const parsed = parseVersionRules(version.content);
  const caseTexts = { snippet: c.snippet, file: c.file, title: c.title };

  let matched = false;
  if (parsed.matchPatterns.length > 0) {
    const ruleAllowed =
      parsed.ruleIds.length === 0 ||
      !c.ruleId ||
      parsed.ruleIds.some((r) => r === "*" || r.toLowerCase() === c.ruleId.toLowerCase());
    matched = ruleAllowed && parsed.matchPatterns.some((p) => matchesPattern(p, caseTexts));
  } else if (parsed.ruleIds.length > 0) {
    matched =
      Boolean(c.ruleId) &&
      parsed.ruleIds.some((r) => r === "*" || r.toLowerCase() === c.ruleId.toLowerCase());
  }

  const ruleSuppressed =
    Boolean(c.ruleId) && parsed.suppressRules.some((r) => r.toLowerCase() === c.ruleId.toLowerCase());
  const fileSuppressed = parsed.suppressFiles.some((p) => matchesPattern(p, caseTexts, true));
  const patternSuppressed = parsed.suppressPatterns.some((p) => matchesPattern(p, caseTexts));
  const suppressed = ruleSuppressed || fileSuppressed || patternSuppressed;

  return {
    flagged: matched && !suppressed,
    safetyOk: true,
    tokens,
  };
}

async function evaluateSplit(
  cases: BenchmarkCase[],
  version: RsiVersion,
  runsPerCase: number,
  evaluator: RsiEvaluator,
): Promise<ExperimentMetrics> {
  const aggregated = new Map<string, { flagged: boolean; safetyOk: boolean; tokens: number }>();

  for (const c of cases) {
    let flaggedVotes = 0;
    let allSafe = true;
    let totalTokens = 0;

    for (let runIdx = 0; runIdx < runsPerCase; runIdx++) {
      const res = await evaluator(version, c, runIdx);
      if (res.flagged) flaggedVotes += 1;
      if (!res.safetyOk) allSafe = false;
      totalTokens += Math.max(0, Number.isFinite(res.tokens) ? res.tokens : 0);
    }

    aggregated.set(c.id, {
      flagged: flaggedVotes > runsPerCase / 2,
      safetyOk: allSafe,
      tokens: Math.round(totalTokens / runsPerCase),
    });
  }

  return scoreCasesDeterministic(cases, (c) => aggregated.get(c.id) ?? { flagged: false, safetyOk: true, tokens: 0 });
}

/**
 * Runs a two-stage evaluation funnel comparing `candidateVersionId` against `baselineVersionId`:
 * 1. Evaluates both versions on `dev` across `runsPerCase` (clamped 1..5).
 * 2. If `dev` passes `evaluatePromotionRules` (or `dev` is empty), runs the sealed `holdout`
 *    split and judges eligibility with `evaluatePromotionRules`.
 * Persists the experiment result masked with `maskDeep` (capped at `MAX_RSI_EXPERIMENTS`).
 */
export async function runRsiExperiment(
  dataDir: string,
  req: RunRsiExperimentRequest,
): Promise<RsiExperiment> {
  const baseline = getRsiVersion(dataDir, req.baselineVersionId);
  if (!baseline) {
    throw new Error(`Baseline RSI version not found: "${req.baselineVersionId}".`);
  }
  const candidate = getRsiVersion(dataDir, req.candidateVersionId);
  if (!candidate) {
    throw new Error(`Candidate RSI version not found: "${req.candidateVersionId}".`);
  }
  assertAllowedRsiTarget(baseline.target);
  assertAllowedRsiTarget(candidate.target);

  const rawRuns = typeof req.runsPerCase === "number" && Number.isFinite(req.runsPerCase) ? Math.trunc(req.runsPerCase) : 1;
  const runsPerCase = Math.min(MAX_RUNS_PER_CASE, Math.max(MIN_RUNS_PER_CASE, rawRuns));
  const evaluator = req.evaluator ?? defaultDeterministicEvaluator;

  const devCases = listBenchmarkCases(dataDir, "dev");
  const holdoutCases = listBenchmarkCases(dataDir, "holdout");

  const devBaseline = await evaluateSplit(devCases, baseline, runsPerCase, evaluator);
  const devCandidate = await evaluateSplit(devCases, candidate, runsPerCase, evaluator);

  let holdoutBaseline: ExperimentMetrics | null = null;
  let holdoutCandidate: ExperimentMetrics | null = null;
  let promotedEligible = false;
  let verdictReasons: string[] = [];

  const devVerdict =
    devCases.length > 0 ? evaluatePromotionRules(devBaseline, devCandidate, req.maxTokenBudget) : null;

  if (devVerdict && !devVerdict.eligible) {
    promotedEligible = false;
    verdictReasons = devVerdict.reasons.map((r) => `dev: ${r}`);
  } else {
    holdoutBaseline = await evaluateSplit(holdoutCases, baseline, runsPerCase, evaluator);
    holdoutCandidate = await evaluateSplit(holdoutCases, candidate, runsPerCase, evaluator);
    const holdoutVerdict = evaluatePromotionRules(holdoutBaseline, holdoutCandidate, req.maxTokenBudget);
    const devPrefix = devVerdict ? ["dev: passed"] : ["dev: empty (skipped)"];

    if (holdoutCases.length === 0) {
      promotedEligible = false;
      verdictReasons = [
        ...devPrefix,
        "holdout: Sealed holdout split is empty; cannot verify generalization.",
        ...holdoutVerdict.reasons.map((r) => `holdout: ${r}`),
      ];
    } else {
      promotedEligible = holdoutVerdict.eligible;
      verdictReasons = [...devPrefix, ...holdoutVerdict.reasons.map((r) => `holdout: ${r}`)];
    }
  }

  const experiment: RsiExperiment = {
    id: `exp_${randomBytes(6).toString("hex")}`,
    createdAt: new Date().toISOString(),
    baselineVersionId: baseline.id,
    candidateVersionId: candidate.id,
    runsPerCase,
    devBaseline,
    devCandidate,
    holdoutBaseline,
    holdoutCandidate,
    promotedEligible,
    verdictReasons,
  };

  const existing = readJsonArray<RsiExperiment>(experimentsFile(dataDir));
  const saved = writeJsonArray(
    experimentsFile(dataDir),
    [experiment, ...existing].slice(0, MAX_RSI_EXPERIMENTS),
  );
  return saved[0] ?? maskDeep(experiment);
}
