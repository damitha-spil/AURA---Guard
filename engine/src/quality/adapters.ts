// Quality adapters (plan phase 2A): one contract over the measures and scanners REO already has.
//
//   Class A  reads text only (code metrics). Runs for any branch.
//   Class B  runs a trusted, built-in or CLI scanner over the working folder. Runs only for the
//            worktree, or when HEAD is the requested commit and the worktree is clean.
//            Network-using scanners (Semgrep, OSV) run only when the request opts in.
//   Class C  would execute the reviewed repository's own code or configuration (lint, build,
//            tests). Listed as unavailable: it needs an owner decision. The registry refuses it.
//
// Identity: a finding's title holds no value that changes (no counts, no versions, no line
// numbers). Its evidence holds what identifies it: a function name and its place among same-named
// functions in the file, a duplicate block's hash, a symbol, a canonical cycle, a commit and file.
// Results are uncapped where the metrics module allows it; any cap a scanner reports is its status.
//
// Every adapter returns status measured | partial | not_measured | failed | skipped. A tool
// version of null means the result can never auto-fix a finding (findings.ts enforces that).

import { isAbsolute, relative } from "node:path";
import type { GuardConfig } from "../types.ts";
import { measureCode, uncappedLists, type CodeMetrics, type DuplicateBlock, type FunctionMetric, type SourceFile } from "./metrics.ts";
import type { FindingDraft, FindingCategory, FindingSeverity } from "./findings.ts";
import type { SourceSet } from "./source.ts";
import { reviewAstGrep, qeArchBoundaries, qeDeadCodeScan } from "../qe/tier0_suite.ts";
import { secDependencyCves, secGitleaksHistory, secSemgrepScan } from "../qa/devsecops_suite.ts";

/** Version tag for the built-in rules. Bump it when a built-in rule changes, so "fixed" stays honest. */
export const BUILTIN_VERSION = "1"; // reason: a changed rule must not prove a finding fixed from an older scan

/** Complexity above this is reported. Same limit as the metrics module's own count. */
export const ADAPTER_COMPLEXITY_LIMIT = 15; // reason: matches CYCLOMATIC_LIMIT in metrics.ts
/** Long-function limit in lines. Same as the metrics module. */
export const ADAPTER_LONG_LINES = 80; // reason: matches LONG_FUNCTION_LINES in metrics.ts

export type AdapterClass = "A" | "B" | "C";
export type AdapterStatus = "measured" | "partial" | "not_measured" | "failed" | "skipped";

export interface AdapterContext {
  cfg: GuardConfig;
  repoId: string;
  repoPath: string;
  /** History key (canonical), or WORKTREE@branch. */
  branch: string;
  /** Commit read by the source set. Null for the worktree. */
  sha: string | null;
  worktree: boolean;
  /** True when HEAD is the requested commit and the worktree is clean. Only then may class B run for a commit. */
  cleanHead: boolean;
  source: SourceSet;
  /** Network adapters run only when the request opted in. */
  network: { semgrep: boolean; osv: boolean };
  /** Metrics already measured by the snapshot. When present, measure-code reuses them instead of measuring again. */
  metrics?: CodeMetrics;
}

export interface AdapterRunResult {
  status: AdapterStatus;
  toolVersion: string | null;
  findings: FindingDraft[];
  /** Repo paths this run measured. Only a measured run may prove a finding gone. Unknown: []. */
  filesMeasured: string[];
  notes: string[];
}

export interface AdapterInfo {
  id: string;
  class: AdapterClass;
  network: boolean;
  description: string;
  /** "available" when the adapter can run, "unavailable" for class C, with the reason in note. */
  availability: "available" | "unavailable";
  note: string;
}

export interface QualityAdapter {
  id: string;
  class: Exclude<AdapterClass, "C">;
  network: boolean;
  description: string;
  detect(): Promise<{ present: boolean; note: string }>;
  run(ctx: AdapterContext, signal?: AbortSignal): Promise<AdapterRunResult>;
}

/**
 * HIGH_ENTROPY hits are weak evidence: random-looking text in code is common. They are "unknown" with a
 * review note, so the gate stays incomplete instead of failing. Real key patterns keep high.
 */
