// SPIL REO — Code Review Providers & Official Auth Hub.
// Integrates CodeRabbit (CLI + REST API v1), Semgrep, Snyk, SonarCloud, Codacy, DeepSource, Greptile,
// GitHub / Copilot CLI, plus SPIL REO's built-in Whole-Codebase AI and zero-token Tier-0/AST/Arch suite.
//
// Security invariants:
// - Secrets live only in OS KeyStore (DPAPI / Keychain / Secret Service), never in JSON settings or HTTP responses.
// - External CLI binaries run with shell=false and hardcoded argument arrays; arbitrary URLs are never accepted from clients.
// - Official web sign-in / sign-up / API-key links are strictly server-side allowlisted constants.

import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, delimiter, isAbsolute, join } from "node:path";
import { createKeyStore, scrubSecrets, validateApiKey } from "../brain/keystore.ts";
import type { KeySlot, SecretBackend } from "../brain/keystore.ts";
import { maskOutgoing } from "../mask/mask.ts";
import { findGh } from "../prs/pulls.ts";
import { maskDeep } from "../qa/safe-out.ts";
import { browserCommand, defaultLaunch } from "../repos/routes.ts";
import { remoteOf } from "../repos/repos.ts";
import type { GuardConfig } from "../types.ts";

/** Bound external provider HTTP API calls so a slow vendor endpoint never stalls a branch review. */
export const REVIEW_PROVIDER_HTTP_TIMEOUT_MS = 15_000;
/** Bound local review CLI scans (CodeRabbit, Snyk, Semgrep, Codacy). */
export const REVIEW_PROVIDER_CLI_TIMEOUT_MS = 120_000;
/** Maximum captured CLI output bytes (8 MB). */
export const REVIEW_PROVIDER_MAX_BUFFER = 8 * 1024 * 1024;
/** Maximum findings accepted per external provider per run. */
export const MAX_PROVIDER_FINDINGS = 120;

export type ReviewProviderKind = "builtin-ai" | "local" | "cli" | "api" | "hybrid";
export type ReviewProviderRegion = "us" | "eu";
export type ReviewGitHost = "gh" | "gl" | "bb";
export type ReviewAuthTarget = "cli-oauth" | "web-signin" | "web-signup" | "web-keys" | "web-docs";

export interface ReviewProviderSpec {
  id: string;
  name: string;
  tagline: string;
  kind: ReviewProviderKind;
  description: string;
  capabilities: string[];
  cliCommand?: string;
  cliProgramNames?: readonly string[];
  installHint?: string;
  envVar?: string;
  keyLabel?: string;
  keyPlaceholder?: string;
  supportsRegion?: boolean;
  supportsOrgProject?: boolean;
  supportsGitProvider?: boolean;
  supportsCliOAuth: boolean;
  sendsCodeOffMachine: boolean;
  docsUrl: string;
}

export interface ReviewProviderSavedConfig {
  id: string;
  enabled: boolean;
  region?: ReviewProviderRegion;
  organization?: string;
  projectKey?: string;
  repository?: string;
  gitProvider?: ReviewGitHost;
  binaryPath?: string;
  updatedAt?: string;
}

export interface ReviewProviderStatus extends ReviewProviderSpec {
  enabled: boolean;
  region: ReviewProviderRegion;
  organization: string;
  projectKey: string;
  repository: string;
  gitProvider: ReviewGitHost;
  binaryPath: string | null;
  detectedPath: string | null;
  cliInstalled: boolean;
  cliVersion: string | null;
  cliAuthenticated: boolean | null;
  cliAccountDetail: string | null;
  keySource: "env" | "stored" | null;
  canStore: boolean;
  ready: boolean;
  statusText: string;
}

export interface ReviewProviderFinding {
  sourceEngine: string;
  severity: "critical" | "high" | "medium" | "low" | "info";
  category: "bug" | "security" | "architecture" | "performance" | "maintainability" | "style";
  file: string;
  line: number | null;
  endLine?: number | null;
  title: string;
  message: string;
  why?: string;
  suggestion?: string;
  codeSnippet?: string;
  ruleId?: string;
  confidence?: number;
}

export interface ReviewProviderDeps {
  env?: NodeJS.ProcessEnv;
  secretsFor?: (id: string) => SecretBackend;
  fetchFn?: typeof fetch;
  launch?: (command: string, args: string[]) => Promise<void>;
  cliPathFor?: (id: string) => string | null;
  runCli?: (bin: string, args: string[], opts?: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number }) => Promise<{ code: number | null; stdout: string; stderr: string }>;
}

