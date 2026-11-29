// One key per history (plan phase 2A review). The same thing written two ways must never split a
// history, and two things must never share one.
//
//   HEAD                     -> the branch it points to ("main"); a detached HEAD -> its full commit
//   a branch name / refs/... -> the short branch name ("main", "origin/feature/x")
//   a commit hash (short or full) -> the full commit hash
//   WORKTREE                 -> "WORKTREE@<checked-out branch>" (or "WORKTREE@<sha>" when detached)
//
// Reads use the same rule. When the repo folder is missing or the name does not resolve, a read
// falls back to the exact name, so stored history for that name is still returned.

import { safeGitTry } from "../repos/safe-git.ts";
import { resolveRef, WORKTREE } from "../repos/repos.ts";

export interface CanonicalRef {
  /** The history key stored with snapshots and findings. */
  key: string;
  /** Full commit hash HEAD or the named commit points to. */
  sha: string;
  /** True for the working folder. */
  worktree: boolean;
}

const HASH = /^[0-9a-f]{7,64}$/i;

/** The fallback key used by reads when the name cannot be resolved: the name without ref prefixes. */
export function exactRefKey(input: string): string {
  return input.trim().replace(/^refs\/heads\//, "").replace(/^refs\/remotes\//, "");
}

async function currentBranch(repoPath: string): Promise<string | null> {
  const b = (await safeGitTry(repoPath, ["rev-parse", "--abbrev-ref", "HEAD"]))?.trim();
  return b && b !== "HEAD" ? b : null;
}

async function headSha(repoPath: string): Promise<string> {
  return (await safeGitTry(repoPath, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]))?.trim() ?? "";
}

/** Resolves a user-given name to its history key. Throws (HttpError from resolveRef) when it cannot. */
export async function canonicalRef(repoPath: string, input: string): Promise<CanonicalRef> {
  const name = input.trim();
  if (name === WORKTREE) {
    const sha = await headSha(repoPath);
    if (!sha) throw new Error("The folder has no commit yet, so there is nothing to compare the worktree with.");
    const br = await currentBranch(repoPath);
    return { key: `WORKTREE@${br ?? sha}`, sha, worktree: true };
  }
  if (name === "HEAD") {
    const sha = await headSha(repoPath);
    if (!sha) throw new Error("HEAD has no commit yet.");
    const br = await currentBranch(repoPath);
    return { key: br ?? sha, sha, worktree: false };
  }
  if (HASH.test(name)) {
    const sha = await resolveRef(repoPath, name);
    return { key: sha, sha, worktree: false };
  }
  const short = exactRefKey(name);
  const sha = await resolveRef(repoPath, short);
  return { key: short, sha, worktree: false };
}

/** A read's key: the canonical one when the folder can resolve it, else the exact name. */
export async function keyForRead(repoPath: string | null, input: string): Promise<string> {
  if (repoPath) {
    try {
      return (await canonicalRef(repoPath, input)).key;
    } catch {
      // Fall through: stored history for the exact name is still returned.
    }
  }
  return exactRefKey(input);
}
