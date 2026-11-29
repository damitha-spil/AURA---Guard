// Read-only local git checks for pull request insight (never fetches, merges, or runs merge-tree).

import { safeGit } from "../repos/safe-git.ts";
import { shown, unavailable, type Section } from "./model.ts";

/** Hard cap on returned both-sides file paths so responses stay bounded on massive PRs. */
export const MAX_BOTH_SIDES = 200;

const SHA_RE = /^[0-9a-f]{7,64}$/i;

function parseNulList(raw: string): string[] {
  return raw.split("\0").map((s) => s.trim()).filter(Boolean);
}

/**
 * Finds files changed on both the PR branch and the target branch since their fork (`a...b` vs `b...a`),
 * using only read-only `cat-file` and `diff --name-only` when both commits already exist locally.
 */
export async function bothSidesChanged(
  repoPath: string,
  baseSha: string | null,
  headSha: string | null,
  git: (cwd: string, args: string[]) => Promise<string> = safeGit,
): Promise<Section<string[]>> {
  if (!baseSha || !headSha || !SHA_RE.test(baseSha) || !SHA_RE.test(headSha)) {
    return unavailable("The base and head commit SHAs are missing or incomplete.");
  }
  try {
    await git(repoPath, ["cat-file", "-e", `${baseSha}^{commit}`]);
    await git(repoPath, ["cat-file", "-e", `${headSha}^{commit}`]);
    const [prRaw, targetRaw] = await Promise.all([
      git(repoPath, ["diff", "--name-only", "-z", `${baseSha}...${headSha}`]),
      git(repoPath, ["diff", "--name-only", "-z", `${headSha}...${baseSha}`]),
    ]);
    const targetSet = new Set(parseNulList(targetRaw));
    const shared: string[] = [];
    const seen = new Set<string>();
    for (const file of parseNulList(prRaw)) {
      if (targetSet.has(file) && !seen.has(file)) {
        seen.add(file);
        shared.push(file);
      }
    }
    shared.sort((a, b) => a.localeCompare(b));
    const truncated = shared.length > MAX_BOTH_SIDES;
    return shown(truncated ? shared.slice(0, MAX_BOTH_SIDES) : shared, truncated);
  } catch {
    return unavailable("Your local clone does not have both commits (nothing was fetched).");
  }
}
