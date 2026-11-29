// Repository and branch picker shared by every Code Quality sub-page. The lists come from the same
// endpoints as Code Review (/api/repos and /api/repos/:id/branches). Working changes are a choice too.
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { Branch, Repo } from "@/lib/repos";
import { WORKTREE } from "@/lib/repos";

export function RepoBranchPicker({
  repos,
  repoId,
  onRepo,
  branches,
  currentBranch,
  branch,
  onBranch,
}: {
  repos: Repo[];
  repoId: string;
  onRepo: (id: string) => void;
  branches: Branch[];
  currentBranch: string | null;
  branch: string;
  onBranch: (ref: string) => void;
}) {
  const local = branches.filter((b) => !b.remote && b.name !== currentBranch);
  const remote = branches.filter((b) => b.remote && b.name !== currentBranch);
  const branchLabel = (ref: string): string => (ref === WORKTREE ? "Working changes (uncommitted)" : ref);
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor="cq-repo" className="text-muted-foreground text-xs font-normal">
          Repository
        </Label>
        <Select value={repoId} onValueChange={onRepo} disabled={repos.length === 0}>
          <SelectTrigger id="cq-repo" className="w-64 max-w-full" aria-label="Repository">
            <SelectValue placeholder="No repository" />
          </SelectTrigger>
          <SelectContent>
            {repos.map((r) => (
              <SelectItem key={r.id} value={r.id}>
                {r.id}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor="cq-branch" className="text-muted-foreground text-xs font-normal">
          Branch or changes
        </Label>
        <Select value={branch} onValueChange={onBranch} disabled={!repoId || (branches.length === 0 && !branch)}>
          <SelectTrigger id="cq-branch" className="w-72 max-w-full" aria-label="Branch or working changes">
            <SelectValue placeholder="Choose a branch">{branch ? branchLabel(branch) : null}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectLabel>Workspace</SelectLabel>
              <SelectItem value={WORKTREE}>Working changes (uncommitted)</SelectItem>
              {currentBranch && <SelectItem value={currentBranch}>{currentBranch} (current)</SelectItem>}
            </SelectGroup>
            {local.length > 0 && (
              <SelectGroup>
                <SelectLabel>Local branches</SelectLabel>
                {local.map((b) => (
                  <SelectItem key={b.name} value={b.name}>
                    {b.name}
                  </SelectItem>
                ))}
              </SelectGroup>
            )}
            {remote.length > 0 && (
              <SelectGroup>
                <SelectLabel>Remote branches</SelectLabel>
                {remote.map((b) => (
                  <SelectItem key={b.name} value={b.name}>
                    {b.name}
                  </SelectItem>
                ))}
              </SelectGroup>
            )}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}
