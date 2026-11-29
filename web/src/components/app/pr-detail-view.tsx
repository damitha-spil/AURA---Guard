// Full-page Pull Request detail view inside the main content area (no side sheet or modal).
// Provides Back navigation, deterministic & confirmed-AI "Explain this PR", and four tabs:
// Overview, Conflicts & checks, Issues, and Changes (with wide side-by-side file navigator).

import * as React from "react";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Copy,
  ExternalLink,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  GitPullRequest,
  HelpCircle,
  Loader2,
  MessageSquare,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Users,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { PrChangesPanel, type PrDiffReply } from "@/components/app/pr-changes-panel";
import { ChecksBadge, ConflictBadge, openExternal, ReviewBadge, StateIcon } from "@/components/app/pull-list";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { apiGet, apiPost } from "@/lib/api";
import { useDiffPrefs } from "@/lib/diff-prefs";
import {
  ago,
  safeUrl,
  type PrAnalysisReply,
  type PrDetailReply,
  type PrExplainPreviewReply,
  type PrOverlapReply,
  type Pull,
} from "@/lib/pulls";
import type { DiffFile } from "@/lib/repos";
import type { WorkItem } from "@/lib/workitems";

type DetailTab = "overview" | "conflicts" | "issues" | "changes";
type IssueSeverityFilter = "all" | "blocker" | "risk" | "suggestion";

interface AiExplainState {
  loading: boolean;
  confirm?: { token: string; what: string; where: string; sends: string };
  result?: { model: string; text: string; omitted: string[] };
  error?: string;
}

const when = (v: string | null) => (v && !Number.isNaN(Date.parse(v)) ? new Date(v).toLocaleString() : "—");

