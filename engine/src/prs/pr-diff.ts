// The changes in one pull request, in the same shape as the repo diff API (`diffView`).
//
// Read-only. First choice is the local clone: both commits of the pull request must already be in it
// (nothing is fetched) and the diff is computed with the hardened git runner. If they are not, the
// official host API is read instead, with size caps. The answer says which source was used.

import { existsSync } from "node:fs";
import type { GuardConfig } from "../types.ts";
import { HttpError } from "../server/http.ts";
import { remoteOf, diffView, findRepo, rawDiff, splitDiff, withheldReason, MAX_DIFF_FILES, MAX_PATCH_CHARS, MAX_TOTAL_CHARS } from "../repos/repos.ts";
import type { DiffFileView } from "../repos/repos.ts";
import { safeGitTry, GitError } from "../repos/safe-git.ts";
import type { Remote } from "../repos/hosts.ts";
import { AuthBlockedError, AzureError, createClient } from "./azure.ts";
import type { AzureClient } from "./azure.ts";
import { AZURE_HELP, HostFix, azureCredentials, githubGet, HOST_TIMEOUT_MS } from "./host-access.ts";
import type { PullDeps } from "./pulls.ts";
import type { ChangeFile } from "./issues.ts";
import { unifiedPatch } from "./text-diff.ts";

/** Azure gives no patch text, so file contents are read for this many files; the rest are listed only. */
export const AZURE_PATCH_FILES = 40;
/** A file larger than this (characters) is not compared. */
export const MAX_COMPARE_CHARS = 200_000;
/** GitHub files are read 100 per page, this many pages (300 files, the same cap as the repo diff). */
const GITHUB_PAGES = Math.ceil(MAX_DIFF_FILES / 100);
const AZURE_CONCURRENCY = 4;

export interface PrDiffFile extends Omit<DiffFileView, "additions" | "deletions"> { additions: number | null; deletions: number | null }
export interface PrDiff {
  base: string; head: string; additions: number; deletions: number; truncated: boolean; files: PrDiffFile[];
  /** Where the changes came from. */
  source: "local" | "github-api" | "azure-api";
  /** A plain sentence saying which source was used and any limit that applies. */
  sourceNote: string;
  /** Total files reported before any cap, when known. */
  totalFiles?: number;
  /** How many listed files have no inline patch shown initially (omitted for size/batch limits or binary/withheld). */
  patchesOmittedCount?: number;
  /** Plain explanation of how many files/patches were not shown initially and why. */
  omittedReason?: string | null;
}

interface Meta { source: string; target: string; headSha: string | null; baseSha: string | null }

