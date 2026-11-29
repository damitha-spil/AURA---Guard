// The repository and branch choice shared by every Code Quality tab. The lists come from the same engine
// routes Code Review uses. A branch is kept together with its repo, so one repo's branch is never sent for
// another, and a branch list that arrives late is dropped.
import * as React from "react";
import { apiGet } from "@/lib/api";
import { WORKTREE, type Branch, type Repo } from "@/lib/repos";

interface BranchList {
  repoId: string;
  branches: Branch[];
  current: string | null;
  branch: string;
  error: string | null;
}

const NONE: BranchList = { repoId: "", branches: [], current: null, branch: "", error: null };

export function useRepoBranch() {
  const [repos, setRepos] = React.useState<Repo[] | null>(null);
  const [reposError, setReposError] = React.useState<string | null>(null);
  const [repoId, setRepoId] = React.useState("");
  const [list, setList] = React.useState<BranchList>(NONE);

  React.useEffect(() => {
    let stop = false;
    void apiGet<{ repos?: Repo[] }>("/api/repos").then((r) => {
      if (stop) return;
      if (!r.ok || !Array.isArray(r.data.repos)) {
        setReposError(r.error || "The repository list could not be loaded.");
        setRepos([]);
        return;
      }
      const valid = r.data.repos.filter((x) => x.exists && x.isGit);
      setRepos(valid);
      setRepoId(valid[0]?.id ?? "");
    });
    return () => {
      stop = true;
    };
  }, []);

  React.useEffect(() => {
    if (!repoId) return;
    let stop = false;
    void apiGet<{ current: string | null; branches?: Branch[] }>(`/api/repos/${encodeURIComponent(repoId)}/branches`).then((r) => {
      if (stop) return;
      if (r.ok && Array.isArray(r.data.branches)) {
        setList({ repoId, branches: r.data.branches, current: r.data.current, branch: r.data.current || WORKTREE, error: null });
      } else {
        setList({ ...NONE, repoId, branch: WORKTREE, error: r.error || "The branch list could not be loaded." });
      }
    });
    return () => {
      stop = true;
    };
  }, [repoId]);

  const mine = list.repoId === repoId ? list : NONE;
  const setBranch = React.useCallback((branch: string) => setList((prev) => ({ ...prev, branch })), []);
  return {
    repos,
    reposError,
    repoId,
    setRepoId,
    branches: mine.branches,
    currentBranch: mine.current,
    branch: mine.branch,
    branchesError: mine.error,
    setBranch,
  };
}
