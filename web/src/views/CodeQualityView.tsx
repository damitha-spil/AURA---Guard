// SPIL REO — Code Quality: what the last scan of a branch measured, what it did not, and what was found.
// The repository and branch picker is shared by all tabs. The parts are in components/app/quality.
// The Code Review tab is the Code Review screen, embedded; the old "code-review" view id opens this screen on that tab.
import * as React from "react";
import { FolderGit2, RefreshCw } from "lucide-react";
import { EmptyState, Page, PageHeader } from "@/components/app/page";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { selectionKey } from "@/lib/code-quality-types";
import { CodeReviewView } from "@/views/CodeReviewView";
import { FindingsPage } from "@/components/app/quality/findings-page";
import { OverviewPage } from "@/components/app/quality/overview-page";
import { RefactorPage } from "@/components/app/quality/refactor-page";
import { RepoBranchPicker } from "@/components/app/quality/picker";
import { ScanPanel } from "@/components/app/quality/scan-panel";
import { cancelScan, startScan, useScan } from "@/components/app/quality/scan-store";
import { SecurityPage } from "@/components/app/quality/security-page";
import { LoadingBlock } from "@/components/app/quality/shared";
import { TestsPage } from "@/components/app/quality/tests-page";
import { useQualityData } from "@/components/app/quality/use-quality-data";
import { useRepoBranch } from "@/components/app/quality/use-repo-branch";

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "code-review", label: "Code Review" },
  { id: "refactor", label: "Refactor" },
  { id: "findings", label: "Findings" },
  { id: "security", label: "Security & Dependencies" },
  { id: "tests", label: "Tests & Coverage" },
] as const;

/** A repository and branch to show on the Code Review tab. A new object asks for it again, even for the same choice. */
export interface ReviewTarget {
  repoId: string;
  branch?: string;
}

export function CodeQualityView({
  onOpenQaLab,
  onOpenDefects,
  onOpenSettings,
  onOpenWorkspace,
  initialTab,
  reviewTarget,
}: {
  onOpenQaLab: () => void;
  onOpenDefects: () => void;
  onOpenSettings: (tab?: string) => void;
  onOpenWorkspace: (prompt: string, notice?: string) => void;
  /** "code-review" when the old Code Review view id opened this screen. */
  initialTab?: string;
  /** Set by the Repositories page. Applied once per object, so a second choice switches the repository and branch. */
  reviewTarget?: ReviewTarget | null;
}) {
  const pick = useRepoBranch();
  const { repoId, branch } = pick;
  const { data, reload } = useQualityData(repoId, branch);
  const scan = useScan();
  const [tab, setTab] = React.useState<string>(initialTab === "code-review" ? "code-review" : "overview");
  // The Code Review tab is mounted the first time it is opened, then kept, so a review that is running survives a tab change.
  const [reviewVisited, setReviewVisited] = React.useState<boolean>(tab === "code-review");
  const appliedTarget = React.useRef<ReviewTarget | null>(null);
  const key = selectionKey(repoId, branch);

  // When a scan ends, however it ended, the saved results are read again.
  const running = scan?.running === true;
  const wasRunning = React.useRef(running);
  React.useEffect(() => {
    if (wasRunning.current && !running) reload();
    wasRunning.current = running;
  }, [running, reload]);

  // Apply the repository and branch from the Repositories page: first the repository, then its branch once that list has loaded.
  const { setRepoId, setBranch } = pick;
  React.useEffect(() => {
    if (!reviewTarget || reviewTarget === appliedTarget.current) return;
    if (pick.repos === null) return; // the repository list has not loaded yet
    if (pick.repoId !== reviewTarget.repoId) {
      setRepoId(reviewTarget.repoId);
      return;
    }
    if (pick.branch === "") return; // the branch list for this repository is still loading
    if (reviewTarget.branch && pick.branch !== reviewTarget.branch) setBranch(reviewTarget.branch);
    appliedTarget.current = reviewTarget;
    setTab("code-review");
    setReviewVisited(true);
  }, [reviewTarget, pick.repos, pick.repoId, pick.branch, setRepoId, setBranch]);

  const ready = repoId !== "" && branch !== "";
  const scanSlot = (
    <ScanPanel key={key} scan={scan} isThisSelection={scan?.key === key} onStart={(network) => startScan(repoId, branch, network)} onCancel={cancelScan} />
  );

  return (
    <Page>
      <PageHeader
        title="Code Quality"
        description="Measurements and findings from saved scans. REO reads the code; it never runs it. The gate advises and does not block a merge."
        actions={
          <Button type="button" variant="outline" size="sm" onClick={reload} disabled={!ready}>
            <RefreshCw aria-hidden="true" />
            Reload
          </Button>
        }
      />
      {pick.repos === null ? (
        <LoadingBlock label="Loading repositories" />
      ) : pick.reposError ? (
        <p role="alert" className="text-destructive text-sm">
          {pick.reposError}
        </p>
      ) : pick.repos.length === 0 ? (
        <EmptyState icon={FolderGit2} title="No repository to scan" description="Add a Git repository on the Repositories page first." />
      ) : (
        <>
          <RepoBranchPicker
            repos={pick.repos}
            repoId={repoId}
            onRepo={pick.setRepoId}
            branches={pick.branches}
            currentBranch={pick.currentBranch}
            branch={branch}
            onBranch={pick.setBranch}
          />
          {pick.branchesError && (
            <p role="alert" className="text-destructive text-sm">
              {pick.branchesError}
            </p>
          )}
          {!ready ? (
            <LoadingBlock label="Loading branches" />
          ) : (
            <Tabs
              value={tab}
              onValueChange={(v) => {
                setTab(v);
                if (v === "code-review") setReviewVisited(true);
              }}
              className="min-w-0 gap-4"
            >
              <TabsList className="max-w-full flex-wrap justify-start rounded-2xl group-data-horizontal/tabs:h-auto">
                {TABS.map((t) => (
                  <TabsTrigger key={t.id} value={t.id} className="h-7 flex-none">
                    {t.label}
                  </TabsTrigger>
                ))}
              </TabsList>
              {/* Keyed by the selection, so filters and open panels never carry over to another branch. */}
              <TabsContent value="overview" className="min-w-0">
                <OverviewPage key={key} data={data} scanSlot={scanSlot} />
              </TabsContent>
              {reviewVisited && (
                <TabsContent value="code-review" forceMount className="min-w-0">
                  <CodeReviewView
                    embedded
                    initialRepoId={repoId}
                    initialBranch={branch}
                    onOpenSettings={onOpenSettings}
                    onOpenWorkspace={onOpenWorkspace}
                  />
                </TabsContent>
              )}
              <TabsContent value="refactor" className="min-w-0">
                <RefactorPage key={key} data={data} />
              </TabsContent>
              <TabsContent value="findings" className="min-w-0">
                <FindingsPage key={key} data={data} onChanged={reload} onOpenDefects={onOpenDefects} />
              </TabsContent>
              <TabsContent value="security" className="min-w-0">
                <SecurityPage key={key} repoId={repoId} branch={branch} data={data} onChanged={reload} onOpenDefects={onOpenDefects} />
              </TabsContent>
              <TabsContent value="tests" className="min-w-0">
                <TestsPage key={key} data={data} onOpenQaLab={onOpenQaLab} />
              </TabsContent>
            </Tabs>
          )}
        </>
      )}
    </Page>
  );
}