const text = (v: unknown, max = 300): string => String(v ?? "").slice(0, max);
const branch = (ref: unknown): string => text(ref).replace(/^refs\/heads\//, "");
const sha = (v: unknown): string | null => (typeof v === "string" && /^[0-9a-f]{7,64}$/i.test(v) ? v : null);

async function hasCommit(path: string, id: string | null): Promise<boolean> {
  return id !== null && (await safeGitTry(path, ["cat-file", "-e", `${id}^{commit}`])) !== null;
}

/** One changed file before the display limits. Its patch is not yet checked for secrets: never send it on. */
export interface RawFile { path: string; oldPath: string; status: DiffFileView["status"]; additions: number | null; deletions: number | null; patch: string | null; withheld: string | null }

/** Applies the same limits as the repo diff: secrets withheld, patches and totals capped. */
export function finishFiles(raw: RawFile[]): { files: PrDiffFile[]; truncated: boolean } {
  const files: PrDiffFile[] = [];
  let truncated = false;
  let total = 0;
  for (const r of raw) {
    if (files.length >= MAX_DIFF_FILES) { truncated = true; break; }
    let withheld = r.withheld;
    let patch = r.patch;
    if (patch !== null) {
      withheld = withheld ?? withheldReason(r.path, r.oldPath, patch);
      if (withheld) patch = null;
    } else if (!withheld) withheld = withheldReason(r.path, r.oldPath, "");
    if (patch !== null) {
      if (total >= MAX_TOTAL_CHARS) { patch = null; withheld = "left out: the diff is too large"; truncated = true; }
      else {
        if (patch.length > MAX_PATCH_CHARS) { patch = patch.slice(0, MAX_PATCH_CHARS) + "\n... (patch cut: file is large)"; truncated = true; }
        total += patch.length;
      }
    }
    files.push({ path: r.path, status: r.status, additions: r.additions, deletions: r.deletions, patch, withheld });
  }
  return { files, truncated };
}

const totals = (files: PrDiffFile[]) => ({
  additions: files.reduce((n, f) => n + (f.additions ?? 0), 0),
  deletions: files.reduce((n, f) => n + (f.deletions ?? 0), 0),
});

/* ---------------- GitHub ---------------- */

async function githubMeta(owner: string, repo: string, number: number, deps: PullDeps): Promise<Meta> {
  const p = (await githubGet(`repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${number}`, deps)) as any;
  return { source: text(p?.head?.ref), target: text(p?.base?.ref), headSha: sha(p?.head?.sha), baseSha: sha(p?.base?.sha) };
}

async function githubFiles(owner: string, repo: string, number: number, deps: PullDeps) {
  const raw: RawFile[] = [];
  let more = false;
  for (let page = 1; page <= GITHUB_PAGES; page++) {
    const body = await githubGet(`repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${number}/files?per_page=100&page=${page}`, deps);
    if (!Array.isArray(body)) throw new HostFix("GitHub sent an answer that could not be read.");
    for (const f of body as any[]) {
      const path = text(f?.filename, 1000);
      if (!path) continue;
      const oldPath = f?.previous_filename ? text(f.previous_filename, 1000) : path;
      const status: DiffFileView["status"] = f.status === "added" ? "added" : f.status === "removed" ? "deleted" : f.status === "renamed" ? "renamed" : "modified";
      const hunks = typeof f?.patch === "string" ? f.patch : null;
      const header = `diff --git a/${oldPath} b/${path}\n${status === "added" ? "new file mode 100644\n" : status === "deleted" ? "deleted file mode 100644\n" : status === "renamed" ? `rename from ${oldPath}\nrename to ${path}\n` : ""}`
        + (hunks ? `--- ${status === "added" ? "/dev/null" : `a/${oldPath}`}\n+++ ${status === "deleted" ? "/dev/null" : `b/${path}`}\n` : "");
      raw.push({
        path, oldPath, status, additions: Number(f?.additions) || 0, deletions: Number(f?.deletions) || 0,
        patch: hunks !== null ? header + hunks : null,
        withheld: hunks === null ? "GitHub gave no text for this file (binary, or too large). Open the pull request in the browser." : null,
      });
    }
    if ((body as any[]).length < 100) break;
    if (page === GITHUB_PAGES) more = true;
  }
  return { raw, truncated: more };
}

/* ---------------- Azure DevOps ---------------- */

const arr = <T>(body: unknown, key = "value"): T[] => {
  const v = (body as Record<string, unknown> | undefined)?.[key];
  return Array.isArray(v) ? (v as T[]) : [];
};

async function azureMeta(c: AzureClient, number: number): Promise<Meta> {
  const p = (await c.get(`/pullRequests/${number}`)) as any;
  return {
    source: branch(p?.sourceRefName), target: branch(p?.targetRefName),
    headSha: sha(p?.lastMergeSourceCommit?.commitId), baseSha: sha(p?.lastMergeTargetCommit?.commitId),
  };
}

async function azureText(c: AzureClient, path: string, commit: string): Promise<string | null | "big"> {
  try {
    const item = (await c.get("/items", {
      path, "versionDescriptor.version": commit, "versionDescriptor.versionType": "commit", includeContent: "true", $format: "json",
    })) as { content?: unknown };
    if (typeof item?.content !== "string") return null;
    if (item.content.length > MAX_COMPARE_CHARS) return "big";
    return item.content.includes("\0") ? null : item.content;
  } catch (e) {
    if (e instanceof AuthBlockedError) throw e;
    return null;
  }
}

async function azureFiles(c: AzureClient, number: number) {
  const its = arr<{ id?: number }>(await c.get(`/pullRequests/${number}/iterations`));
  const last = its.reduce((m, i) => Math.max(m, i.id ?? 0), 0);
  if (!last) return { raw: [] as RawFile[], truncated: false, uncompared: 0 };
  const it = (await c.get(`/pullRequests/${number}/iterations/${last}`)) as any;
  const baseCommit = sha(it?.commonRefCommit?.commitId);
  const headCommit = sha(it?.sourceRefCommit?.commitId);

  const changes: { path: string; oldPath: string; status: DiffFileView["status"] }[] = [];
  let skip = 0;
  let truncated = false;
  for (;;) {
    const body = (await c.get(`/pullRequests/${number}/iterations/${last}/changes`, { $top: 100, $skip: skip })) as any;
    for (const e of arr<any>(body, "changeEntries")) {
      const path = e?.item?.path ? String(e.item.path).replace(/^\//, "") : "";
      if (!path || e.item.isFolder === true) continue;
      if (changes.length >= MAX_DIFF_FILES) { truncated = true; break; }
      const kind = String(e.changeType ?? "").toLowerCase();
      const status: DiffFileView["status"] = kind.includes("rename") ? "renamed" : kind.includes("delete") ? "deleted" : kind.includes("add") ? "added" : "modified";
      changes.push({ path, oldPath: e.originalPath ? String(e.originalPath).replace(/^\//, "") : path, status });
    }
    const next = Number(body?.nextSkip) || 0;
    if (truncated || !next) break;
    skip = next;
  }

  const raw: RawFile[] = changes.map((ch) => ({ ...ch, additions: null, deletions: null, patch: null, withheld: "left out: too many files to compare here. Open the pull request in the browser." }));
  if (baseCommit && headCommit) {
    const work = raw.slice(0, AZURE_PATCH_FILES);
    let next = 0;
    const one = async (): Promise<void> => {
      while (next < work.length) {
        const r = work[next++]!;
        const [oldText, newText] = await Promise.all([
          r.status === "added" ? Promise.resolve("") : azureText(c, "/" + r.oldPath, baseCommit),
          r.status === "deleted" ? Promise.resolve("") : azureText(c, "/" + r.path, headCommit),
        ]);
        if (oldText === "big" || newText === "big") { r.withheld = "too large to compare here"; continue; }
        if (oldText === null || newText === null) { r.withheld = "binary file, or its text could not be read"; continue; }
        const patch = unifiedPatch({ path: r.path, oldPath: r.oldPath, oldText: r.status === "added" ? null : oldText, newText: r.status === "deleted" ? null : newText });
        if (!patch) { r.withheld = "the two versions differ too much to compare here"; continue; }
        r.patch = patch.patch; r.additions = patch.additions; r.deletions = patch.deletions; r.withheld = null;
      }
    };
    await Promise.all(Array.from({ length: AZURE_CONCURRENCY }, one));
  } else {
    for (const r of raw) r.withheld = "Azure DevOps did not give the commits for this pull request.";
  }
  return { raw, truncated, uncompared: Math.max(0, changes.length - AZURE_PATCH_FILES) };
}

/* ---------------- the entry point ---------------- */

/** Maps host failures to an error the screen can show as it is. */
function plain(e: unknown): never {
  if (e instanceof HttpError) throw e;
  if (e instanceof HostFix) throw new HttpError(502, e.message);
  if (e instanceof AuthBlockedError) throw new HttpError(502, `Azure DevOps did not accept a sign-in. ${AZURE_HELP}`);
  if (e instanceof AzureError) throw new HttpError(502, `Azure DevOps: ${e.message}`);
  throw new HttpError(502, "The pull request changes could not be read.");
}

/** The local clone's diff. With `raw`, also each file's full patch for the offline checks. */
async function localDiff(path: string, meta: Meta, ignoreWhitespace: boolean, withRaw: boolean): Promise<LoadedDiff> {
  const d = await diffView(path, meta.baseSha!, meta.headSha!, ignoreWhitespace, true);
  const chunks = splitDiff((await rawDiff(path, meta.baseSha!, meta.headSha!, ignoreWhitespace, true)).text);
  const totalFiles = chunks.length || d.files.length;
  const omittedPatches = d.files.filter((f) => f.patch === null).length;
  const hiddenBeyondCap = Math.max(0, totalFiles - d.files.length);
  const omittedReason = hiddenBeyondCap > 0 || omittedPatches > 0
    ? `${hiddenBeyondCap > 0 ? `${hiddenBeyondCap} of ${totalFiles} file(s) exceeded the ${MAX_DIFF_FILES}-file list cap` : ""}${hiddenBeyondCap > 0 && omittedPatches > 0 ? "; " : ""}${omittedPatches > 0 ? `${omittedPatches} listed file(s) had their initial patch omitted (size limit, binary, or withheld) — click a file to load on demand` : ""}.`
    : null;
  const diff: PrDiff = {
    ...d, base: meta.target, head: meta.source, files: d.files, source: "local",
    sourceNote: "Computed from your local copy of the repository. Nothing was downloaded.",
    totalFiles,
    patchesOmittedCount: omittedPatches + hiddenBeyondCap,
    omittedReason,
  };
  if (!withRaw) return { diff, raw: [], listTruncated: hiddenBeyondCap > 0 };
  // The same git diff, unfiltered: its chunks are in the same order as the files above.
  const rawChunks = ignoreWhitespace ? splitDiff((await rawDiff(path, meta.baseSha!, meta.headSha!, false, true)).text) : chunks;
  const raw = d.files.map((f, i): RawFile => ({
    path: f.path, oldPath: f.path, status: f.status, additions: f.additions, deletions: f.deletions,
    patch: rawChunks[i] ?? null, withheld: rawChunks[i] ? null : "the change could not be read",
  }));
  return { diff, raw, listTruncated: rawChunks.length > d.files.length };
}

interface LoadedDiff { diff: PrDiff; raw: RawFile[]; listTruncated: boolean }

async function load(cfg: GuardConfig, repoId: string, number: number, ignoreWhitespace: boolean, deps: PullDeps, withRaw: boolean): Promise<LoadedDiff> {
  if (!Number.isInteger(number) || number < 1) throw new HttpError(400, "Use a pull request number.");
  const repo = findRepo(cfg, repoId);
  if (!existsSync(repo.path)) throw new HttpError(409, "The folder for this repository does not exist on this computer.");
  const remote: Remote = await (deps.remote ?? remoteOf)(repo.path);
  if (remote.host === "unknown") throw new HttpError(409, "The origin remote is not on GitHub or Azure DevOps.");

  try {
    const client = remote.host === "azure-devops"
      ? createClient(remote.ctx, { credentials: azureCredentials(deps), timeoutMs: HOST_TIMEOUT_MS, ...(deps.fetch ? { fetch: deps.fetch } : {}) })
      : null;
    const meta = remote.host === "github" ? await githubMeta(remote.owner, remote.repo, number, deps) : await azureMeta(client!, number);

    // 1. The local clone, when it already holds both commits. Nothing is fetched.
    if (meta.headSha && meta.baseSha && (await hasCommit(repo.path, meta.headSha)) && (await hasCommit(repo.path, meta.baseSha))) {
      try {
        return await localDiff(repo.path, meta, ignoreWhitespace, withRaw);
      } catch (e) {
        if (!(e instanceof GitError)) throw e;
      }
    }

    // 2. The host's own API.
    const got = remote.host === "github" ? await githubFiles(remote.owner, remote.repo, number, deps) : await azureFiles(client!, number);
    const done = finishFiles(got.raw);
    const uncompared = "uncompared" in got && typeof got.uncompared === "number" ? got.uncompared : 0;
    const source = remote.host === "github" ? "github-api" : "azure-api";
    const patchesOmitted = done.files.filter((f) => f.patch === null).length;
    const omittedReason = got.truncated || patchesOmitted > 0
      ? `${got.truncated ? `File list reached the ${MAX_DIFF_FILES}-file cap. ` : ""}${patchesOmitted > 0 ? `${patchesOmitted} listed file(s) do not have an inline patch loaded (${source === "azure-api" ? `initial Azure batch compares ${AZURE_PATCH_FILES} files` : "size limit, binary, or withheld"}); click any file to load its diff on demand.` : ""}`.trim()
      : null;
    const limits = remote.host === "github"
      ? "Some files may have no text if GitHub left it out."
      : `Azure DevOps gives no patch text, so up to ${AZURE_PATCH_FILES} files were compared from their contents.`;
    const diff: PrDiff = {
      base: meta.target, head: meta.source, ...totals(done.files), truncated: done.truncated || got.truncated || uncompared > 0, files: done.files, source,
      sourceNote: `Your local copy does not have this pull request's commits, so the changes were read from the host (read-only). ${limits}${ignoreWhitespace ? " Hide whitespace was not applied." : ""}`,
      totalFiles: got.raw.length,
      patchesOmittedCount: patchesOmitted,
      omittedReason,
    };
    return { diff, raw: got.raw, listTruncated: got.truncated || got.raw.length > done.files.length };
  } catch (e) {
    return plain(e);
  }
}

export async function pullDiff(cfg: GuardConfig, repoId: string, number: number, ignoreWhitespace: boolean, deps: PullDeps = {}): Promise<PrDiff> {
  return (await load(cfg, repoId, number, ignoreWhitespace, deps, false)).diff;
}

/**
 * The diff for the screen plus every file's unfiltered change, for the offline checks on this computer.
 * The unfiltered part may hold secrets: it must never be returned to the screen or sent anywhere.
 */
export async function pullChanges(cfg: GuardConfig, repoId: string, number: number, deps: PullDeps = {}): Promise<{ diff: PrDiff; files: ChangeFile[]; listTruncated: boolean }> {
  const got = await load(cfg, repoId, number, false, deps, true);
  const files = got.raw.map((r): ChangeFile => ({
    path: r.path, oldPath: r.oldPath, status: r.status, additions: r.additions, deletions: r.deletions, patch: r.patch,
    // A pure rename adds no lines, so there is nothing to miss.
    noTextReason: r.patch === null ? r.withheld ?? "no text was given for this file" : null,
  }));
  return { diff: got.diff, files, listTruncated: got.listTruncated };
}

/**
 * Loads one file's patch on demand for large PRs where initial patches were capped or omitted.
 * Applies the same secret/withheld protections and MAX_PATCH_CHARS truncation.
 */
export async function pullFileDiff(
  cfg: GuardConfig,
  repoId: string,
  number: number,
  filePath: string,
  ignoreWhitespace: boolean,
  deps: PullDeps = {},
): Promise<{ file: PrDiffFile; source: "local" | "github-api" | "azure-api" }> {
  if (!Number.isInteger(number) || number < 1) throw new HttpError(400, "Use a pull request number.");
  const cleanPath = String(filePath ?? "").replace(/^\/+/, "").trim();
  if (!cleanPath || cleanPath.length > 1000 || cleanPath.includes("\0") || cleanPath.includes("..")) {
    throw new HttpError(400, "Invalid file path.");
  }
  const repo = findRepo(cfg, repoId);
  if (!existsSync(repo.path)) throw new HttpError(409, "The folder for this repository does not exist on this computer.");
  const remote: Remote = await (deps.remote ?? remoteOf)(repo.path);
  if (remote.host === "unknown") throw new HttpError(409, "The origin remote is not on GitHub or Azure DevOps.");

  try {
    const client = remote.host === "azure-devops"
      ? createClient(remote.ctx, { credentials: azureCredentials(deps), timeoutMs: HOST_TIMEOUT_MS, ...(deps.fetch ? { fetch: deps.fetch } : {}) })
      : null;
    const meta = remote.host === "github" ? await githubMeta(remote.owner, remote.repo, number, deps) : await azureMeta(client!, number);

    if (meta.headSha && meta.baseSha && (await hasCommit(repo.path, meta.headSha)) && (await hasCommit(repo.path, meta.baseSha))) {
      try {
        const flags = ignoreWhitespace ? ["-w"] : [];
        const single = await safeGitTry(repo.path, ["diff", "--no-renames", "-U3", ...flags, `${meta.baseSha}...${meta.headSha}`, "--", cleanPath]);
        if (single !== null) {
          const chunks = splitDiff(single);
          const patchText = chunks[0] ?? single;
          let withheld = withheldReason(cleanPath, cleanPath, patchText);
          let patch: string | null = withheld ? null : patchText || null;
          if (patch && patch.length > MAX_PATCH_CHARS) {
            patch = patch.slice(0, MAX_PATCH_CHARS) + "\n... (patch cut: file is large)";
          }
          let additions = 0;
          let deletions = 0;
          for (const line of (patch ?? "").split("\n")) {
            if (line.startsWith("+") && !line.startsWith("+++")) additions++;
            else if (line.startsWith("-") && !line.startsWith("---")) deletions++;
          }
          return {
            source: "local",
            file: { path: cleanPath, status: "modified", additions, deletions, patch, withheld: withheld ?? (patch ? null : "No text changes found for this file.") },
          };
        }
      } catch (e) {
        if (!(e instanceof GitError)) throw e;
      }
    }

    if (remote.host === "github") {
      const got = await githubFiles(remote.owner, remote.repo, number, deps);
      const hit = got.raw.find((r) => r.path === cleanPath || r.oldPath === cleanPath);
      if (!hit) throw new HttpError(404, "File not found in pull request.");
      const checked = finishFiles([hit]).files[0]!;
      return { source: "github-api", file: checked };
    }

    const its = arr<{ id?: number }>(await client!.get(`/pullRequests/${number}/iterations`));
    const last = its.reduce((m, i) => Math.max(m, i.id ?? 0), 0);
    if (!last) throw new HttpError(404, "Pull request has no iterations.");
    const it = (await client!.get(`/pullRequests/${number}/iterations/${last}`)) as any;
    const baseCommit = sha(it?.commonRefCommit?.commitId);
    const headCommit = sha(it?.sourceRefCommit?.commitId);
    if (!baseCommit || !headCommit) throw new HttpError(409, "Azure DevOps did not provide commit IDs for comparison.");

    // Find entry metadata to respect add/delete/rename status cleanly
    let oldPath = cleanPath;
    let status: DiffFileView["status"] = "modified";
    let skip = 0;
    for (;;) {
      const body = (await client!.get(`/pullRequests/${number}/iterations/${last}/changes`, { $top: 100, $skip: skip })) as any;
      const entries = arr<any>(body, "changeEntries");
      const found = entries.find((e) => String(e?.item?.path ?? "").replace(/^\//, "") === cleanPath);
      if (found) {
        const kind = String(found.changeType ?? "").toLowerCase();
        status = kind.includes("rename") ? "renamed" : kind.includes("delete") ? "deleted" : kind.includes("add") ? "added" : "modified";
        oldPath = found.originalPath ? String(found.originalPath).replace(/^\//, "") : cleanPath;
        break;
      }
      const next = Number(body?.nextSkip) || 0;
      if (!next) break;
      skip = next;
    }

    const [oldText, newText] = await Promise.all([
      status === "added" ? Promise.resolve("") : azureText(client!, "/" + oldPath, baseCommit),
      status === "deleted" ? Promise.resolve("") : azureText(client!, "/" + cleanPath, headCommit),
    ]);
    if (oldText === "big" || newText === "big") {
      return { source: "azure-api", file: { path: cleanPath, status, additions: null, deletions: null, patch: null, withheld: "too large to compare here" } };
    }
    if (oldText === null || newText === null) {
      return { source: "azure-api", file: { path: cleanPath, status, additions: null, deletions: null, patch: null, withheld: "binary file, or its text could not be read" } };
    }
    const patch = unifiedPatch({ path: cleanPath, oldPath, oldText: status === "added" ? null : oldText, newText: status === "deleted" ? null : newText });
    if (!patch) {
      return { source: "azure-api", file: { path: cleanPath, status, additions: null, deletions: null, patch: null, withheld: "the two versions differ too much to compare here" } };
    }
    const checked = finishFiles([{ path: cleanPath, oldPath, status, additions: patch.additions, deletions: patch.deletions, patch: patch.patch, withheld: null }]).files[0]!;
    return { source: "azure-api", file: checked };
  } catch (e) {
    return plain(e);
  }
}