export const REVIEW_PROVIDERS: readonly ReviewProviderSpec[] = [
  {
    id: "reo-ai",
    name: "SPIL REO Whole-Repo AI",
    tagline: "Reads whole branch codebase using your plugged AI API or subscription",
    kind: "builtin-ai",
    description: "Reads the full target branch (or branch diff) read-only via Git objects, builds an architecture + symbol map, masks all secrets, and runs multi-pass AI review on your selected LLM.",
    capabilities: ["Whole branch codebase", "Branch diff + context", "Architecture & bug detection", "Secret-masked"],
    supportsCliOAuth: false,
    sendsCodeOffMachine: false,
    docsUrl: "https://github.com",
  },
  {
    id: "reo-tier0-suite",
    name: "REO Tier-0 + AST + Security",
    tagline: "Deterministic zero-token checks: Tier-0 rules, AST, architecture, CVEs & leaks",
    kind: "local",
    description: "Runs SPIL REO's local static rules, structural AST checks, circular/layer boundary checks, dead code scan, git secret scan, and dependency CVE check on the selected branch.",
    capabilities: ["Zero token cost", "100% offline local", "SAST + AST + Boundaries", "CVE & Secret scan"],
    supportsCliOAuth: false,
    sendsCodeOffMachine: false,
    docsUrl: "https://github.com",
  },
  {
    id: "coderabbit",
    name: "CodeRabbit",
    tagline: "AI code reviews via official CodeRabbit CLI & REST API v1",
    kind: "hybrid",
    description: "Connect your official CodeRabbit account via browser OAuth (`coderabbit auth login`) or Agentic API key (`cr-...`) for line-level reviews, change stacks, and CLI NDJSON findings.",
    capabilities: ["Official Browser OAuth", "Agentic API Key", "US & EU regions", "CLI NDJSON & Cloud Reports"],
    cliCommand: "coderabbit",
    cliProgramNames: ["coderabbit.exe", "coderabbit", "cr.exe", "cr"],
    installHint: "irm https://cli.coderabbit.ai/install.ps1 | iex",
    envVar: "CODERABBIT_API_KEY",
    keyLabel: "Agentic / User API Key",
    keyPlaceholder: "cr-...",
    supportsRegion: true,
    supportsOrgProject: true,
    supportsCliOAuth: true,
    sendsCodeOffMachine: true,
    docsUrl: "https://docs.coderabbit.ai/cli",
  },
  {
    id: "semgrep",
    name: "Semgrep AppSec",
    tagline: "Static security & custom pattern rules (Local OSS or Semgrep Cloud)",
    kind: "cli",
    description: "Run local SARIF SAST rules immediately or sign in (`semgrep login`) to unlock Semgrep AppSec Pro cross-file rules and organization policies.",
    capabilities: ["Official Browser Login", "App Token support", "Local SARIF fallback", "OWASP & CWE tagging"],
    cliCommand: "semgrep",
    cliProgramNames: ["semgrep.exe", "semgrep"],
    installHint: "uv tool install semgrep",
    envVar: "SEMGREP_APP_TOKEN",
    keyLabel: "Semgrep App Token (optional)",
    keyPlaceholder: "semgrep_...",
    supportsCliOAuth: true,
    sendsCodeOffMachine: false,
    docsUrl: "https://semgrep.dev/docs",
  },
  {
    id: "snyk",
    name: "Snyk Code & Open Source",
    tagline: "Deep taint-analysis SAST + dependency vulnerabilities via Snyk OAuth",
    kind: "hybrid",
    description: "Authenticate via official Snyk OAuth 2.0 (`snyk auth`) or API token to run `snyk code test --json` inter-file taint analysis and dependency checks.",
    capabilities: ["Official OAuth 2.0", "Inter-file taint SAST", "Dependency CVEs", "Account verification"],
    cliCommand: "snyk",
    cliProgramNames: ["snyk.exe", "snyk-win.exe", "snyk"],
    installHint: "npm i -g snyk",
    envVar: "SNYK_TOKEN",
    keyLabel: "Snyk API Token",
    keyPlaceholder: "snyk-...",
    supportsCliOAuth: true,
    sendsCodeOffMachine: true,
    docsUrl: "https://docs.snyk.io/snyk-cli",
  },
  {
    id: "sonarcloud",
    name: "SonarCloud / SonarQube",
    tagline: "Fetch branch bugs, vulnerabilities, security hotspots & quality gate",
    kind: "api",
    description: "Connect your SonarCloud account with an official User Token to pull branch issues, security hotspots, and quality gate verdicts into REO.",
    capabilities: ["Branch Quality Gate", "Bugs & Code Smells", "Security Hotspots", "Official Web Token"],
    envVar: "SONAR_TOKEN",
    keyLabel: "SonarCloud User Token",
    keyPlaceholder: "squ_...",
    supportsOrgProject: true,
    supportsCliOAuth: false,
    sendsCodeOffMachine: true,
    docsUrl: "https://docs.sonarcloud.io",
  },
  {
    id: "codacy",
    name: "Codacy Quality & Security",
    tagline: "Cloud branch issue analysis (API v3) + local Codacy CLI",
    kind: "hybrid",
    description: "Connect Codacy API v3 or run `@codacy/analysis-cli` locally to surface multi-language quality, security, and complexity findings per branch.",
    capabilities: ["API v3 Branch Issues", "Local CLI Analysis", "GitHub / GitLab / Bitbucket"],
    cliCommand: "codacy-analysis",
    cliProgramNames: ["codacy-analysis.exe", "codacy-analysis"],
    installHint: "npm i -g @codacy/analysis-cli",
    envVar: "CODACY_API_TOKEN",
    keyLabel: "Codacy API Token",
    keyPlaceholder: "codacy-...",
    supportsOrgProject: true,
    supportsGitProvider: true,
    supportsCliOAuth: false,
    sendsCodeOffMachine: true,
    docsUrl: "https://docs.codacy.com",
  },
  {
    id: "deepsource",
    name: "DeepSource",
    tagline: "GraphQL issue & anti-pattern analysis for connected repositories",
    kind: "api",
    description: "Authenticate with a DeepSource Personal Access Token to fetch static analysis issues, bug risks, and security occurrences.",
    capabilities: ["GraphQL API", "Bug Risks & Anti-Patterns", "Security Occurrences"],
    envVar: "DEEPSOURCE_PAT",
    keyLabel: "DeepSource PAT",
    keyPlaceholder: "dsp_...",
    supportsOrgProject: true,
    supportsGitProvider: true,
    supportsCliOAuth: false,
    sendsCodeOffMachine: true,
    docsUrl: "https://docs.deepsource.com/docs/developers/api/overview",
  },
  {
    id: "greptile",
    name: "Greptile",
    tagline: "Graph-indexed codebase Q&A and cross-file AI review (API v2)",
    kind: "api",
    description: "Query Greptile's full-repo dependency graph on a GitHub repository & branch for deep cross-file architectural and bug reviews.",
    capabilities: ["Codebase Graph API v2", "Cross-file context", "GitHub branch targeting"],
    envVar: "GREPTILE_API_KEY",
    keyLabel: "Greptile API Key",
    keyPlaceholder: "grpt_...",
    supportsOrgProject: true,
    supportsCliOAuth: false,
    sendsCodeOffMachine: true,
    docsUrl: "https://docs.greptile.com",
  },
  {
    id: "github-copilot-cli",
    name: "GitHub & Copilot CLI",
    tagline: "Official GitHub OAuth sign-in + PR/Copilot review signals",
    kind: "cli",
    description: "Sign in via GitHub CLI (`gh auth login --web`) or Copilot CLI (`copilot login`) to pull PR review comments and branch signals.",
    capabilities: ["Official GitHub OAuth", "PR review thread sync", "Copilot CLI detection"],
    cliCommand: "gh",
    cliProgramNames: ["gh.exe", "gh", "copilot.exe", "copilot"],
    installHint: "winget install --id GitHub.cli",
    supportsCliOAuth: true,
    sendsCodeOffMachine: false,
    docsUrl: "https://docs.github.com/en/copilot/github-copilot-cli",
  },
];

export const OFFICIAL_REVIEW_AUTH_URLS: Record<
  string,
  Partial<Record<"web-signin" | "web-signup" | "web-keys" | "web-docs", { us: string; eu?: string }>>
> = {
  coderabbit: {
    "web-signin": { us: "https://app.coderabbit.ai/login", eu: "https://app.eu.coderabbit.ai/login" },
    "web-signup": { us: "https://app.coderabbit.ai/login", eu: "https://app.eu.coderabbit.ai/login" },
    "web-keys": { us: "https://app.coderabbit.ai/settings/api-keys", eu: "https://app.eu.coderabbit.ai/settings/api-keys" },
    "web-docs": { us: "https://docs.coderabbit.ai/cli" },
  },
  semgrep: {
    "web-signin": { us: "https://semgrep.dev/login" },
    "web-signup": { us: "https://semgrep.dev/login" },
    "web-keys": { us: "https://semgrep.dev/orgs/-/settings/tokens" },
    "web-docs": { us: "https://semgrep.dev/docs" },
  },
  snyk: {
    "web-signin": { us: "https://app.snyk.io/login" },
    "web-signup": { us: "https://app.snyk.io/signup" },
    "web-keys": { us: "https://app.snyk.io/account" },
    "web-docs": { us: "https://docs.snyk.io/snyk-cli" },
  },
  sonarcloud: {
    "web-signin": { us: "https://sonarcloud.io/sessions/new" },
    "web-signup": { us: "https://sonarcloud.io/sessions/new?return_to=%2F" },
    "web-keys": { us: "https://sonarcloud.io/account/security" },
    "web-docs": { us: "https://docs.sonarcloud.io" },
  },
  codacy: {
    "web-signin": { us: "https://app.codacy.com/login" },
    "web-signup": { us: "https://app.codacy.com/sign-up" },
    "web-keys": { us: "https://app.codacy.com/account/access-management" },
    "web-docs": { us: "https://docs.codacy.com" },
  },
  deepsource: {
    "web-signin": { us: "https://app.deepsource.com/login" },
    "web-signup": { us: "https://app.deepsource.com/signup" },
    "web-keys": { us: "https://app.deepsource.com/settings/tokens" },
    "web-docs": { us: "https://docs.deepsource.com/docs/developers/api/overview" },
  },
  greptile: {
    "web-signin": { us: "https://app.greptile.com/login" },
    "web-signup": { us: "https://app.greptile.com/signup" },
    "web-keys": { us: "https://app.greptile.com/settings/api" },
    "web-docs": { us: "https://docs.greptile.com" },
  },
  "github-copilot-cli": {
    "web-signin": { us: "https://github.com/login" },
    "web-signup": { us: "https://github.com/features/copilot" },
    "web-keys": { us: "https://github.com/settings/tokens" },
    "web-docs": { us: "https://docs.github.com/en/copilot/github-copilot-cli" },
  },
};

