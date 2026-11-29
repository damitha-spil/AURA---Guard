// Wave 2 DevSecOps SAST, Git Secret History, Dependency SCA Gate, and Localhost Nuclei Suite:
// 1. sec_semgrep_scan (Semgrep CLI / SARIF v2.1.0 ingestion / built-in OWASP static SAST -> SHA-256 Defects)
// 2. sec_gitleaks_history (gitleaks / read-only git log -p secret scanner with strict redaction)
// 3. sec_dependency_cves (osv-scanner / trivy / lockfile CVE & Dockerfile gate -> BLOCK_RELEASE on Critical/High)
// 4. sec_nuclei_local (nuclei / built-in security template probe locked strictly to 127.0.0.1 / localhost)

import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { QualityVerdict } from "../automation/harness.ts";
import { PROJECT_NAME } from "../brand.ts";
import { upsertDefect } from "../defects/store.ts";
import { detectSecrets } from "../mask/detectors.ts";
import { isTestPath } from "../review/tier0.ts";
import { scanStatusFor, type ScanStatus } from "../qe/tier0_suite.ts";
import { safeGitSync } from "../repos/safe-git.ts";
import type { GuardConfig } from "../types.ts";
import { resolveTargetRepo, runOptionalCli, walkRepoSourceFiles } from "../util/cli-runner.ts";
import { maskDeep } from "./safe-out.ts";
import { isLocalUrl, loadForbidden } from "./safety.ts";

/** Bound per-host Nuclei probe timeout. */
const NUCLEI_TIMEOUT_MS = 4_000;
/** Maximum source files the built-in SAST walk reads. Hitting it makes the scan partial. */
const MAX_SEMGREP_FILES = 350;
/** Maximum SAST findings kept per built-in scan. Hitting it makes the scan partial. */
const MAX_SAST_FINDINGS = 60;
/** Maximum commits the built-in secret-history scan reads. Hitting it makes the scan partial. */
const MAX_GITLEAKS_COMMITS = 100;
/** Maximum secret findings kept per history scan. Hitting it makes the scan partial. */
const MAX_SECRET_FINDINGS = 50;
/** Wall-clock bound for one osv-scanner run. A run that exceeds it is treated as failed (built-in list used). */
export const OSV_TIMEOUT_MS = 15_000;
/** Wall-clock bound for one gitleaks CLI run. */
export const GITLEAKS_TIMEOUT_MS = 15_000;
/** Wall-clock bound for one semgrep CLI run. */
export const SEMGREP_TIMEOUT_MS = 15_000;
/** Maximum CVE findings returned per report. */
const MAX_CVE_FINDINGS_REPORTED = 50;
/** CVSS v3 qualitative bands (FIRST.org): 9.0+ critical, 7.0+ high, 4.0+ medium, above 0 low. */
const CVSS_CRITICAL_MIN = 9;
const CVSS_HIGH_MIN = 7;
const CVSS_MEDIUM_MIN = 4;

/** Release gate of the dependency check. NOT_MEASURED means nothing was scanned; it is never a pass. */
export type DependencyGate = QualityVerdict | "NOT_MEASURED";

export interface SastFinding {
  ruleId: string;
  severity: "critical" | "high" | "medium" | "low";
  file: string;
  line: number;
  message: string;
  snippet: string;
}

export interface SemgrepScanReport {
  generatedAt: string;
  engine: "semgrep-sarif" | "sarif-ingest" | "builtin-owasp-sast";
  repo: string;
  totalFindings: number;
  defectsIngested: number;
  /** measured, partial (a cap was hit) or not_measured (nothing scanned). */
  status: ScanStatus;
  note: string;
  findings: SastFinding[];
}

export interface SecretLeakFinding {
  commitSha: string;
  file: string;
  line: number;
  secretKind: string;
  redactedPreview: string;
}

export interface GitleaksReport {
  generatedAt: string;
  engine: "gitleaks-cli" | "builtin-git-scanner";
  repo: string;
  commitsScanned: number;
  leaksFound: number;
  status: ScanStatus;
  note: string;
  findings: SecretLeakFinding[];
}

export interface CveFinding {
  id: string;
  packageName: string;
  installedVersion: string;
  /** Lowest published fixed version newer than the installed one, from the advisory's affected ranges; null when none is published. */
  fixedIn: string | null;
  severity: "critical" | "high" | "medium" | "low";
  sourceFile: string;
  summary: string;
}

/** An advisory whose severity could not be read from the scanner output. Counted in unknownCount; never a pass. */
export type UnknownSeverityCve = Omit<CveFinding, "severity">;

export interface DependencyCveReport {
  generatedAt: string;
  engine: "osv-scanner-cli" | "builtin-sca";
  repo: string;
  lockfilesScanned: number;
  packagesChecked: number;
  criticalCount: number;
  highCount: number;
  mediumCount: number;
  unknownCount: number;
  /** measured = full OSV scan; partial = built-in list of known CVEs only; not_measured = no lockfile or repo. */
  status: "measured" | "partial" | "not_measured";
  note: string;
  releaseGate: DependencyGate;
  vulnerabilities: CveFinding[];
  unknownSeverity: UnknownSeverityCve[];
}

