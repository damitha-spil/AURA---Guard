// Wide interactive Changes workbench for Pull Request detail pages.
// Puts the risk-ordered file list / folder tree in its own side column beside the diff on wide screens
// and stacks cleanly at narrow widths (800px). Supports on-demand per-file diff fetching for huge PRs.

import * as React from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  FileDiff,
  FolderTree,
  List,
  Loader2,
  Search,
} from "lucide-react";
import { toast } from "sonner";
import { DiffFileTree } from "@/components/app/diff-tree";
import { Counts } from "@/components/app/diff-view";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiGet } from "@/lib/api";
import { parsePatch, splitRows, type DiffLine } from "@/lib/diff";
import { updateDiffPrefs, useDiffPrefs } from "@/lib/diff-prefs";
import { useViewedMarks, viewedMark } from "@/lib/diff-review";
import type { PrFileRisk, PrIssue } from "@/lib/pulls";
import type { DiffFile, RepoDiff } from "@/lib/repos";
import { cn } from "@/lib/utils";

const LINE_CAP = 2000;
const FILE_PAGE_SIZE = 80;
const SPLIT_MIN_WIDTH = 640;

export type PrDiffReply = RepoDiff & {
  source: "local" | "github-api" | "azure-api";
  sourceNote: string;
  totalFiles?: number;
  patchesOmittedCount?: number;
  omittedReason?: string | null;
};

type FileFilter = "all" | "issues" | "unviewed" | "on-demand";
type FileSort = "risk" | "path";

const tint = (l: DiffLine | null) =>
  l?.kind === "add"
    ? "diff-add-line"
    : l?.kind === "del"
      ? "diff-del-line"
      : l?.kind === "hunk"
        ? "bg-muted text-muted-foreground"
        : l?.kind === "meta"
          ? "text-muted-foreground"
          : "";

const Num = ({ n }: { n: number | null }) => (
  <span className="text-muted-foreground w-10 shrink-0 pr-2 text-right select-none">{n ?? ""}</span>
);

function Cell({ line, side }: { line: DiffLine | null; side: "old" | "new" }) {
  return (
    <div className={cn("flex min-w-0", tint(line), !line && "bg-muted/40")}>
      <Num n={line ? (side === "old" ? line.oldNo : line.newNo) : null} />
      <code className="min-w-0 flex-1">{line?.text || " "}</code>
    </div>
  );
}

function Patch({ patch, split }: { patch: string; split: boolean }) {
  const lines = React.useMemo(() => parsePatch(patch), [patch]);
  const [all, setAll] = React.useState(false);
  React.useEffect(() => setAll(false), [patch]);
  const shown = all ? lines : lines.slice(0, LINE_CAP);

  return (
    <>
      <pre className="diff-scroll overflow-x-auto py-1 font-mono text-xs">
        {split ? (
          <div className="break-all whitespace-pre-wrap">
            {splitRows(shown).map((r, i) =>
              "full" in r ? (
                <div key={i} className={cn("px-2", tint(r.full))}>
                  <code>{r.full.text}</code>
                </div>
              ) : (
                <div key={i} className="grid grid-cols-2 divide-x">
                  <Cell line={r.left} side="old" />
                  <Cell line={r.right} side="new" />
                </div>
              ),
            )}
          </div>
        ) : (
          <div className="diff-lines">
            {shown.map((l, i) => (
              <div key={i} className={cn("flex", tint(l))}>
                <Num n={l.oldNo} />
                <Num n={l.newNo} />
                <code className="min-w-0 flex-1 pr-2">{l.text || " "}</code>
              </div>
            ))}
          </div>
        )}
      </pre>
      {shown.length < lines.length && (
        <div className="border-t p-2">
          <Button variant="ghost" size="sm" onClick={() => setAll(true)}>
            Show all {lines.length} lines
          </Button>
        </div>
      )}
    </>
  );
}

function canLoadOnDemand(f: DiffFile): boolean {
  if (f.patch !== null || !f.withheld || typeof f.withheld !== "string") return false;
  const w = f.withheld.toLowerCase();
  // Never offer on-demand bypass for secret files or binary files
  if (w.includes("secret") || w.includes("binary")) return false;
  return (
    w.includes("too large") ||
    w.includes("too many files") ||
    w.includes("left out")
  );
}

function areaOf(path: string): string {
  const parts = path.split("/").filter(Boolean);
  if (parts.length <= 1) return "(root)";
  return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : parts[0]!;
}

