// Shapes, search, sort, quick filters, and insight types for Pull Requests. Read-only.

export type PullState = "open" | "merged" | "closed";
export type ConflictState = "conflicts" | "clean" | "computing" | "unknown";
export type ReviewState = "approved" | "changes-requested" | "waiting" | "unknown";
export type CheckResult = "passed" | "failed" | "pending" | "skipped" | "unknown";
export type ChecksState = "failing" | "pending" | "passing" | "none" | "unknown";

export type Section<T> =
  | { available: true; value: T; truncated: boolean }
  | { available: false; reason: string };

export interface Pull {
  id: string | number;
  repoId: string;
  host: string;
  number: number;
  title: string;
  author: string;
  state: PullState;
  draft: boolean;
  sourceBranch: string;
  targetBranch: string;
  createdAt: string;
  updatedAt: string | null;
  labels: string[];
  url: string | null;
}

export interface PullSource {
  repoId: string;
  host: "azure-devops" | "github" | "unknown";
  ok: boolean;
  error: string | null;
}

export interface PullsReply {
  checkedAt: string;
  sources: PullSource[];
  pulls: Pull[];
}

export interface PrSignals {
  conflict: ConflictState;
  checks: ChecksState;
  review: ReviewState;
  size: { files: number; additions: number | null; deletions: number | null } | null;
  lastUpdate: string | null;
  problems: string[];
}

export interface PrDetailReply {
  pull: Pull & { description: string; lastUpdate: string | null };
  conflict: { state: ConflictState; hostValue: string; note: string; computedAt: string | null };
  conflictFiles: Section<{ path: string; conflictType: string }[]>;
  bothSides: Section<string[]>;
  checks: Section<{
    state: ChecksState;
    items: { name: string; result: CheckResult; detail?: string }[];
    sources: { name: string; ok: boolean; reason?: string }[];
  }>;
  threads: Section<{
    id: number;
    status: string;
    file: string | null;
    line: number | null;
    author: string;
    text: string;
    publishedAt: string | null;
  }[]>;
  reviewers: Section<{
    review: ReviewState;
    items: { name: string; state: string; vote?: number; required?: boolean }[];
  }>;
  commits: Section<{
    sha: string;
    message: string;
    author: string;
    date: string | null;
  }[]>;
}

export interface PrOverlapReply {
  checked: number;
  notChecked: number;
  complete: boolean;
  failed: { number: number; title: string; reason: string }[];
  matches: { number: number; title: string; url: string | null; sharedFiles: string[] }[];
}

export interface PrIssue {
  kind: "rule" | "signal";
  rule: string;
  severity: "blocker" | "risk" | "suggestion";
  file: string | null;
  line: number | null;
  why: string;
}

export interface PrFileRisk {
  path: string;
  status: "added" | "modified" | "deleted" | "renamed";
  additions: number | null;
  deletions: number | null;
  categories: string[];
  checked: boolean;
  notCheckedReason: string | null;
  issues: number;
  risk: number;
}

export interface PrAnalysisReply {
  diff: {
    base: string;
    head: string;
    additions: number;
    deletions: number;
    truncated: boolean;
    source: "local" | "github-api" | "azure-api";
    sourceNote: string;
    totalFiles?: number;
    patchesOmittedCount?: number;
    omittedReason?: string | null;
    files: {
      path: string;
      status: "added" | "modified" | "deleted" | "renamed";
      additions: number | null;
      deletions: number | null;
      patch: string | null;
      withheld: string | null;
    }[];
  };
  report: {
    status: "complete" | "partial";
    partialReasons: string[];
    checks: string[];
    notRun: string[];
    findings: PrIssue[];
    files: PrFileRisk[];
  };
}

export interface PrExplainPreviewReply {
  summary: {
    filesCount: number;
    truncated: boolean;
    additions: number;
    deletions: number;
    areas: { area: string; files: number; additions: number; deletions: number }[];
    biggestFiles: { path: string; status: string; additions: number | null; deletions: number | null }[];
    commits: string[];
    summaryText: string;
  };
  omitted: string[];
  sends: string;
  model: string | null;
  backendLabel: string | null;
}

export type AttentionFilter =
  | "all"
  | "attention"
  | "conflicts"
  | "failing"
  | "waiting-review"
  | "stale"
  | "large";

export const SORTS = [
  ["updated-new", "Updated: newest"],
  ["updated-old", "Updated: oldest"],
  ["created-new", "Created: newest"],
  ["created-old", "Created: oldest"],
  ["title", "Title"],
] as const;
export type Sort = (typeof SORTS)[number][0];