export interface NucleiFinding {
  templateId: string;
  severity: "critical" | "high" | "medium" | "low" | "info";
  target: string;
  matchedAt: string;
  detail: string;
}

export interface NucleiLocalReport {
  generatedAt: string;
  engine: "nuclei-cli" | "builtin-nuclei-templates";
  baseUrl: string;
  templatesRun: number;
  matchedCount: number;
  status: ScanStatus;
  note: string;
  findings: NucleiFinding[];
}

const OWASP_SAST_RULES: readonly {
  id: string;
  severity: SastFinding["severity"];
  re: RegExp;
  message: string;
}[] = [
  {
    id: "owasp.sql-injection.string-interpolation",
    severity: "critical",
    re: /\b(?:SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM)\b[^`"']*(?:\$\{|['"]\s*\+\s*[A-Za-z_])/i,
    message: "SQL query uses string concatenation or interpolation; use parameterized queries.",
  },
  {
    id: "owasp.command-injection.shell-true",
    severity: "high",
    re: /\b(?:spawn|execFile|exec)\s*\([^)]*shell\s*:\s*true\b/,
    message: "Subprocess spawned with shell:true; pass an explicit binary & argument array.",
  },
  {
    id: "owasp.xss.unsafe-dom-sink",
    severity: "high",
    re: /\.innerHTML\s*=|\bdocument\.write\s*\(|\bdangerouslySetInnerHTML\b/,
    message: "Direct DOM HTML sink without sanitization risks Cross-Site Scripting (XSS).",
  },
  {
    id: "owasp.crypto.weak-digest",
    severity: "medium",
    re: /\bcreateHash\s*\(\s*["'](?:md5|sha1)["']\s*\)/i,
    message: "Weak hash algorithm (MD5/SHA1) detected; use SHA-256/512 or scrypt/argon2 for credentials.",
  },
  {
    id: "owasp.ssrf.unvalidated-request-url",
    severity: "high",
    re: /\bfetch\s*\(\s*(?:req\.query|req\.body|params|urlInput)\b/,
    message: "Server-side fetch directly uses request-supplied URL without allowlist/loopback validation.",
  },
];

function parseSarifText(rawSarif: string, repoRoot: string): SastFinding[] {
  const parsed = JSON.parse(rawSarif) as {
    runs?: Array<{
      results?: Array<{
        ruleId?: string;
        level?: string;
        message?: { text?: string };
        locations?: Array<{ physicalLocation?: { artifactLocation?: { uri?: string }; region?: { startLine?: number; snippet?: { text?: string } } } }>;
      }>;
    }>;
  };
  const out: SastFinding[] = [];
  for (const run of parsed.runs ?? []) {
    for (const r of run.results ?? []) {
      const loc = r.locations?.[0]?.physicalLocation;
      const uri = loc?.artifactLocation?.uri ?? "unknown";
      const file = uri.startsWith("file://") ? uri : relative(repoRoot, uri).startsWith("..") ? uri : relative(repoRoot, uri).replace(/\\/g, "/");
      const level = (r.level ?? "warning").toLowerCase();
      const severity: SastFinding["severity"] = level === "error" ? "high" : level === "note" ? "low" : "medium";
      out.push({
        ruleId: r.ruleId || "semgrep.finding",
        severity,
        file,
        line: loc?.region?.startLine ?? 1,
        message: r.message?.text || "SARIF static security finding",
        snippet: (loc?.region?.snippet?.text ?? "").slice(0, 120),
      });
    }
  }
  return out;
}

/** 1. Semgrep SAST & SARIF v2.1.0 Defect Ingestion Engine. */
export async function secSemgrepScan(
  cfg: GuardConfig,
  opts: { repo?: string; targetDir?: string; sarifJson?: string; recordDefects?: boolean } = {},
): Promise<SemgrepScanReport> {
  const target = resolveTargetRepo(cfg, opts.repo, opts.targetDir);
  const repoId = target?.id ?? "custom";
  const repoRoot = target?.path ?? cfg.root;

  let engine: SemgrepScanReport["engine"] = "builtin-owasp-sast";
  let findings: SastFinding[] = [];

  if (opts.sarifJson?.trim()) {
    engine = "sarif-ingest";
    findings = parseSarifText(opts.sarifJson, repoRoot);
  } else if (target) {
    const cli = await runOptionalCli("semgrep", ["--config", "auto", "--sarif", "--quiet", target.path], { timeoutMs: SEMGREP_TIMEOUT_MS });
    if (cli.available && cli.stdout.trim().startsWith("{")) {
      try {
        engine = "semgrep-sarif";
        findings = parseSarifText(cli.stdout, target.path);
      } catch {
        /* fallback cleanly */
      }
    }
  }

  // SARIF input or semgrep CLI output is a measured result; the built-in walk sets its own status below.
  let status: { status: ScanStatus; note: string } = { status: "measured", note: "Read SARIF findings from the input or the semgrep CLI." };

  if (engine === "builtin-owasp-sast" && !target) {
    status = scanStatusFor(false, 0, MAX_SEMGREP_FILES);
  }

  if (engine === "builtin-owasp-sast" && target) {
    const files = walkRepoSourceFiles(target.path, {
      maxFiles: MAX_SEMGREP_FILES,
      exts: [".ts", ".tsx", ".js", ".jsx", ".mjs", ".py", ".cs", ".rs"],
    });
    status = scanStatusFor(true, files.length, MAX_SEMGREP_FILES);
    for (const rel of files) {
      if (isTestPath(rel) || findings.length >= MAX_SAST_FINDINGS) continue;
      let raw = "";
      try {
        raw = readFileSync(join(target.path, rel), "utf8");
      } catch {
        continue;
      }
      const lines = raw.split(/\r?\n/);
      for (let i = 0; i < lines.length && findings.length < MAX_SAST_FINDINGS; i++) {
        const line = lines[i] ?? "";
        for (const rule of OWASP_SAST_RULES) {
          if (rule.re.test(line)) {
            findings.push({
              ruleId: rule.id,
              severity: rule.severity,
              file: rel,
              line: i + 1,
              message: rule.message,
              snippet: line.trim().slice(0, 120),
            });
          }
        }
      }
    }
  }

  if (engine === "builtin-owasp-sast" && findings.length >= MAX_SAST_FINDINGS && status.status === "measured") {
    status = { status: "partial", note: `Stopped at the ${MAX_SAST_FINDINGS}-finding cap; later findings were not kept.` };
  }

  // A repo ignore file can hide findings from semgrep. Flags are not changed here; the result is only marked partial.
  if (target && engine !== "sarif-ingest") {
    const ignoreFiles = repoScanConfigFiles(target.path, REPO_IGNORE_FILE_SEMGREP);
    if (ignoreFiles.length > 0 && status.status !== "not_measured") {
      status = {
        status: "partial",
        note: `${status.note} Repo file(s) ${ignoreFiles.join(", ")} can hide findings from semgrep, so its results may be incomplete.`,
      };
    }
  }

  let defectsIngested = 0;
  if (opts.recordDefects !== false) {
    for (const f of findings.filter((x) => x.severity === "critical" || x.severity === "high").slice(0, 15)) {
      upsertDefect(cfg.dataDir, {
        appName: PROJECT_NAME,
        branch: "current",
        commitSha: "",
        testedBy: "SPIL REO DevSecOps Agent",
        assignedTo: "",
        agentSource: "security",
        severity: f.severity,
        title: `${f.ruleId}: ${f.file}:${f.line}`,
        expected: "Code passes OWASP SAST security checks without high/critical vulnerabilities.",
        actual: f.message,
        reproSteps: ["Run sec_semgrep_scan on repository"],
        codeSuggestion: f.snippet,
        fileRef: `${f.file}:${f.line}`,
        evidencePaths: [],
      });
      defectsIngested++;
    }
  }

  return maskDeep({
    generatedAt: new Date().toISOString(),
    engine,
    repo: repoId,
    totalFindings: findings.length,
    defectsIngested,
    status: status.status,
    note: status.note,
    findings,
  });
}

function redactSecretValue(raw: string): string {
  const prefix = raw.slice(0, Math.min(4, raw.length));
  return `${prefix}***REDACTED***`;
}

/** Files in the scanned repo that a scanner reads to allowlist or ignore findings. Their presence makes a result partial. */
export const REPO_IGNORE_FILE_GITLEAKS = [".gitleaks.toml", ".gitleaksignore"] as const;
export const REPO_IGNORE_FILE_SEMGREP = [".semgrepignore"] as const;
export const REPO_IGNORE_FILE_OSV = ["osv-scanner.toml"] as const;

/** Names of the listed files that exist at the repo root. Reading them runs nothing. */
export function repoScanConfigFiles(root: string, names: readonly string[]): string[] {
  return names.filter((name) => existsSync(join(root, name)));
}

interface GitleaksHit {
  Commit?: string;
  File?: string;
  StartLine?: number;
  RuleID?: string;
  Secret?: string;
}

/** Parse `gitleaks detect --report-format json` output. Null when the text is not a gitleaks report list. */
export function parseGitleaksReport(raw: string): SecretLeakFinding[] | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("[")) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  return (parsed as GitleaksHit[]).slice(0, MAX_SECRET_FINDINGS).map((hit) => ({
    commitSha: (hit.Commit || "HEAD").slice(0, 12),
    file: hit.File || "unknown",
    line: hit.StartLine ?? 1,
    secretKind: hit.RuleID || "SECRET",
    redactedPreview: redactSecretValue(hit.Secret || "****"),
  }));
}

/** Merge finding lists, keeping the first hit per file and line. Stops at the findings cap. */
export function mergeLeakFindings(...lists: SecretLeakFinding[][]): SecretLeakFinding[] {
  const seen = new Set<string>();
  const out: SecretLeakFinding[] = [];
  for (const list of lists) {
    for (const finding of list) {
      const key = `${finding.file}:${finding.line}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(finding);
      if (out.length >= MAX_SECRET_FINDINGS) return out;
    }
  }
  return out;
}