export function PrChangesPanel({
  repoId,
  prNumber,
  diff,
  fileRisks,
  issues,
  focusFile,
  onPatchLoaded,
  onRefresh,
}: {
  repoId: string;
  prNumber: number;
  diff: PrDiffReply | null;
  fileRisks?: PrFileRisk[];
  issues?: PrIssue[];
  focusFile?: string | null;
  onPatchLoaded?: (updated: DiffFile) => void;
  onRefresh: (ignoreWhitespace: boolean) => void;
}) {
  const prefs = useDiffPrefs();
  const marks = useViewedMarks();
  const paneRef = React.useRef<HTMLDivElement>(null);
  const [paneWide, setPaneWide] = React.useState(true);

  const [filterQuery, setFilterQuery] = React.useState("");
  const [fileFilter, setFileFilter] = React.useState<FileFilter>("all");
  const [fileSort, setFileSort] = React.useState<FileSort>("risk");
  const [selectedPath, setSelectedPath] = React.useState<string>("");
  const [visibleLimit, setVisibleLimit] = React.useState(FILE_PAGE_SIZE);
  const [loadingPath, setLoadingPath] = React.useState<string | null>(null);
  const [loadError, setLoadError] = React.useState("");
  const [showAreas, setShowAreas] = React.useState(false);

  React.useEffect(() => {
    const el = paneRef.current;
    if (!el) return;
    const obs = new ResizeObserver(([entry]) => {
      if (entry) setPaneWide(entry.contentRect.width >= SPLIT_MIN_WIDTH);
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  const riskByPath = React.useMemo(() => {
    const m = new Map<string, PrFileRisk>();
    for (const r of fileRisks ?? []) m.set(r.path, r);
    return m;
  }, [fileRisks]);

  const issuesByPath = React.useMemo(() => {
    const m = new Map<string, PrIssue[]>();
    for (const issue of issues ?? []) {
      if (!issue.file) continue;
      const list = m.get(issue.file) ?? [];
      list.push(issue);
      m.set(issue.file, list);
    }
    return m;
  }, [issues]);

  const sortedFiles = React.useMemo(() => {
    const list = [...(diff?.files ?? [])];
    if (fileSort === "risk") {
      list.sort((a, b) => {
        const ra = riskByPath.get(a.path)?.risk ?? 0;
        const rb = riskByPath.get(b.path)?.risk ?? 0;
        if (rb !== ra) return rb - ra;
        return a.path.localeCompare(b.path);
      });
    } else {
      list.sort((a, b) => a.path.localeCompare(b.path));
    }
    return list;
  }, [diff?.files, fileSort, riskByPath]);

  const isViewed = React.useCallback(
    (f: DiffFile) => {
      const m = viewedMark(f);
      return m !== null && marks.has(m);
    },
    [marks],
  );

  const filteredFiles = React.useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    return sortedFiles.filter((f) => {
      if (q && !f.path.toLowerCase().includes(q)) return false;
      if (fileFilter === "issues" && !(issuesByPath.get(f.path)?.length)) return false;
      if (fileFilter === "unviewed" && isViewed(f)) return false;
      if (fileFilter === "on-demand" && !canLoadOnDemand(f)) return false;
      return true;
    });
  }, [sortedFiles, filterQuery, fileFilter, issuesByPath, isViewed]);

  React.useEffect(() => {
    if (focusFile) {
      setSelectedPath(focusFile);
      setFilterQuery("");
      setFileFilter("all");
      return;
    }
    if (!selectedPath && sortedFiles.length > 0) {
      setSelectedPath(sortedFiles[0]!.path);
    } else if (selectedPath && diff && !diff.files.some((f) => f.path === selectedPath) && sortedFiles.length > 0) {
      setSelectedPath(sortedFiles[0]!.path);
    }
  }, [focusFile, selectedPath, sortedFiles, diff]);

  const areaSummary = React.useMemo(() => {
    const map = new Map<string, { area: string; files: number; additions: number; deletions: number }>();
    for (const f of diff?.files ?? []) {
      const a = areaOf(f.path);
      const cur = map.get(a) ?? { area: a, files: 0, additions: 0, deletions: 0 };
      cur.files += 1;
      cur.additions += f.additions ?? 0;
      cur.deletions += f.deletions ?? 0;
      map.set(a, cur);
    }
    return [...map.values()].sort((x, y) => y.files - x.files || (y.additions + y.deletions) - (x.additions + x.deletions));
  }, [diff?.files]);

  const selectedFile = React.useMemo(
    () => (diff?.files ?? []).find((f) => f.path === selectedPath) ?? null,
    [diff?.files, selectedPath],
  );

  const handleFetchSingleFile = React.useCallback(
    async (filePath: string) => {
      setLoadingPath(filePath);
      setLoadError("");
      const qs = new URLSearchParams({ path: filePath });
      if (prefs.hideWhitespace) qs.set("ignoreWhitespace", "1");
      const r = await apiGet<{ file?: DiffFile; error?: string }>(
        `/api/pulls/${encodeURIComponent(repoId)}/${prNumber}/file?${qs.toString()}`,
      );
      setLoadingPath(null);
      if (!r.ok || !r.data?.file) {
        setLoadError(r.error || "Could not load file diff on demand.");
        return;
      }
      onPatchLoaded?.(r.data.file);
    },
    [repoId, prNumber, prefs.hideWhitespace, onPatchLoaded],
  );

  function selectAndMaybeLoad(path: string) {
    setSelectedPath(path);
    setLoadError("");
    const file = (diff?.files ?? []).find((f) => f.path === path);
    if (file && canLoadOnDemand(file)) {
      void handleFetchSingleFile(path);
    }
  }

  async function copyPath(p: string) {
    try {
      await navigator.clipboard.writeText(p);
      toast.success("Path copied");
    } catch {
      toast.error("Could not copy path");
    }
  }

  if (!diff) {
    return (
      <div className="text-muted-foreground flex items-center gap-2 rounded-2xl border p-6 text-sm">
        <Loader2 className="size-4 animate-spin" aria-hidden="true" />
        <span>Loading pull request changes...</span>
      </div>
    );
  }

  const omittedCount = diff.patchesOmittedCount ?? diff.files.filter((f) => f.patch === null).length;
  const totalCount = diff.totalFiles ?? diff.files.length;
  const shownList = filteredFiles.slice(0, visibleLimit);
  const viewedCount = diff.files.filter(isViewed).length;
  const selectedIssues = selectedFile ? (issuesByPath.get(selectedFile.path) ?? []) : [];
  const selectedMark = selectedFile ? viewedMark(selectedFile) : null;
  const selectedViewed = selectedMark !== null && marks.has(selectedMark);
  const split = prefs.layout === "split" && paneWide;

  return (
    <div data-diff-colors={prefs.colors} className="grid min-w-0 gap-3">
      {/* Top summary & controls */}
      <div className="bg-muted/30 flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-3 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm font-medium">
            {totalCount} changed file{totalCount === 1 ? "" : "s"}
          </span>
          <Counts additions={diff.additions} deletions={diff.deletions} />
          <span className="text-muted-foreground">
            {viewedCount}/{diff.files.length} viewed
          </span>
          <Badge variant="outline" className="text-[11px]">
            Source: {diff.source === "local" ? "local repo" : diff.source === "github-api" ? "GitHub API" : "Azure DevOps API"}
          </Badge>
          <Button type="button" variant="ghost" size="xs" onClick={() => setShowAreas((v) => !v)}>
            {showAreas ? "Hide areas" : `Areas (${areaSummary.length})`}
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div role="group" aria-label="Diff layout" className="bg-muted flex gap-0.5 rounded-xl p-[3px]">
            {(["stacked", "split"] as const).map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={prefs.layout === v}
                onClick={() => updateDiffPrefs({ layout: v })}
                className={cn(
                  "rounded-lg px-2 py-0.5 text-xs font-medium",
                  prefs.layout === v ? "bg-background shadow-xs" : "text-muted-foreground",
                )}
              >
                {v === "stacked" ? "Stacked" : "Side by side"}
              </button>
            ))}
          </div>
          <Label className="flex cursor-pointer items-center gap-1.5 text-xs">
            <Checkbox
              checked={prefs.hideWhitespace}
              onCheckedChange={(v) => {
                const next = v === true;
                updateDiffPrefs({ hideWhitespace: next });
                onRefresh(next);
              }}
            />
            Hide whitespace
          </Label>
        </div>
      </div>

      {/* Explicit truncation / omitted files explanation */}
      {(diff.truncated || omittedCount > 0) && (
        <div role="status" className="border-amber-500/40 bg-amber-500/10 flex flex-wrap items-start gap-2 rounded-2xl border p-3 text-xs">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-500" aria-hidden="true" />
          <div className="min-w-0 flex-1 space-y-1">
            <p className="font-medium text-foreground">
              Some changes were not loaded inline ({omittedCount} of {totalCount} files without inline patches).
            </p>
            <p className="text-muted-foreground break-words">
              {diff.omittedReason || `${diff.sourceNote} Click any file in the list to load its diff on demand.`} Issue checks marked this PR as partial.
            </p>
          </div>
        </div>
      )}

      {/* Optional Area breakdown */}
      {showAreas && (
        <div className="grid gap-1.5 rounded-2xl border p-3 sm:grid-cols-2 lg:grid-cols-4">
          {areaSummary.slice(0, 16).map((a) => (
            <button
              key={a.area}
              type="button"
              onClick={() => setFilterQuery(a.area === "(root)" ? "" : a.area)}
              className="hover:bg-muted flex items-center justify-between gap-2 rounded-xl border px-2.5 py-1.5 text-left text-xs"
            >
              <span className="truncate font-mono">{a.area}</span>
              <span className="text-muted-foreground shrink-0 tabular-nums">
                {a.files}f · +{a.additions}/-{a.deletions}
              </span>
            </button>
          ))}
        </div>
      )}

      {/* Side-by-side layout on wide screens, stacked at <= 800px */}
      <div className="grid min-w-0 gap-4 lg:grid-cols-[320px_minmax(0,1fr)] xl:grid-cols-[360px_minmax(0,1fr)]">
        {/* Left navigator column */}
        <aside className="flex min-w-0 flex-col gap-2.5 rounded-2xl border p-3 lg:max-h-[75vh]">
          <div className="relative">
            <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2" />
            <Input
              value={filterQuery}
              onChange={(e) => {
                setFilterQuery(e.target.value);
                setVisibleLimit(FILE_PAGE_SIZE);
              }}
              placeholder="Filter files by path..."
              aria-label="Filter changed files"
              className="h-8 pl-8 text-xs"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex flex-wrap gap-1">
              {(
                [
                  ["all", "All"],
                  ["issues", "Issues"],
                  ["unviewed", "Unviewed"],
                  ["on-demand", "On demand"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setFileFilter(id)}
                  className={cn(
                    "rounded-lg border px-2 py-0.5 text-[11px]",
                    fileFilter === id ? "bg-primary text-primary-foreground border-primary" : "text-muted-foreground hover:bg-muted",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                title="Sort by risk or path"
                onClick={() => setFileSort((s) => (s === "risk" ? "path" : "risk"))}
                className="text-muted-foreground hover:bg-muted rounded-lg border px-2 py-0.5 text-[11px]"
              >
                {fileSort === "risk" ? "Risk order" : "A–Z"}
              </button>
              <button
                type="button"
                title={prefs.fileList === "tree" ? "Switch to flat list" : "Switch to folder tree"}
                onClick={() => updateDiffPrefs({ fileList: prefs.fileList === "tree" ? "list" : "tree" })}
                className="text-muted-foreground hover:bg-muted rounded-lg border p-1"
                aria-label="Toggle list or folder tree"
              >
                {prefs.fileList === "tree" ? <List className="size-3.5" /> : <FolderTree className="size-3.5" />}
              </button>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto pr-1">
            {filteredFiles.length === 0 ? (
              <p className="text-muted-foreground p-3 text-center text-xs">No files match the current filter.</p>
            ) : prefs.fileList === "tree" ? (
              <DiffFileTree
                files={filteredFiles}
                isViewed={(path) => {
                  const file = filteredFiles.find((x) => x.path === path);
                  return file ? isViewed(file) : false;
                }}
                onPick={(path) => selectAndMaybeLoad(path)}
              />
            ) : (
              <ul className="grid gap-1">
                {shownList.map((f) => {
                  const fileIssues = issuesByPath.get(f.path)?.length ?? 0;
                  const active = f.path === selectedPath;
                  const viewed = isViewed(f);
                  const onDemand = canLoadOnDemand(f);
                  return (
                    <li key={f.path}>
                      <button
                        type="button"
                        onClick={() => selectAndMaybeLoad(f.path)}
                        className={cn(
                          "hover:bg-muted flex w-full items-start gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition-colors",
                          active && "bg-muted font-medium ring-1 ring-border",
                        )}
                      >
                        <span className="text-muted-foreground mt-0.5 w-3 shrink-0 font-mono text-[10px] uppercase">
                          {f.status[0]}
                        </span>
                        <span className="min-w-0 flex-1 break-all font-mono">{f.path}</span>
                        <span className="flex shrink-0 items-center gap-1">
                          {fileIssues > 0 && (
                            <Badge variant="destructive" className="h-4 px-1 text-[10px]">
                              {fileIssues}
                            </Badge>
                          )}
                          {onDemand && (
                            <Badge variant="outline" className="h-4 px-1 text-[10px]">
                              lazy
                            </Badge>
                          )}
                          {viewed && <Check className="size-3.5 text-emerald-500" aria-label="Viewed" />}
                        </span>
                      </button>
                    </li>
                  );
                })}
                {filteredFiles.length > shownList.length && (
                  <li className="pt-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      className="w-full"
                      onClick={() => setVisibleLimit((n) => n + FILE_PAGE_SIZE)}
                    >
                      Show more ({filteredFiles.length - shownList.length} remaining)
                    </Button>
                  </li>
                )}
              </ul>
            )}
          </div>
        </aside>

        {/* Right active file diff pane */}
        <section ref={paneRef} aria-label="Selected file diff" className="min-w-0 overflow-hidden rounded-2xl border">
          {!selectedFile ? (
            <div className="text-muted-foreground flex flex-col items-center justify-center gap-2 p-10 text-center text-sm">
              <FileDiff className="size-6 opacity-60" />
              <p>Select a changed file from the list to inspect its diff.</p>
            </div>
          ) : (
            <div className="grid min-w-0">
              <div className="bg-muted/60 flex flex-wrap items-center justify-between gap-2 border-b px-3.5 py-2.5">
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <span className="min-w-0 break-all font-mono text-xs font-medium">{selectedFile.path}</span>
                  <Badge variant="outline" className="shrink-0 text-[11px]">
                    {selectedFile.status}
                  </Badge>
                  <Counts additions={selectedFile.additions} deletions={selectedFile.deletions} />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-7"
                    aria-label={`Copy path ${selectedFile.path}`}
                    onClick={() => void copyPath(selectedFile.path)}
                  >
                    <Copy className="size-3.5" />
                  </Button>
                  {selectedMark !== null && (
                    <Label className="flex cursor-pointer items-center gap-1.5 text-xs">
                      <Checkbox
                        checked={selectedViewed}
                        onCheckedChange={(v) => marks.set(selectedMark, v === true)}
                      />
                      Viewed
                    </Label>
                  )}
                </div>
              </div>

              {/* Per-file issue markers */}
              {selectedIssues.length > 0 && (
                <div className="border-destructive/30 bg-destructive/5 grid gap-1 border-b px-3.5 py-2.5">
                  {selectedIssues.map((iss, idx) => (
                    <div key={`${iss.rule}-${idx}`} className="flex flex-wrap items-baseline gap-2 text-xs">
                      <Badge
                        variant={iss.severity === "blocker" ? "destructive" : "secondary"}
                        className="text-[10px] uppercase"
                      >
                        {iss.severity}
                      </Badge>
                      <span className="font-mono text-[11px]">{iss.rule}</span>
                      {iss.line !== null && <span className="text-muted-foreground">line {iss.line}</span>}
                      <span className="text-foreground break-words">{iss.why}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* Diff content or on-demand loader */}
              {loadingPath === selectedFile.path ? (
                <div className="text-muted-foreground flex items-center gap-2 p-6 text-xs">
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                  <span>Loading diff for {selectedFile.path}...</span>
                </div>
              ) : selectedFile.withheld ? (
                <div className="grid gap-3 p-4 text-xs">
                  <p className="text-muted-foreground break-words">
                    {typeof selectedFile.withheld === "string"
                      ? selectedFile.withheld
                      : "The content of this file is withheld."}
                  </p>
                  {loadError && (
                    <p role="alert" className="text-destructive break-words">
                      {loadError}
                    </p>
                  )}
                  {canLoadOnDemand(selectedFile) && (
                    <div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => void handleFetchSingleFile(selectedFile.path)}
                      >
                        <Download className="size-3.5" aria-hidden="true" />
                        Load diff for this file
                      </Button>
                    </div>
                  )}
                </div>
              ) : selectedFile.patch ? (
                <Patch patch={selectedFile.patch} split={split} />
              ) : (
                <p className="text-muted-foreground p-4 text-xs">No text changes to show for this file.</p>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