export function gitleaksSeverity(kind: string): FindingSeverity {
  return /ENTROPY/i.test(kind) ? "unknown" : "high";
}

/** A path as the repo sees it, or null when it is outside the repo. Absolute local paths are never stored. */
export function toRepoRelative(repoPath: string, p: string): string | null {
  const norm = p.replace(/\\/g, "/");
  if (!isAbsolute(p)) return norm;
  const rel = relative(repoPath, p);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return null;
  return rel.replace(/\\/g, "/");
}

/** The cycle written from its smallest member, so the same loop always has the same text. */
export function canonicalCycle(cycle: readonly string[]): string {
  const nodes = cycle.length > 1 && cycle[0] === cycle[cycle.length - 1] ? cycle.slice(0, -1) : [...cycle];
  if (nodes.length === 0) return "";
  let best = 0;
  for (let i = 1; i < nodes.length; i++) if (nodes[i]! < nodes[best]!) best = i;
  return [...nodes.slice(best), ...nodes.slice(0, best)].join(" -> ");
}

function draftFor(
  ctx: AdapterContext,
  source: string,
  toolVersion: string | null,
  d: {
    ruleId: string | null;
    category: FindingCategory;
    severity: FindingSeverity;
    title: string;
    description: string;
    file: string | null;
    line: number | null;
    endLine?: number | null;
    evidence: string | null;
    recommendation?: string | null;
  },
): FindingDraft {
  return {
    repoId: ctx.repoId,
    branch: ctx.branch,
    source,
    sourceKind: "tool",
    toolVersion,
    ruleId: d.ruleId,
    category: d.category,
    severity: d.severity,
    confidence: null,
    title: d.title,
    description: d.description,
    file: d.file,
    line: d.line,
    endLine: d.endLine ?? null,
    evidence: d.evidence,
    recommendation: d.recommendation ?? null,
  };
}

/** The file's functions, each with its place among same-named functions in source order. */
function identified(functions: readonly FunctionMetric[]): { f: FunctionMetric; key: string }[] {
  const seen = new Map<string, number>();
  return functions.map((f) => {
    const k = `${f.file}\u0000${f.name}`;
    const n = seen.get(k) ?? 0;
    seen.set(k, n + 1);
    return { f, key: `${f.name}#${n}` };
  });
}

/**
 * Findings from the code metrics, uncapped. Low severity on purpose: maintainability advice must not
 * block a merge. Titles carry no numbers; the complexity is in the description.
 */
export function metricsFindings(ctx: AdapterContext, m: CodeMetrics, toolVersion: string | null): FindingDraft[] {
  const { functions, duplicates } = uncappedLists(m);
  const out: FindingDraft[] = [];
  for (const { f, key } of identified(functions)) {
    if (f.cyclomatic > ADAPTER_COMPLEXITY_LIMIT) {
      out.push(draftFor(ctx, "measure-code", toolVersion, {
        ruleId: "complexity",
        category: "maintainability",
        severity: "medium",
        title: `Complex function ${f.name}`,
        description: `Cyclomatic complexity ${f.cyclomatic} is above ${ADAPTER_COMPLEXITY_LIMIT}. Approximate: a small lexer, not a compiler.`,
        file: f.file,
        line: f.line,
        endLine: f.endLine,
        evidence: key,
        recommendation: "Split the function into smaller steps with names.",
      }));
    }
    if (f.lines > ADAPTER_LONG_LINES) {
      out.push(draftFor(ctx, "measure-code", toolVersion, {
        ruleId: "long-function",
        category: "maintainability",
        severity: "low",
        title: `Long function ${f.name}`,
        description: `The function is longer than ${ADAPTER_LONG_LINES} lines.`,
        file: f.file,
        line: f.line,
        endLine: f.endLine,
        evidence: key,
      }));
    }
  }
  for (const d of duplicates) {
    const first = d.places[0];
    out.push(draftFor(ctx, "measure-code", toolVersion, {
      ruleId: "duplication",
      category: "maintainability",
      severity: "low",
      title: "Duplicated code block",
      description: `The same block of normalised code appears in ${d.places.length} places (${d.lines} lines).`,
      file: first?.file ?? null,
      line: first?.line ?? null,
      endLine: first?.endLine ?? null,
      evidence: d.hash,
    }));
  }
  return out;
}

