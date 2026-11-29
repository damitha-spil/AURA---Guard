// Read-only file source for the quality snapshot (plan phase 2A).
//
// A branch or commit is read from Git objects through safe-git: one `ls-tree -r -l -z` lists
// it, then one `git show <sha>:<path>` per wanted file. The worktree is listed with `ls-files`
// and read from disk, only inside the repo root. Nothing is checked out, fetched or written.
//
// Two tiers: source files go to the code metrics; manifests, lock files and coverage reports go
// to the profile, packages and coverage readers. Secret-like paths are never read. Vendored and
// generated paths are skipped on purpose. Every cap, unreadable file, duplicate index path or
// stopped read sets truncated=true and adds a reason. A read that did not finish is never complete.

import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { GitError, safeGit } from "../repos/safe-git.ts";
import { WORKTREE, resolveRef } from "../repos/repos.ts";
import { isSecretPath } from "../tools/native/files.ts";
import { isManifestPath } from "./profile.ts";

// Named limits. Each has a reason beside it. A reached limit makes the read truncated.

/** Source files read per snapshot. Matches the metrics module cap, so nothing read is dropped there. */
export const SOURCE_MAX_FILES = 2_000;
/** Largest single source file read. Generated bundles are not what a quality review judges. */
export const SOURCE_MAX_FILE_BYTES = 512 * 1024;
/** Source bytes read per snapshot. Reserved by size before each read starts. */
export const SOURCE_MAX_TOTAL_BYTES = 16 * 1024 * 1024;
/** Largest manifest, lock file or coverage report read. Real ones are far smaller. */
export const TEXT_MAX_FILE_BYTES = 8 * 1024 * 1024;
/** Manifest, lock and coverage bytes read per snapshot. */
export const TEXT_MAX_TOTAL_BYTES = 32 * 1024 * 1024;
/** Listed entries kept from one listing. A bigger repo is read partially and says so. */
export const LISTING_MAX_ENTRIES = 100_000;
/** Git reads running at once. Each one starts a process; more than this slows a small PC. */
export const READ_CONCURRENCY = 6;

/** Folders whose contents are third-party, build output or generated. Skipped on purpose, not truncation. */
const VENDORED_DIRS: ReadonlySet<string> = new Set([
  "node_modules", "vendor", "dist", "build", "target", "bin", "obj", "out", "coverage", ".next", ".venv", "venv", "__pycache__", ".turbo", ".cache",
]);
const GENERATED_FILE = /\.(?:min\.js|bundle\.js|map)$/i;
const SOURCE_EXT: ReadonlySet<string> = new Set(["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs", "rs", "cs"]);
const LOCK_NAMES: ReadonlySet<string> = new Set(["package-lock.json", "npm-shrinkwrap.json", "Cargo.lock", "packages.lock.json", "yarn.lock", "pnpm-lock.yaml"]);

export type SourceSkip = "secret" | "vendored" | "symlink" | "submodule" | "too-large" | "unreadable" | "byte-cap";

export interface SourceText {
  path: string;
  text: string;
}

export interface SourceSet {
  /** The branch name as the caller gave it, or WORKTREE. */
  ref: string;
  /** Commit read. Null for the worktree. */
  sha: string | null;
  worktree: boolean;
  /** Non-secret paths listed (for the profile). Capped at LISTING_MAX_ENTRIES. */
  listedPaths: string[];
  sources: SourceText[];
  manifests: SourceText[];
  lockfiles: SourceText[];
  coverage: SourceText[];
  /** True when any cap was reached, any wanted file could not be read, or the read was stopped. */
  truncated: boolean;
  reasons: string[];
  skipped: Partial<Record<SourceSkip, number>>;
  /** Git commands run for this read, and milliseconds per phase. */
  timings: { gitCalls: number; listMs: number; readMs: number };
}

interface Entry {
  path: string;
  size: number | null;
  /** git mode string, e.g. 100644 or 120000 (symlink), 160000 (submodule). Null for worktree entries. */
  mode: string | null;
}