/** Built-in history scan over `git log -p` (read through the hardened safe-git runner). Never returns raw secrets. */
function scanHistoryBuiltin(repoPath: string, maxCommits: number): { commitsScanned: number; findings: SecretLeakFinding[] } {
  const findings: SecretLeakFinding[] = [];
  let commitsScanned = 0;
  const rawLog = safeGitSync(repoPath, ["log", "-n", String(maxCommits), "-p", "--no-color", "--unified=0", "--format=__COMMIT__%H"]);
  if (!rawLog) return { commitsScanned, findings };

  let currentCommit = "HEAD";
  let currentFile = "unknown";
  let lineNo = 0;
  for (const line of rawLog.split(/\r?\n/)) {
    if (line.startsWith("__COMMIT__")) {
      currentCommit = line.slice("__COMMIT__".length).trim().slice(0, 12) || "HEAD";
      commitsScanned++;
      continue;
    }
    if (line.startsWith("+++ b/")) {
      currentFile = line.slice(6).trim();
      continue;
    }
    const hunk = /^@@ [^ ]+ \+(\d+)/.exec(line);
    if (hunk) {
      lineNo = Number(hunk[1]) - 1;
      continue;
    }
    if (line.startsWith("+") && !line.startsWith("+++")) {
      lineNo++;
      if (isTestPath(currentFile)) continue;
      const content = line.slice(1);
      const spans = detectSecrets(content).filter((s) => s.severity === "secret");
      for (const s of spans) {
        findings.push({
          commitSha: currentCommit,
          file: currentFile,
          line: lineNo,
          secretKind: s.kind,
          redactedPreview: redactSecretValue(content.slice(s.start, s.end)),
        });
        if (findings.length >= MAX_SECRET_FINDINGS) return { commitsScanned, findings };
      }
    }
  }
  return { commitsScanned, findings };
}