const measureCodeAdapter: QualityAdapter = {
  id: "measure-code",
  class: "A",
  network: false,
  description: "Cyclomatic complexity, long functions and duplicated code in TypeScript, JavaScript, Rust and C# source.",
  async detect() {
    return { present: true, note: "Built in; reads text only." };
  },
  async run(ctx) {
    const files: SourceFile[] = ctx.source.sources.map((s) => ({ path: s.path, text: s.text }));
    if (files.length === 0) {
      return { status: "not_measured", toolVersion: null, findings: [], filesMeasured: [], notes: ["No supported source file was read."] };
    }
    const toolVersion = `measure-code-builtin-${BUILTIN_VERSION}`;
    const m = ctx.metrics ?? measureCode(files);
    const notes = [...m.notes];
    const truncated = ctx.source.truncated;
    const status: AdapterStatus = truncated || m.status !== "measured" ? "partial" : "measured";
    if (truncated) notes.push("The source read was truncated; complexity and duplication cover only the files read.");
    return {
      status,
      toolVersion,
      findings: metricsFindings(ctx, m, toolVersion),
      // Only a whole, unpartial measure may prove a finding gone. Anything less claims no file.
      filesMeasured: status === "measured" ? files.map((f) => f.path) : [],
      notes,
    };
  },
};

/** A built-in engine gets a version tag. An external CLI has an unknown version, so its findings never auto-fix. */
function versionOf(engine: string): string | null {
  return engine.startsWith("builtin") ? `${engine}-${BUILTIN_VERSION}` : null;
}

function classBSkipped(ctx: AdapterContext, id: string): AdapterRunResult | null {
  if (ctx.worktree || ctx.cleanHead) return null;
  return {
    status: "skipped",
    toolVersion: null,
    findings: [],
    filesMeasured: [],
    notes: [`${id} reads the working folder. It is skipped for branch ${ctx.branch}; it runs for the worktree or for a clean HEAD at the requested commit.`],
  };
}

function classBNetworkOff(id: string): AdapterRunResult {
  return {
    status: "skipped",
    toolVersion: null,
    findings: [],
    filesMeasured: [],
    notes: [`${id} may use the network. It is off unless the request opts in.`],
  };
}

function classBAdapter(
  id: string,
  description: string,
  opts: { network: boolean; needsNetwork?: "semgrep" | "osv" },
  run: (ctx: AdapterContext, signal?: AbortSignal) => Promise<AdapterRunResult>,
): QualityAdapter {
  return {
    id,
    class: "B",
    network: opts.network,
    description,
    async detect() {
      return { present: true, note: opts.network ? "Uses the network when opted in." : "Reads the working folder; no network." };
    },
    async run(ctx, signal) {
      const skip = classBSkipped(ctx, id);
      if (skip) return skip;
      if (opts.needsNetwork && !ctx.network[opts.needsNetwork]) return classBNetworkOff(id);
      return run(ctx, signal);
    },
  };
}

/** Class B scanners read their own file lists, which REO does not see. They claim no files. */
const CLASS_B_CLAIMS_NO_FILES: string[] = [];

const astGrepAdapter = classBAdapter("ast-grep", "Structural rules (built-in or ast-grep CLI).", { network: false }, async (ctx) => {
  const r = await reviewAstGrep(ctx.cfg, { repo: ctx.repoId, targetDir: ctx.repoPath });
  const version = versionOf(r.engine);
  return {
    status: r.status,
    toolVersion: version,
    findings: r.findings.map((f) => draftFor(ctx, "ast-grep", version, {
      ruleId: f.ruleId,
      category: /secret|shell|html/.test(f.ruleId) ? "security" : "bug",
      severity: f.severity,
      title: f.ruleId,
      description: f.message,
      file: f.file,
      line: f.line || null,
      evidence: f.snippet,
    })),
    filesMeasured: CLASS_B_CLAIMS_NO_FILES,
    notes: [r.note],
  };
});

