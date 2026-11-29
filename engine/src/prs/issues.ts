// Deterministic, offline findings for one pull request: REO's fixed review rules and secret detectors on the
// ADDED lines, plus signals from the file list. No model and no network. No finding carries line text, so a
// secret value cannot leave through here. Anything not read makes the result "partial".

import { parseDiff } from "../review/diff.ts";
import type { DiffFile } from "../review/diff.ts";
import { isTestPath, runTier0 } from "../review/tier0.ts";
import type { Finding, RuleSet, Severity } from "../review/tier0.ts";
import { LARGE_FILES, LARGE_LINES } from "./model.ts";

export type FileStatus = "added" | "modified" | "deleted" | "renamed";
/** One changed file with its full, uncut patch, or the reason there is none. */
export interface ChangeFile {
  path: string; oldPath: string; status: FileStatus; additions: number | null; deletions: number | null;
  patch: string | null; noTextReason: string | null;
}

export type Category = "test" | "dependency" | "migration" | "security" | "ci" | "config" | "docs" | "source";

export interface Issue {
  kind: "rule" | "signal"; rule: string; severity: Severity; file: string | null; line: number | null; why: string;
}
export interface FileRisk {
  path: string; status: FileStatus; additions: number | null; deletions: number | null; categories: Category[];
  checked: boolean; notCheckedReason: string | null; issues: number; risk: number;
}
export interface IssueReport {
  status: "complete" | "partial"; partialReasons: string[]; checks: string[]; notRun: string[]; findings: Issue[]; files: FileRisk[];
}

const DEPENDENCY = /(^|\/)(package(-lock)?\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|cargo\.(toml|lock)|requirements[\w.-]*\.txt|pyproject\.toml|poetry\.lock|pipfile(\.lock)?|go\.(mod|sum)|gemfile(\.lock)?|composer\.(json|lock)|pom\.xml|build\.gradle(\.kts)?|packages\.lock\.json|packages\.config|directory\.packages\.props)$|\.(cs|fs|vb)proj$/i;
const MIGRATION = /(^|\/)(migrations?|migrate)\/|\.sql$/i;
const CI = /(^|\/)(\.github\/(workflows|actions)|\.circleci|\.azure-pipelines|\.pipelines)\/|(^|\/)(azure-pipelines[\w.-]*\.ya?ml|\.gitlab-ci\.yml|jenkinsfile)$/i;
const CONFIG = /\.(ya?ml|toml|ini|cfg|conf|props|targets|env)$|(^|\/)(\.env[\w.-]*|dockerfile|docker-compose[\w.-]*|web\.config|app\.config|appsettings[\w.-]*\.json|tsconfig[\w.-]*\.json|\.npmrc|\.editorconfig)$|\.config\.(js|ts|mjs|cjs|json)$/i;
const SOURCE = /\.(ts|tsx|js|jsx|mjs|cjs|rs|py|cs|java|kt|go|rb|php|c|cc|cpp|h|hpp|swift|scala|vue|svelte|ps1|sh)$/i;
const DOCS = /\.(md|mdx|rst|adoc|txt)$/i;
const SECURITY_WORDS = new Set([
  "auth", "authn", "authz", "authentication", "authorization", "authorisation", "login", "logout", "signin", "oauth", "sso", "jwt",
  "token", "tokens", "session", "sessions", "password", "passwords", "permission", "permissions", "rbac", "acl",
  "security", "crypto", "encryption", "secret", "secrets", "credential", "credentials", "keystore",
]);

/** Path parts and camelCase words, so "authors" does not count as "auth". */
const words = (path: string): string[] => path.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z]+/).filter(Boolean);

export const isTestFile = (path: string): boolean => isTestPath(path) || /(^|\/)specs?\//i.test(path) || /[a-z0-9]Tests?\.(cs|java|kt)$/.test(path);

export function categoriesOf(path: string): Category[] {
  const out: Category[] = [];
  if (isTestFile(path)) out.push("test");
  if (DEPENDENCY.test(path)) out.push("dependency");
  if (MIGRATION.test(path)) out.push("migration");
  if (!DOCS.test(path) && words(path).some((w) => SECURITY_WORDS.has(w))) out.push("security");
  if (CI.test(path)) out.push("ci");
  if (CONFIG.test(path) && !out.includes("ci") && !out.includes("dependency")) out.push("config");
  if (DOCS.test(path) && !out.includes("dependency")) out.push("docs");
  if (SOURCE.test(path) && !out.includes("test") && !out.includes("config")) out.push("source");
  return out;
}

const PATH_SIGNALS: [Category, string, Severity, string][] = [
  ["dependency", "dependency-change", "risk", "A dependency or lockfile changed. Check what was added or upgraded."],
  ["migration", "migration-change", "risk", "The path looks like a database migration or SQL script. Check that it is safe to run and to roll back."],
  ["security", "security-area", "risk", "The path name suggests sign-in, permissions or secrets. Review it with extra care."],
  ["ci", "ci-change", "risk", "A build or pipeline file changed. It controls what runs, and with which access."],
  ["config", "config-change", "suggestion", "A configuration file changed. Check the effect on each environment."],
];

export const CHECKS = [
  "Secret detectors on added lines (values are never shown).",
  "REO's fixed review rules (roles/review-rules.json) on added lines.",
  "File-list signals: very large change, source without test changes, dependency, migration, security, CI and configuration files, deleted tests.",
];
export const NOT_RUN = [
  "No build, tests, type check or code execution.",
  "No AI review.",
  "Removed lines and unchanged code are not checked.",
  "History co-change and learned pattern checks are not part of this view.",
];

interface Parsed { diff: DiffFile | null; reason: string | null }