export function findReviewProviderSpec(id: string): ReviewProviderSpec | undefined {
  return REVIEW_PROVIDERS.find((p) => p.id === id);
}

function configFile(dataDir: string): string {
  const dir = join(dataDir, "plugins");
  mkdirSync(dir, { recursive: true });
  return join(dir, "review-providers.json");
}

export function loadReviewProviderConfigs(dataDir: string): ReviewProviderSavedConfig[] {
  const file = configFile(dataDir);
  if (!existsSync(file)) return [];
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return Array.isArray(raw) ? (raw as ReviewProviderSavedConfig[]) : [];
  } catch {
    return [];
  }
}

export function saveReviewProviderConfigs(dataDir: string, list: ReviewProviderSavedConfig[]): void {
  writeFileSync(configFile(dataDir), JSON.stringify(list, null, 2), "utf8");
}

export function reviewProviderKeySlot(id: string): KeySlot | null {
  const spec = findReviewProviderSpec(id);
  if (!spec?.envVar) return null;
  return { name: `rev-${id}`, env: spec.envVar };
}

export function reviewProviderKeyStore(dataDir: string, id: string, deps: ReviewProviderDeps = {}) {
  const slot = reviewProviderKeySlot(id);
  if (!slot) return null;
  const backend = deps.secretsFor?.(id);
  return createKeyStore({
    dataDir,
    slot,
    ...(deps.env ? { env: deps.env } : {}),
    ...(backend ? { backend } : {}),
  });
}

export function reviewBinaryPathProblem(id: string, p: string, platform: string = process.platform): string | null {
  const spec = findReviewProviderSpec(id);
  if (!spec?.cliProgramNames?.length) return "This provider does not use a local CLI program path.";
  const trimmed = p.trim();
  if (!trimmed || trimmed.length > 500 || trimmed.includes("\0") || !isAbsolute(trimmed) || /^[\\/]{2}/.test(trimmed)) {
    return "Give the full local file path.";
  }
  const base = basename(trimmed);
  const allowed = spec.cliProgramNames.map((n) => (platform === "win32" ? n.toLowerCase() : n));
  if (!allowed.includes(platform === "win32" ? base.toLowerCase() : base)) {
    return `Program filename must be one of: ${spec.cliProgramNames.join(", ")}.`;
  }
  try {
    const st = statSync(trimmed);
    if (!st.isFile()) return "That path is not a file.";
    if (/^[\\/]{2}/.test(realpathSync.native(trimmed))) return "Network locations are not allowed.";
  } catch {
    return "That program file does not exist.";
  }
  return null;
}