const archAdapter = classBAdapter("arch-boundaries", "Layer boundaries and circular imports (built-in).", { network: false }, async (ctx) => {
  const r = await qeArchBoundaries(ctx.cfg, { repo: ctx.repoId, targetDir: ctx.repoPath });
  const version = versionOf(r.engine);
  const findings: FindingDraft[] = [
    ...r.boundaryViolations.map((v) => draftFor(ctx, "arch-boundaries", version, {
      ruleId: "boundary",
      category: "architecture",
      severity: "medium",
      title: "Layer boundary violation",
      description: v.rule,
      file: v.from,
      line: null,
      evidence: `${v.from} -> ${v.to}`,
    })),
    ...r.circularDependencies.map((cyc) => draftFor(ctx, "arch-boundaries", version, {
      ruleId: "circular",
      category: "architecture",
      severity: "medium",
      title: "Circular dependency cycle",
      description: `Modules import each other in a loop: ${cyc.join(" -> ")}.`,
      file: cyc[0] ?? null,
      line: null,
      evidence: canonicalCycle(cyc),
    })),
  ];
  return { status: r.status, toolVersion: version, findings, filesMeasured: CLASS_B_CLAIMS_NO_FILES, notes: [r.note] };
});

const deadCodeAdapter = classBAdapter("dead-code", "Unused exports and files (built-in graph).", { network: false }, async (ctx) => {
  const r = await qeDeadCodeScan(ctx.cfg, { repo: ctx.repoId, targetDir: ctx.repoPath });
  const version = versionOf(r.engine);
  const findings = r.unusedExports.map((u) => draftFor(ctx, "dead-code", version, {
    ruleId: "unused-export",
    category: "maintainability",
    severity: "low",
    title: "Unused export",
    description: `Exported symbol ${u.symbol} is not referenced by the modules that were scanned.`,
    file: u.file,
    line: u.line || null,
    evidence: u.symbol,
  }));
  return { status: r.status, toolVersion: version, findings, filesMeasured: CLASS_B_CLAIMS_NO_FILES, notes: [r.note] };
});

const cveAdapter = classBAdapter("dependency-cves", "Known vulnerabilities in lock files (OSV CLI when opted in, else built-in list).", { network: true, needsNetwork: "osv" }, async (ctx) => {
  const r = await secDependencyCves(ctx.cfg, { repo: ctx.repoId, targetDir: ctx.repoPath, recordDefects: false });
  const version = versionOf(r.engine);
  const fileOf = (p: string | null): string | null => (p ? toRepoRelative(ctx.repoPath, p) : null);
  const findings: FindingDraft[] = [
    ...r.vulnerabilities.map((v) => draftFor(ctx, "dependency-cves", version, {
      ruleId: v.id,
      category: "dependency",
      severity: v.severity,
      title: `${v.id}: ${v.packageName}`,
      description: `${v.summary}${v.fixedIn ? ` (fixed in ${v.fixedIn})` : ""}`,
      file: fileOf(v.sourceFile),
      line: null,
      evidence: `${v.packageName}@${v.installedVersion}`,
    })),
    // An advisory with no readable severity is kept with "unknown", so the gate reports it as incomplete.
    ...r.unknownSeverity.map((v) => draftFor(ctx, "dependency-cves", version, {
      ruleId: v.id,
      category: "dependency",
      severity: "unknown",
      title: `${v.id}: ${v.packageName} (severity unknown)`,
      description: v.summary,
      file: fileOf(v.sourceFile),
      line: null,
      evidence: `${v.packageName}@${v.installedVersion}`,
    })),
  ];
  return { status: r.status, toolVersion: version, findings, filesMeasured: CLASS_B_CLAIMS_NO_FILES, notes: [r.note] };
});

const semgrepAdapter = classBAdapter("semgrep", "SAST rules (Semgrep CLI when opted in, else built-in OWASP rules).", { network: true, needsNetwork: "semgrep" }, async (ctx) => {
  const r = await secSemgrepScan(ctx.cfg, { repo: ctx.repoId, targetDir: ctx.repoPath, recordDefects: false });
  const version = versionOf(r.engine);
  // Built-in rules are named as built-in, never as Semgrep.
  const builtin = r.engine.startsWith("builtin");
  const source = builtin ? r.engine : "semgrep";
  const notes = builtin ? ["Semgrep CLI not used: built-in SAST rules ran.", r.note] : [r.note];
  return {
    status: r.status,
    toolVersion: version,
    findings: r.findings.map((f) => draftFor(ctx, source, version, {
      ruleId: f.ruleId,
      category: "security",
      severity: f.severity,
      title: f.ruleId,
      description: f.message,
      file: f.file,
      line: f.line || null,
      evidence: f.snippet,
    })),
    filesMeasured: CLASS_B_CLAIMS_NO_FILES,
    notes,
  };
});

