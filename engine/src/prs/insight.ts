// Read-only pull request insight: conflict & check aggregation, unresolved threads, reviewer states,
// bounded cross-PR file overlap, cached list signals, offline issue analysis, and explain preview inputs.
// Only GET requests leave through the hardened Azure/GitHub transports. Unknown or unreadable data is
// always reported explicitly — never silently treated as "no conflicts" or "passing".

import { existsSync } from "node:fs";
import type { GuardConfig } from "../types.ts";
import { HttpError } from "../server/http.ts";
import { remoteOf, findRepo } from "../repos/repos.ts";
import type { Remote } from "../repos/hosts.ts";
import { loadRules } from "../review/tier0.ts";
import { AuthBlockedError, AzureError, createClient, listPullRequests } from "./azure.ts";
import type { AzureClient, RawThread } from "./azure.ts";
import { AZURE_HELP, HostFix, azureCredentials, githubGet, HOST_TIMEOUT_MS } from "./host-access.ts";
import { analyzeChanges, type IssueReport } from "./issues.ts";
import { bothSidesChanged } from "./local.ts";
import {
  checksState,
  conflictFromAzure,
  conflictFromGithub,
  hostText,
  LARGE_FILES,
  LARGE_LINES,
  redact,
  reviewFromAzure,
  reviewFromGithub,
  shown,
  STALE_DAYS,
  unavailable,
  type CheckResult,
  type ChecksState,
  type Conflict,
  type ConflictState,
  type PrState,
  type ReviewState,
  type Section,
} from "./model.ts";
import { pullChanges, type PrDiff } from "./pr-diff.ts";
import type { PullDeps } from "./pulls.ts";
import { buildExplainPrompt, summarizePr, type DeterministicSummary, type ExplainPrInput } from "./explain.ts";

/** Hard cap on how many other open PRs are inspected for file overlap so API calls stay bounded. */
export const MAX_OVERLAP_PULLS = 8;
/** Maximum cached per-PR signal entries held in memory. */
export const MAX_SIGNAL_CACHE = 200;
const SIGNAL_CACHE_TTL_MS = 60_000;
const MAX_THREADS = 100;
const MAX_COMMITS = 40;
const MAX_CONFLICT_FILES = 200;

export interface CheckItem {
  name: string;
  result: CheckResult;
  detail?: string;
}

export interface CheckSourceStatus {
  name: string;
  ok: boolean;
  reason?: string;
}

export interface PrThreadItem {
  id: number;
  status: string;
  file: string | null;
  line: number | null;
  author: string;
  text: string;
  publishedAt: string | null;
}

export interface PrReviewerItem {
  name: string;
  state: string;
  vote?: number;
  required?: boolean;
}

export interface PrCommitItem {
  sha: string;
  message: string;
  author: string;
  date: string | null;
}

export interface PrDetailReply {
  pull: {
    id: string;
    repoId: string;
    host: "azure-devops" | "github";
    number: number;
    title: string;
    description: string;
    author: string;
    state: PrState;
    draft: boolean;
    sourceBranch: string;
    targetBranch: string;
    createdAt: string;
    updatedAt: string | null;
    lastUpdate: string | null;
    labels: string[];
    url: string | null;
  };
  conflict: Conflict & { computedAt: string | null };
  conflictFiles: Section<{ path: string; conflictType: string }[]>;
  bothSides: Section<string[]>;
  checks: Section<{ state: ChecksState; items: CheckItem[]; sources: CheckSourceStatus[] }>;
  threads: Section<PrThreadItem[]>;
  reviewers: Section<{ review: ReviewState; items: PrReviewerItem[] }>;
  commits: Section<PrCommitItem[]>;
}

export interface PrSignalsReply {
  conflict: ConflictState;
  checks: ChecksState;
  review: ReviewState;
  size: { files: number; additions: number | null; deletions: number | null } | null;
  lastUpdate: string | null;
  problems: string[];
}

export interface PrOverlapReply {
  checked: number;
  notChecked: number;
  complete: boolean;
  failed: { number: number; title: string; reason: string }[];
  matches: { number: number; title: string; url: string | null; sharedFiles: string[] }[];
}

export interface PrAnalysisReply {
  diff: PrDiff;
  report: IssueReport;
}

const arr = <T>(body: unknown, key = "value"): T[] => {
  const v = (body as Record<string, unknown> | undefined)?.[key];
  return Array.isArray(v) ? (v as T[]) : [];
};