/** What a saved view holds. An empty author or target means any. */
export interface ViewSet {
  query: string;
  sort: Sort;
  state: PullState | "all";
  draft: "any" | "only" | "hide";
  author: string;
  target: string;
}

export const DEFAULT_SET: ViewSet = { query: "", sort: "updated-new", state: "open", draft: "any", author: "", target: "" };

export const BUILT_IN: { name: string; set: ViewSet }[] = [
  { name: "All open", set: DEFAULT_SET },
  { name: "Drafts", set: { ...DEFAULT_SET, draft: "only" } },
];

export interface SavedView {
  name: string;
  set: ViewSet;
}

const KEY = "pull-views";

export function readViews(): SavedView[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) || "[]");
    if (!Array.isArray(raw)) return [];
    return (raw as SavedView[])
      .filter((v) => v && typeof v.name === "string" && typeof v.set?.query === "string")
      .map((v) => ({ name: v.name, set: { ...DEFAULT_SET, ...v.set } }));
  } catch {
    return [];
  }
}

/** False when the browser refused to store them. */
export function writeViews(views: SavedView[]): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(views));
    return true;
  } catch {
    return false;
  }
}

export const STALE_DAYS = 14;
export const LARGE_FILES = 30;
export const LARGE_LINES = 800;

export function pullKey(p: Pick<Pull, "repoId" | "number">): string {
  return `${p.repoId}#${p.number}`;
}

export function isPullStale(p: Pull, sig?: PrSignals): boolean {
  if (p.state !== "open") return false;
  const iso = sig?.lastUpdate ?? p.updatedAt ?? p.createdAt;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return false;
  return (Date.now() - ms) / 86_400_000 >= STALE_DAYS;
}

export function isPullLarge(sig?: PrSignals): boolean {
  if (!sig?.size) return false;
  const lines = (sig.size.additions ?? 0) + (sig.size.deletions ?? 0);
  return sig.size.files >= LARGE_FILES || lines >= LARGE_LINES;
}

export function matchesAttentionFilter(p: Pull, sig: PrSignals | undefined, f: AttentionFilter): boolean {
  if (f === "all") return true;
  if (f === "stale") return isPullStale(p, sig);
  if (!sig) return false;
  if (f === "conflicts") return sig.conflict === "conflicts";
  if (f === "failing") return sig.checks === "failing";
  if (f === "waiting-review") return sig.review === "waiting" || sig.review === "changes-requested";
  if (f === "large") return isPullLarge(sig);
  if (f === "attention") {
    return (
      sig.problems.length > 0 ||
      sig.conflict === "conflicts" ||
      sig.checks === "failing" ||
      sig.review === "changes-requested" ||
      isPullStale(p, sig) ||
      isPullLarge(sig)
    );
  }
  return true;
}

const changed = (p: Pull) => p.updatedAt ?? p.createdAt;

/** Free words must all appear; label:name (or label:"two words") must match a label. */
export function selectPulls(pulls: Pull[], v: ViewSet, source: string): Pull[] {
  const labels: string[] = [];
  const rest = v.query.toLowerCase().replace(/\blabel:(?:"([^"]*)"?|(\S*))/g, (_m, quoted?: string, plain?: string) => {
    const label = quoted ?? plain ?? "";
    if (label) labels.push(label);
    return " ";
  });
  const words = rest.split(/\s+/).filter(Boolean);
  const out = pulls.filter((p) => {
    if (source && p.repoId !== source) return false;
    if (v.state !== "all" && p.state !== v.state) return false;
    if (v.draft !== "any" && p.draft !== (v.draft === "only")) return false;
    if (v.author && p.author !== v.author) return false;
    if (v.target && p.targetBranch !== v.target) return false;
    const own = p.labels.map((l) => l.toLowerCase());
    if (!labels.every((l) => own.includes(l))) return false;
    const text = `${p.title} ${p.repoId} #${p.number} ${p.author} ${p.sourceBranch} ${p.targetBranch}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
  return out.sort((a, b) => {
    if (v.sort === "title") return a.title.localeCompare(b.title);
    const [field, direction] = v.sort.split("-");
    const x = Date.parse(field === "created" ? a.createdAt : changed(a)) || 0;
    const y = Date.parse(field === "created" ? b.createdAt : changed(b)) || 0;
    return direction === "new" ? y - x : x - y;
  });
}

/** Only https links may be opened or copied. */
export function safeUrl(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

export function ago(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "unknown";
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  if (m < 1440) return `${Math.floor(m / 60)}h ago`;
  return `${Math.floor(m / 1440)}d ago`;
}