/**
 * 2. Secret history scan. Runs the built-in detector and, when installed, the gitleaks CLI, and merges
 * them by file and line. The CLI's default rules differ from the built-in ones, so an empty CLI answer
 * is not a clean history. A folder with no readable git history is not_measured, whatever the CLI says.
 */
export async function secGitleaksHistory(
  cfg: GuardConfig,
  opts: { repo?: string; targetDir?: string; maxCommits?: number } = {},
): Promise<GitleaksReport> {
  const target = resolveTargetRepo(cfg, opts.repo, opts.targetDir);
  if (!target) {
    return maskDeep({
      generatedAt: new Date().toISOString(),
      engine: "builtin-git-scanner",
      repo: "none",
      commitsScanned: 0,
      leaksFound: 0,
      status: "not_measured",
      note: scanStatusFor(false, 0, MAX_GITLEAKS_COMMITS).note,
      findings: [],
    });
  }

  const maxCommits = Math.max(1, Math.min(MAX_GITLEAKS_COMMITS, opts.maxCommits ?? 25));
  const builtin = scanHistoryBuiltin(target.path, maxCommits);
  const cli = await runOptionalCli("gitleaks", ["detect", "--source", target.path, "--report-format", "json", "--report-path", "-", "--no-banner"], {
    timeoutMs: GITLEAKS_TIMEOUT_MS,
  });
  const cliFindings = cli.available ? parseGitleaksReport(cli.stdout) : null;

  const historyRead = builtin.commitsScanned > 0;
  // CLI output over something that is not a git history is ignored, not counted as a clean scan.
  const findings = historyRead ? mergeLeakFindings(cliFindings ?? [], builtin.findings) : [];
  const engine: GitleaksReport["engine"] = historyRead && cliFindings !== null ? "gitleaks-cli" : "builtin-git-scanner";

  let status: ScanStatus;
  const notes: string[] = [];
  if (!historyRead) {
    status = "not_measured";
    notes.push("No git history with commits could be read from this folder, so no history was scanned. Any gitleaks output for it was ignored.");
  } else {
    status = "measured";
    notes.push(`Scanned ${builtin.commitsScanned} commit(s) with the built-in rules${cliFindings !== null ? " and the gitleaks CLI" : ""}.`);
    if (builtin.commitsScanned >= maxCommits) {
      status = "partial";
      notes.push(`Stopped at ${maxCommits} commits; older history was not checked.`);
    }
    if (findings.length >= MAX_SECRET_FINDINGS || builtin.findings.length >= MAX_SECRET_FINDINGS) {
      status = "partial";
      notes.push(`Stopped at ${MAX_SECRET_FINDINGS} findings; more may exist.`);
    }
    if (!cli.available) {
      status = "partial";
      notes.push("The gitleaks CLI is not installed, so only the built-in rules ran.");
    } else if (cliFindings === null) {
      status = "partial";
      notes.push("The gitleaks CLI ran but its output could not be read; only the built-in rules count.");
    }
    const configFiles = repoScanConfigFiles(target.path, REPO_IGNORE_FILE_GITLEAKS);
    if (configFiles.length > 0) {
      status = "partial";
      notes.push(`Repo file(s) ${configFiles.join(", ")} can allowlist findings for gitleaks, so its results may be incomplete.`);
    }
  }

  return maskDeep({
    generatedAt: new Date().toISOString(),
    engine,
    repo: target.id,
    commitsScanned: builtin.commitsScanned,
    leaksFound: findings.length,
    status,
    note: notes.join(" "),
    findings,
  });
}

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^[^0-9]*/, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.replace(/^[^0-9]*/, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

const KNOWN_CVES: readonly { pkg: string; fixedIn: string; id: string; severity: CveFinding["severity"]; summary: string }[] = [
  { pkg: "lodash", fixedIn: "4.17.21", id: "CVE-2021-23337", severity: "high", summary: "Command injection / prototype pollution in lodash < 4.17.21." },
  { pkg: "axios", fixedIn: "1.6.0", id: "CVE-2023-45857", severity: "critical", summary: "CSRF / XSRF-TOKEN exposure in axios < 1.6.0." },
  { pkg: "semver", fixedIn: "7.5.2", id: "CVE-2022-3517", severity: "high", summary: "ReDoS vulnerability in semver < 7.5.2." },
  { pkg: "ws", fixedIn: "8.17.1", id: "CVE-2024-37890", severity: "high", summary: "DoS crash on many headers in ws < 8.17.1." },
  { pkg: "tar", fixedIn: "6.2.1", id: "CVE-2024-28863", severity: "high", summary: "Path traversal / unbounded extraction DoS in node-tar < 6.2.1." },
  { pkg: "jsonwebtoken", fixedIn: "9.0.0", id: "CVE-2022-23529", severity: "critical", summary: "Unsafe secretOrPublicKey coercion in jsonwebtoken < 9.0.0." },
  { pkg: "express", fixedIn: "4.19.2", id: "CVE-2024-29041", severity: "medium", summary: "Open redirect in express < 4.19.2." },
  { pkg: "vite", fixedIn: "5.2.6", id: "CVE-2024-31207", severity: "medium", summary: "Dev server fs.deny bypass in vite < 5.2.6." },
];

/** Severity from a CVSS base score. Null when the score is missing or zero. */
function severityFromCvss(score: number): CveFinding["severity"] | null {
  if (!Number.isFinite(score) || score <= 0) return null;
  if (score >= CVSS_CRITICAL_MIN) return "critical";
  if (score >= CVSS_HIGH_MIN) return "high";
  if (score >= CVSS_MEDIUM_MIN) return "medium";
  return "low";
}

/** Severity from a text label used by advisory databases (GitHub style). Null when not recognised. */
function severityFromText(text: string): CveFinding["severity"] | null {
  switch (text.trim().toUpperCase()) {
    case "CRITICAL":
      return "critical";
    case "HIGH":
      return "high";
    case "MODERATE":
    case "MEDIUM":
      return "medium";
    case "LOW":
      return "low";
    default:
      return null;
  }
}

/** Lowest fixed version of this package that is newer than the installed one, from the advisory's affected ranges. */
function fixedVersionFor(record: OsvRecord, packageName: string, installed: string): string | null {
  const fixes: string[] = [];
  for (const affected of record.affected ?? []) {
    if (affected.package?.name !== packageName) continue;
    for (const range of affected.ranges ?? []) {
      for (const event of range.events ?? []) {
        if (typeof event.fixed === "string" && event.fixed.trim()) fixes.push(event.fixed.trim());
      }
    }
  }
  const newer = fixes.filter((f) => compareSemver(f, installed) > 0).sort((a, b) => compareSemver(a, b));
  return newer[0] ?? null;
}

interface OsvRecord {
  id?: string;
  aliases?: string[];
  summary?: string;
  database_specific?: { severity?: unknown };
  affected?: Array<{ package?: { name?: string }; ranges?: Array<{ events?: Array<{ fixed?: unknown }> }> }>;
}

interface OsvJson {
  results?: Array<{
    source?: { path?: string };
    packages?: Array<{
      package?: { name?: string; version?: string };
      vulnerabilities?: OsvRecord[];
      groups?: Array<{ ids?: string[]; max_severity?: string }>;
    }>;
  }>;
}

/** Parsed osv-scanner JSON. Advisories without a readable severity go to unknownSeverity. */
export interface OsvParseResult {
  lockfilesScanned: number;
  packagesChecked: number;
  vulnerabilities: CveFinding[];
  unknownSeverity: UnknownSeverityCve[];
}

/**
 * Pure parser for `osv-scanner --format json` output. Returns null when the text is not
 * an osv-scanner result (failed, timed out or truncated run). Severity order: the group
 * max_severity CVSS score, then database_specific.severity, else unknown.
 */
export function parseOsvJson(raw: string): OsvParseResult | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || !Array.isArray((parsed as OsvJson).results)) return null;

  const out: OsvParseResult = { lockfilesScanned: 0, packagesChecked: 0, vulnerabilities: [], unknownSeverity: [] };
  for (const res of (parsed as OsvJson).results ?? []) {
    out.lockfilesScanned++;
    const sourcePath = res.source?.path || "lockfile";
    for (const pkg of res.packages ?? []) {
      const name = pkg.package?.name;
      if (!name) continue;
      out.packagesChecked++;
      const version = pkg.package?.version || "0.0.0";

      const groupScores = new Map<string, number>();
      for (const group of pkg.groups ?? []) {
        if (!group.max_severity) continue;
        const score = Number(group.max_severity);
        if (!Number.isFinite(score)) continue;
        for (const id of group.ids ?? []) groupScores.set(id, score);
      }

      for (const record of pkg.vulnerabilities ?? []) {
        const id = record.id || "OSV-VULN";
        const groupScore = [record.id ?? "", ...(record.aliases ?? [])]
          .map((key) => groupScores.get(key))
          .find((s): s is number => s !== undefined) ?? null;
        const severityText = record.database_specific?.severity;
        const severity =
          (groupScore !== null ? severityFromCvss(groupScore) : null) ??
          (typeof severityText === "string" ? severityFromText(severityText) : null);
        const base = {
          id,
          packageName: name,
          installedVersion: version,
          fixedIn: fixedVersionFor(record, name, version),
          sourceFile: sourcePath,
          summary: (record.summary || "OSV vulnerability").slice(0, 160),
        };
        if (severity) out.vulnerabilities.push({ ...base, severity });
        else out.unknownSeverity.push(base);
      }
    }
  }
  return out;
}