/** Runs tasks with at most `limit` in flight. Items that never started come back as undefined. */
export async function mapLimited<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>, signal?: AbortSignal): Promise<(R | undefined)[]> {
  const out: (R | undefined)[] = new Array(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      if (signal?.aborted) return;
      const i = next++;
      out[i] = await fn(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** Paths in a listing that Guard never reads, whatever tier they belong to. */
export function vendoredPath(path: string): boolean {
  const parts = path.split("/");
  if (parts.some((p) => VENDORED_DIRS.has(p.toLowerCase()) || p === ".git")) return true;
  return GENERATED_FILE.test(path);
}

function baseOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? path : path.slice(i + 1);
}

function extOf(path: string): string {
  const base = baseOf(path);
  const dot = base.lastIndexOf(".");
  return dot < 0 ? "" : base.slice(dot + 1).toLowerCase();
}

/** Coverage reports: LCOV and Cobertura XML, by name. */
export function isCoveragePath(path: string): boolean {
  const base = baseOf(path).toLowerCase();
  return base === "lcov.info" || (/cobertura/.test(base) && base.endsWith(".xml"));
}

export function isLockPath(path: string): boolean {
  return LOCK_NAMES.has(baseOf(path));
}

/** Parses `git ls-tree -r -l -z` output: "<mode> <type> <sha> <size>\t<path>" per NUL-terminated record. */
export function parseLsTree(out: string): Entry[] {
  const entries: Entry[] = [];
  for (const rec of out.split("\0")) {
    if (!rec) continue;
    const tab = rec.indexOf("\t");
    if (tab < 0) continue;
    const meta = rec.slice(0, tab).trim().split(/\s+/);
    const mode = meta[0] ?? "";
    const type = meta[1] ?? "";
    const size = meta[3] !== undefined && /^\d+$/.test(meta[3]) ? Number(meta[3]) : null;
    if (type !== "blob") continue; // trees are implied by -r; commits (submodules) are not files
    entries.push({ path: rec.slice(tab + 1), size, mode });
  }
  return entries;
}

/** Parses `git ls-files -s -z` output for the worktree: "<mode> <sha> <stage>\t<path>". */
export function parseLsFiles(out: string): Entry[] {
  const entries: Entry[] = [];
  for (const rec of out.split("\0")) {
    if (!rec) continue;
    const tab = rec.indexOf("\t");
    if (tab < 0) continue;
    const mode = rec.slice(0, tab).split(/\s+/)[0] ?? "";
    entries.push({ path: rec.slice(tab + 1), size: null, mode: mode === "" ? null : mode });
  }
  return entries;
}

/**
 * One entry per path. A merge conflict lists the same path once per stage; only the first is kept
 * and the duplicate count is returned so the caller can mark the read partial.
 */
export function dedupePaths(entries: Entry[]): { entries: Entry[]; duplicates: number } {
  const seen = new Set<string>();
  let duplicates = 0;
  const out: Entry[] = [];
  for (const e of entries) {
    if (seen.has(e.path)) {
      duplicates++;
      continue;
    }
    seen.add(e.path);
    out.push(e);
  }
  return { entries: out, duplicates };
}

function inside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep));
}

/** Size of a worktree file, read synchronously so a reservation is made before any await. 0 when unknown. */
export function statSizeSync(root: string, rel: string): number {
  try {
    const st = lstatSync(join(root, ...rel.split("/")));
    return st.isFile() && !st.isSymbolicLink() ? st.size : 0;
  } catch {
    return 0;
  }
}

/** Reads one worktree file. Refuses links and anything whose real path leaves the repo root. */
export function readWorktreeFile(root: string, rel: string, maxBytes: number): { text: string } | { skip: SourceSkip } {
  if (rel.split("/").some((p) => p === ".." || p === "" || p.includes(":"))) return { skip: "unreadable" };
  const full = join(root, ...rel.split("/"));
  let st;
  try {
    st = lstatSync(full);
  } catch {
    return { skip: "unreadable" };
  }
  if (st.isSymbolicLink()) return { skip: "symlink" };
  if (!st.isFile()) return { skip: "unreadable" };
  if (st.size > maxBytes) return { skip: "too-large" };
  try {
    const realRoot = realpathSync.native(root);
    const real = realpathSync.native(full);
    if (!inside(realRoot, real)) return { skip: "symlink" };
    return { text: readFileSync(real, "utf8") };
  } catch {
    return { skip: "unreadable" };
  }
}