/** Reads one file's added lines, or says why they could not all be checked. */
function parseOne(f: ChangeFile): Parsed {
  // A deleted file adds no lines, so nothing is left to check.
  if (f.status === "deleted") return { diff: null, reason: null };
  if (f.patch === null) return { diff: null, reason: f.noTextReason ?? "no text was given for this file" };
  const parsed = parseDiff(f.patch);
  const diff = parsed.files[0];
  if (!diff) return { diff: null, reason: parsed.skipped[0]?.reason ?? "the change could not be read" };
  const short = diff.added.length > diff.addedLines.length || (f.additions !== null && diff.added.length < f.additions);
  return { diff: { ...diff, path: f.path }, reason: short ? "only part of the added lines could be checked" : null };
}

const SEVERITY_ORDER: Record<Severity, number> = { blocker: 0, risk: 1, suggestion: 2 };

/** The rule's message only. The evidence of a secret names its kind and never its value. */
function fromRule(f: Finding): Issue {
  const secret = f.rule.includes("secret-in-code");
  const kind = secret ? /kind: ([A-Z0-9_, ]+)/.exec(f.evidence)?.[1] : undefined;
  const why = secret ? `${f.message} ${kind ? `Kind: ${kind.trim()}. ` : ""}The value is not shown.` : f.message;
  return { kind: "rule", rule: f.rule, severity: f.severity, file: f.file, line: f.line, why };
}

function signalsFor(files: ChangeFile[], listTruncated: boolean): Issue[] {
  const out: Issue[] = [];
  const signal = (rule: string, severity: Severity, file: string | null, why: string) => out.push({ kind: "signal", rule, severity, file, line: null, why });
  const lines = files.reduce((n, f) => n + (f.additions ?? 0) + (f.deletions ?? 0), 0);
  if (files.length >= LARGE_FILES || lines >= LARGE_LINES) {
    signal("very-large", "risk", null, `${listTruncated ? "At least " : ""}${files.length} files and ${lines} changed lines in the files read. Large changes are hard to review well (limit: ${LARGE_FILES} files or ${LARGE_LINES} lines).`);
  }
  const kinds = files.map((f) => ({ f, c: categoriesOf(f.path) }));
  const sources = kinds.filter(({ f, c }) => f.status !== "deleted" && c.includes("source")).length;
  if (sources && !kinds.some(({ f, c }) => f.status !== "deleted" && c.includes("test"))) {
    signal("no-tests-changed", "suggestion", null, `${sources} source file(s) changed and no added or changed test file was seen${listTruncated ? " in the files read" : ""}. Tests are told apart by path only.`);
  }
  for (const { f, c } of kinds) {
    if (f.status === "deleted" && c.includes("test")) signal("test-deleted", "risk", f.path, "A test file was deleted. Check that the behaviour is still tested.");
    for (const [category, rule, severity, why] of PATH_SIGNALS) if (c.includes(category)) signal(rule, severity, f.path, why);
  }
  return out;
}

const FINDING_RISK: Record<Severity, number> = { blocker: 100, risk: 25, suggestion: 5 };
const CATEGORY_RISK: Partial<Record<Category, number>> = { security: 20, migration: 20, ci: 12, dependency: 8, config: 6, source: 4 };

/** A review order, not a probability: findings first, then the kind of file, then its size. */
function riskOf(f: ChangeFile, categories: Category[], findings: Issue[]): number {
  const found = findings.reduce((n, i) => n + (i.kind === "rule" ? FINDING_RISK[i.severity] : i.rule === "test-deleted" ? FINDING_RISK.risk : 0), 0);
  const kind = categories.includes("test") ? 0 : categories.reduce((n, c) => n + (CATEGORY_RISK[c] ?? 0), 0);
  const size = Math.min(15, Math.ceil(((f.additions ?? 0) + (f.deletions ?? 0)) / 20));
  return found + kind + size;
}

function partialReasons(files: FileRisk[], listTruncated: boolean): string[] {
  const out = listTruncated ? ["The list of changed files was cut short, so some files were not checked at all."] : [];
  const byReason = new Map<string, number>();
  for (const f of files) if (f.notCheckedReason) byReason.set(f.notCheckedReason, (byReason.get(f.notCheckedReason) ?? 0) + 1);
  for (const [reason, n] of byReason) out.push(`${n} file(s) not fully checked: ${reason}.`);
  return out;
}

export function analyzeChanges(input: { files: ChangeFile[]; listTruncated: boolean; rules: RuleSet }): IssueReport {
  const parsed = input.files.map(parseOne);
  const diffs = parsed.flatMap((p) => (p.diff ? [p.diff] : []));
  const ruled = runTier0({ base: "", head: "", baseSha: "", headSha: "", files: diffs, skipped: [] }, { rules: input.rules, skipCochange: true }).map(fromRule);
  const findings = [...ruled, ...signalsFor(input.files, input.listTruncated)]
    .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || (a.file ?? "").localeCompare(b.file ?? "") || (a.line ?? 0) - (b.line ?? 0));
  const files = input.files.map((f, i): FileRisk => {
    const categories = categoriesOf(f.path);
    const own = findings.filter((x) => x.file === f.path);
    const reason = parsed[i]!.reason;
    return {
      path: f.path, status: f.status, additions: f.additions, deletions: f.deletions, categories,
      checked: reason === null, notCheckedReason: reason, issues: own.length, risk: riskOf(f, categories, own),
    };
  });
  const reasons = partialReasons(files, input.listTruncated);
  return { status: reasons.length ? "partial" : "complete", partialReasons: reasons, checks: CHECKS, notRun: NOT_RUN, findings, files };
}