/** osv-scanner exit codes that end a finished run: 0 = nothing found, 1 = vulnerabilities found. Other codes are errors. */
export const OSV_EXIT_FINISHED: readonly number[] = [0, 1];

/**
 * Usable osv-scanner result, or null. Needs a finished exit code, complete parsable JSON, and at least one
 * listed source and package (the run was made with --all-packages, so clean lockfiles are listed too).
 * A timeout reports exit 1 in cli-runner, so the complete-JSON check is what rules it out. A truncated or
 * over-large output fails the same check.
 */
export function readOsvRun(exitCode: number | null, stdout: string): OsvParseResult | null {
  if (exitCode === null || !OSV_EXIT_FINISHED.includes(exitCode)) return null;
  const parsed = parseOsvJson(stdout);
  if (!parsed || parsed.lockfilesScanned < 1 || parsed.packagesChecked < 1) return null;
  return parsed;
}

/** 3. OSV-Scanner / Trivy style SCA lockfile vulnerability & release gate checker. */
export async function secDependencyCves(
  cfg: GuardConfig,
  opts: { repo?: string; targetDir?: string; recordDefects?: boolean } = {},
): Promise<DependencyCveReport> {
  const target = resolveTargetRepo(cfg, opts.repo, opts.targetDir);
  if (!target) {
    return maskDeep({
      generatedAt: new Date().toISOString(),
      engine: "builtin-sca",
      repo: "none",
      lockfilesScanned: 0,
      packagesChecked: 0,
      criticalCount: 0,
      highCount: 0,
      mediumCount: 0,
      unknownCount: 0,
      status: "not_measured",
      note: "No configured repository was found, so no dependency was checked.",
      releaseGate: "NOT_MEASURED",
      vulnerabilities: [],
      unknownSeverity: [],
    });
  }

  let engine: DependencyCveReport["engine"] = "builtin-sca";
  let lockfilesScanned = 0;
  let packagesChecked = 0;
  let vulnerabilities: CveFinding[] = [];
  let unknownSeverity: UnknownSeverityCve[] = [];
  let status: DependencyCveReport["status"] = "not_measured";
  let note = "No lockfile was found, so no dependency was checked.";

  // --all-packages (output only; confirmed in `scan source --help` of osv-scanner 2.7.1) lists clean lockfiles too,
  // so a clean scan can be told from no scan. Older binaries that reject the flag give no usable JSON and fall back.
  const osv = await runOptionalCli("osv-scanner", ["--format", "json", "--all-packages", "-r", target.path], { timeoutMs: OSV_TIMEOUT_MS });
  const osvRun = osv.available ? readOsvRun(osv.exitCode, osv.stdout) : null;
  if (osvRun) {
    engine = "osv-scanner-cli";
    status = "measured";
    note = `osv-scanner listed ${osvRun.lockfilesScanned} lockfile source(s) and ${osvRun.packagesChecked} package(s).`;
    lockfilesScanned = osvRun.lockfilesScanned;
    packagesChecked = osvRun.packagesChecked;
    vulnerabilities = osvRun.vulnerabilities;
    unknownSeverity = osvRun.unknownSeverity;
  } else if (osv.available) {
    note = "osv-scanner gave no usable result (it failed, timed out, is too old to accept --all-packages, or listed no lockfile source).";
  }

  if (engine === "builtin-sca") {
    const prefix = osv.available ? `${note} ` : "";
    let parsedLockfiles = 0;
    for (const relLock of ["package-lock.json", "engine/package-lock.json", "web/package-lock.json"]) {
      const full = join(target.path, relLock);
      if (!existsSync(full)) continue;
      try {
        const parsed = JSON.parse(readFileSync(full, "utf8")) as {
          packages?: Record<string, { version?: string }>;
          dependencies?: Record<string, { version?: string }>;
        };
        parsedLockfiles++;
        const pkgs = parsed.packages ?? parsed.dependencies ?? {};
        for (const [rawKey, meta] of Object.entries(pkgs)) {
          const name = rawKey.includes("node_modules/") ? rawKey.split("node_modules/").pop() ?? rawKey : rawKey;
          if (!name || !meta?.version) continue;
          packagesChecked++;
          for (const adv of KNOWN_CVES) {
            if (name === adv.pkg && compareSemver(meta.version, adv.fixedIn) < 0) {
              vulnerabilities.push({
                id: adv.id,
                packageName: name,
                installedVersion: meta.version,
                fixedIn: adv.fixedIn,
                severity: adv.severity,
                sourceFile: relLock,
                summary: adv.summary,
              });
            }
          }
        }
      } catch {
        /* unreadable lockfile is skipped; it is not counted as scanned */
      }
    }
    lockfilesScanned = parsedLockfiles;
    if (parsedLockfiles > 0) {
      status = "partial";
      note = `${prefix}Built-in check of ${KNOWN_CVES.length} known CVEs only. This is not a full advisory scan; install osv-scanner for a full check.`;
    } else {
      status = "not_measured";
      note = `${prefix}No readable package-lock.json was found, so no dependency was checked.`;
    }
  }

  // osv-scanner.toml can ignore advisories. Flags are not changed here; a measured OSV result becomes partial.
  const osvConfig = engine === "osv-scanner-cli" ? repoScanConfigFiles(target.path, REPO_IGNORE_FILE_OSV) : [];
  if (osvConfig.length > 0 && status !== "not_measured") {
    status = "partial";
    note = `${note} Repo file(s) ${osvConfig.join(", ")} can ignore advisories in osv-scanner, so the result may be incomplete.`;
  }

  const criticalCount = vulnerabilities.filter((v) => v.severity === "critical").length;
  const highCount = vulnerabilities.filter((v) => v.severity === "high").length;
  const mediumCount = vulnerabilities.filter((v) => v.severity === "medium").length;
  const unknownCount = unknownSeverity.length;
  // Unknown is never a pass: partial and unknown-severity results need review even when nothing is known to be bad.
  const releaseGate: DependencyGate =
    status === "not_measured"
      ? "NOT_MEASURED"
      : criticalCount > 0 || highCount > 0
        ? "BLOCK_RELEASE"
        : mediumCount > 0 || unknownCount > 0 || status === "partial"
          ? "NEEDS_REVIEW"
          : "PASS";

  if (opts.recordDefects !== false && (criticalCount > 0 || highCount > 0)) {
    for (const v of vulnerabilities.filter((x) => x.severity === "critical" || x.severity === "high").slice(0, 10)) {
      upsertDefect(cfg.dataDir, {
        appName: PROJECT_NAME,
        branch: "current",
        commitSha: "",
        testedBy: "SPIL REO SCA Gate",
        assignedTo: "",
        agentSource: "security",
        severity: v.severity,
        title: `${v.id}: ${v.packageName}@${v.installedVersion}`,
        expected: v.fixedIn ? `Upgrade ${v.packageName} to >= ${v.fixedIn}` : `Upgrade ${v.packageName} to a version with a fix (none listed in the advisory data)`,
        actual: v.summary,
        reproSteps: ["Run sec_dependency_cves against lockfiles"],
        codeSuggestion: v.fixedIn ? `npm install ${v.packageName}@^${v.fixedIn}` : `Check the advisory for ${v.id} for a fixed release`,
        fileRef: v.sourceFile,
        evidencePaths: [],
      });
    }
  }

  return maskDeep({
    generatedAt: new Date().toISOString(),
    engine,
    repo: target.id,
    lockfilesScanned,
    packagesChecked,
    criticalCount,
    highCount,
    mediumCount,
    unknownCount,
    status,
    note,
    releaseGate,
    vulnerabilities: vulnerabilities.slice(0, MAX_CVE_FINDINGS_REPORTED),
    unknownSeverity: unknownSeverity.slice(0, MAX_CVE_FINDINGS_REPORTED),
  });
}