const sha = (v: unknown): string | null => (typeof v === "string" && /^[0-9a-f]{7,64}$/i.test(v) ? v : null);
const branch = (ref: unknown): string => hostText(ref, 160).replace(/^refs\/heads\//, "");

function mapHostError(e: unknown, fallback: string): never {
  if (e instanceof HttpError) throw e;
  if (e instanceof HostFix) throw new HttpError(502, e.message);
  if (e instanceof AuthBlockedError) throw new HttpError(502, `Azure DevOps did not accept a sign-in. ${AZURE_HELP}`);
  if (e instanceof AzureError) throw new HttpError(502, `Azure DevOps: ${e.message}`);
  throw new HttpError(502, fallback);
}

function errorReason(e: unknown): string {
  if (e instanceof Error && e.message) return hostText(e.message, 160);
  return "Request failed.";
}

function azureStatusResult(state: unknown): CheckResult {
  const s = String(state ?? "").toLowerCase();
  if (s === "succeeded") return "passed";
  if (s === "failed" || s === "error") return "failed";
  if (s === "pending") return "pending";
  if (s === "notapplicable") return "skipped";
  return "unknown";
}

function azurePolicyResult(status: unknown): CheckResult {
  const s = String(status ?? "").toLowerCase();
  if (s === "approved") return "passed";
  if (s === "rejected" || s === "broken") return "failed";
  if (s === "queued" || s === "running") return "pending";
  if (s === "notapplicable") return "skipped";
  return "unknown";
}

function githubRunResult(status: unknown, conclusion: unknown): CheckResult {
  if (String(status ?? "") !== "completed") return "pending";
  const c = String(conclusion ?? "").toLowerCase();
  if (c === "success") return "passed";
  if (c === "skipped" || c === "neutral") return "skipped";
  if (c === "failure" || c === "timed_out" || c === "cancelled" || c === "action_required") return "failed";
  return "unknown";
}

function latestIso(dates: (string | null | undefined)[]): string | null {
  let best: string | null = null;
  let bestMs = -Infinity;
  for (const d of dates) {
    if (!d) continue;
    const ms = Date.parse(d);
    if (!Number.isNaN(ms) && ms >= bestMs) {
      bestMs = ms;
      best = d;
    }
  }
  return best;
}

function problemsFor(input: {
  conflict: ConflictState;
  checks: ChecksState;
  review: ReviewState;
  size: { files: number; additions: number | null; deletions: number | null } | null;
  lastUpdate: string | null;
}): string[] {
  const out: string[] = [];
  if (input.conflict === "conflicts") out.push("Merge conflicts");
  if (input.checks === "failing") out.push("Failing checks");
  if (input.review === "changes-requested") out.push("Changes requested");
  const lines = (input.size?.additions ?? 0) + (input.size?.deletions ?? 0);
  if (input.size && (input.size.files >= LARGE_FILES || lines >= LARGE_LINES)) out.push("Large PR");
  if (input.lastUpdate) {
    const ageDays = (Date.now() - Date.parse(input.lastUpdate)) / 86_400_000;
    if (Number.isFinite(ageDays) && ageDays >= STALE_DAYS) out.push(`Stale (${STALE_DAYS}d+)`);
  }
  return out;
}

async function azureCheckItems(c: AzureClient, number: number, projectId: string | undefined): Promise<{
  state: ChecksState;
  items: CheckItem[];
  sources: CheckSourceStatus[];
}> {
  const items: CheckItem[] = [];
  const sources: CheckSourceStatus[] = [];

  const [statusesRes, policiesRes] = await Promise.all([
    c.get(`/pullRequests/${number}/statuses`).then(
      (body) => ({ ok: true as const, body }),
      (e: unknown) => ({ ok: false as const, reason: errorReason(e) }),
    ),
    projectId
      ? c
          .getWith(
            "/policy/evaluations",
            { artifactId: `vstfs:///CodeReview/CodeReviewId/${projectId}/${number}` },
            { project: true, apiVersion: "7.1-preview.1" },
          )
          .then(
            (body) => ({ ok: true as const, body }),
            (e: unknown) => ({ ok: false as const, reason: errorReason(e) }),
          )
      : Promise.resolve({ ok: false as const, reason: "Repository project ID was missing." }),
  ]);

  if (statusesRes.ok) {
    sources.push({ name: "Commit statuses", ok: true });
    // Azure returns oldest/latest statuses; keep the newest status per genre/name context (highest id or last occurrence).
    const latestByContext = new Map<string, { id: number; result: CheckResult }>();
    for (const s of arr<any>(statusesRes.body)) {
      const genre = typeof s?.context?.genre === "string" ? s.context.genre.trim() : "";
      const name = typeof s?.context?.name === "string" ? s.context.name.trim() : "";
      const label = redact(genre && name ? `${genre}/${name}` : name || genre || "status");
      const id = Number(s?.id) || 0;
      const prev = latestByContext.get(label);
      if (!prev || id >= prev.id) {
        latestByContext.set(label, { id, result: azureStatusResult(s?.state) });
      }
    }
    for (const [name, v] of latestByContext) {
      items.push({ name, result: v.result });
    }
  } else {
    sources.push({ name: "Commit statuses", ok: false, reason: statusesRes.reason });
  }

  if (policiesRes.ok) {
    sources.push({ name: "Policy evaluations", ok: true });
    for (const p of arr<any>(policiesRes.body)) {
      if (p?.configuration?.isEnabled === false) continue;
      const name = redact(String(p?.configuration?.type?.displayName ?? "Policy"));
      items.push({ name, result: azurePolicyResult(p?.status) });
    }
  } else {
    sources.push({ name: "Policy evaluations", ok: false, reason: policiesRes.reason });
  }

  const state = checksState(
    items.map((i) => i.result),
    sources.every((s) => s.ok),
  );
  return { state, items, sources };
}

async function githubCheckItems(owner: string, repo: string, headSha: string | null, deps: PullDeps): Promise<{
  state: ChecksState;
  items: CheckItem[];
  sources: CheckSourceStatus[];
}> {
  if (!headSha) {
    return {
      state: "unknown",
      items: [],
      sources: [
        { name: "GitHub check runs", ok: false, reason: "Missing head commit SHA." },
        { name: "GitHub commit status", ok: false, reason: "Missing head commit SHA." },
      ],
    };
  }
  const encOwner = encodeURIComponent(owner);
  const encRepo = encodeURIComponent(repo);
  const [runsRes, statusRes] = await Promise.all([
    githubGet(`repos/${encOwner}/${encRepo}/commits/${headSha}/check-runs?per_page=100`, deps).then(
      (body) => ({ ok: true as const, body }),
      (e: unknown) => ({ ok: false as const, reason: errorReason(e) }),
    ),
    githubGet(`repos/${encOwner}/${encRepo}/commits/${headSha}/status`, deps).then(
      (body) => ({ ok: true as const, body }),
      (e: unknown) => ({ ok: false as const, reason: errorReason(e) }),
    ),
  ]);

  const items: CheckItem[] = [];
  const sources: CheckSourceStatus[] = [];

  if (runsRes.ok) {
    sources.push({ name: "GitHub check runs", ok: true });
    const runs = arr<any>(runsRes.body, "check_runs");
    for (const r of runs) {
      items.push({
        name: redact(String(r?.name ?? "check")),
        result: githubRunResult(r?.status, r?.conclusion),
      });
    }
  } else {
    sources.push({ name: "GitHub check runs", ok: false, reason: runsRes.reason });
  }

  if (statusRes.ok) {
    sources.push({ name: "GitHub commit status", ok: true });
    const statuses = arr<any>(statusRes.body, "statuses");
    for (const s of statuses) {
      items.push({
        name: redact(String(s?.context ?? "status")),
        result: azureStatusResult(s?.state === "success" ? "succeeded" : s?.state === "error" ? "failed" : s?.state),
      });
    }
  } else {
    sources.push({ name: "GitHub commit status", ok: false, reason: statusRes.reason });
  }

  const state = checksState(
    items.map((i) => i.result),
    sources.every((s) => s.ok),
  );
  return { state, items, sources };
}

async function azurePrFilePaths(c: AzureClient, prNumber: number): Promise<string[]> {
  const its = arr<{ id?: number }>(await c.get(`/pullRequests/${prNumber}/iterations`));
  const last = its.reduce((m, i) => Math.max(m, i.id ?? 0), 0);
  if (!last) return [];
  const body = (await c.get(`/pullRequests/${prNumber}/iterations/${last}/changes`, { $top: 200, $skip: 0 })) as any;
  const out: string[] = [];
  for (const e of arr<any>(body, "changeEntries")) {
    if (e?.item?.isFolder === true) continue;
    const path = e?.item?.path ? String(e.item.path).replace(/^\//, "") : "";
    if (path) out.push(path);
  }
  return out;
}

async function githubPrFilePaths(owner: string, repo: string, prNumber: number, deps: PullDeps): Promise<string[]> {
  const body = await githubGet(`repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}/files?per_page=100&page=1`, deps);
  if (!Array.isArray(body)) return [];
  return body.map((f: any) => String(f?.filename ?? "")).filter(Boolean);
}

export function createPrInsight(deps: PullDeps = {}, root = process.cwd()) {
  const signalCache = new Map<string, { at: number; value: PrSignalsReply }>();

  async function resolveRepo(cfg: GuardConfig, repoId: string, number: number): Promise<{ repoPath: string; remote: Exclude<Remote, { host: "unknown" }> }> {
    if (!Number.isInteger(number) || number < 1) throw new HttpError(400, "Use a pull request number.");
    const repo = findRepo(cfg, repoId);
    if (!existsSync(repo.path)) throw new HttpError(409, "The folder for this repository does not exist on this computer.");
    const remote = await (deps.remote ?? remoteOf)(repo.path);
    if (remote.host === "unknown") throw new HttpError(409, "The origin remote is not on GitHub or Azure DevOps.");
    return { repoPath: repo.path, remote };
  }

  function makeAzureClient(remote: Extract<Remote, { host: "azure-devops" }>): AzureClient {
    return createClient(remote.ctx, {
      credentials: azureCredentials(deps),
      timeoutMs: HOST_TIMEOUT_MS,
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
    });
  }

  async function readRawDetail(cfg: GuardConfig, repoId: string, number: number): Promise<{
    detail: PrDetailReply;
    rawTitle: string;
    rawDescription: string;
    rawCommits: string[];
  }> {
    const { repoPath, remote } = await resolveRepo(cfg, repoId, number);

    if (remote.host === "azure-devops") {
      try {
        const c = makeAzureClient(remote);
        const pr = (await c.get(`/pullRequests/${number}`)) as any;
        const state: PrState = pr?.status === "completed" ? "merged" : pr?.status === "abandoned" ? "closed" : "open";
        const projectId = typeof pr?.repository?.project?.id === "string" ? pr.repository.project.id : undefined;
        const baseSha = sha(pr?.lastMergeTargetCommit?.commitId);
        const headSha = sha(pr?.lastMergeSourceCommit?.commitId);

        const conflictBase = conflictFromAzure(pr?.mergeStatus, state);
        const [conflictFilesRes, checksVal, threadsRes, commitsRes, iterationsRes, bothSides] = await Promise.all([
          conflictBase.state === "conflicts"
            ? c.get(`/pullRequests/${number}/conflicts`).then(
                (body) => ({ ok: true as const, body }),
                (e: unknown) => ({ ok: false as const, reason: errorReason(e) }),
              )
            : Promise.resolve(null),
          azureCheckItems(c, number, projectId),
          c.get(`/pullRequests/${number}/threads`).then(
            (body) => ({ ok: true as const, body }),
            (e: unknown) => ({ ok: false as const, reason: errorReason(e) }),
          ),
          c.get(`/pullRequests/${number}/commits`).then(
            (body) => ({ ok: true as const, body }),
            (e: unknown) => ({ ok: false as const, reason: errorReason(e) }),
          ),
          c.get(`/pullRequests/${number}/iterations`).then(
            (body) => ({ ok: true as const, body }),
            () => ({ ok: false as const }),
          ),
          bothSidesChanged(repoPath, baseSha, headSha),
        ]);

        let conflictFiles: Section<{ path: string; conflictType: string }[]>;
        if (conflictBase.state === "conflicts") {
          if (conflictFilesRes?.ok) {
            const rawList = arr<any>(conflictFilesRes.body);
            const items = rawList.slice(0, MAX_CONFLICT_FILES).map((cf) => ({
              path: hostText(String(cf?.conflictPath ?? cf?.sourceFilePath ?? cf?.targetFilePath ?? "").replace(/^\//, ""), 260),
              conflictType: hostText(String(cf?.conflictType ?? "conflict"), 60),
            })).filter((x) => x.path);
            conflictFiles = shown(items, rawList.length > MAX_CONFLICT_FILES);
          } else {
            conflictFiles = unavailable(conflictFilesRes?.reason || "Could not read conflicting files from Azure DevOps.");
          }
        } else if (conflictBase.state === "clean") {
          conflictFiles = shown([]);
        } else {
          conflictFiles = unavailable("Conflict file list is only available when Azure DevOps reports active conflicts.");
        }

        let threads: Section<PrThreadItem[]>;
        if (threadsRes.ok) {
          const all = arr<RawThread>(threadsRes.body);
          const openHuman: PrThreadItem[] = [];
          for (const t of all) {
            if (t?.isDeleted) continue;
            const st = String(t?.status ?? "").toLowerCase();
            if (st && st !== "active" && st !== "pending") continue;
            const comments = (t?.comments ?? []).filter((cm) => !cm?.isDeleted && String(cm?.commentType ?? "text") !== "system");
            if (comments.length === 0) continue;
            const first = comments[0]!;
            const file = t?.threadContext?.filePath ? hostText(String(t.threadContext.filePath).replace(/^\//, ""), 260) : null;
            const line = Number(t?.threadContext?.rightFileStart?.line ?? t?.threadContext?.leftFileStart?.line) || null;
            openHuman.push({
              id: Number(t.id) || openHuman.length + 1,
              status: st || "active",
              file,
              line,
              author: hostText(first?.author?.displayName ?? "Reviewer", 120),
              text: hostText(first?.content ?? "", 500),
              publishedAt: typeof first?.publishedDate === "string" ? first.publishedDate : null,
            });
          }
          threads = shown(openHuman.slice(0, MAX_THREADS), openHuman.length > MAX_THREADS);
        } else {
          threads = unavailable(threadsRes.reason);
        }

        const rawCommits: string[] = [];
        let commits: Section<PrCommitItem[]>;
        if (commitsRes.ok) {
          const rawC = arr<any>(commitsRes.body);
          for (const cm of rawC.slice(0, MAX_COMMITS)) {
            if (typeof cm?.comment === "string") rawCommits.push(cm.comment);
          }
          commits = shown(
            rawC.slice(0, MAX_COMMITS).map((cm) => ({
              sha: hostText(cm?.commitId, 12),
              message: hostText(String(cm?.comment ?? "").split(/\r?\n/)[0], 200),
              author: hostText(cm?.author?.name ?? "", 120),
              date: typeof cm?.author?.date === "string" ? cm.author.date : null,
            })),
            rawC.length > MAX_COMMITS,
          );
        } else {
          commits = unavailable(commitsRes.reason);
        }

        const reviewerArr = Array.isArray(pr?.reviewers) ? pr.reviewers : undefined;
        const reviewState = reviewFromAzure(reviewerArr);
        const reviewers: Section<{ review: ReviewState; items: PrReviewerItem[] }> = reviewerArr
          ? shown({
              review: reviewState,
              items: reviewerArr.map((r: any) => ({
                name: hostText(r?.displayName ?? r?.uniqueName ?? "Reviewer", 120),
                vote: Number(r?.vote) || 0,
                required: r?.isRequired === true,
                state: Number(r?.vote) >= 5 ? "approved" : Number(r?.vote) < 0 ? "changes-requested" : "waiting",
              })),
            })
          : unavailable("Azure DevOps returned no reviewers list.");

        const iterDates = iterationsRes.ok ? arr<any>(iterationsRes.body).map((it) => (typeof it?.createdDate === "string" ? it.createdDate : null)) : [];
        const commitDates = commits.available ? commits.value.map((c) => c.date) : [];
        const lastUpdate = latestIso([...iterDates, typeof pr?.closedDate === "string" ? pr.closedDate : null, ...commitDates, typeof pr?.creationDate === "string" ? pr.creationDate : null]);

        const rawTitle = String(pr?.title ?? "");
        const rawDescription = String(pr?.description ?? "");

        return {
          rawTitle,
          rawDescription,
          rawCommits,
          detail: {
            pull: {
              id: `${repoId}#${pr.pullRequestId}`,
              repoId,
              host: "azure-devops",
              number: Number(pr.pullRequestId) || number,
              title: hostText(rawTitle, 300),
              description: hostText(rawDescription, 4000),
              author: hostText(pr?.createdBy?.displayName, 120),
              state,
              draft: pr?.isDraft === true,
              sourceBranch: branch(pr?.sourceRefName),
              targetBranch: branch(pr?.targetRefName),
              createdAt: hostText(pr?.creationDate, 60),
              updatedAt: typeof pr?.closedDate === "string" ? pr.closedDate : null,
              lastUpdate,
              labels: arr<any>(pr, "labels").map((l) => hostText(l?.name, 60)).filter(Boolean),
              url: `${remote.ctx.origin}${remote.ctx.projectPath}/_git/${encodeURIComponent(remote.ctx.repo)}/pullrequest/${number}`,
            },
            conflict: { ...conflictBase, computedAt: lastUpdate },
            conflictFiles,
            bothSides,
            checks: shown(checksVal),
            threads,
            reviewers,
            commits,
          },
        };
      } catch (e) {
        return mapHostError(e, "Could not read pull request details from Azure DevOps.");
      }
    }

    // GitHub
    try {
      const encOwner = encodeURIComponent(remote.owner);
      const encRepo = encodeURIComponent(remote.repo);
      const pr = (await githubGet(`repos/${encOwner}/${encRepo}/pulls/${number}`, deps)) as any;
      const state: PrState = pr?.merged_at ? "merged" : pr?.state === "closed" ? "closed" : "open";
      const baseSha = sha(pr?.base?.sha);
      const headSha = sha(pr?.head?.sha);
      const conflictBase = conflictFromGithub(pr?.mergeable, pr?.mergeable_state, state);

      const [checksVal, reviewsRes, commitsRes, bothSides] = await Promise.all([
        githubCheckItems(remote.owner, remote.repo, headSha, deps),
        githubGet(`repos/${encOwner}/${encRepo}/pulls/${number}/reviews?per_page=100`, deps).then(
          (body) => ({ ok: true as const, body }),
          (e: unknown) => ({ ok: false as const, reason: errorReason(e) }),
        ),
        githubGet(`repos/${encOwner}/${encRepo}/pulls/${number}/commits?per_page=${MAX_COMMITS}`, deps).then(
          (body) => ({ ok: true as const, body }),
          (e: unknown) => ({ ok: false as const, reason: errorReason(e) }),
        ),
        bothSidesChanged(repoPath, baseSha, headSha),
      ]);

      let reviewers: Section<{ review: ReviewState; items: PrReviewerItem[] }>;
      if (reviewsRes.ok && Array.isArray(reviewsRes.body)) {
        const reviewState = reviewFromGithub(reviewsRes.body);
        const byUser = new Map<string, PrReviewerItem>();
        for (const r of reviewsRes.body as any[]) {
          const name = hostText(r?.user?.login ?? "reviewer", 120);
          const st = String(r?.state ?? "");
          if (st === "APPROVED") byUser.set(name, { name, state: "approved" });
          else if (st === "CHANGES_REQUESTED") byUser.set(name, { name, state: "changes-requested" });
          else if (st === "DISMISSED") byUser.set(name, { name, state: "waiting" });
        }
        if (Array.isArray(pr?.requested_reviewers)) {
          for (const rr of pr.requested_reviewers as any[]) {
            const name = hostText(rr?.login ?? "", 120);
            if (name && !byUser.has(name)) byUser.set(name, { name, state: "waiting", required: true });
          }
        }
        reviewers = shown({ review: reviewState, items: [...byUser.values()] });
      } else {
        reviewers = unavailable(reviewsRes.ok ? "GitHub returned an unreadable reviewers list." : reviewsRes.reason);
      }

      const rawCommits: string[] = [];
      let commits: Section<PrCommitItem[]>;
      if (commitsRes.ok && Array.isArray(commitsRes.body)) {
        for (const cm of commitsRes.body as any[]) {
          if (typeof cm?.commit?.message === "string") rawCommits.push(cm.commit.message);
        }
        commits = shown(
          (commitsRes.body as any[]).slice(0, MAX_COMMITS).map((cm) => ({
            sha: hostText(cm?.sha, 12),
            message: hostText(String(cm?.commit?.message ?? "").split(/\r?\n/)[0], 200),
            author: hostText(cm?.commit?.author?.name ?? cm?.author?.login ?? "", 120),
            date: typeof cm?.commit?.author?.date === "string" ? cm.commit.author.date : null,
          })),
          commitsRes.body.length > MAX_COMMITS,
        );
      } else {
        commits = unavailable(commitsRes.ok ? "GitHub returned an unreadable commit list." : commitsRes.reason);
      }

      const rawTitle = String(pr?.title ?? "");
      const rawDescription = String(pr?.body ?? "");
      const lastUpdate = typeof pr?.updated_at === "string" ? pr.updated_at : typeof pr?.created_at === "string" ? pr.created_at : null;

      return {
        rawTitle,
        rawDescription,
        rawCommits,
        detail: {
          pull: {
            id: `${repoId}#${pr?.number ?? number}`,
            repoId,
            host: "github",
            number: Number(pr?.number) || number,
            title: hostText(rawTitle, 300),
            description: hostText(rawDescription, 4000),
            author: hostText(pr?.user?.login, 120),
            state,
            draft: pr?.draft === true,
            sourceBranch: hostText(pr?.head?.ref, 160),
            targetBranch: hostText(pr?.base?.ref, 160),
            createdAt: hostText(pr?.created_at, 60),
            updatedAt: typeof pr?.updated_at === "string" ? pr.updated_at : null,
            lastUpdate,
            labels: Array.isArray(pr?.labels) ? pr.labels.map((l: any) => hostText(l?.name, 60)).filter(Boolean) : [],
            url: `https://github.com/${encOwner}/${encRepo}/pull/${number}`,
          },
          conflict: { ...conflictBase, computedAt: lastUpdate },
          conflictFiles: conflictBase.state === "clean"
            ? shown([])
            : unavailable("GitHub REST API does not return per-file conflict lists."),
          bothSides,
          checks: shown(checksVal),
          threads: unavailable("GitHub REST review comment threads require GraphQL and are not fetched individually."),
          reviewers,
          commits,
        },
      };
    } catch (e) {
      return mapHostError(e, "Could not read pull request details from GitHub.");
    }
  }

  return {
    async detail(cfg: GuardConfig, repoId: string, number: number): Promise<PrDetailReply> {
      return (await readRawDetail(cfg, repoId, number)).detail;
    },

    async signals(cfg: GuardConfig, repoId: string, number: number, opts?: { refresh?: boolean }): Promise<PrSignalsReply> {
      const key = `${repoId}#${number}`;
      const hit = signalCache.get(key);
      if (!opts?.refresh && hit && Date.now() - hit.at < SIGNAL_CACHE_TTL_MS) {
        return hit.value;
      }

      const { remote } = await resolveRepo(cfg, repoId, number);
      let out: PrSignalsReply;

      if (remote.host === "azure-devops") {
        try {
          const c = makeAzureClient(remote);
          const pr = (await c.get(`/pullRequests/${number}`)) as any;
          const state: PrState = pr?.status === "completed" ? "merged" : pr?.status === "abandoned" ? "closed" : "open";
          const projectId = typeof pr?.repository?.project?.id === "string" ? pr.repository.project.id : undefined;
          const [checksVal, itsBody] = await Promise.all([
            azureCheckItems(c, number, projectId),
            c.get(`/pullRequests/${number}/iterations`).catch(() => ({ value: [] })),
          ]);
          const its = arr<{ id?: number; createdDate?: string }>(itsBody);
          const lastId = its.reduce((m, i) => Math.max(m, i.id ?? 0), 0);
          let fileCount = 0;
          if (lastId > 0) {
            const changes = (await c.get(`/pullRequests/${number}/iterations/${lastId}/changes`, { $top: 200, $skip: 0 }).catch(() => ({ changeEntries: [] }))) as any;
            fileCount = arr<any>(changes, "changeEntries").filter((e) => e?.item?.isFolder !== true).length;
          }
          const conflict = conflictFromAzure(pr?.mergeStatus, state).state;
          const review = reviewFromAzure(pr?.reviewers);
          const lastUpdate = latestIso([...its.map((i) => i.createdDate), pr?.closedDate, pr?.creationDate]);
          const size = lastId > 0 ? { files: fileCount, additions: null, deletions: null } : null;
          out = {
            conflict,
            checks: checksVal.state,
            review,
            size,
            lastUpdate,
            problems: problemsFor({ conflict, checks: checksVal.state, review, size, lastUpdate }),
          };
        } catch (e) {
          return mapHostError(e, "Could not read PR signals from Azure DevOps.");
        }
      } else {
        try {
          const encOwner = encodeURIComponent(remote.owner);
          const encRepo = encodeURIComponent(remote.repo);
          const pr = (await githubGet(`repos/${encOwner}/${encRepo}/pulls/${number}`, deps)) as any;
          const state: PrState = pr?.merged_at ? "merged" : pr?.state === "closed" ? "closed" : "open";
          const headSha = sha(pr?.head?.sha);
          const [checksVal, reviewsRes] = await Promise.all([
            githubCheckItems(remote.owner, remote.repo, headSha, deps),
            githubGet(`repos/${encOwner}/${encRepo}/pulls/${number}/reviews?per_page=100`, deps).catch(() => undefined),
          ]);
          const conflict = conflictFromGithub(pr?.mergeable, pr?.mergeable_state, state).state;
          const review = reviewFromGithub(reviewsRes);
          const lastUpdate = typeof pr?.updated_at === "string" ? pr.updated_at : typeof pr?.created_at === "string" ? pr.created_at : null;
          const size = typeof pr?.changed_files === "number"
            ? { files: pr.changed_files, additions: Number(pr.additions) || 0, deletions: Number(pr.deletions) || 0 }
            : null;
          out = {
            conflict,
            checks: checksVal.state,
            review,
            size,
            lastUpdate,
            problems: problemsFor({ conflict, checks: checksVal.state, review, size, lastUpdate }),
          };
        } catch (e) {
          return mapHostError(e, "Could not read PR signals from GitHub.");
        }
      }

      if (signalCache.size >= MAX_SIGNAL_CACHE) {
        const oldest = signalCache.keys().next().value;
        if (oldest) signalCache.delete(oldest);
      }
      signalCache.set(key, { at: Date.now(), value: out });
      return out;
    },

    async overlap(cfg: GuardConfig, repoId: string, number: number): Promise<PrOverlapReply> {
      const { remote } = await resolveRepo(cfg, repoId, number);

      if (remote.host === "azure-devops") {
        try {
          const c = makeAzureClient(remote);
          const [targetFiles, openPrs] = await Promise.all([
            azurePrFilePaths(c, number),
            listPullRequests(c, { status: "active", top: 50 }),
          ]);
          const targetSet = new Set(targetFiles);
          const others = openPrs.filter((p) => Number(p.pullRequestId) !== number);
          const slice = others.slice(0, MAX_OVERLAP_PULLS);
          const notChecked = Math.max(0, others.length - slice.length);
          const matches: PrOverlapReply["matches"] = [];
          const failed: PrOverlapReply["failed"] = [];

          for (const other of slice) {
            const num = Number(other.pullRequestId);
            try {
              const otherFiles = await azurePrFilePaths(c, num);
              const sharedFiles = otherFiles.filter((f) => targetSet.has(f));
              if (sharedFiles.length > 0) {
                matches.push({
                  number: num,
                  title: hostText(other.title, 180),
                  url: `${remote.ctx.origin}${remote.ctx.projectPath}/_git/${encodeURIComponent(remote.ctx.repo)}/pullrequest/${num}`,
                  sharedFiles: sharedFiles.slice(0, 50),
                });
              }
            } catch (e) {
              failed.push({ number: num, title: hostText(other.title, 140), reason: errorReason(e) });
            }
          }

          return {
            checked: slice.length,
            notChecked,
            complete: notChecked === 0 && failed.length === 0,
            failed,
            matches,
          };
        } catch (e) {
          return mapHostError(e, "Could not check overlapping pull requests on Azure DevOps.");
        }
      }

      try {
        const encOwner = encodeURIComponent(remote.owner);
        const encRepo = encodeURIComponent(remote.repo);
        const [targetFiles, openRaw] = await Promise.all([
          githubPrFilePaths(remote.owner, remote.repo, number, deps),
          githubGet(`repos/${encOwner}/${encRepo}/pulls?state=open&per_page=50`, deps),
        ]);
        const targetSet = new Set(targetFiles);
        const others = (Array.isArray(openRaw) ? openRaw : []).filter((p: any) => Number(p?.number) !== number);
        const slice = others.slice(0, MAX_OVERLAP_PULLS);
        const notChecked = Math.max(0, others.length - slice.length);
        const matches: PrOverlapReply["matches"] = [];
        const failed: PrOverlapReply["failed"] = [];

        for (const other of slice as any[]) {
          const num = Number(other?.number);
          try {
            const otherFiles = await githubPrFilePaths(remote.owner, remote.repo, num, deps);
            const sharedFiles = otherFiles.filter((f) => targetSet.has(f));
            if (sharedFiles.length > 0) {
              matches.push({
                number: num,
                title: hostText(other?.title, 180),
                url: `https://github.com/${encOwner}/${encRepo}/pull/${num}`,
                sharedFiles: sharedFiles.slice(0, 50),
              });
            }
          } catch (e) {
            failed.push({ number: num, title: hostText(other?.title, 140), reason: errorReason(e) });
          }
        }

        return {
          checked: slice.length,
          notChecked,
          complete: notChecked === 0 && failed.length === 0,
          failed,
          matches,
        };
      } catch (e) {
        return mapHostError(e, "Could not check overlapping pull requests on GitHub.");
      }
    },

    async analysis(cfg: GuardConfig, repoId: string, number: number): Promise<PrAnalysisReply> {
      const got = await pullChanges(cfg, repoId, number, deps);
      const report = analyzeChanges({
        files: got.files,
        listTruncated: got.listTruncated,
        rules: loadRules(root),
      });
      return {
        diff: {
          ...got.diff,
          files: got.diff.files.map((f) => ({ ...f, patch: null })),
        },
        report,
      };
    },

    async explainInput(cfg: GuardConfig, repoId: string, number: number): Promise<ExplainPrInput> {
      const [meta, changes] = await Promise.all([
        readRawDetail(cfg, repoId, number),
        pullChanges(cfg, repoId, number, deps),
      ]);
      return {
        title: meta.rawTitle,
        description: meta.rawDescription,
        sourceBranch: meta.detail.pull.sourceBranch,
        targetBranch: meta.detail.pull.targetBranch,
        commits: meta.rawCommits,
        diff: {
          files: changes.files.map((f) => ({
            path: f.path,
            status: f.status,
            additions: f.additions,
            deletions: f.deletions,
            patch: f.patch,
            withheld: f.noTextReason,
          })),
          truncated: changes.diff.truncated || changes.listTruncated,
        },
      };
    },

    async explainPreview(cfg: GuardConfig, repoId: string, number: number): Promise<{
      summary: DeterministicSummary;
      omitted: string[];
      sends: string;
    }> {
      const input = await this.explainInput(cfg, repoId, number);
      const prompt = buildExplainPrompt(input);
      return {
        summary: summarizePr(input),
        omitted: prompt.omitted,
        sends: prompt.sends,
      };
    },
  };
}
