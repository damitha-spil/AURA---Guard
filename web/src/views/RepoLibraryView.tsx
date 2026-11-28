import * as React from "react";
import {
  ArrowLeftRight,
  BookOpen,
  Code2,
  Download,
  FileCode2,
  FileText,
  FolderGit2,
  GitBranch,
  GitCommitHorizontal,
  Layers,
  MessageSquare,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { NotebookLmLogo } from "@/components/app/connector-icons";
import { EmptyState, Page, PageHeader } from "@/components/app/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { apiDelete, apiGet, apiPost, streamNdjson } from "@/lib/api";
import type { Branch, Repo } from "@/lib/repos";

interface LibrarySymbol {
  name: string;
  kind: "function" | "class" | "interface" | "type" | "component" | "method" | "route";
  file: string;
  line: number;
  exported: boolean;
  signature: string;
}

interface LibraryDoc {
  path: string;
  title: string;
  headings: string[];
  wordCount: number;
  excerpt: string;
}

interface LibraryFileEntry {
  path: string;
  ext: string;
  bytes: number;
  lines: number;
  category: "ui" | "api" | "service" | "config" | "docs" | "test" | "other";
  imports: string[];
  symbolCount: number;
  summary: string;
}

interface LibraryFeatureSlice {
  name: string;
  area: string;
  fileCount: number;
  symbolCount: number;
  routes: string[];
  keyFiles: string[];
}

interface LibraryCommit {
  sha: string;
  shortSha: string;
  author: string;
  date: string;
  subject: string;
}

interface LibraryNotebookGuide {
  id: string;
  title: string;
  markdown: string;
}

interface RepoBranchSnapshotSummary {
  id: string;
  repoId: string;
  branch: string;
  commitSha: string;
  scannedAt: string;
  fileCount: number;
  docCount: number;
  symbolCount: number;
  featureCount: number;
  commitCount: number;
}

interface RepoBranchSnapshot extends RepoBranchSnapshotSummary {
  totalBytes: number;
  languages: Record<string, number>;
  docs: LibraryDoc[];
  files: LibraryFileEntry[];
  symbols: LibrarySymbol[];
  features: LibraryFeatureSlice[];
  commits: LibraryCommit[];
  guides: LibraryNotebookGuide[];
}

interface BranchDeltaReport {
  repoId: string;
  fromBranch: string;
  toBranch: string;
  fromSha: string;
  toSha: string;
  addedFiles: string[];
  modifiedFiles: string[];
  deletedFiles: string[];
  addedSymbols: LibrarySymbol[];
  removedSymbols: LibrarySymbol[];
  changedDocs: string[];
  summary: string;
}

interface NotebookLmStatus {
  enabled: boolean;
  endpoint: string;
  keySource: "env" | "stored" | null;
  canStore: boolean;
}

interface AskCitation {
  kind: "doc" | "symbol" | "file" | "commit";
  ref: string;
  detail: string;
}

interface AskResponse {
  answer: string;
  mode: "grounded_index" | "ai_synthesized";
  citations: AskCitation[];
}

interface NotebookLmExportPack {
  snapshotId: string;
  repoId: string;
  branch: string;
  exportDir: string;
  files: Array<{ name: string; title: string; bytes: number; content: string }>;
}

type SourceItem =
  | { kind: "doc"; title: string; subtitle: string; doc: LibraryDoc }
  | { kind: "file"; title: string; subtitle: string; file: LibraryFileEntry }
  | { kind: "symbol"; title: string; subtitle: string; symbol: LibrarySymbol }
  | { kind: "commit"; title: string; subtitle: string; commit: LibraryCommit };

const STARTER_QUESTIONS = [
  "Summarize overall architecture and key modules",
  "List API routes, endpoints, and entry points",
  "Explain major functions, classes, and components",
  "What changed in the latest commits on this branch?",
] as const;

function downloadMarkdownPack(pack: NotebookLmExportPack) {
  const combined = pack.files
    .map((f) => `# Source: ${f.title} (${f.name})\n\n${f.content.trim()}\n`)
    .join("\n---\n\n");
  const blob = new Blob([combined], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${pack.repoId}-${pack.branch.replace(/[^a-zA-Z0-9._-]+/g, "_")}-notebooklm-sources.md`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function RepoLibraryView({
  initialRepoId,
  initialBranch,
  onOpenConnectors,
}: {
  initialRepoId?: string;
  initialBranch?: string;
  onOpenConnectors?: () => void;
}) {
  const [repos, setRepos] = React.useState<Repo[]>([]);
  const [repoId, setRepoId] = React.useState(initialRepoId ?? "");
  const [branches, setBranches] = React.useState<Branch[]>([]);
  const [selectedBranch, setSelectedBranch] = React.useState(initialBranch ?? "");
  const [snapshots, setSnapshots] = React.useState<RepoBranchSnapshotSummary[]>([]);
  const [activeId, setActiveId] = React.useState("");
  const [snapshot, setSnapshot] = React.useState<RepoBranchSnapshot | null>(null);
  const [nlmStatus, setNlmStatus] = React.useState<NotebookLmStatus | null>(null);
  const [kpList, setKpList] = React.useState<Array<{ id: string; name: string; supportsRemoteSync: boolean; configured: boolean; endpoint: string }>>([]);
  const [targetKpId, setTargetKpId] = React.useState("notebooklm");

  const [scanning, setScanning] = React.useState(false);
  const [scanPct, setScanPct] = React.useState(0);
  const [scanDetail, setScanDetail] = React.useState("");
  const [loadingSnap, setLoadingSnap] = React.useState(false);

  // Studio tabs & filters
  const [studioTab, setStudioTab] = React.useState("overview");
  const [inspectorTab, setInspectorTab] = React.useState("delta");
  const [sourceKind, setSourceKind] = React.useState<"all" | "docs" | "files" | "symbols" | "commits">("all");
  const [sourceFilter, setSourceFilter] = React.useState("");
  const [symbolFilter, setSymbolFilter] = React.useState("");
  const [selectedSource, setSelectedSource] = React.useState<SourceItem | null>(null);

  // Ask Notebook state
  const [question, setQuestion] = React.useState("");
  const [useAiModel, setUseAiModel] = React.useState(false);
  const [asking, setAsking] = React.useState(false);
  const [qaHistory, setQaHistory] = React.useState<Array<{ q: string; res: AskResponse }>>([]);

  // Branch switch / delta compare state
  const [fromBranch, setFromBranch] = React.useState("");
  const [toBranch, setToBranch] = React.useState("");
  const [comparing, setComparing] = React.useState(false);
  const [delta, setDelta] = React.useState<BranchDeltaReport | null>(null);
  const [branchNotice, setBranchNotice] = React.useState<string | null>(null);
  const prevBranchRef = React.useRef<string>("");

  const loadSnapshot = React.useCallback(async (id: string) => {
    if (!id) {
      setSnapshot(null);
      return;
    }
    setLoadingSnap(true);
    const r = await apiGet<{ snapshot: RepoBranchSnapshot }>(`/api/repo-library/${encodeURIComponent(id)}`);
    setLoadingSnap(true);
    setLoadingSnap(false);
    if (r.ok && r.data.snapshot) {
      setSnapshot(r.data.snapshot);
      setActiveId(r.data.snapshot.id);
      if (r.data.snapshot.docs[0]) {
        const d = r.data.snapshot.docs[0];
        setSelectedSource({ kind: "doc", title: d.title, subtitle: d.path, doc: d });
      }
    }
  }, []);

  const refreshLibrary = React.useCallback(async () => {
    const [rRes, libRes, nlmRes, kpRes] = await Promise.all([
      apiGet<{ repos: Repo[] }>("/api/repos"),
      apiGet<{ snapshots: RepoBranchSnapshotSummary[] }>("/api/repo-library"),
      apiGet<NotebookLmStatus>("/api/notebooklm/status"),
      apiGet<{ providers: Array<{ id: string; name: string; supportsRemoteSync: boolean; configured: boolean; endpoint: string }> }>("/api/knowledge-providers"),
    ]);
    if (rRes.ok && Array.isArray(rRes.data.repos)) {
      setRepos(rRes.data.repos);
      if (!repoId && rRes.data.repos[0]) {
        const targetRepo = initialRepoId && rRes.data.repos.some((x) => x.id === initialRepoId)
          ? initialRepoId
          : rRes.data.repos[0].id;
        setRepoId(targetRepo);
      }
    }
    if (libRes.ok && Array.isArray(libRes.data.snapshots)) {
      setSnapshots(libRes.data.snapshots);
      if (!activeId && libRes.data.snapshots[0]) {
        void loadSnapshot(libRes.data.snapshots[0].id);
      }
    }
    if (nlmRes.ok) setNlmStatus(nlmRes.data);
    if (kpRes.ok && Array.isArray(kpRes.data.providers)) {
      const remotes = kpRes.data.providers.filter((p) => p.supportsRemoteSync);
      setKpList(remotes);
      const linked = remotes.find((p) => p.configured && p.endpoint);
      if (linked) setTargetKpId(linked.id);
    }
  }, [activeId, initialRepoId, loadSnapshot, repoId]);

  React.useEffect(() => {
    void refreshLibrary();
  }, [refreshLibrary]);

  React.useEffect(() => {
    if (!repoId) return;
    let cancelled = false;
    apiGet<{ current: string | null; branches: Branch[] }>(`/api/repos/${encodeURIComponent(repoId)}/branches`).then((r) => {
      if (cancelled || !r.ok) return;
      const list = Array.isArray(r.data.branches) ? r.data.branches : [];
      setBranches(list);
      const fallbackBranch =
        (initialRepoId === repoId && initialBranch) ||
        r.data.current ||
        list[0]?.name ||
        "HEAD";
      setSelectedBranch((cur) => cur || fallbackBranch);
      setToBranch((cur) => cur || fallbackBranch);
      const baseCandidate =
        list.find((b) => b.name === "main" || b.name === "master" || b.name === "develop")?.name ||
        list[0]?.name ||
        fallbackBranch;
      setFromBranch((cur) => cur || baseCandidate);
    });
    return () => {
      cancelled = true;
    };
  }, [initialBranch, initialRepoId, repoId]);

  // Detect branch changes against scanned snapshots and prompt seamless delta/update
  function onSelectBranch(nextBranch: string) {
    const previous = prevBranchRef.current || snapshot?.branch || selectedBranch;
    setSelectedBranch(nextBranch);
    if (previous && nextBranch && previous !== nextBranch) {
      setFromBranch(previous);
      setToBranch(nextBranch);
      const matchingSnap = snapshots.find((s) => s.repoId === repoId && s.branch === nextBranch);
      if (matchingSnap) {
        setBranchNotice(`Branch switched ${previous} -> ${nextBranch}. Loaded indexed snapshot; click Compare to inspect branch delta or Re-scan to refresh.`);
        void loadSnapshot(matchingSnap.id);
      } else {
        setBranchNotice(`Branch switched ${previous} -> ${nextBranch}. No Repo Library snapshot yet for "${nextBranch}". Click Scan Branch or Compare Branches.`);
      }
    }
    prevBranchRef.current = nextBranch;
  }

  async function scanBranch(targetRepo = repoId, targetBranch = selectedBranch) {
    if (!targetRepo) {
      toast.error("Choose a repository first.");
      return;
    }
    setScanning(true);
    setScanPct(5);
    setScanDetail(`Scanning ${targetRepo}@${targetBranch || "HEAD"}...`);
    let latestSnap: RepoBranchSnapshot | null = null;
    try {
      await streamNdjson(
        "/api/repo-library/scan",
        { repoId: targetRepo, ...(targetBranch ? { branch: targetBranch } : {}) },
        (ev) => {
          if (ev["type"] === "progress") {
            if (typeof ev["pct"] === "number") setScanPct(ev["pct"]);
            if (typeof ev["detail"] === "string") setScanDetail(ev["detail"]);
          } else if (ev["type"] === "done" && ev["snapshot"]) {
            latestSnap = ev["snapshot"] as RepoBranchSnapshot;
            setScanPct(100);
            setScanDetail("Indexed and stored in Repo Knowledge Library.");
          } else if (ev["type"] === "error") {
            toast.error(String(ev["error"] || ev["message"] || "Branch scan failed."));
          }
        },
      );
      if (latestSnap) {
        const snap = latestSnap as RepoBranchSnapshot;
        setSnapshot(snap);
        setActiveId(snap.id);
        setBranchNotice(null);
        prevBranchRef.current = snap.branch;
        if (snap.docs[0]) {
          setSelectedSource({ kind: "doc", title: snap.docs[0].title, subtitle: snap.docs[0].path, doc: snap.docs[0] });
        }
        toast.success(`Scanned ${snap.repoId}@${snap.branch} (${snap.fileCount} files, ${snap.symbolCount} symbols)`);
        const libRes = await apiGet<{ snapshots: RepoBranchSnapshotSummary[] }>("/api/repo-library");
        if (libRes.ok && Array.isArray(libRes.data.snapshots)) setSnapshots(libRes.data.snapshots);
      }
    } finally {
      setScanning(false);
    }
  }

  async function runCompare(f = fromBranch, t = toBranch) {
    if (!repoId || !f || !t) {
      toast.error("Select both From Branch and To Branch.");
      return;
    }
    setComparing(true);
    const r = await apiPost<BranchDeltaReport>("/api/repo-library/diff", {
      repoId,
      fromBranch: f,
      toBranch: t,
    });
    setComparing(false);
    if (r.ok) {
      setDelta(r.data);
      setInspectorTab("delta");
    } else {
      toast.error(r.error || "Could not compare branches.");
    }
  }

  async function askNotebook(qText: string) {
    if (!snapshot) return;
    const trimmed = qText.trim();
    if (!trimmed) return;
    setAsking(true);
    const r = await apiPost<AskResponse>("/api/repo-library/ask", {
      id: snapshot.id,
      question: trimmed,
      useModel: useAiModel,
    });
    setAsking(false);
    if (r.ok) {
      setQaHistory((prev) => [{ q: trimmed, res: r.data }, ...prev]);
      setQuestion("");
    } else {
      toast.error(r.error || "Could not answer from Repo Library.");
    }
  }

  async function exportNotebookLmPack(syncRemote: boolean) {
    if (!snapshot) {
      toast.error("Scan or select a Repo Library snapshot first.");
      return;
    }
    const compareOpt = fromBranch && fromBranch !== snapshot.branch ? fromBranch : undefined;
    if (!syncRemote) {
      const r = await apiPost<NotebookLmExportPack>("/api/repo-library/export-notebooklm", {
        snapshotId: snapshot.id,
        ...(compareOpt ? { compareBranch: compareOpt } : {}),
      });
      if (r.ok) {
        downloadMarkdownPack(r.data);
        toast.success(`Exported ${r.data.files.length} secret-masked Markdown sources for Google NotebookLM.`);
      } else {
        toast.error(r.error || "Export failed.");
      }
    } else {
      const r = await apiPost<{ ok: boolean; status: number; sourceCount: number; exportDir: string }>("/api/notebooklm/sync", {
        snapshotId: snapshot.id,
        title: `${snapshot.repoId}@${snapshot.branch}`,
        ...(compareOpt ? { compareBranch: compareOpt } : {}),
      });
      if (r.ok) {
        toast.success(`Synced ${r.data.sourceCount} NotebookLM sources (HTTP ${r.data.status}).`);
      } else {
        toast.error(r.error || "Remote NotebookLM sync failed. Check Connectors -> NotebookLM setup or use Download Source Pack.");
      }
    }
  }

  async function downloadRepomixBundle() {
    if (!snapshot) return;
    const compareOpt = fromBranch && fromBranch !== snapshot.branch ? fromBranch : undefined;
    const r = await apiPost<{ filename: string; content: string; estimatedTokens: number }>(
      "/api/knowledge-providers/repomix-bundle/export-bundle",
      { snapshotId: snapshot.id, ...(compareOpt ? { compareBranch: compareOpt } : {}) },
    );
    if (r.ok) {
      const blob = new Blob([r.data.content], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = r.data.filename || `${snapshot.repoId}-${snapshot.branch}-ai-bundle.md`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success(`Downloaded Repomix AI Bundle (~${r.data.estimatedTokens} tokens).`);
    } else {
      toast.error(r.error || "Could not export Repomix bundle.");
    }
  }

  async function syncSelectedProvider() {
    if (!snapshot) return;
    const target = kpList.find((k) => k.id === targetKpId);
    if (!target || !target.endpoint) {
      onOpenConnectors?.();
      return;
    }
    const compareOpt = fromBranch && fromBranch !== snapshot.branch ? fromBranch : undefined;
    const r = await apiPost<{ ok: boolean; status: number; sourceCount: number }>(
      `/api/knowledge-providers/${encodeURIComponent(target.id)}/sync`,
      {
        snapshotId: snapshot.id,
        title: `${snapshot.repoId}@${snapshot.branch}`,
        ...(compareOpt ? { compareBranch: compareOpt } : {}),
      },
    );
    if (r.ok) {
      toast.success(`Synced ${r.data.sourceCount} sources to ${target.name} (HTTP ${r.data.status}).`);
    } else {
      toast.error(r.error || `Sync to ${target.name} failed.`);
    }
  }

  async function removeSnapshot(id: string) {
    const r = await apiDelete(`/api/repo-library/${encodeURIComponent(id)}`);
    if (r.ok) {
      toast.success("Removed snapshot from Repo Library.");
      const remaining = snapshots.filter((s) => s.id !== id);
      setSnapshots(remaining);
      if (activeId === id) {
        setActiveId("");
        setSnapshot(null);
        if (remaining[0]) void loadSnapshot(remaining[0].id);
      }
    } else {
      toast.error(r.error || "Could not delete snapshot.");
    }
  }

  function jumpToCitation(c: AskCitation) {
    if (!snapshot) return;
    setInspectorTab("source");
    if (c.kind === "doc") {
      const d = snapshot.docs.find((x) => x.path === c.ref);
      if (d) setSelectedSource({ kind: "doc", title: d.title, subtitle: d.path, doc: d });
    } else if (c.kind === "symbol") {
      const [filePart, linePart] = c.ref.split(":");
      const sym = snapshot.symbols.find((s) => s.file === filePart && String(s.line) === linePart) || snapshot.symbols.find((s) => s.file === filePart);
      if (sym) setSelectedSource({ kind: "symbol", title: sym.name, subtitle: `${sym.file}:${sym.line}`, symbol: sym });
    } else if (c.kind === "commit") {
      const com = snapshot.commits.find((x) => x.shortSha === c.ref || x.sha === c.ref);
      if (com) setSelectedSource({ kind: "commit", title: com.shortSha, subtitle: com.subject, commit: com });
    } else {
      const f = snapshot.files.find((x) => x.path === c.ref);
      if (f) setSelectedSource({ kind: "file", title: f.path, subtitle: f.summary, file: f });
    }
  }

  const sourceItems = React.useMemo<SourceItem[]>(() => {
    if (!snapshot) return [];
    const list: SourceItem[] = [];
    const q = sourceFilter.trim().toLowerCase();
    if (sourceKind === "all" || sourceKind === "docs") {
      for (const d of snapshot.docs) {
        if (!q || `${d.title} ${d.path}`.toLowerCase().includes(q)) {
          list.push({ kind: "doc", title: d.title, subtitle: d.path, doc: d });
        }
      }
    }
    if (sourceKind === "all" || sourceKind === "files") {
      for (const f of snapshot.files.slice(0, 120)) {
        if (!q || `${f.path} ${f.summary} ${f.category}`.toLowerCase().includes(q)) {
          list.push({ kind: "file", title: f.path, subtitle: `${f.category} · ${f.lines} lines · ${f.symbolCount} symbols`, file: f });
        }
      }
    }
    if (sourceKind === "all" || sourceKind === "symbols") {
      for (const s of snapshot.symbols.slice(0, 120)) {
        if (!q || `${s.name} ${s.file} ${s.kind}`.toLowerCase().includes(q)) {
          list.push({ kind: "symbol", title: `${s.kind} ${s.name}`, subtitle: `${s.file}:${s.line}`, symbol: s });
        }
      }
    }
    if (sourceKind === "all" || sourceKind === "commits") {
      for (const c of snapshot.commits) {
        if (!q || `${c.shortSha} ${c.subject} ${c.author}`.toLowerCase().includes(q)) {
          list.push({ kind: "commit", title: c.shortSha, subtitle: `${c.subject} · ${c.author}`, commit: c });
        }
      }
    }
    return list.slice(0, 180);
  }, [snapshot, sourceKind, sourceFilter]);

  const filteredSymbols = React.useMemo(() => {
    if (!snapshot) return [];
    const q = symbolFilter.trim().toLowerCase();
    return snapshot.symbols
      .filter((s) => !q || `${s.name} ${s.kind} ${s.file} ${s.signature}`.toLowerCase().includes(q))
      .slice(0, 200);
  }, [snapshot, symbolFilter]);

  const topLanguages = React.useMemo(() => {
    if (!snapshot) return [];
    const entries = Object.entries(snapshot.languages).sort((a, b) => b[1] - a[1]).slice(0, 6);
    return entries;
  }, [snapshot]);

  const branchNames = React.useMemo(() => [...new Set(branches.map((b) => b.name))], [branches]);

  return (
    <Page>
      <div className="mx-auto w-full max-w-[1440px] space-y-4">
      <PageHeader
        title="Repo Knowledge Library"
        description="Google NotebookLM-inspired codebase studio: index any branch read-only (architecture, docs, functions, routes, commits), track branch-switch deltas, and export to NotebookLM."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => void downloadRepomixBundle()} disabled={!snapshot}>
              <Download className="size-3.5" />
              Repomix Bundle
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => void exportNotebookLmPack(false)} disabled={!snapshot}>
              <Download className="size-3.5" />
              NotebookLM Pack
            </Button>
            {kpList.length > 0 && (
              <div className="flex items-center gap-1.5">
                <Select value={targetKpId} onValueChange={setTargetKpId}>
                  <SelectTrigger aria-label="Target community knowledge provider" className="h-8 w-44 text-xs">
                    <SelectValue placeholder="Knowledge app..." />
                  </SelectTrigger>
                  <SelectContent>
                    {kpList.map((kp) => (
                      <SelectItem key={kp.id} value={kp.id}>
                        {kp.name}{kp.configured ? " (Linked)" : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button type="button" variant="outline" size="sm" onClick={() => void syncSelectedProvider()}>
                  <NotebookLmLogo className="size-4" />
                  {kpList.find((k) => k.id === targetKpId)?.endpoint ? "Sync" : "Link"}
                </Button>
              </div>
            )}
            <Button type="button" variant="ghost" size="sm" onClick={() => onOpenConnectors?.()}>
              More Providers
            </Button>
          </div>
        }
      />

      {/* Scanner Toolbar */}
      <Card>
        <CardContent className="grid gap-3 p-4 md:grid-cols-[1fr_1fr_auto] md:items-end">
          <div className="grid gap-1.5">
            <Label htmlFor="lib-repo-select">Repository</Label>
            <Select
              value={repoId}
              onValueChange={(v) => {
                setRepoId(v);
                setSelectedBranch("");
                setBranchNotice(null);
              }}
            >
              <SelectTrigger id="lib-repo-select">
                <SelectValue placeholder="Choose a configured repo..." />
              </SelectTrigger>
              <SelectContent>
                {repos.map((r) => (
                  <SelectItem key={r.id} value={r.id}>
                    {r.id} ({r.branch || "HEAD"})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="lib-branch-select">Branch (read-only scan — never switches checkout)</Label>
            <Select value={selectedBranch} onValueChange={onSelectBranch} disabled={!repoId || branchNames.length === 0}>
              <SelectTrigger id="lib-branch-select">
                <SelectValue placeholder="Select branch..." />
              </SelectTrigger>
              <SelectContent>
                {branchNames.map((b) => (
                  <SelectItem key={b} value={b}>
                    {b}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" onClick={() => void scanBranch()} disabled={!repoId || scanning}>
              <RefreshCw className={scanning ? "animate-spin" : ""} />
              {scanning ? "Scanning branch..." : "Scan Branch to Library"}
            </Button>
          </div>

          {scanning && (
            <div className="space-y-1.5 md:col-span-3">
              <div className="text-muted-foreground flex items-center justify-between text-xs">
                <span>{scanDetail}</span>
                <span>{scanPct}%</span>
              </div>
              <progress max={100} value={scanPct} aria-label="Branch scan progress" className="h-2 w-full overflow-hidden rounded-full" />
            </div>
          )}

          {branchNotice && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs md:col-span-3">
              <span>{branchNotice}</span>
              <div className="flex items-center gap-2">
                <Button type="button" size="sm" variant="outline" onClick={() => void runCompare()}>
                  <ArrowLeftRight className="size-3.5" />
                  Compare {fromBranch} → {toBranch}
                </Button>
                <Button type="button" size="sm" onClick={() => void scanBranch()}>
                  Scan &quot;{selectedBranch}&quot; Now
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Main NotebookLM 3-Pane Studio */}
      <div className="grid gap-4 lg:grid-cols-[290px_minmax(0,1fr)_360px]">
        {/* Left Rail: Saved Branch Notebooks & Indexed Sources */}
        <div className="space-y-4">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2 text-sm">
                <FolderGit2 className="size-4 text-primary" />
                Branch Notebooks ({snapshots.length})
              </CardTitle>
              <CardDescription className="text-xs">Saved read-only branch knowledge snapshots</CardDescription>
            </CardHeader>
            <CardContent className="max-h-60 space-y-1.5 overflow-y-auto px-3 pb-3">
              {snapshots.length === 0 ? (
                <p className="text-muted-foreground py-3 text-center text-xs">No branches scanned yet.</p>
              ) : (
                snapshots.map((s) => {
                  const active = snapshot?.id === s.id;
                  return (
                    <div
                      key={s.id}
                      className={`flex items-center justify-between gap-1 rounded-lg border p-2 text-left transition ${
                        active ? "border-primary bg-primary/5" : "hover:bg-muted/50"
                      }`}
                    >
                      <button
                        type="button"
                        className="min-w-0 flex-1 text-left"
                        onClick={() => {
                          setRepoId(s.repoId);
                          setSelectedBranch(s.branch);
                          prevBranchRef.current = s.branch;
                          void loadSnapshot(s.id);
                        }}
                      >
                        <div className="truncate text-xs font-medium">
                          {s.repoId} <Badge variant="secondary" className="ml-1 font-mono text-[10px]">{s.branch}</Badge>
                        </div>
                        <div className="text-muted-foreground mt-0.5 text-[11px]">
                          {s.fileCount} files · {s.symbolCount} symbols · {s.commitSha.slice(0, 7)}
                        </div>
                      </button>
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`Delete snapshot ${s.repoId} ${s.branch}`}
                        onClick={() => void removeSnapshot(s.id)}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  );
                })
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2 text-sm">
                <BookOpen className="size-4 text-amber-500" />
                Sources {snapshot ? `(${snapshot.docs.length + snapshot.files.length})` : ""}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2.5 px-3 pb-3">
              <div className="relative">
                <Label htmlFor="lib-source-filter" className="sr-only">Filter indexed sources</Label>
                <Search className="text-muted-foreground pointer-events-none absolute top-2.5 left-2.5 size-3.5" />
                <Input
                  id="lib-source-filter"
                  value={sourceFilter}
                  onChange={(e) => setSourceFilter(e.target.value)}
                  placeholder="Filter docs, files, functions..."
                  className="h-8 pl-8 text-xs"
                />
              </div>
              <div className="flex flex-wrap gap-1">
                {(["all", "docs", "files", "symbols", "commits"] as const).map((k) => (
                  <Button
                    key={k}
                    type="button"
                    size="sm"
                    variant={sourceKind === k ? "default" : "outline"}
                    className="h-6 px-2 text-[11px] capitalize"
                    onClick={() => setSourceKind(k)}
                  >
                    {k}
                  </Button>
                ))}
              </div>
              <div className="max-h-96 space-y-1 overflow-y-auto pr-1">
                {sourceItems.length === 0 ? (
                  <p className="text-muted-foreground py-4 text-center text-xs">
                    {snapshot ? "No matching sources." : "Select or scan a branch."}
                  </p>
                ) : (
                  sourceItems.map((item, idx) => (
                    <button
                      key={`${item.kind}-${item.title}-${idx}`}
                      type="button"
                      onClick={() => {
                        setSelectedSource(item);
                        setInspectorTab("source");
                      }}
                      className="hover:bg-muted/60 flex w-full items-start gap-2 rounded-lg border px-2.5 py-2 text-left transition"
                    >
                      {item.kind === "doc" && <FileText className="mt-0.5 size-3.5 shrink-0 text-amber-500" />}
                      {item.kind === "file" && <FileCode2 className="mt-0.5 size-3.5 shrink-0 text-sky-500" />}
                      {item.kind === "symbol" && <Code2 className="mt-0.5 size-3.5 shrink-0 text-violet-500" />}
                      {item.kind === "commit" && <GitCommitHorizontal className="mt-0.5 size-3.5 shrink-0 text-emerald-500" />}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-xs font-medium">{item.title}</span>
                        <span className="text-muted-foreground block truncate text-[11px]">{item.subtitle}</span>
                      </span>
                    </button>
                  ))
                )}
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Center NotebookLM Studio */}
        <div className="min-w-0 space-y-4">
          {!snapshot && !loadingSnap ? (
            <EmptyState
              title="No Repo Knowledge Notebook selected"
              description="Choose a repository and branch above, then click Scan Branch to Library to build an interactive NotebookLM-style architecture, symbol, docs, and commit guide."
            />
          ) : snapshot ? (
            <Card>
              <CardHeader className="pb-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <CardTitle className="flex flex-wrap items-center gap-2 text-lg">
                      <Layers className="size-4 text-primary" />
                      {snapshot.repoId}
                      <Badge variant="outline" className="font-mono">
                        <GitBranch className="mr-1 size-3" />
                        {snapshot.branch}
                      </Badge>
                    </CardTitle>
                    <CardDescription className="text-xs">
                      Commit <code>{snapshot.commitSha.slice(0, 8)}</code> · Indexed {new Date(snapshot.scannedAt).toLocaleString()} · {(snapshot.totalBytes / 1024).toFixed(1)} KB
                    </CardDescription>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {topLanguages.map(([ext, count]) => (
                      <Badge key={ext} variant="secondary" className="font-mono text-[11px]">
                        {ext} ({count})
                      </Badge>
                    ))}
                  </div>
                </div>
              </CardHeader>

              <CardContent className="space-y-4">
                <Tabs value={studioTab} onValueChange={setStudioTab}>
                  <div className="max-w-full overflow-x-auto pb-1">
                    <TabsList aria-label="Repo Library Studio views">
                      <TabsTrigger value="overview" className="shrink-0 gap-1.5">
                        <Sparkles className="size-3.5" />
                        Studio Guide
                      </TabsTrigger>
                      <TabsTrigger value="ask" className="shrink-0 gap-1.5">
                        <MessageSquare className="size-3.5" />
                        Ask Notebook
                      </TabsTrigger>
                      <TabsTrigger value="features" className="shrink-0 gap-1.5">
                        <Layers className="size-3.5" />
                        Features & Routes ({snapshot.features.length})
                      </TabsTrigger>
                      <TabsTrigger value="symbols" className="shrink-0 gap-1.5">
                        <Code2 className="size-3.5" />
                        Functions & Symbols ({snapshot.symbols.length})
                      </TabsTrigger>
                      <TabsTrigger value="commits" className="shrink-0 gap-1.5">
                        <GitCommitHorizontal className="size-3.5" />
                        Commits ({snapshot.commits.length})
                      </TabsTrigger>
                    </TabsList>
                  </div>

                  {/* Studio Overview */}
                  <TabsContent value="overview" className="space-y-4 pt-2">
                    <div className="grid gap-3 sm:grid-cols-4">
                      <div className="rounded-xl border p-3">
                        <div className="text-muted-foreground text-xs">Files</div>
                        <div className="text-2xl font-semibold">{snapshot.fileCount}</div>
                      </div>
                      <div className="rounded-xl border p-3">
                        <div className="text-muted-foreground text-xs">Functions / Classes</div>
                        <div className="text-2xl font-semibold">{snapshot.symbolCount}</div>
                      </div>
                      <div className="rounded-xl border p-3">
                        <div className="text-muted-foreground text-xs">Markdown Docs</div>
                        <div className="text-2xl font-semibold">{snapshot.docCount}</div>
                      </div>
                      <div className="rounded-xl border p-3">
                        <div className="text-muted-foreground text-xs">Feature Areas</div>
                        <div className="text-2xl font-semibold">{snapshot.featureCount}</div>
                      </div>
                    </div>

                    {snapshot.guides.map((g) => (
                      <Card key={g.id} className="bg-muted/20">
                        <CardHeader className="pb-2">
                          <CardTitle className="text-sm">{g.title}</CardTitle>
                        </CardHeader>
                        <CardContent>
                          <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed">{g.markdown}</pre>
                        </CardContent>
                      </Card>
                    ))}
                  </TabsContent>

                  {/* NotebookLM Grounded Q&A */}
                  <TabsContent value="ask" className="space-y-4 pt-2">
                    <div className="rounded-xl border p-3.5">
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void askNotebook(question);
                        }}
                        className="space-y-3"
                      >
                        <Label htmlFor="repo-ask-input">Ask grounded questions across docs, functions, modules &amp; commits in {snapshot.branch}</Label>
                        <div className="flex gap-2">
                          <Input
                            id="repo-ask-input"
                            value={question}
                            onChange={(e) => setQuestion(e.target.value)}
                            placeholder={`Ask anything about ${snapshot.repoId}@${snapshot.branch}...`}
                          />
                          <Button type="submit" disabled={asking || !question.trim()}>
                            <Send className="size-3.5" />
                            {asking ? "Thinking..." : "Ask"}
                          </Button>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap gap-1.5">
                            {STARTER_QUESTIONS.map((sq) => (
                              <Button key={sq} type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={() => void askNotebook(sq)}>
                                {sq}
                              </Button>
                            ))}
                          </div>
                          <div className="flex items-center gap-2">
                            <Switch id="lib-ai-toggle" checked={useAiModel} onCheckedChange={setUseAiModel} />
                            <Label htmlFor="lib-ai-toggle" className="text-xs font-normal">
                              Synthesize with AI model (masked citations)
                            </Label>
                          </div>
                        </div>
                      </form>
                    </div>

                    <div className="space-y-3">
                      {qaHistory.length === 0 ? (
                        <p className="text-muted-foreground py-6 text-center text-xs">
                          Ask a question or click one of the NotebookLM briefing prompts above.
                        </p>
                      ) : (
                        qaHistory.map((item, idx) => (
                          <Card key={idx}>
                            <CardHeader className="pb-2">
                              <div className="flex items-center justify-between gap-2">
                                <CardTitle className="text-sm">{item.q}</CardTitle>
                                <Badge variant="secondary" className="text-[11px]">
                                  {item.res.mode === "ai_synthesized" ? "AI Synthesized" : "Grounded Index"}
                                </Badge>
                              </div>
                            </CardHeader>
                            <CardContent className="space-y-3">
                              <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed">{item.res.answer}</pre>
                              {item.res.citations.length > 0 && (
                                <div className="flex flex-wrap gap-1.5 border-t pt-2">
                                  {item.res.citations.map((c, ci) => (
                                    <Button
                                      key={ci}
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      className="h-6 px-2 font-mono text-[11px]"
                                      onClick={() => jumpToCitation(c)}
                                    >
                                      [{c.kind}] {c.ref}
                                    </Button>
                                  ))}
                                </div>
                              )}
                            </CardContent>
                          </Card>
                        ))
                      )}
                    </div>
                  </TabsContent>

                  {/* Features & Routes */}
                  <TabsContent value="features" className="grid gap-3 pt-2 sm:grid-cols-2">
                    {snapshot.features.map((feat) => (
                      <Card key={feat.area} className="min-w-0">
                        <CardHeader className="pb-2">
                          <CardTitle className="truncate font-mono text-sm">{feat.area}</CardTitle>
                          <CardDescription className="text-xs">
                            {feat.fileCount} files · {feat.symbolCount} symbols
                          </CardDescription>
                        </CardHeader>
                        <CardContent className="space-y-2 text-xs">
                          {feat.routes.length > 0 && (
                            <div className="flex flex-wrap gap-1">
                              {feat.routes.map((rt) => (
                                <Badge key={rt} variant="secondary" className="font-mono text-[10px]">
                                  {rt}
                                </Badge>
                              ))}
                            </div>
                          )}
                          <ul className="text-muted-foreground space-y-0.5 font-mono text-[11px]">
                            {feat.keyFiles.slice(0, 6).map((kf) => (
                              <li key={kf} className="truncate">{kf}</li>
                            ))}
                          </ul>
                        </CardContent>
                      </Card>
                    ))}
                  </TabsContent>

                  {/* Symbols */}
                  <TabsContent value="symbols" className="space-y-3 pt-2">
                    <div className="relative">
                      <Label htmlFor="lib-symbol-filter" className="sr-only">Filter functions and symbols</Label>
                      <Search className="text-muted-foreground pointer-events-none absolute top-2.5 left-2.5 size-3.5" />
                      <Input
                        id="lib-symbol-filter"
                        value={symbolFilter}
                        onChange={(e) => setSymbolFilter(e.target.value)}
                        placeholder="Search functions, classes, methods, routes..."
                        className="pl-8"
                      />
                    </div>
                    <div className="max-h-[480px] overflow-auto rounded-xl border">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Symbol</TableHead>
                            <TableHead>Kind</TableHead>
                            <TableHead>Location</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {filteredSymbols.map((sym, i) => (
                            <TableRow
                              key={`${sym.file}:${sym.line}:${sym.name}:${i}`}
                              className="cursor-pointer"
                              onClick={() => {
                                setSelectedSource({ kind: "symbol", title: sym.name, subtitle: `${sym.file}:${sym.line}`, symbol: sym });
                                setInspectorTab("source");
                              }}
                            >
                              <TableCell className="font-mono text-xs font-medium">{sym.signature || sym.name}</TableCell>
                              <TableCell>
                                <Badge variant={sym.exported ? "default" : "secondary"} className="text-[10px]">
                                  {sym.kind}
                                </Badge>
                              </TableCell>
                              <TableCell className="text-muted-foreground font-mono text-xs">
                                {sym.file}:{sym.line}
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  </TabsContent>

                  {/* Commits */}
                  <TabsContent value="commits" className="pt-2">
                    <ul className="divide-y rounded-xl border">
                      {snapshot.commits.map((c) => (
                        <li key={c.sha} className="flex flex-wrap items-baseline justify-between gap-2 px-3 py-2 text-xs">
                          <div className="flex min-w-0 flex-1 items-baseline gap-2">
                            <code className="text-primary font-mono">{c.shortSha}</code>
                            <span className="min-w-0 flex-1 break-words font-medium">{c.subject}</span>
                          </div>
                          <span className="text-muted-foreground text-[11px]">
                            {c.author} · {c.date.slice(0, 10)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </TabsContent>
                </Tabs>
              </CardContent>
            </Card>
          ) : null}
        </div>

        {/* Right Inspector: Branch Switch Delta & Selected Source */}
        <div className="space-y-4">
          <Card>
            <CardHeader className="pb-2">
              <Tabs value={inspectorTab} onValueChange={setInspectorTab}>
                <TabsList className="w-full" aria-label="Inspector view">
                  <TabsTrigger value="delta" className="flex-1 gap-1.5 text-xs">
                    <ArrowLeftRight className="size-3.5" />
                    Branch Delta
                  </TabsTrigger>
                  <TabsTrigger value="source" className="flex-1 gap-1.5 text-xs">
                    <FileText className="size-3.5" />
                    Source Reader
                  </TabsTrigger>
                </TabsList>

                <TabsContent value="delta" className="space-y-3 pt-3">
                  <div className="grid gap-2">
                    <div className="grid gap-1">
                      <Label htmlFor="delta-from-branch" className="text-xs">From branch</Label>
                      <Select value={fromBranch} onValueChange={setFromBranch} disabled={branchNames.length === 0}>
                        <SelectTrigger id="delta-from-branch" className="h-8 text-xs">
                          <SelectValue placeholder="Base branch..." />
                        </SelectTrigger>
                        <SelectContent>
                          {branchNames.map((b) => (
                            <SelectItem key={b} value={b}>{b}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="grid gap-1">
                      <Label htmlFor="delta-to-branch" className="text-xs">To branch</Label>
                      <Select value={toBranch} onValueChange={setToBranch} disabled={branchNames.length === 0}>
                        <SelectTrigger id="delta-to-branch" className="h-8 text-xs">
                          <SelectValue placeholder="Target branch..." />
                        </SelectTrigger>
                        <SelectContent>
                          {branchNames.map((b) => (
                            <SelectItem key={b} value={b}>{b}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <Button type="button" size="sm" onClick={() => void runCompare()} disabled={comparing || !repoId}>
                      <ArrowLeftRight className="size-3.5" />
                      {comparing ? "Comparing..." : "Compare Branches"}
                    </Button>
                  </div>

                  {delta ? (
                    <div className="space-y-3 border-t pt-3 text-xs">
                      <div className="rounded-lg border bg-muted/40 p-2.5 font-medium">{delta.summary}</div>
                      {delta.addedSymbols.length > 0 && (
                        <div>
                          <div className="mb-1 font-medium text-emerald-600 dark:text-emerald-400">
                            Added functions / symbols ({delta.addedSymbols.length})
                          </div>
                          <ul className="max-h-36 space-y-1 overflow-y-auto font-mono text-[11px]">
                            {delta.addedSymbols.slice(0, 25).map((s, i) => (
                              <li key={i} className="truncate">+ {s.kind} {s.name} ({s.file})</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {delta.removedSymbols.length > 0 && (
                        <div>
                          <div className="mb-1 font-medium text-rose-600 dark:text-rose-400">
                            Removed symbols ({delta.removedSymbols.length})
                          </div>
                          <ul className="max-h-28 space-y-1 overflow-y-auto font-mono text-[11px]">
                            {delta.removedSymbols.slice(0, 20).map((s, i) => (
                              <li key={i} className="truncate">- {s.kind} {s.name} ({s.file})</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      <div>
                        <div className="mb-1 font-medium">
                          Changed files (+{delta.addedFiles.length} / ~{delta.modifiedFiles.length} / -{delta.deletedFiles.length})
                        </div>
                        <ul className="max-h-48 space-y-0.5 overflow-y-auto font-mono text-[11px]">
                          {delta.addedFiles.slice(0, 25).map((f) => (
                            <li key={`a-${f}`} className="truncate text-emerald-600 dark:text-emerald-400">+ {f}</li>
                          ))}
                          {delta.modifiedFiles.slice(0, 25).map((f) => (
                            <li key={`m-${f}`} className="truncate text-amber-600 dark:text-amber-400">~ {f}</li>
                          ))}
                          {delta.deletedFiles.slice(0, 25).map((f) => (
                            <li key={`d-${f}`} className="truncate text-rose-600 dark:text-rose-400">- {f}</li>
                          ))}
                        </ul>
                      </div>
                    </div>
                  ) : (
                    <p className="text-muted-foreground pt-2 text-xs">
                      Compare any two branches to see exactly which files, functions, classes, and Markdown docs changed when switching branches.
                    </p>
                  )}
                </TabsContent>

                <TabsContent value="source" className="space-y-3 pt-3 text-xs">
                  {!selectedSource ? (
                    <p className="text-muted-foreground py-6 text-center">Click any source or citation to inspect its details.</p>
                  ) : selectedSource.kind === "doc" ? (
                    <div className="space-y-2">
                      <div className="font-medium">{selectedSource.doc.title}</div>
                      <div className="text-muted-foreground font-mono text-[11px]">{selectedSource.doc.path} · {selectedSource.doc.wordCount} words</div>
                      {selectedSource.doc.headings.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {selectedSource.doc.headings.map((h) => (
                            <Badge key={h} variant="secondary" className="text-[10px]">{h}</Badge>
                          ))}
                        </div>
                      )}
                      <pre className="max-h-[420px] overflow-auto whitespace-pre-wrap rounded-lg border bg-muted/30 p-2.5 font-sans text-xs leading-relaxed">
                        {selectedSource.doc.excerpt}
                      </pre>
                    </div>
                  ) : selectedSource.kind === "file" ? (
                    <div className="space-y-2">
                      <div className="break-all font-mono font-medium">{selectedSource.file.path}</div>
                      <div className="text-muted-foreground">
                        {selectedSource.file.category} · {selectedSource.file.lines} lines · {selectedSource.file.symbolCount} symbols
                      </div>
                      <div className="rounded-lg border bg-muted/30 p-2.5">{selectedSource.file.summary}</div>
                      {selectedSource.file.imports.length > 0 && (
                        <div>
                          <div className="mb-1 font-medium">Imports ({selectedSource.file.imports.length})</div>
                          <ul className="max-h-56 space-y-0.5 overflow-y-auto font-mono text-[11px]">
                            {selectedSource.file.imports.map((imp) => (
                              <li key={imp} className="truncate">{imp}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  ) : selectedSource.kind === "symbol" ? (
                    <div className="space-y-2">
                      <Badge>{selectedSource.symbol.kind}</Badge>
                      <pre className="whitespace-pre-wrap rounded-lg border bg-muted/30 p-2.5 font-mono text-xs">
                        {selectedSource.symbol.signature || selectedSource.symbol.name}
                      </pre>
                      <div className="text-muted-foreground font-mono">
                        {selectedSource.symbol.file}:{selectedSource.symbol.line}
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <div className="font-mono font-medium">{selectedSource.commit.sha}</div>
                      <div className="rounded-lg border bg-muted/30 p-2.5">{selectedSource.commit.subject}</div>
                      <div className="text-muted-foreground">
                        {selectedSource.commit.author} · {selectedSource.commit.date}
                      </div>
                    </div>
                  )}
                </TabsContent>
              </Tabs>
            </CardHeader>
          </Card>
        </div>
      </div>
      </div>
    </Page>
  );
}