const gitleaksAdapter = classBAdapter("gitleaks-history", "Secrets in git history (built-in scanner or gitleaks CLI).", { network: false }, async (ctx) => {
  const r = await secGitleaksHistory(ctx.cfg, { repo: ctx.repoId, targetDir: ctx.repoPath });
  const version = versionOf(r.engine);
  return {
    status: r.status,
    toolVersion: version,
    findings: r.findings.map((f) => draftFor(ctx, "gitleaks-history", version, {
      ruleId: f.secretKind,
      category: "security",
      severity: gitleaksSeverity(f.secretKind),
      title: `Secret of kind ${f.secretKind} in history`,
      // The first commit that held it, the file and the kind. No value, no preview, no hash of the value.
      description: `A secret-like value was found in commit ${f.commitSha.slice(0, 12)}. The value is not stored.`,
      file: f.file,
      line: f.line || null,
      evidence: `${f.commitSha}|${f.file}|${f.secretKind}`,
      recommendation: gitleaksSeverity(f.secretKind) === "unknown" ? "Needs review: random-looking text is weak evidence. Confirm whether it is a real credential." : "Rotate the credential. Removing it from history does not make it safe.",
    })),
    filesMeasured: CLASS_B_CLAIMS_NO_FILES,
    notes: [r.note],
  };
});

/** Class A and B adapters REO can run. Class C is listed separately and never runs. */
export const ADAPTERS: readonly QualityAdapter[] = [measureCodeAdapter, astGrepAdapter, archAdapter, deadCodeAdapter, cveAdapter, semgrepAdapter, gitleaksAdapter];

/** Class C tools: listed so the owner sees them, never run. Each needs an ADR and a sandbox first. */
const CLASS_C_LISTED: readonly { id: string; description: string }[] = [
  { id: "eslint", description: "Lint with the repository's own configuration." },
  { id: "tsc", description: "Type check with the repository's own configuration." },
  { id: "clippy", description: "Rust lint with the repository's own toolchain." },
  { id: "dotnet", description: "Build and analyse with the repository's own SDK." },
  { id: "tests", description: "Run the repository's test suite." },
];

export const CLASS_C_NOTE = "needs an owner decision";

/** Adapter registration. A class C adapter is refused: it would execute reviewed code. */
export function assertRunnable(a: { id: string; class: AdapterClass }): void {
  if (a.class === "C") throw new Error(`Adapter ${a.id} is class C and cannot run: ${CLASS_C_NOTE}.`);
}

export function listAdapters(): AdapterInfo[] {
  const runnable: AdapterInfo[] = ADAPTERS.map((a) => ({
    id: a.id,
    class: a.class,
    network: a.network,
    description: a.description,
    availability: "available",
    note: a.network ? "Off unless the request opts in." : "Runs when the branch rules allow it.",
  }));
  const listed: AdapterInfo[] = CLASS_C_LISTED.map((c) => ({
    id: c.id,
    class: "C",
    network: false,
    description: c.description,
    availability: "unavailable",
    note: CLASS_C_NOTE,
  }));
  return [...runnable, ...listed];
}

/** Runs one adapter. Refuses class C before anything starts. */
export async function runAdapter(a: QualityAdapter, ctx: AdapterContext, signal?: AbortSignal): Promise<AdapterRunResult> {
  assertRunnable(a);
  if (signal?.aborted) return { status: "skipped", toolVersion: null, findings: [], filesMeasured: [], notes: ["Stopped before this adapter started."] };
  try {
    return await a.run(ctx, signal);
  } catch (e) {
    return { status: "failed", toolVersion: null, findings: [], filesMeasured: [], notes: [e instanceof Error ? e.message : "Adapter failed."] };
  }
}