export function PrDetailView({
  pull: seedPull,
  onBack,
}: {
  pull: Pull;
  onBack: () => void;
}) {
  const { hideWhitespace } = useDiffPrefs();
  const [tab, setTab] = React.useState<DetailTab>("overview");
  const [reloadNonce, setReloadNonce] = React.useState(0);
  const [focusFile, setFocusFile] = React.useState<string | null>(null);

  const [detail, setDetail] = React.useState<{ loading: boolean; data?: PrDetailReply; error?: string }>({ loading: true });
  const [workItems, setWorkItems] = React.useState<{ items?: WorkItem[]; error?: string }>({});
  const [overlap, setOverlap] = React.useState<{ loading: boolean; data?: PrOverlapReply; error?: string }>({ loading: false });
  const [analysis, setAnalysis] = React.useState<{ loading: boolean; data?: PrAnalysisReply; error?: string }>({ loading: false });
  const [diffState, setDiffState] = React.useState<{ loading: boolean; data?: PrDiffReply; error?: string }>({ loading: false });
  const [explainPreview, setExplainPreview] = React.useState<{ loading: boolean; data?: PrExplainPreviewReply; error?: string }>({ loading: false });
  const [aiExplain, setAiExplain] = React.useState<AiExplainState>({ loading: false });
  const [issueFilter, setIssueFilter] = React.useState<IssueSeverityFilter>("all");

  // Escape navigates back to the PR list unless the user is typing in an input or filter
  React.useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      onBack();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onBack]);

  const baseApi = `/api/pulls/${encodeURIComponent(seedPull.repoId)}/${seedPull.number}`;

  React.useEffect(() => {
    let cancel = false;
    setDetail({ loading: true });
    setOverlap({ loading: true });
    setAnalysis({ loading: true });
    setExplainPreview({ loading: true });
    setAiExplain({ loading: false });

    const refreshQs = reloadNonce > 0 ? "?refresh=1" : "";
    apiGet<PrDetailReply>(`${baseApi}/detail${refreshQs}`).then((r) => {
      if (cancel) return;
      if (!r.ok || !r.data?.pull) setDetail({ loading: false, error: r.error || "Could not load PR details." });
      else setDetail({ loading: false, data: r.data });
    });

    apiGet<PrOverlapReply>(`${baseApi}/overlap`).then((r) => {
      if (cancel) return;
      if (!r.ok || !r.data) setOverlap({ loading: false, error: r.error || "Could not check overlapping PRs." });
      else setOverlap({ loading: false, data: r.data });
    });

    apiGet<PrAnalysisReply>(`${baseApi}/analysis`).then((r) => {
      if (cancel) return;
      if (!r.ok || !r.data?.report) setAnalysis({ loading: false, error: r.error || "Could not analyze PR issues." });
      else setAnalysis({ loading: false, data: r.data });
    });

    apiGet<PrExplainPreviewReply>(`${baseApi}/explain`).then((r) => {
      if (cancel) return;
      if (!r.ok || !r.data?.summary) setExplainPreview({ loading: false, error: r.error || "Could not build PR summary." });
      else setExplainPreview({ loading: false, data: r.data });
    });

    if (seedPull.host === "azure-devops") {
      setWorkItems({});
      apiGet<{ items?: WorkItem[] }>(`${baseApi}/workitems`).then((r) => {
        if (cancel) return;
        if (!r.ok || !Array.isArray(r.data?.items)) setWorkItems({ error: r.error || "Could not load work items." });
        else setWorkItems({ items: r.data.items });
      });
    }

    return () => {
      cancel = true;
    };
  }, [baseApi, seedPull.host, reloadNonce]);

  const loadDiff = React.useCallback(
    async (ignoreWs: boolean) => {
      setDiffState({ loading: true });
      const r = await apiGet<PrDiffReply>(`${baseApi}/diff${ignoreWs ? "?ignoreWhitespace=1" : ""}`);
      if (!r.ok || !r.data || !Array.isArray(r.data.files)) {
        setDiffState({ loading: false, error: r.error || "Could not load PR diff." });
      } else {
        setDiffState({ loading: false, data: r.data });
      }
    },
    [baseApi],
  );

  React.useEffect(() => {
    void loadDiff(hideWhitespace);
  }, [loadDiff, hideWhitespace, reloadNonce]);

  const handlePatchLoaded = React.useCallback((updated: DiffFile) => {
    setDiffState((prev) => {
      if (!prev.data) return prev;
      const files = prev.data.files.map((f) => (f.path === updated.path ? { ...f, ...updated } : f));
      const omitted = files.filter((f) => f.patch === null).length;
      return {
        ...prev,
        data: {
          ...prev.data,
          files,
          patchesOmittedCount: omitted,
        },
      };
    });
  }, []);

  async function requestAiExplain(confirmToken?: string) {
    setAiExplain((s) => ({ ...s, loading: true, error: undefined }));
    const r = await apiPost<{
      ai?: boolean;
      model?: string;
      text?: string;
      omitted?: string[];
      error?: string;
      confirm?: { token: string; what: string; where: string; sends: string };
    }>(`${baseApi}/explain`, confirmToken ? { confirmToken } : {});

    if (r.status === 409 && r.data?.confirm) {
      setAiExplain({ loading: false, confirm: r.data.confirm });
      return;
    }
    if (!r.ok || !r.data?.text) {
      setAiExplain({ loading: false, error: r.error || r.data?.error || "Could not run AI explanation." });
      return;
    }
    setAiExplain({
      loading: false,
      result: {
        model: r.data.model || "AI model",
        text: r.data.text,
        omitted: r.data.omitted ?? [],
      },
    });
  }

  const p = detail.data?.pull ?? seedPull;
  const externalUrl = safeUrl(p.url);
  const blockerCount = analysis.data?.report.findings.filter((f) => f.severity === "blocker").length ?? 0;
  const riskCount = analysis.data?.report.findings.filter((f) => f.severity === "risk").length ?? 0;
  const totalIssues = analysis.data?.report.findings.length ?? 0;

  async function copyUrl() {
    if (!externalUrl) return;
    try {
      await navigator.clipboard.writeText(externalUrl);
      toast.success("Link copied");
    } catch {
      toast.error("Could not copy");
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-[1520px] min-w-0 flex-col gap-6 p-4 md:p-6">
      {/* Top full-page header with Back button */}
      <div className="mb-5 grid gap-3 border-b pb-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onBack}>
            <ArrowLeft className="size-4" aria-hidden="true" />
            <span>Back to list</span>
          </Button>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setReloadNonce((n) => n + 1)}>
              <RefreshCw className={`size-3.5 ${detail.loading ? "animate-spin" : ""}`} aria-hidden="true" />
              <span>Refresh</span>
            </Button>
            {externalUrl && (
              <>
                <Button type="button" variant="outline" size="sm" onClick={() => void openExternal(externalUrl)}>
                  <ExternalLink className="size-3.5" aria-hidden="true" />
                  <span>Open in browser</span>
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => void copyUrl()}>
                  <Copy className="size-3.5" aria-hidden="true" />
                  <span>Copy link</span>
                </Button>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-start gap-3">
          <StateIcon pull={p} />
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-semibold tracking-tight break-words">{p.title}</h1>
              <Badge variant="outline" className="font-mono text-xs">
                {p.repoId} #{p.number}
              </Badge>
              {p.draft && <Badge variant="secondary">Draft</Badge>}
            </div>
            <p className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
              <span>{p.author}</span>
              <span className="inline-flex items-center gap-1 font-mono">
                <GitBranch className="size-3" aria-hidden="true" />
                {p.sourceBranch} → {p.targetBranch}
              </span>
              <span>created {ago(p.createdAt)}</span>
              {detail.data?.pull.lastUpdate && <span>updated {ago(detail.data.pull.lastUpdate)}</span>}
            </p>
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              {detail.data ? (
                <>
                  <ConflictBadge state={detail.data.conflict.state} />
                  {detail.data.checks.available && <ChecksBadge state={detail.data.checks.value.state} />}
                  {detail.data.reviewers.available && <ReviewBadge state={detail.data.reviewers.value.review} />}
                </>
              ) : detail.loading ? (
                <Badge variant="outline" className="gap-1 text-[11px]">
                  <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                  Loading status...
                </Badge>
              ) : null}
              {diffState.data && (
                <Badge variant="outline" className="font-mono text-[11px]">
                  {diffState.data.totalFiles ?? diffState.data.files.length} files (+{diffState.data.additions}/-{diffState.data.deletions})
                </Badge>
              )}
              {totalIssues > 0 && (
                <Badge variant={blockerCount > 0 ? "destructive" : "secondary"} className="text-[11px]">
                  {totalIssues} issue{totalIssues === 1 ? "" : "s"} found
                </Badge>
              )}
            </div>
          </div>
        </div>
      </div>

      {detail.error && (
        <div role="alert" className="border-destructive/50 bg-destructive/10 mb-4 rounded-2xl border p-3.5 text-sm">
          {detail.error}
        </div>
      )}

      <Tabs value={tab} onValueChange={(v) => setTab(v as DetailTab)} className="grid gap-4">
        <TabsList className="h-auto! w-fit max-w-full flex-wrap justify-start gap-1">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="conflicts">
            Conflicts &amp; checks
            {detail.data?.conflict.state === "conflicts" ? " (!)" : ""}
          </TabsTrigger>
          <TabsTrigger value="issues">
            Issues ({analysis.loading ? "…" : totalIssues})
            {analysis.data?.report.status === "partial" ? " · partial" : ""}
          </TabsTrigger>
          <TabsTrigger value="changes">
            Changes ({diffState.data ? (diffState.data.totalFiles ?? diffState.data.files.length) : "…"})
          </TabsTrigger>
        </TabsList>

        {/* TAB 1: OVERVIEW */}
        <TabsContent value="overview" className="grid gap-4">
          {/* Explain this PR */}
          <Card>
            <CardHeader className="pb-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-sm">Explain this PR</CardTitle>
                  <CardDescription className="text-xs">
                    Offline deterministic summary first. AI runs only when you click and confirm; secrets are blocked.
                  </CardDescription>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={aiExplain.loading || explainPreview.loading}
                  onClick={() => void requestAiExplain()}
                >
                  {aiExplain.loading ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
                  <span>Explain with AI (advisory)</span>
                </Button>
              </div>
            </CardHeader>
            <CardContent className="grid gap-3 text-xs">
              {explainPreview.loading && <p className="text-muted-foreground">Building deterministic summary...</p>}
              {explainPreview.error && <p className="text-destructive">{explainPreview.error}</p>}
              {explainPreview.data && (
                <div className="grid gap-2.5">
                  <p className="text-sm leading-relaxed">{explainPreview.data.summary.summaryText}</p>
                  {explainPreview.data.summary.areas.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {explainPreview.data.summary.areas.slice(0, 8).map((a) => (
                        <Badge key={a.area} variant="secondary" className="font-mono text-[11px]">
                          {a.area}: {a.files}f (+{a.additions}/-{a.deletions})
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Confirmation step before sending anything to an AI model */}
              {aiExplain.confirm && (
                <div className="border-amber-500/40 bg-amber-500/10 grid gap-2.5 rounded-xl border p-3">
                  <p className="font-medium text-foreground">Confirm sending masked PR data to AI</p>
                  <p className="text-muted-foreground">Destination: {aiExplain.confirm.where}</p>
                  <pre className="bg-background/80 max-h-40 overflow-auto rounded-lg border p-2 font-mono text-[11px] whitespace-pre-wrap">
                    {aiExplain.confirm.sends}
                  </pre>
                  {explainPreview.data && explainPreview.data.omitted.length > 0 && (
                    <p className="text-muted-foreground">
                      {explainPreview.data.omitted.length} file(s) omitted (withheld/size limits) and excluded from the prompt.
                    </p>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" onClick={() => void requestAiExplain(aiExplain.confirm!.token)} disabled={aiExplain.loading}>
                      Confirm &amp; Explain
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setAiExplain({ loading: false })}>
                      Cancel
                    </Button>
                  </div>
                </div>
              )}

              {aiExplain.error && (
                <div role="alert" className="border-destructive/50 bg-destructive/10 rounded-xl border p-3 text-xs">
                  {aiExplain.error}
                </div>
              )}

              {aiExplain.result && (
                <div className="bg-muted/30 grid gap-2 rounded-xl border p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="secondary">AI · Advisory only</Badge>
                    <span className="text-muted-foreground font-mono text-[11px]">Model: {aiExplain.result.model}</span>
                  </div>
                  <p className="text-sm leading-relaxed whitespace-pre-wrap break-words">{aiExplain.result.text}</p>
                </div>
              )}
            </CardContent>
          </Card>

          <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            {/* Description & commits */}
            <div className="grid gap-4">
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">Description</CardTitle>
                </CardHeader>
                <CardContent className="text-sm">
                  {detail.data?.pull.description ? (
                    <p className="leading-relaxed whitespace-pre-wrap break-words">{detail.data.pull.description}</p>
                  ) : (
                    <p className="text-muted-foreground text-xs">No description written on this pull request.</p>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="flex items-center gap-2 text-sm">
                    <GitCommitHorizontal className="size-4" aria-hidden="true" />
                    Commits timeline
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {!detail.data ? (
                    <p className="text-muted-foreground text-xs">Loading commits...</p>
                  ) : !detail.data.commits.available ? (
                    <p className="text-muted-foreground text-xs">Not available: {detail.data.commits.reason}</p>
                  ) : detail.data.commits.value.length === 0 ? (
                    <p className="text-muted-foreground text-xs">No commits listed.</p>
                  ) : (
                    <ul className="divide-y text-xs">
                      {detail.data.commits.value.map((c) => (
                        <li key={c.sha} className="flex items-start justify-between gap-3 py-2">
                          <div className="min-w-0 flex-1">
                            <p className="font-medium break-words">{c.message}</p>
                            <p className="text-muted-foreground mt-0.5">{c.author || "Unknown author"}</p>
                          </div>
                          <div className="text-muted-foreground shrink-0 text-right font-mono">
                            <span className="block">{c.sha.slice(0, 7)}</span>
                            {c.date && <span className="font-sans text-[11px]">{ago(c.date)}</span>}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>
            </div>

            {/* Metadata, Reviewers & Work items */}
            <div className="grid content-start gap-4">
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">Pull request details</CardTitle>
                </CardHeader>
                <CardContent>
                  <dl className="divide-y text-xs">
                    {[
                      ["State", p.draft && p.state === "open" ? "open (draft)" : p.state],
                      ["Author", p.author || "—"],
                      ["Source", p.sourceBranch],
                      ["Target", p.targetBranch],
                      ["Created", when(p.createdAt)],
                      ["Last update", when(detail.data?.pull.lastUpdate ?? p.updatedAt)],
                      ["Host", p.host],
                      ["Labels", p.labels.join(", ") || "—"],
                    ].map(([k, v]) => (
                      <div key={k} className="grid grid-cols-[6rem_minmax(0,1fr)] gap-2 py-2">
                        <dt className="text-muted-foreground">{k}</dt>
                        <dd className="break-words">{v}</dd>
                      </div>
                    ))}
                  </dl>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="flex items-center gap-2 text-sm">
                    <Users className="size-4" aria-hidden="true" />
                    Reviewers
                  </CardTitle>
                </CardHeader>
                <CardContent className="text-xs">
                  {!detail.data ? (
                    <p className="text-muted-foreground">Loading reviewers...</p>
                  ) : !detail.data.reviewers.available ? (
                    <p className="text-muted-foreground">Not available: {detail.data.reviewers.reason}</p>
                  ) : detail.data.reviewers.value.items.length === 0 ? (
                    <p className="text-muted-foreground">No reviewers assigned yet.</p>
                  ) : (
                    <ul className="divide-y">
                      {detail.data.reviewers.value.items.map((r) => (
                        <li key={r.name} className="flex items-center justify-between gap-2 py-2">
                          <span className="min-w-0 truncate">
                            {r.name}
                            {r.required ? " (required)" : ""}
                          </span>
                          <Badge
                            variant={r.state === "changes-requested" ? "destructive" : r.state === "approved" ? "secondary" : "outline"}
                            className="shrink-0 text-[11px]"
                          >
                            {r.state}
                          </Badge>
                        </li>
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>

              {seedPull.host === "azure-devops" && (
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm">Linked work items</CardTitle>
                  </CardHeader>
                  <CardContent className="text-xs">
                    {!workItems.items && !workItems.error && <p className="text-muted-foreground">Loading linked work items...</p>}
                    {workItems.error && <p className="text-destructive break-words">{workItems.error}</p>}
                    {workItems.items?.length === 0 && <p className="text-muted-foreground">No work items linked.</p>}
                    {workItems.items && workItems.items.length > 0 && (
                      <ul className="divide-y">
                        {workItems.items.map((w) => {
                          const wUrl = safeUrl(w.url);
                          return (
                            <li key={w.id} className="flex items-start justify-between gap-2 py-2">
                              <div className="min-w-0 flex-1">
                                <p className="font-medium break-words">{w.title}</p>
                                <p className="text-muted-foreground">
                                  #{w.id} · {w.type} · {w.state}
                                </p>
                              </div>
                              {wUrl && (
                                <Button variant="ghost" size="icon" className="size-7 shrink-0" onClick={() => void openExternal(wUrl)}>
                                  <ExternalLink className="size-3.5" />
                                </Button>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </CardContent>
                </Card>
              )}
            </div>
          </div>
        </TabsContent>

        {/* TAB 2: CONFLICTS & CHECKS */}
        <TabsContent value="conflicts" className="grid gap-4">
          <div className="grid gap-4 lg:grid-cols-2">
            {/* Merge Conflict Status */}
            <Card>
              <CardHeader className="pb-2">
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="flex items-center gap-2 text-sm">
                    <GitMerge className="size-4" aria-hidden="true" />
                    Merge conflict status
                  </CardTitle>
                  {detail.data && <ConflictBadge state={detail.data.conflict.state} />}
                </div>
              </CardHeader>
              <CardContent className="grid gap-3 text-xs">
                {detail.data ? (
                  <>
                    <p className="text-sm">{detail.data.conflict.note}</p>
                    <p className="text-muted-foreground">
                      Host reported: <code className="font-mono">{detail.data.conflict.hostValue || "(missing)"}</code>
                      {detail.data.conflict.computedAt ? ` · at ${when(detail.data.conflict.computedAt)}` : ""}
                    </p>
                    <div className="border-t pt-2.5">
                      <p className="mb-1.5 font-medium">Conflicting files (host)</p>
                      {!detail.data.conflictFiles.available ? (
                        <p className="text-muted-foreground">Not available: {detail.data.conflictFiles.reason}</p>
                      ) : detail.data.conflictFiles.value.length === 0 ? (
                        <p className="text-muted-foreground">No conflicting files listed by the host.</p>
                      ) : (
                        <ul className="grid gap-1 font-mono">
                          {detail.data.conflictFiles.value.map((cf) => (
                            <li key={cf.path} className="flex items-center justify-between gap-2">
                              <span className="break-all">{cf.path}</span>
                              <Badge variant="destructive" className="text-[10px]">
                                {cf.conflictType}
                              </Badge>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </>
                ) : (
                  <p className="text-muted-foreground">Loading conflict details...</p>
                )}
              </CardContent>
            </Card>

            {/* Local Fork & Open PR Overlap */}
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-sm">
                  <ShieldAlert className="size-4" aria-hidden="true" />
                  Possible overlap &amp; concurrent PRs
                </CardTitle>
                <CardDescription className="text-xs">
                  Local read-only git checks and other open pull requests touching the same files.
                </CardDescription>
              </CardHeader>
              <CardContent className="grid gap-3 text-xs">
                <div>
                  <p className="mb-1 font-medium">Changed on both sides since fork (possible conflict only)</p>
                  {!detail.data ? (
                    <p className="text-muted-foreground">Checking local repository...</p>
                  ) : !detail.data.bothSides.available ? (
                    <p className="text-muted-foreground">Not available: {detail.data.bothSides.reason}</p>
                  ) : detail.data.bothSides.value.length === 0 ? (
                    <p className="text-muted-foreground">No overlapping paths changed on both local branches.</p>
                  ) : (
                    <ul className="grid gap-1 font-mono">
                      {detail.data.bothSides.value.map((f) => (
                        <li key={f} className="break-all text-amber-500">
                          {f}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="border-t pt-2.5">
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <p className="font-medium">Other open PRs touching the same files</p>
                    {overlap.data && (
                      <Badge variant="outline" className="text-[10px]">
                        {overlap.data.complete ? "complete" : `partial (${overlap.data.checked} checked)`}
                      </Badge>
                    )}
                  </div>
                  {overlap.loading ? (
                    <p className="text-muted-foreground">Checking open PRs...</p>
                  ) : overlap.error ? (
                    <p className="text-destructive">{overlap.error}</p>
                  ) : overlap.data ? (
                    overlap.data.matches.length === 0 ? (
                      <p className="text-muted-foreground">
                        No shared files found across the {overlap.data.checked} checked PR(s)
                        {overlap.data.notChecked > 0 ? ` (${overlap.data.notChecked} not checked due to cap)` : ""}.
                      </p>
                    ) : (
                      <ul className="divide-y">
                        {overlap.data.matches.map((m) => (
                          <li key={m.number} className="py-1.5">
                            <p className="font-medium">
                              #{m.number} · {m.title}
                            </p>
                            <p className="text-muted-foreground font-mono text-[11px] break-all">
                              Shared ({m.sharedFiles.length}): {m.sharedFiles.slice(0, 5).join(", ")}
                              {m.sharedFiles.length > 5 ? "…" : ""}
                            </p>
                          </li>
                        ))}
                      </ul>
                    )
                  ) : null}
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Checks & Threads */}
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader className="pb-2">
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="text-sm">Build &amp; policy checks</CardTitle>
                  {detail.data?.checks.available && <ChecksBadge state={detail.data.checks.value.state} />}
                </div>
              </CardHeader>
              <CardContent className="grid gap-3 text-xs">
                {!detail.data ? (
                  <p className="text-muted-foreground">Loading checks...</p>
                ) : !detail.data.checks.available ? (
                  <p className="text-muted-foreground">Not available: {detail.data.checks.reason}</p>
                ) : (
                  <>
                    {detail.data.checks.value.sources.some((s) => !s.ok) && (
                      <div className="border-amber-500/40 bg-amber-500/10 rounded-xl border p-2.5">
                        {detail.data.checks.value.sources
                          .filter((s) => !s.ok)
                          .map((s) => (
                            <p key={s.name}>
                              <strong>{s.name}:</strong> {s.reason || "Could not read"}
                            </p>
                          ))}
                      </div>
                    )}
                    {detail.data.checks.value.items.length === 0 ? (
                      <p className="text-muted-foreground">No check runs or policies reported.</p>
                    ) : (
                      <ul className="divide-y">
                        {detail.data.checks.value.items.map((item, idx) => (
                          <li key={`${item.name}-${idx}`} className="flex items-center justify-between gap-2 py-2">
                            <span className="truncate font-medium">{item.name}</span>
                            <Badge
                              variant={item.result === "failed" ? "destructive" : item.result === "passed" ? "secondary" : "outline"}
                              className="shrink-0 text-[11px]"
                            >
                              {item.result}
                            </Badge>
                          </li>
                        ))}
                      </ul>
                    )}
                  </>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-sm">
                  <MessageSquare className="size-4" aria-hidden="true" />
                  Unresolved review threads
                </CardTitle>
              </CardHeader>
              <CardContent className="text-xs">
                {!detail.data ? (
                  <p className="text-muted-foreground">Loading review threads...</p>
                ) : !detail.data.threads.available ? (
                  <p className="text-muted-foreground">Not available: {detail.data.threads.reason}</p>
                ) : detail.data.threads.value.length === 0 ? (
                  <p className="text-muted-foreground">No active unresolved review comments.</p>
                ) : (
                  <ul className="divide-y">
                    {detail.data.threads.value.map((t) => (
                      <li key={t.id} className="grid gap-1 py-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium">{t.author}</span>
                          {t.file && (
                            <span className="text-muted-foreground font-mono text-[11px]">
                              {t.file}
                              {t.line ? `:${t.line}` : ""}
                            </span>
                          )}
                        </div>
                        <p className="text-muted-foreground whitespace-pre-wrap break-words">{t.text}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {/* TAB 3: ISSUES */}
        <TabsContent value="issues" className="grid gap-4">
          {analysis.loading ? (
            <div className="text-muted-foreground flex items-center gap-2 rounded-2xl border p-6 text-sm">
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              <span>Running offline rules and secret detectors on changed lines...</span>
            </div>
          ) : analysis.error ? (
            <div role="alert" className="border-destructive/50 bg-destructive/10 rounded-2xl border p-4 text-sm">
              {analysis.error}
            </div>
          ) : analysis.data ? (
            <>
              <div
                className={`flex flex-wrap items-start gap-2.5 rounded-2xl border p-3.5 text-xs ${
                  analysis.data.report.status === "partial"
                    ? "border-amber-500/40 bg-amber-500/10"
                    : "border-emerald-500/30 bg-emerald-500/10"
                }`}
              >
                {analysis.data.report.status === "partial" ? (
                  <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-500" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-500" aria-hidden="true" />
                )}
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="font-medium text-foreground">
                    {analysis.data.report.status === "partial"
                      ? "Partial offline check — not every changed file or line was read."
                      : "Complete offline check of changed added lines and file signals."}
                  </p>
                  {analysis.data.report.partialReasons.length > 0 && (
                    <ul className="text-muted-foreground list-disc pl-4">
                      {analysis.data.report.partialReasons.map((r) => (
                        <li key={r}>{r}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      ["all", `All (${totalIssues})`],
                      ["blocker", `Blockers (${blockerCount})`],
                      ["risk", `Risks (${riskCount})`],
                      [
                        "suggestion",
                        `Suggestions (${analysis.data.report.findings.filter((f) => f.severity === "suggestion").length})`,
                      ],
                    ] as const
                  ).map(([id, label]) => (
                    <Button
                      key={id}
                      type="button"
                      size="xs"
                      variant={issueFilter === id ? "default" : "outline"}
                      onClick={() => setIssueFilter(id)}
                    >
                      {label}
                    </Button>
                  ))}
                </div>
              </div>

              {analysis.data.report.findings.filter((f) => issueFilter === "all" || f.severity === issueFilter).length === 0 ? (
                <Card>
                  <CardContent className="p-6 text-center text-sm">
                    <p className="font-medium">No issues found by these checks.</p>
                    <p className="text-muted-foreground mt-1 text-xs">
                      This does not guarantee the change is bug-free or safe; review the diff and test results directly.
                    </p>
                  </CardContent>
                </Card>
              ) : (
                <ul className="divide-y overflow-hidden rounded-2xl border">
                  {analysis.data.report.findings
                    .filter((f) => issueFilter === "all" || f.severity === issueFilter)
                    .map((iss, idx) => (
                      <li key={`${iss.rule}-${iss.file ?? "pr"}-${idx}`} className="flex flex-wrap items-start justify-between gap-3 p-3.5 text-xs">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant={iss.severity === "blocker" ? "destructive" : iss.severity === "risk" ? "secondary" : "outline"}>
                              {iss.severity}
                            </Badge>
                            <code className="font-mono text-[11px] font-medium">{iss.rule}</code>
                            <Badge variant="outline" className="text-[10px]">
                              {iss.kind}
                            </Badge>
                          </div>
                          <p className="text-sm break-words">{iss.why}</p>
                        </div>
                        {iss.file && (
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            className="shrink-0 font-mono"
                            onClick={() => {
                              setFocusFile(iss.file);
                              setTab("changes");
                            }}
                          >
                            {iss.file}
                            {iss.line !== null ? `:${iss.line}` : ""}
                          </Button>
                        )}
                      </li>
                    ))}
                </ul>
              )}

              <div className="grid gap-4 md:grid-cols-2">
                <Card size="sm">
                  <CardHeader className="pb-2">
                    <CardTitle className="text-xs">What was checked</CardTitle>
                  </CardHeader>
                  <CardContent className="text-muted-foreground text-xs">
                    <ul className="list-disc space-y-1 pl-4">
                      {analysis.data.report.checks.map((c) => (
                        <li key={c}>{c}</li>
                      ))}
                    </ul>
                  </CardContent>
                </Card>
                <Card size="sm">
                  <CardHeader className="pb-2">
                    <CardTitle className="text-xs">What was NOT run</CardTitle>
                  </CardHeader>
                  <CardContent className="text-muted-foreground text-xs">
                    <ul className="list-disc space-y-1 pl-4">
                      {analysis.data.report.notRun.map((c) => (
                        <li key={c}>{c}</li>
                      ))}
                    </ul>
                  </CardContent>
                </Card>
              </div>
            </>
          ) : null}
        </TabsContent>

        {/* TAB 4: CHANGES */}
        <TabsContent value="changes">
          {diffState.error ? (
            <div role="alert" className="border-destructive/50 bg-destructive/10 rounded-2xl border p-4 text-sm">
              {diffState.error}
            </div>
          ) : (
            <PrChangesPanel
              repoId={seedPull.repoId}
              prNumber={seedPull.number}
              diff={diffState.data ?? null}
              fileRisks={analysis.data?.report.files}
              issues={analysis.data?.report.findings}
              focusFile={focusFile}
              onPatchLoaded={handlePatchLoaded}
              onRefresh={(ws) => void loadDiff(ws)}
            />
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