function findCliBinary(id: string, savedPath?: string, deps: ReviewProviderDeps = {}): string | null {
  if (deps.cliPathFor) return deps.cliPathFor(id);
  if (savedPath && !reviewBinaryPathProblem(id, savedPath)) return savedPath;
  const spec = findReviewProviderSpec(id);
  if (!spec?.cliProgramNames?.length) return null;
  const env = deps.env ?? process.env;
  if (id === "github-copilot-cli") {
    const gh = findGh(env);
    if (gh) return gh;
  }
  const dirs = (env["PATH"] ?? env["Path"] ?? "").split(delimiter).filter(Boolean);
  const local = env["LOCALAPPDATA"];
  const userProfile = env["USERPROFILE"] ?? env["HOME"];
  if (local) {
    dirs.push(join(local, "Programs", "coderabbit"));
    dirs.push(join(local, "SPIL-REO", "qa-tools"));
    dirs.push(join(local, "snyk"));
  }
  if (userProfile) {
    dirs.push(join(userProfile, ".local", "bin"));
    dirs.push(join(userProfile, ".coderabbit", "bin"));
  }
  if (env["APPDATA"]) {
    dirs.push(join(env["APPDATA"], "npm"));
  }
  for (const dir of dirs) {
    for (const name of spec.cliProgramNames) {
      const candidate = join(dir, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

const defaultRunCli: NonNullable<ReviewProviderDeps["runCli"]> = (bin, args, opts = {}) =>
  new Promise((done) => {
    execFile(
      bin,
      args,
      {
        cwd: opts.cwd,
        env: opts.env ?? process.env,
        timeout: opts.timeoutMs ?? 10_000,
        maxBuffer: REVIEW_PROVIDER_MAX_BUFFER,
        windowsHide: true,
        shell: false,
      },
      (err, stdout, stderr) => {
        const code = !err ? 0 : typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 1;
        done({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
      },
    );
  });

async function probeCliProvider(
  id: string,
  bin: string,
  runCli: NonNullable<ReviewProviderDeps["runCli"]>,
): Promise<{ version: string | null; authenticated: boolean | null; detail: string | null }> {
  const verRes = await runCli(bin, ["--version"], { timeoutMs: 5_000 });
  const version = /(\d+\.\d+(?:\.\d+)?)/.exec(`${verRes.stdout} ${verRes.stderr}`)?.[1] ?? null;

  if (id === "coderabbit") {
    const authRes = await runCli(bin, ["auth", "status", "--agent"], { timeoutMs: 8_000 });
    const raw = `${authRes.stdout}\n${authRes.stderr}`.trim();
    try {
      const j = JSON.parse(authRes.stdout.trim()) as {
        authenticated?: boolean;
        reviewCredentialStatus?: string;
        region?: string;
        email?: string;
      };
      if (typeof j.authenticated === "boolean") {
        const detail = j.authenticated
          ? `Signed in${j.email ? ` (${j.email})` : ""}${j.region ? ` · ${j.region.toUpperCase()}` : ""}`
          : j.reviewCredentialStatus === "reauthentication_required"
            ? "Session expired — sign in again."
            : "Not signed in to CodeRabbit CLI.";
        return { version, authenticated: j.authenticated, detail };
      }
    } catch {
      // Fall back to plain auth check.
    }
    const plain = await runCli(bin, ["auth", "status"], { timeoutMs: 8_000 });
    const text = `${plain.stdout} ${plain.stderr}`.trim();
    const ok = plain.code === 0 && !/not\s+(?:logged|signed)\s+in|unauthenticated/i.test(text);
    return { version, authenticated: ok, detail: text ? text.slice(0, 140) : ok ? "Signed in" : "Not signed in" };
  }

  if (id === "github-copilot-cli") {
    const base = basename(bin).toLowerCase();
    if (base.startsWith("copilot")) {
      return { version, authenticated: null, detail: "Copilot CLI detected." };
    }
    const auth = await runCli(bin, ["auth", "status", "--hostname", "github.com"], { timeoutMs: 8_000 });
    const ok = auth.code === 0;
    const acct = /Logged in to github\.com account ([^\s(]+)/i.exec(`${auth.stdout}\n${auth.stderr}`)?.[1];
    return { version, authenticated: ok, detail: ok ? `Signed in to GitHub${acct ? ` as ${acct}` : ""}` : "Not signed in to GitHub CLI." };
  }

  if (id === "snyk") {
    const who = await runCli(bin, ["config", "get", "api"], { timeoutMs: 5_000 });
    const hasLocalCfg = who.code === 0 && who.stdout.trim().length > 8;
    return { version, authenticated: hasLocalCfg ? true : null, detail: hasLocalCfg ? "Snyk CLI credential configured." : "CLI ready — sign in with `snyk auth` or save SNYK_TOKEN." };
  }

  if (id === "semgrep") {
    return { version, authenticated: null, detail: "Semgrep CLI installed (works locally; optional Semgrep AppSec login)." };
  }

  return { version, authenticated: null, detail: rawSummary(rawOrEmpty(verRes.stdout)) };
}

const rawOrEmpty = (s: string) => s.trim().slice(0, 100);
const rawSummary = (s: string) => (s ? s : null);

export async function listReviewProviders(
  cfg: GuardConfig,
  deps: ReviewProviderDeps = {},
): Promise<ReviewProviderStatus[]> {
  const saved = loadReviewProviderConfigs(cfg.dataDir);
  const byId = new Map(saved.map((c) => [c.id, c]));
  const runCli = deps.runCli ?? defaultRunCli;

  return Promise.all(
    REVIEW_PROVIDERS.map(async (spec) => {
      const entry = byId.get(spec.id);
      const enabled = entry?.enabled ?? (spec.id === "reo-ai" || spec.id === "reo-tier0-suite");
      const region: ReviewProviderRegion = entry?.region === "eu" ? "eu" : "us";
      const organization = entry?.organization ?? "";
      const projectKey = entry?.projectKey ?? "";
      const repository = entry?.repository ?? "";
      const gitProvider: ReviewGitHost = entry?.gitProvider === "gl" || entry?.gitProvider === "bb" ? entry.gitProvider : "gh";
      const binaryPath = entry?.binaryPath ?? null;

      let keySource: "env" | "stored" | null = null;
      let canStore = false;
      const ks = reviewProviderKeyStore(cfg.dataDir, spec.id, deps);
      if (ks) {
        const [st, storageName] = await Promise.all([
          ks.status().catch(() => ({ source: null as "env" | "stored" | null })),
          ks.storage().catch(() => null),
        ]);
        keySource = st.source;
        canStore = Boolean(storageName);
      }

      const detectedPath = spec.cliProgramNames ? findCliBinary(spec.id, binaryPath ?? undefined, deps) : null;
      const cliInstalled = Boolean(detectedPath);
      let cliVersion: string | null = null;
      let cliAuthenticated: boolean | null = null;
      let cliAccountDetail: string | null = null;
      if (detectedPath) {
        const probed = await probeCliProvider(spec.id, detectedPath, runCli).catch(() => ({
          version: null,
          authenticated: null,
          detail: null,
        }));
        cliVersion = probed.version;
        cliAuthenticated = probed.authenticated;
        cliAccountDetail = probed.detail;
      }

      let ready = false;
      let statusText = "Not configured";
      if (spec.id === "reo-ai" || spec.id === "reo-tier0-suite") {
        ready = true;
        statusText = spec.id === "reo-ai" ? "Uses active AI Brain" : "Ready (local zero-token)";
      } else if (spec.id === "coderabbit") {
        ready = Boolean(keySource) || (cliInstalled && cliAuthenticated === true);
        statusText = cliAuthenticated
          ? keySource
            ? "CLI OAuth + API Key ready"
            : "Signed in via CodeRabbit CLI"
          : keySource
            ? "API Key saved"
            : cliInstalled
              ? "CLI installed — sign in required"
              : "Install CLI or add API Key";
      } else if (spec.id === "semgrep") {
        ready = cliInstalled;
        statusText = cliInstalled
          ? keySource
            ? "CLI + AppSec token ready"
            : "Local SAST CLI ready"
          : "CLI not installed";
      } else if (spec.id === "snyk") {
        ready = Boolean(keySource) || (cliInstalled && cliAuthenticated === true);
        statusText = keySource ? "Token ready" : cliAuthenticated ? "CLI OAuth signed in" : cliInstalled ? "CLI installed — sign in required" : "Sign in or save token";
      } else if (spec.id === "github-copilot-cli") {
        ready = cliInstalled && cliAuthenticated === true;
        statusText = cliAuthenticated ? "Signed in via GitHub CLI" : cliInstalled ? "Sign in required" : "GitHub CLI not installed";
      } else {
        ready = Boolean(keySource);
        statusText = keySource ? "API key / token ready" : "Sign in & add API token";
      }

      return {
        ...spec,
        enabled,
        region,
        organization,
        projectKey,
        repository,
        gitProvider,
        binaryPath,
        detectedPath,
        cliInstalled,
        cliVersion,
        cliAuthenticated,
        cliAccountDetail,
        keySource,
        canStore,
        ready,
        statusText,
      };
    }),
  );
}

export function configureReviewProvider(
  dataDir: string,
  id: string,
  patch: Partial<Pick<ReviewProviderSavedConfig, "enabled" | "region" | "organization" | "projectKey" | "repository" | "gitProvider" | "binaryPath">>,
): ReviewProviderSavedConfig {
  if (!findReviewProviderSpec(id)) throw new Error(`Unknown review provider: ${id}`);
  if (patch.binaryPath) {
    const problem = reviewBinaryPathProblem(id, patch.binaryPath);
    if (problem) throw new Error(problem);
  }
  const list = loadReviewProviderConfigs(dataDir);
  const existing = list.find((c) => c.id === id);
  const next: ReviewProviderSavedConfig = {
    id,
    enabled: patch.enabled ?? existing?.enabled ?? true,
    region: patch.region ?? existing?.region ?? "us",
    organization: patch.organization !== undefined ? patch.organization.trim().slice(0, 120) : (existing?.organization ?? ""),
    projectKey: patch.projectKey !== undefined ? patch.projectKey.trim().slice(0, 120) : (existing?.projectKey ?? ""),
    repository: patch.repository !== undefined ? patch.repository.trim().slice(0, 120) : (existing?.repository ?? ""),
    gitProvider: patch.gitProvider ?? existing?.gitProvider ?? "gh",
    ...(patch.binaryPath !== undefined
      ? patch.binaryPath.trim()
        ? { binaryPath: patch.binaryPath.trim() }
        : {}
      : existing?.binaryPath
        ? { binaryPath: existing.binaryPath }
        : {}),
    updatedAt: new Date().toISOString(),
  };
  const updated = [...list.filter((c) => c.id !== id), next];
  saveReviewProviderConfigs(dataDir, updated);
  return next;
}

export async function saveReviewProviderKey(
  cfg: GuardConfig,
  id: string,
  rawKey: unknown,
  deps: ReviewProviderDeps = {},
): Promise<void> {
  const chk = validateApiKey(rawKey);
  if (!chk.ok) throw new Error(chk.error);
  const store = reviewProviderKeyStore(cfg.dataDir, id, deps);
  if (!store) throw new Error("This provider does not use an API key.");
  await store.set(chk.key);
  configureReviewProvider(cfg.dataDir, id, { enabled: true });
}

export async function removeReviewProviderKey(
  cfg: GuardConfig,
  id: string,
  deps: ReviewProviderDeps = {},
): Promise<void> {
  const store = reviewProviderKeyStore(cfg.dataDir, id, deps);
  if (!store) throw new Error("This provider does not use an API key.");
  await store.remove();
}

export async function startOfficialReviewAuth(
  cfg: GuardConfig,
  id: string,
  target: ReviewAuthTarget,
  deps: ReviewProviderDeps = {},
): Promise<{ ok: boolean; mode: ReviewAuthTarget; message: string; url?: string }> {
  const spec = findReviewProviderSpec(id);
  if (!spec) throw new Error("Unknown review provider.");
  const saved = loadReviewProviderConfigs(cfg.dataDir).find((c) => c.id === id);
  const region: ReviewProviderRegion = saved?.region === "eu" ? "eu" : "us";

  if (target === "cli-oauth") {
    if (!spec.supportsCliOAuth) throw new Error(`${spec.name} uses an API token or web login instead of CLI OAuth.`);
    const bin = findCliBinary(id, saved?.binaryPath, deps);
    if (!bin) {
      throw new Error(
        spec.installHint
          ? `${spec.name} CLI was not found on this computer. Install it first: ${spec.installHint}`
          : `${spec.name} CLI was not found on this computer.`,
      );
    }
    const args =
      id === "coderabbit"
        ? region === "eu"
          ? ["auth", "login", "--region", "eu"]
          : ["auth", "login"]
        : id === "snyk"
          ? ["auth"]
          : id === "semgrep"
            ? ["login"]
            : id === "github-copilot-cli"
              ? basename(bin).toLowerCase().startsWith("copilot")
                ? ["login"]
                : ["auth", "login", "--web"]
              : [];
    if (!args.length) throw new Error("No official CLI login command is defined for this provider.");
    if (deps.launch) {
      await deps.launch(bin, args);
    } else {
      const child = spawn(bin, args, { detached: true, stdio: "ignore", shell: false, env: deps.env ?? process.env });
      child.on("error", () => {});
      child.unref();
    }
    configureReviewProvider(cfg.dataDir, id, { enabled: true });
    return {
      ok: true,
      mode: target,
      message: `Official ${spec.name} browser login started. Complete sign-in in your browser, then click Refresh Status.`,
    };
  }

  const entry = OFFICIAL_REVIEW_AUTH_URLS[id]?.[target];
  if (!entry) throw new Error(`No official ${target} page is registered for ${spec.name}.`);
  const url = region === "eu" && entry.eu ? entry.eu : entry.us;
  const cmd = browserCommand(url);
  await (deps.launch ?? defaultLaunch)(cmd.command, cmd.args);
  return {
    ok: true,
    mode: target,
    url,
    message: `Opened official ${spec.name} page in your browser.`,
  };
}

async function resolveKey(cfg: GuardConfig, id: string, deps: ReviewProviderDeps): Promise<string | null> {
  const store = reviewProviderKeyStore(cfg.dataDir, id, deps);
  if (!store) return null;
  const resolved = await store.resolve().catch(() => null);
  return resolved?.key ?? null;
}

export async function testReviewProvider(
  cfg: GuardConfig,
  id: string,
  deps: ReviewProviderDeps = {},
): Promise<{ ok: boolean; account: string | null; detail: string }> {
  const spec = findReviewProviderSpec(id);
  if (!spec) throw new Error("Unknown review provider.");
  const saved = loadReviewProviderConfigs(cfg.dataDir).find((c) => c.id === id);
  const region: ReviewProviderRegion = saved?.region === "eu" ? "eu" : "us";
  const key = await resolveKey(cfg, id, deps);
  const fetchFn = deps.fetchFn ?? fetch;
  const runCli = deps.runCli ?? defaultRunCli;
  const scrub = (s: string) => scrubSecrets(s, [key]);

  if (id === "coderabbit") {
    const bin = findCliBinary(id, saved?.binaryPath, deps);
    const cliStatus = bin ? await probeCliProvider(id, bin, runCli).catch(() => null) : null;
    if (key) {
      const base = region === "eu" ? "https://api.eu.coderabbit.ai/v1" : "https://api.coderabbit.ai/v1";
      const res = await fetchFn(`${base}/me`, {
        method: "GET",
        headers: { "x-coderabbitai-api-key": key, Accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(REVIEW_PROVIDER_HTTP_TIMEOUT_MS),
      }).catch((e) => ({ ok: false as const, status: 0, text: async () => scrub(String(e)), json: async () => ({}) }));
      if (res.ok) {
        const body = (await res.json().catch(() => ({}))) as { name?: string; email?: string; organization?: { name?: string }; user?: { email?: string; name?: string } };
        const who = body.user?.email || body.email || body.user?.name || body.name || body.organization?.name || "Verified CodeRabbit account";
        return {
          ok: true,
          account: who,
          detail: cliStatus?.authenticated
            ? `API key verified (${who}) and CodeRabbit CLI is signed in.`
            : `API key verified (${who}).`,
        };
      }
      const msg = scrub(await res.text().catch(() => ""));
      if (cliStatus?.authenticated) {
        return { ok: true, account: cliStatus.detail, detail: `CLI OAuth is signed in, but API key check failed (HTTP ${res.status}): ${msg.slice(0, 120)}` };
      }
      return { ok: false, account: null, detail: `CodeRabbit API check failed (HTTP ${res.status}): ${msg.slice(0, 160)}` };
    }
    if (cliStatus?.authenticated) {
      return { ok: true, account: cliStatus.detail, detail: cliStatus.detail || "CodeRabbit CLI is signed in." };
    }
    return {
      ok: false,
      account: null,
      detail: bin
        ? "CodeRabbit CLI is installed but not signed in yet. Click 'Sign in with CodeRabbit' or paste an Agentic API key."
        : "Neither CodeRabbit CLI nor an API key is configured yet.",
    };
  }

  if (id === "sonarcloud") {
    if (!key) return { ok: false, account: null, detail: "Save a SonarCloud User Token first." };
    const res = await fetchFn("https://sonarcloud.io/api/authentication/validate", {
      method: "GET",
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(REVIEW_PROVIDER_HTTP_TIMEOUT_MS),
    });
    if (!res.ok) return { ok: false, account: null, detail: `SonarCloud returned HTTP ${res.status}.` };
    const body = (await res.json().catch(() => ({}))) as { valid?: boolean };
    return body.valid
      ? { ok: true, account: saved?.organization || "SonarCloud Token", detail: "SonarCloud token is valid." }
      : { ok: false, account: null, detail: "SonarCloud rejected the token (valid: false)." };
  }

  if (id === "codacy") {
    if (!key) return { ok: false, account: null, detail: "Save a Codacy API token first." };
    const res = await fetchFn("https://app.codacy.com/api/v3/user", {
      method: "GET",
      headers: { "api-token": key, Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(REVIEW_PROVIDER_HTTP_TIMEOUT_MS),
    });
    if (!res.ok) return { ok: false, account: null, detail: `Codacy returned HTTP ${res.status}.` };
    const body = (await res.json().catch(() => ({}))) as { data?: { name?: string; email?: string } };
    const who = body.data?.email || body.data?.name || "Codacy User";
    return { ok: true, account: who, detail: `Connected to Codacy as ${who}.` };
  }

  if (id === "deepsource") {
    if (!key) return { ok: false, account: null, detail: "Save a DeepSource PAT first." };
    const res = await fetchFn("https://api.deepsource.com/graphql/", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query: "query { viewer { login email } }" }),
      redirect: "error",
      signal: AbortSignal.timeout(REVIEW_PROVIDER_HTTP_TIMEOUT_MS),
    });
    if (!res.ok) return { ok: false, account: null, detail: `DeepSource returned HTTP ${res.status}.` };
    const body = (await res.json().catch(() => ({}))) as { data?: { viewer?: { login?: string; email?: string } }; errors?: Array<{ message?: string }> };
    if (body.errors?.length) return { ok: false, account: null, detail: scrub(body.errors[0]?.message || "DeepSource auth failed.") };
    const who = body.data?.viewer?.login || body.data?.viewer?.email || "DeepSource Account";
    return { ok: true, account: who, detail: `Connected to DeepSource as ${who}.` };
  }

  if (id === "snyk") {
    if (key) {
      const res = await fetchFn("https://api.snyk.io/rest/self?version=2024-04-22", {
        method: "GET",
        headers: { Authorization: `token ${key}`, Accept: "application/vnd.api+json" },
        redirect: "error",
        signal: AbortSignal.timeout(REVIEW_PROVIDER_HTTP_TIMEOUT_MS),
      });
      if (res.ok) {
        const body = (await res.json().catch(() => ({}))) as { data?: { attributes?: { username?: string; email?: string } } };
        const who = body.data?.attributes?.username || body.data?.attributes?.email || "Snyk User";
        return { ok: true, account: who, detail: `Connected to Snyk as ${who}.` };
      }
      return { ok: false, account: null, detail: `Snyk API returned HTTP ${res.status}.` };
    }
    const bin = findCliBinary(id, saved?.binaryPath, deps);
    if (!bin) return { ok: false, account: null, detail: "Install Snyk CLI or save a Snyk token." };
    const probed = await probeCliProvider(id, bin, runCli);
    return { ok: Boolean(probed.authenticated), account: probed.detail, detail: probed.detail || "Snyk CLI found." };
  }

  if (id === "greptile") {
    if (!key) return { ok: false, account: null, detail: "Save a Greptile API key first." };
    return { ok: true, account: "Greptile API Key", detail: "Greptile API key is stored and ready (checked when querying a GitHub repo)." };
  }

  if (id === "semgrep" || id === "github-copilot-cli") {
    const bin = findCliBinary(id, saved?.binaryPath, deps);
    if (!bin) return { ok: false, account: null, detail: `${spec.name} CLI is not installed.` };
    const probed = await probeCliProvider(id, bin, runCli);
    return { ok: Boolean(probed.authenticated ?? true), account: probed.detail, detail: probed.detail || `${spec.name} CLI ready.` };
  }

  return { ok: true, account: spec.name, detail: "Built-in provider is ready." };
}

function mapSeverity(raw: string): ReviewProviderFinding["severity"] {
  const s = raw.toLowerCase();
  if (s === "critical" || s === "blocker") return "critical";
  if (s === "high" || s === "error" || s === "major") return "high";
  if (s === "medium" || s === "warning" || s === "minor") return "medium";
  if (s === "low") return "low";
  return "info";
}

function mapCategory(raw: string): ReviewProviderFinding["category"] {
  const s = raw.toLowerCase();
  if (s.includes("sec") || s.includes("vuln") || s.includes("cwe") || s.includes("owasp") || s.includes("hotspot")) return "security";
  if (s.includes("perf")) return "performance";
  if (s.includes("arch") || s.includes("design") || s.includes("bound")) return "architecture";
  if (s.includes("style") || s.includes("format") || s.includes("lint")) return "style";
  if (s.includes("smell") || s.includes("maint") || s.includes("complex")) return "maintainability";
  return "bug";
}

/**
 * Execute an external review provider against either a materialized local directory of the selected branch
 * or its cloud API using the repo's remote slug & branch. Every finding is masked before returning.
 */
export async function executeExternalReviewProvider(
  cfg: GuardConfig,
  providerId: string,
  ctx: {
    repoPath: string;
    branch: string;
    baseBranch?: string;
    scanDir: string;
    isWorktree: boolean;
  },
  deps: ReviewProviderDeps = {},
): Promise<{ findings: ReviewProviderFinding[]; note?: string }> {
  const saved = loadReviewProviderConfigs(cfg.dataDir).find((c) => c.id === providerId);
  const region: ReviewProviderRegion = saved?.region === "eu" ? "eu" : "us";
  const key = await resolveKey(cfg, providerId, deps);
  const runCli = deps.runCli ?? defaultRunCli;
  const fetchFn = deps.fetchFn ?? fetch;
  const findings: ReviewProviderFinding[] = [];
  const notes: string[] = [];

  if (providerId === "coderabbit") {
    const bin = findCliBinary("coderabbit", saved?.binaryPath, deps);
    if (bin) {
      const cliEnv: NodeJS.ProcessEnv = {
        ...(deps.env ?? process.env),
        ...(key ? { CODERABBIT_API_KEY: key } : {}),
      };
      const args = ["review", "--agent", "--dir", ctx.scanDir];
      if (ctx.baseBranch && ctx.isWorktree) {
        args.push("--base", ctx.baseBranch);
      }
      const res = await runCli(bin, args, { cwd: ctx.scanDir, env: cliEnv, timeoutMs: REVIEW_PROVIDER_CLI_TIMEOUT_MS });
      const lines = res.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      for (const line of lines) {
        try {
          const ev = JSON.parse(line) as Record<string, unknown>;
          if (ev["status"] === "awaiting_confirmation") {
            notes.push("CodeRabbit CLI requested confirmation for on-demand credits; skipped credit prompt.");
            continue;
          }
          const items = Array.isArray(ev["findings"])
            ? (ev["findings"] as Array<Record<string, unknown>>)
            : ev["file"] || ev["path"] || ev["message"] || ev["title"]
              ? [ev]
              : [];
          for (const item of items) {
            findings.push({
              sourceEngine: "CodeRabbit",
              severity: mapSeverity(String(item["severity"] ?? "medium")),
              category: mapCategory(String(item["category"] ?? item["type"] ?? "bug")),
              file: String(item["file"] ?? item["path"] ?? ""),
              line: typeof item["line"] === "number" ? item["line"] : typeof item["startLine"] === "number" ? item["startLine"] : null,
              title: String(item["title"] ?? item["summary"] ?? "CodeRabbit finding").slice(0, 200),
              message: String(item["message"] ?? item["description"] ?? item["comment"] ?? "").slice(0, 1200),
              ...(typeof item["suggestion"] === "string" ? { suggestion: item["suggestion"].slice(0, 1200) } : {}),
            });
          }
        } catch {
          // Ignore non-JSON progress lines.
        }
      }
      if (!findings.length && res.stdout.trim() && res.code !== 0) {
        notes.push(scrubSecrets(res.stderr || res.stdout, [key]).slice(0, 240));
      }
    } else if (key) {
      // Cloud fallback: fetch recent CodeRabbit reports if configured.
      const base = region === "eu" ? "https://api.eu.coderabbit.ai/v1" : "https://api.coderabbit.ai/v1";
      const res = await fetchFn(`${base}/reports?limit=5`, {
        method: "GET",
        headers: { "x-coderabbitai-api-key": key, Accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(REVIEW_PROVIDER_HTTP_TIMEOUT_MS),
      }).catch(() => null);
      if (res?.ok) {
        const body = (await res.json().catch(() => ({}))) as { data?: Array<{ id?: string; title?: string; summary?: string }> };
        for (const rep of body.data ?? []) {
          if (rep.summary || rep.title) {
            findings.push({
              sourceEngine: "CodeRabbit Cloud",
              severity: "info",
              category: "maintainability",
              file: "",
              line: null,
              title: String(rep.title ?? "CodeRabbit Report").slice(0, 200),
              message: String(rep.summary ?? "").slice(0, 1200),
            });
          }
        }
      } else {
        notes.push("CodeRabbit CLI is not installed locally; install it for direct local branch review.");
      }
    } else {
      notes.push("CodeRabbit is not signed in yet.");
    }
  } else if (providerId === "semgrep") {
    const bin = findCliBinary("semgrep", saved?.binaryPath, deps);
    if (!bin) return { findings: [], note: "Semgrep CLI is not installed." };
    const env = { ...(deps.env ?? process.env), ...(key ? { SEMGREP_APP_TOKEN: key } : {}) };
    const res = await runCli(bin, ["scan", "--config", "auto", "--json", "--quiet", ctx.scanDir], {
      cwd: ctx.scanDir,
      env,
      timeoutMs: REVIEW_PROVIDER_CLI_TIMEOUT_MS,
    });
    try {
      const parsed = JSON.parse(res.stdout) as {
        results?: Array<{
          check_id?: string;
          path?: string;
          start?: { line?: number };
          end?: { line?: number };
          extra?: { message?: string; severity?: string; lines?: string; metadata?: { category?: string } };
        }>;
      };
      for (const r of (parsed.results ?? []).slice(0, MAX_PROVIDER_FINDINGS)) {
        const rel = String(r.path ?? "").replace(ctx.scanDir, "").replace(/^[\\/]+/, "").replace(/\\/g, "/");
        findings.push({
          sourceEngine: "Semgrep",
          severity: mapSeverity(String(r.extra?.severity ?? "medium")),
          category: mapCategory(String(r.extra?.metadata?.category ?? "security")),
          file: rel,
          line: r.start?.line ?? null,
          endLine: r.end?.line ?? null,
          title: String(r.check_id ?? "Semgrep finding").slice(0, 200),
          message: String(r.extra?.message ?? "").slice(0, 1200),
          ...(r.extra?.lines ? { codeSnippet: String(r.extra.lines).slice(0, 400) } : {}),
          ...(r.check_id ? { ruleId: r.check_id } : {}),
        });
      }
    } catch {
      if (res.stderr) notes.push(scrubSecrets(res.stderr, [key]).slice(0, 200));
    }
  } else if (providerId === "snyk") {
    const bin = findCliBinary("snyk", saved?.binaryPath, deps);
    if (!bin) return { findings: [], note: "Snyk CLI is not installed." };
    const env = { ...(deps.env ?? process.env), ...(key ? { SNYK_TOKEN: key } : {}) };
    const res = await runCli(bin, ["code", "test", "--json"], {
      cwd: ctx.scanDir,
      env,
      timeoutMs: REVIEW_PROVIDER_CLI_TIMEOUT_MS,
    });
    try {
      const parsed = JSON.parse(res.stdout) as {
        issues?: Array<{ id?: string; title?: string; severity?: string; message?: string; file?: string; startLine?: number; endLine?: number; codeSnippet?: string }>;
        runs?: Array<{ results?: Array<{ ruleId?: string; level?: string; message?: { text?: string }; locations?: Array<{ physicalLocation?: { artifactLocation?: { uri?: string }; region?: { startLine?: number } } }> }> }>;
      };
      for (const iss of (parsed.issues ?? []).slice(0, MAX_PROVIDER_FINDINGS)) {
        findings.push({
          sourceEngine: "Snyk Code",
          severity: mapSeverity(String(iss.severity ?? "high")),
          category: "security",
          file: String(iss.file ?? "").replace(/\\/g, "/"),
          line: typeof iss.startLine === "number" ? iss.startLine : null,
          endLine: typeof iss.endLine === "number" ? iss.endLine : null,
          title: String(iss.title ?? iss.id ?? "Snyk Code finding").slice(0, 200),
          message: String(iss.message ?? "").slice(0, 1200),
          ...(iss.codeSnippet ? { codeSnippet: iss.codeSnippet.slice(0, 400) } : {}),
          ...(iss.id ? { ruleId: iss.id } : {}),
        });
      }
      if (!findings.length && parsed.runs?.length) {
        for (const run of parsed.runs) {
          for (const r of (run.results ?? []).slice(0, MAX_PROVIDER_FINDINGS)) {
            const loc = r.locations?.[0]?.physicalLocation;
            findings.push({
              sourceEngine: "Snyk Code",
              severity: mapSeverity(String(r.level ?? "warning")),
              category: "security",
              file: String(loc?.artifactLocation?.uri ?? "").replace(/^file:\/\//, "").replace(/\\/g, "/"),
              line: loc?.region?.startLine ?? null,
              title: String(r.ruleId ?? "Snyk finding").slice(0, 200),
              message: String(r.message?.text ?? "").slice(0, 1200),
              ...(r.ruleId ? { ruleId: r.ruleId } : {}),
            });
          }
        }
      }
    } catch {
      if (res.stderr) notes.push(scrubSecrets(res.stderr, [key]).slice(0, 200));
    }
  } else if (providerId === "sonarcloud") {
    if (!key) return { findings: [], note: "SonarCloud token is not configured." };
    const org = saved?.organization?.trim();
    const project = saved?.projectKey?.trim();
    if (!org || !project) return { findings: [], note: "Set SonarCloud Organization and Project Key in provider settings." };
    const q = new URLSearchParams({ organization: org, projects: project, resolved: "false", ps: "100" });
    if (ctx.branch && ctx.branch !== "WORKTREE") q.set("branch", ctx.branch);
    const res = await fetchFn(`https://sonarcloud.io/api/issues/search?${q.toString()}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(REVIEW_PROVIDER_HTTP_TIMEOUT_MS),
    });
    if (!res.ok) return { findings: [], note: `SonarCloud returned HTTP ${res.status}.` };
    const body = (await res.json().catch(() => ({}))) as {
      issues?: Array<{ key?: string; rule?: string; severity?: string; type?: string; component?: string; line?: number; message?: string }>;
    };
    for (const iss of (body.issues ?? []).slice(0, MAX_PROVIDER_FINDINGS)) {
      const comp = String(iss.component ?? "");
      const file = comp.includes(":") ? comp.split(":").slice(1).join(":") : comp;
      findings.push({
        sourceEngine: "SonarCloud",
        severity: mapSeverity(String(iss.severity ?? "major")),
        category: mapCategory(String(iss.type ?? "bug")),
        file,
        line: typeof iss.line === "number" ? iss.line : null,
        title: String(iss.rule ?? "SonarCloud issue").slice(0, 200),
        message: String(iss.message ?? "").slice(0, 1200),
        ...(iss.rule ? { ruleId: iss.rule } : {}),
      });
    }
  } else if (providerId === "codacy") {
    if (!key) return { findings: [], note: "Codacy API token is not configured." };
    const remote = await remoteOf(ctx.repoPath).catch(() => ({ host: "unknown" as const }));
    const org = saved?.organization?.trim() || (remote.host === "github" ? remote.owner : "");
    const repo = saved?.repository?.trim() || (remote.host === "github" ? remote.repo : "");
    const gp = saved?.gitProvider ?? "gh";
    if (!org || !repo) return { findings: [], note: "Set Codacy Organization and Repository slug in provider settings." };
    const url = `https://app.codacy.com/api/v3/analysis/organizations/${encodeURIComponent(gp)}/${encodeURIComponent(org)}/${encodeURIComponent(repo)}/issues/search?limit=100`;
    const res = await fetchFn(url, {
      method: "POST",
      headers: { "api-token": key, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(ctx.branch && ctx.branch !== "WORKTREE" ? { branchName: ctx.branch } : {}),
      redirect: "error",
      signal: AbortSignal.timeout(REVIEW_PROVIDER_HTTP_TIMEOUT_MS),
    });
    if (!res.ok) return { findings: [], note: `Codacy returned HTTP ${res.status}.` };
    const body = (await res.json().catch(() => ({}))) as {
      data?: Array<{ filePath?: string; lineNumber?: number; message?: string; patternInfo?: { id?: string; category?: string; severityLevel?: string } }>;
    };
    for (const iss of (body.data ?? []).slice(0, MAX_PROVIDER_FINDINGS)) {
      findings.push({
        sourceEngine: "Codacy",
        severity: mapSeverity(String(iss.patternInfo?.severityLevel ?? "warning")),
        category: mapCategory(String(iss.patternInfo?.category ?? "bug")),
        file: String(iss.filePath ?? ""),
        line: typeof iss.lineNumber === "number" ? iss.lineNumber : null,
        title: String(iss.patternInfo?.id ?? "Codacy issue").slice(0, 200),
        message: String(iss.message ?? "").slice(0, 1200),
        ...(iss.patternInfo?.id ? { ruleId: iss.patternInfo.id } : {}),
      });
    }
  } else if (providerId === "deepsource") {
    if (!key) return { findings: [], note: "DeepSource PAT is not configured." };
    const remote = await remoteOf(ctx.repoPath).catch(() => ({ host: "unknown" as const }));
    const login = saved?.organization?.trim() || (remote.host === "github" ? remote.owner : "");
    const name = saved?.repository?.trim() || (remote.host === "github" ? remote.repo : "");
    const vcs = saved?.gitProvider === "gl" ? "GITLAB" : saved?.gitProvider === "bb" ? "BITBUCKET" : "GITHUB";
    if (!login || !name) return { findings: [], note: "Set DeepSource Organization and Repository name in provider settings." };
    const gql = `query($name: String!, $login: String!, $vcs: VCSProvider!) { repository(name: $name, login: $login, vcsProvider: $vcs) { issues(first: 60) { edges { node { issue { shortcode title category severity } occurrences(first: 3) { edges { node { path beginLine } } } } } } } }`;
    const res = await fetchFn("https://api.deepsource.com/graphql/", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query: gql, variables: { name, login, vcs } }),
      redirect: "error",
      signal: AbortSignal.timeout(REVIEW_PROVIDER_HTTP_TIMEOUT_MS),
    });
    if (!res.ok) return { findings: [], note: `DeepSource returned HTTP ${res.status}.` };
    const body = (await res.json().catch(() => ({}))) as {
      data?: { repository?: { issues?: { edges?: Array<{ node?: { issue?: { shortcode?: string; title?: string; category?: string; severity?: string }; occurrences?: { edges?: Array<{ node?: { path?: string; beginLine?: number } }> } } }> } } };
    };
    for (const edge of body.data?.repository?.issues?.edges ?? []) {
      const iss = edge.node?.issue;
      if (!iss) continue;
      const occ = edge.node?.occurrences?.edges?.[0]?.node;
      findings.push({
        sourceEngine: "DeepSource",
        severity: mapSeverity(String(iss.severity ?? "major")),
        category: mapCategory(String(iss.category ?? "bug")),
        file: String(occ?.path ?? ""),
        line: typeof occ?.beginLine === "number" ? occ.beginLine : null,
        title: String(iss.title ?? iss.shortcode ?? "DeepSource issue").slice(0, 200),
        message: String(iss.title ?? "").slice(0, 1200),
        ...(iss.shortcode ? { ruleId: iss.shortcode } : {}),
      });
    }
  } else if (providerId === "greptile") {
    if (!key) return { findings: [], note: "Greptile API key is not configured." };
    const remote = await remoteOf(ctx.repoPath).catch(() => ({ host: "unknown" as const }));
    const slug = saved?.repository?.trim() || (remote.host === "github" ? `${remote.owner}/${remote.repo}` : "");
    if (!slug) return { findings: [], note: "Set Greptile Repository (owner/repo) in provider settings." };
    const prompt = maskOutgoing(`Review branch ${ctx.branch} in ${slug} for critical bugs, security vulnerabilities, race conditions, and architectural risks. Cite exact file paths and line numbers.`);
    if (!prompt.ok) return { findings: [], note: "Greptile query blocked by secret mask." };
    const ghToken = (deps.env ?? process.env).GH_TOKEN || (deps.env ?? process.env).GITHUB_TOKEN || "";
    const headers: Record<string, string> = { Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
    if (ghToken) headers["X-GitHub-Token"] = ghToken;
    const res = await fetchFn("https://api.greptile.com/v2/query", {
      method: "POST",
      headers,
      body: JSON.stringify({
        messages: [{ id: "reo-review", content: prompt.text, role: "user" }],
        repositories: [{ remote: "github", repository: slug, branch: ctx.branch === "WORKTREE" ? "HEAD" : ctx.branch }],
        genius: true,
      }),
      redirect: "error",
      signal: AbortSignal.timeout(REVIEW_PROVIDER_HTTP_TIMEOUT_MS),
    });
    if (!res.ok) return { findings: [], note: `Greptile returned HTTP ${res.status}.` };
    const body = (await res.json().catch(() => ({}))) as { message?: string; sources?: Array<{ filepath?: string; linestart?: number }> };
    if (body.message) {
      const firstSrc = body.sources?.[0];
      findings.push({
        sourceEngine: "Greptile",
        severity: "medium",
        category: "architecture",
        file: String(firstSrc?.filepath ?? ""),
        line: typeof firstSrc?.linestart === "number" ? firstSrc.linestart : null,
        title: `Greptile Deep Review (${ctx.branch})`,
        message: body.message.slice(0, 2000),
      });
    }
  } else if (providerId === "github-copilot-cli") {
    const bin = findCliBinary("github-copilot-cli", saved?.binaryPath, deps);
    if (!bin) return { findings: [], note: "GitHub CLI is not installed." };
    const remote = await remoteOf(ctx.repoPath).catch(() => ({ host: "unknown" as const }));
    if (remote.host === "github" && !basename(bin).toLowerCase().startsWith("copilot")) {
      const prRes = await runCli(
        bin,
        ["pr", "list", "--repo", `${remote.owner}/${remote.repo}`, "--head", ctx.branch, "--json", "number,title,url,reviewDecision", "--limit", "3"],
        { timeoutMs: 12_000 },
      );
      try {
        const prs = JSON.parse(prRes.stdout) as Array<{ number?: number; title?: string; url?: string; reviewDecision?: string }>;
        if (prs.length) {
          notes.push(`Linked GitHub PR #${prs[0]!.number}: ${prs[0]!.title ?? ""} (${prs[0]!.reviewDecision || "OPEN"})`);
        }
      } catch {
        // Ignore if offline or unauthenticated.
      }
    }
  }

  return maskDeep({
    findings: findings.slice(0, MAX_PROVIDER_FINDINGS),
    ...(notes.length ? { note: notes.join(" ") } : {}),
  });
}