/** 4. Nuclei localhost-only dynamic vulnerability & exposure scanner. */
export async function secNucleiLocal(
  cfg: GuardConfig,
  opts: { baseUrl: string; fetchFn?: typeof fetch },
): Promise<NucleiLocalReport> {
  const forbidden = loadForbidden(cfg.root);
  if (!isLocalUrl(opts.baseUrl, forbidden)) {
    throw new Error(`Blocked sec_nuclei_local against non-local host: ${opts.baseUrl}. Only localhost/127.0.0.1 permitted.`);
  }
  const base = opts.baseUrl.replace(/\/+$/, "");

  if (!opts.fetchFn) {
    const cli = await runOptionalCli("nuclei", ["-u", base, "-jsonl", "-silent"], { timeoutMs: 15_000 });
    if (cli.available && cli.stdout.trim()) {
      const findings: NucleiFinding[] = [];
      for (const line of cli.stdout.split(/\r?\n/)) {
        if (!line.trim().startsWith("{")) continue;
        try {
          const item = JSON.parse(line) as { "template-id"?: string; "matched-at"?: string; info?: { severity?: string; name?: string } };
          const sev = (item.info?.severity ?? "info").toLowerCase();
          findings.push({
            templateId: item["template-id"] || "nuclei-template",
            severity: sev === "critical" || sev === "high" || sev === "medium" || sev === "low" ? sev : "info",
            target: base,
            matchedAt: item["matched-at"] || base,
            detail: item.info?.name || "Matched Nuclei template",
          });
        } catch {
          /* skip invalid jsonl line */
        }
      }
      return maskDeep({
        generatedAt: new Date().toISOString(),
        engine: "nuclei-cli",
        baseUrl: base,
        templatesRun: findings.length,
        matchedCount: findings.length,
        status: "measured",
        note: "Read nuclei CLI output.",
        findings,
      });
    }
  }

  const doFetch = opts.fetchFn ?? fetch;
  const templates: readonly { id: string; path: string; severity: NucleiFinding["severity"]; check: (res: Response, body: string) => string | null }[] = [
    {
      id: "exposed-dotenv-file",
      path: "/.env",
      severity: "critical",
      check: (res, body) => (res.status === 200 && /^[A-Z0-9_]{3,}=/m.test(body) ? "Exposed .env environment variables over HTTP." : null),
    },
    {
      id: "exposed-git-head",
      path: "/.git/HEAD",
      severity: "high",
      check: (res, body) => (res.status === 200 && /ref:\s*refs\//.test(body) ? "Exposed .git/HEAD repository metadata." : null),
    },
    {
      id: "exposed-actuator-env",
      path: "/actuator/env",
      severity: "high",
      check: (res, body) => (res.status === 200 && body.includes("propertySources") ? "Unauthenticated Spring Actuator /actuator/env exposure." : null),
    },
    {
      id: "missing-security-headers",
      path: "/",
      severity: "medium",
      check: (res) => {
        const missing: string[] = [];
        if (!res.headers.get("content-security-policy")) missing.push("Content-Security-Policy");
        if (!res.headers.get("x-content-type-options")) missing.push("X-Content-Type-Options");
        return missing.length ? `Missing HTTP hardening header(s): ${missing.join(", ")}` : null;
      },
    },
    {
      id: "permissive-cors-wildcard",
      path: "/",
      severity: "medium",
      check: (res) =>
        res.headers.get("access-control-allow-origin") === "*" && res.headers.get("access-control-allow-credentials") === "true"
          ? "Dangerous CORS combination: Access-Control-Allow-Origin: * with Allow-Credentials: true."
          : null,
    },
  ];

  const findings: NucleiFinding[] = [];
  let answered = 0;
  for (const tpl of templates) {
    try {
      const r = await doFetch(`${base}${tpl.path}`, { signal: AbortSignal.timeout(NUCLEI_TIMEOUT_MS) });
      const body = await r.text();
      answered++;
      const detail = tpl.check(r, body);
      if (detail) {
        findings.push({
          templateId: tpl.id,
          severity: tpl.severity,
          target: base,
          matchedAt: `${base}${tpl.path}`,
          detail,
        });
      }
    } catch {
      /* target unreachable for this path */
    }
  }

  // Each template is one request; a template that got no response was not checked.
  const status: ScanStatus = answered === 0 ? "not_measured" : answered < templates.length ? "partial" : "measured";
  const note =
    answered === 0
      ? "The local target did not answer any probe, so nothing was checked."
      : `${answered} of ${templates.length} built-in probe(s) got a response; the rest were not checked.`;

  return maskDeep({
    generatedAt: new Date().toISOString(),
    engine: "builtin-nuclei-templates",
    baseUrl: base,
    templatesRun: answered,
    matchedCount: findings.length,
    status,
    note,
    findings,
  });
}