/** The commit's text, or a skip reason. Uses `git show` through safe-git. */
async function readCommitFile(repoPath: string, sha: string, path: string, maxBytes: number, size: number | null): Promise<{ text: string } | { skip: SourceSkip }> {
  if (size !== null && size > maxBytes) return { skip: "too-large" };
  try {
    const text = await safeGit(repoPath, ["show", `${sha}:${path}`]);
    if (Buffer.byteLength(text, "utf8") > maxBytes) return { skip: "too-large" };
    return { text };
  } catch (e) {
    if (e instanceof GitError && e.tooLarge) return { skip: "too-large" };
    return { skip: "unreadable" };
  }
}

/**
 * Reads the files a quality snapshot needs from one commit or the worktree. Throws if the listing
 * itself fails (for example an unknown ref); per-file failures only mark the read truncated.
 * `branch` is WORKTREE or a ref name or commit that resolveRef accepts.
 */
export async function readSourceSet(repoPath: string, branch: string, signal?: AbortSignal): Promise<SourceSet> {
  const worktree = branch === WORKTREE;
  const sha = worktree ? null : await resolveRef(repoPath, branch);
  const reasons: string[] = [];
  const skipped: Partial<Record<SourceSkip, number>> = {};
  const note = (k: SourceSkip): void => {
    skipped[k] = (skipped[k] ?? 0) + 1;
  };
  let gitCalls = sha ? 1 : 0;
  let truncated = false;
  const incomplete = (why: string): void => {
    truncated = true;
    if (!reasons.includes(why)) reasons.push(why);
  };

  const t0 = Date.now();
  gitCalls++;
  let entries: Entry[] = worktree
    ? parseLsFiles(await safeGit(repoPath, ["ls-files", "-s", "-z"]))
    : parseLsTree(await safeGit(repoPath, ["ls-tree", "-r", "-l", "-z", sha!]));
  if (worktree) reasons.push("Worktree read: only git-tracked files are listed. Untracked files are not read.");
  const deduped = dedupePaths(entries);
  entries = deduped.entries;
  if (deduped.duplicates > 0) incomplete(`${deduped.duplicates} path(s) appear more than once in the index (merge conflict); the first entry is used.`);
  const listMs = Date.now() - t0;

  if (entries.length > LISTING_MAX_ENTRIES) {
    entries = entries.slice(0, LISTING_MAX_ENTRIES);
    incomplete(`The listing has more than ${LISTING_MAX_ENTRIES} files; the rest were not read.`);
  }

  const listedPaths: string[] = [];
  const sourceTodo: Entry[] = [];
  const textTodo: { entry: Entry; tier: "manifest" | "lock" | "coverage" }[] = [];
  for (const e of entries) {
    if (e.mode === "160000") { note("submodule"); continue; }
    if (e.mode === "120000") { note("symlink"); continue; }
    if (isSecretPath(e.path)) { note("secret"); continue; }
    if (vendoredPath(e.path)) { note("vendored"); continue; }
    listedPaths.push(e.path);
    if (isLockPath(e.path)) textTodo.push({ entry: e, tier: "lock" });
    else if (isCoveragePath(e.path)) textTodo.push({ entry: e, tier: "coverage" });
    else if (isManifestPath(e.path)) textTodo.push({ entry: e, tier: "manifest" });
    else if (SOURCE_EXT.has(extOf(e.path))) sourceTodo.push(e);
  }

  if (sourceTodo.length > SOURCE_MAX_FILES) {
    incomplete(`${sourceTodo.length - SOURCE_MAX_FILES} source file(s) beyond the ${SOURCE_MAX_FILES}-file cap were not read.`);
  }
  const sourceWanted = sourceTodo.slice(0, SOURCE_MAX_FILES);

  // Byte budgets. Each read reserves its size synchronously, before its first await, so six reads in
  // flight can never together pass the cap.
  let sourceBytes = 0;
  let textBytes = 0;

  const t1 = Date.now();
  const readOne = async (e: Entry, maxFile: number): Promise<{ text: string } | { skip: SourceSkip }> => {
    if (worktree) return readWorktreeFile(repoPath, e.path, maxFile);
    gitCalls++;
    return readCommitFile(repoPath, sha!, e.path, maxFile, e.size);
  };

  const sourceResults = await mapLimited(sourceWanted, READ_CONCURRENCY, async (e) => {
    const reserve = e.size ?? (worktree ? statSizeSync(repoPath, e.path) : 0);
    if (sourceBytes + reserve > SOURCE_MAX_TOTAL_BYTES) return { skip: "byte-cap" as const };
    sourceBytes += reserve;
    const r = await readOne(e, SOURCE_MAX_FILE_BYTES);
    if ("text" in r) sourceBytes += Buffer.byteLength(r.text, "utf8") - reserve;
    else sourceBytes -= reserve;
    return r;
  }, signal);
  const sources: SourceText[] = [];
  sourceWanted.forEach((e, i) => {
    const r = sourceResults[i] as { text: string } | { skip: SourceSkip } | undefined;
    if (!r) {
      incomplete("A source read was stopped before it finished; the source set is incomplete.");
      return;
    }
    if ("text" in r) {
      sources.push({ path: e.path, text: r.text });
    } else {
      note(r.skip);
      if (r.skip === "unreadable") incomplete("Some source files could not be read.");
      if (r.skip === "too-large") incomplete(`Some source files are over the ${SOURCE_MAX_FILE_BYTES}-byte per-file cap and were not read.`);
      if (r.skip === "byte-cap") incomplete(`Source bytes reached the ${SOURCE_MAX_TOTAL_BYTES}-byte cap; later source files were not read.`);
    }
  });

  const textResults = await mapLimited(textTodo, READ_CONCURRENCY, async (t) => {
    const reserve = t.entry.size ?? (worktree ? statSizeSync(repoPath, t.entry.path) : 0);
    if (textBytes + reserve > TEXT_MAX_TOTAL_BYTES) return { skip: "byte-cap" as const };
    textBytes += reserve;
    const r = await readOne(t.entry, TEXT_MAX_FILE_BYTES);
    if ("text" in r) textBytes += Buffer.byteLength(r.text, "utf8") - reserve;
    else textBytes -= reserve;
    return r;
  }, signal);
  const manifests: SourceText[] = [];
  const lockfiles: SourceText[] = [];
  const coverage: SourceText[] = [];
  textTodo.forEach((t, i) => {
    const r = textResults[i] as { text: string } | { skip: SourceSkip } | undefined;
    if (!r) {
      incomplete("A manifest, lock or coverage read was stopped before it finished.");
      return;
    }
    if ("text" in r) {
      const item = { path: t.entry.path, text: r.text };
      if (t.tier === "lock") lockfiles.push(item);
      else if (t.tier === "coverage") coverage.push(item);
      else manifests.push(item);
    } else {
      note(r.skip);
      if (r.skip === "unreadable" || r.skip === "too-large") incomplete(`A manifest, lock or coverage file could not be read in full (${r.skip}).`);
      if (r.skip === "byte-cap") incomplete(`Manifest, lock and coverage bytes reached the ${TEXT_MAX_TOTAL_BYTES}-byte cap; later files were not read.`);
    }
  });
  const readMs = Date.now() - t1;

  // A stop that landed after every read finished still means the caller asked for less than a full read.
  if (signal?.aborted) incomplete("The read was stopped before it finished.");
  if (skipped["unreadable"]) reasons.push(`${skipped["unreadable"]} listed file(s) could not be read.`);
  if (skipped["symlink"]) reasons.push(`${skipped["symlink"]} link(s) or path(s) leaving the repo were not followed.`);

  return {
    ref: branch,
    sha,
    worktree,
    listedPaths,
    sources,
    manifests,
    lockfiles,
    coverage,
    truncated,
    reasons,
    skipped,
    timings: { gitCalls, listMs, readMs },
  };
}

/** HEAD's commit and whether the worktree is clean, read now. Used before and after class B runs. */
export async function headState(repoPath: string): Promise<{ head: string | null; clean: boolean }> {
  try {
    const head = (await safeGit(repoPath, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])).trim() || null;
    const status = await safeGit(repoPath, ["status", "--porcelain", "-z"]);
    return { head, clean: status.trim() === "" };
  } catch {
    return { head: null, clean: false };
  }
}

/**
 * Whether the worktree is clean and HEAD is the given commit. Class B adapters may only run
 * on the worktree, so a clean HEAD at the requested commit is the one other case allowed.
 */
export async function isCleanHead(repoPath: string, sha: string): Promise<boolean> {
  const s = await headState(repoPath);
  return s.head === sha && s.clean;
}
