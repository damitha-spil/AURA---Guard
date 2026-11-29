// SPIL REO — Code Review Studio: Whole-Branch & Diff Codebase Review, CodeRabbit,
// SAST/Security Tools, Plugged AI API/Subscriptions, and Official Real Sign-In / Sign-Up.
import * as React from "react";
import {
  Bot,
  Bug,
  Check,
  CheckCircle2,
  ChevronsUpDown,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  FileCode2,
  FolderOpen,
  GitBranch,
  History,
  KeyRound,
  Layers,
  LogIn,
  MessageSquare,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserPlus,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { AppBrandIcon } from "@/components/app/connector-icons";
import { ExportButtons } from "@/components/app/export-buttons";
import { EmptyState, Page, PageHeader, TableSkeleton } from "@/components/app/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { apiDelete, apiGet, apiPost, apiPut } from "@/lib/api";
import { confirmedStream } from "@/lib/confirmed-post";
import { ago } from "@/lib/pulls";
import { refLabel, WORKTREE, type Branch, type Repo } from "@/lib/repos";
import { cn } from "@/lib/utils";

type ReviewMode = "whole-branch" | "branch-diff" | "focused-folder";
type ReviewDepth = "quick" | "standard" | "deep";
type ReviewSeverity = "critical" | "high" | "medium" | "low" | "info";
type ReviewCategory = "bug" | "security" | "architecture" | "performance" | "maintainability" | "style";

interface ReviewProvider {
  id: string;
  name: string;
  tagline: string;
  kind: "builtin-ai" | "local" | "cli" | "api" | "hybrid";
  description: string;
  capabilities: string[];
  cliCommand?: string;
  installHint?: string;
  envVar?: string;
  keyLabel?: string;
  keyPlaceholder?: string;
  supportsRegion?: boolean;
  supportsOrgProject?: boolean;
  supportsGitProvider?: boolean;
  supportsCliOAuth: boolean;
  sendsCodeOffMachine: boolean;
  docsUrl: string;
  enabled: boolean;
  region: "us" | "eu";
  organization: string;
  projectKey: string;
  repository: string;
  gitProvider: "gh" | "gl" | "bb";
  binaryPath: string | null;
  detectedPath: string | null;
  cliInstalled: boolean;
  cliVersion: string | null;
  cliAuthenticated: boolean | null;
  cliAccountDetail: string | null;
  keySource: "env" | "stored" | null;
  canStore: boolean;
  ready: boolean;
  statusText: string;
}

interface AiProviderRow {
  id: string;
  label: string;
  displayName: string | null;
  kind: "api" | "cli";
  enabled: boolean;
  available: boolean;
  inUse: boolean;
  detail: string;
  model: string | null;
}

interface UnifiedFinding {
  id: string;
  sourceEngine: string;
  severity: ReviewSeverity;
  category: ReviewCategory;
  file: string;
  line: number | null;
  endLine?: number | null;
  title: string;
  message: string;
  why?: string;
  suggestion?: string;
  codeSnippet?: string;
  ruleId?: string;
  confidence?: number;
}

interface EngineRunStat {
  engineId: string;
  name: string;
  status: "ok" | "skipped" | "error";
  findingsCount: number;
  durationMs: number;
  note?: string;
}

interface ReviewReport {
  runId: string;
  createdAt: string;
  repoId: string;
  branch: string;
  commitSha: string;
  baseBranch?: string;
  mode: ReviewMode;
  depth: ReviewDepth;
  scopePath?: string;
  /** Null when no check measured anything: shown as Not measured, never as a score. */
  healthScore: number | null;
  verdict: "SHIP" | "WARN" | "BLOCK" | "INCOMPLETE";
  summary: string;
  architectureNotes: string[];
  filesOnBranch: number;
  filesReviewed: number;
  withheldFiles: number;
  aiBackendUsed: string | null;
  aiModelUsed: string | null;
  counts: Record<ReviewSeverity, number>;
  engineStats: EngineRunStat[];
  findings: UnifiedFinding[];
  notes: string[];
}

interface ReviewRunSummary {
  runId: string;
  createdAt: string;
  repoId: string;
  branch: string;
  mode: ReviewMode;
  /** Null when no check measured anything: shown as Not measured, never as a score. */
  healthScore: number | null;
  verdict: "SHIP" | "WARN" | "BLOCK" | "INCOMPLETE";
  findingsCount: number;
  criticalCount: number;
  highCount: number;
  engines: string[];
}

interface BlobView {
  path: string;
  branch: string;
  lines: string[];
  totalLines: number;
  redacted: boolean;
}

function severityVariant(s: ReviewSeverity): "destructive" | "secondary" | "outline" {
  if (s === "critical" || s === "high") return "destructive";
  if (s === "medium") return "secondary";
  return "outline";
}

function verdictBadge(v: ReviewReport["verdict"]) {
  if (v === "BLOCK") return <Badge variant="destructive">BLOCK RELEASE</Badge>;
  if (v === "WARN") return <Badge variant="secondary">REVIEW WARNINGS</Badge>;
  if (v === "INCOMPLETE") return <Badge variant="outline" className="border-amber-500/50 text-amber-600 dark:text-amber-400">INCOMPLETE</Badge>;
  return <Badge variant="outline" className="border-emerald-500/40 text-emerald-600 dark:text-emerald-400">SHIP READY</Badge>;
}

/** The page frame. Inside Code Quality the parent already draws one, so the view only lays out its own parts. */
function Frame({ embedded, children }: { embedded: boolean; children: React.ReactNode }) {
  return embedded ? <div className="grid min-w-0 gap-4">{children}</div> : <Page>{children}</Page>;
}

/** The title row. Embedded, only the action buttons are kept, so Refresh Providers and AI Subscriptions still work. */
function ViewHeader({ embedded, title, description, actions }: { embedded: boolean; title: string; description: string; actions?: React.ReactNode }) {
  if (!embedded) return <PageHeader title={title} description={description} actions={actions} />;
  return actions ? <div className="flex flex-wrap items-center justify-end gap-2">{actions}</div> : null;
}

function BranchCombobox({
  label,
  value,
  currentBranch,
  branches,
  withWorktree,
  onPick,
}: {
  label: string;
  value: string;
  currentBranch: string | null;
  branches: Branch[];
  withWorktree?: boolean;
  onPick: (ref: string) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const pick = (ref: string) => {
    setOpen(false);
    onPick(ref);
  };
  const item = (ref: string, text: string, detail?: string, badge?: string) => (
    <CommandItem key={ref} value={`${ref} ${text}`} onSelect={() => pick(ref)}>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="truncate">{text}</span>
          {badge && (
            <Badge variant="outline" className="text-[10px]">
              {badge}
            </Badge>
          )}
        </span>
        {detail && <span className="text-muted-foreground block truncate text-xs">{detail}</span>}
      </span>
      {ref === value && <Check className="size-4 shrink-0" />}
    </CommandItem>
  );

  return (
    <div className="grid min-w-0 gap-1">
      <span className="text-muted-foreground text-xs">{label}</span>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button type="button" variant="outline" size="sm" role="combobox" aria-expanded={open} aria-label={label} className="w-60 max-w-full justify-between">
            <GitBranch className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate text-left">
              {refLabel(value)}
              {currentBranch && value === currentBranch ? " (current)" : ""}
            </span>
            <ChevronsUpDown className="size-3.5 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-80 p-0" align="start">
          <Command>
            <CommandInput placeholder="Search branch..." />
            <CommandList className="max-h-72">
              <CommandEmpty>No branch found.</CommandEmpty>
              <CommandGroup heading="Workspace">
                {withWorktree && item(WORKTREE, "Working changes (uncommitted)", "Includes staged, unstaged, and untracked files")}
                {currentBranch && item(currentBranch, currentBranch, "Current checked-out branch", "Current")}
              </CommandGroup>
              {[false, true].map((remote) => {
                const list = branches.filter((b) => b.remote === remote && b.name !== currentBranch);
                return list.length ? (
                  <CommandGroup key={String(remote)} heading={remote ? "Remote branches" : "Local branches"}>
                    {list.map((b) => item(b.name, b.name, b.subject))}
                  </CommandGroup>
                ) : null;
              })}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </div>
  );
}

function ProviderConfigCard({
  provider,
  onRefresh,
}: {
  provider: ReviewProvider;
  onRefresh: () => Promise<void>;
}) {
  const [apiKey, setApiKey] = React.useState("");
  const [showKey, setShowKey] = React.useState(false);
  const [region, setRegion] = React.useState<"us" | "eu">(provider.region);
  const [org, setOrg] = React.useState(provider.organization);
  const [projectKey, setProjectKey] = React.useState(provider.projectKey);
  const [repository, setRepository] = React.useState(provider.repository);
  const [gitProvider, setGitProvider] = React.useState<"gh" | "gl" | "bb">(provider.gitProvider);
  const [busy, setBusy] = React.useState(false);
  const [testNote, setTestNote] = React.useState<{ ok: boolean; text: string } | null>(null);

  React.useEffect(() => {
    setRegion(provider.region);
    setOrg(provider.organization);
    setProjectKey(provider.projectKey);
    setRepository(provider.repository);
    setGitProvider(provider.gitProvider);
  }, [provider]);

  const inputId = `rev-key-${provider.id}`;
  const orgId = `rev-org-${provider.id}`;
  const projId = `rev-proj-${provider.id}`;
  const repoSlugId = `rev-repo-${provider.id}`;

  async function runAuth(mode: "cli-oauth" | "web-signin" | "web-signup" | "web-keys" | "web-docs") {
    setBusy(true);
    const r = await apiPost<{ ok: boolean; message?: string }>(`/api/code-review/providers/${provider.id}/signin`, { mode });
    setBusy(false);
    if (!r.ok) return void toast.error(r.error || "Could not start official sign-in.");
    toast.success(r.data.message || "Opened official authentication.");
    if (mode === "cli-oauth") {
      window.setTimeout(() => void onRefresh(), 4500);
    }
  }

  async function saveKey(e: React.FormEvent) {
    e.preventDefault();
    if (!apiKey.trim()) return;
    setBusy(true);
    const r = await apiPut(`/api/code-review/providers/${provider.id}/key`, { key: apiKey.trim() });
    setBusy(false);
    if (!r.ok) return void toast.error(r.error || "Failed to store key.");
    setApiKey("");
    toast.success(`${provider.name} key stored in encrypted OS KeyStore.`);
    await onRefresh();
  }

  async function removeKey() {
    setBusy(true);
    const r = await apiDelete(`/api/code-review/providers/${provider.id}/key`);
    setBusy(false);
    if (!r.ok) return void toast.error(r.error || "Could not remove key.");
    toast.success(`Removed saved ${provider.name} key.`);
    await onRefresh();
  }

  async function saveMeta() {
    setBusy(true);
    const r = await apiPut(`/api/code-review/providers/${provider.id}`, {
      region,
      organization: org,
      projectKey,
      repository,
      gitProvider,
    });
    setBusy(false);
    if (!r.ok) return void toast.error(r.error || "Could not save settings.");
    toast.success(`Saved ${provider.name} settings.`);
    await onRefresh();
  }

  async function verifyAccount() {
    setBusy(true);
    setTestNote(null);
    const r = await apiPost<{ ok: boolean; account: string | null; detail: string }>(`/api/code-review/providers/${provider.id}/test`, {});
    setBusy(false);
    if (!r.ok) {
      setTestNote({ ok: false, text: r.error || "Account verification failed." });
      return;
    }
    setTestNote({ ok: r.data.ok, text: r.data.detail });
    if (r.data.ok) toast.success(r.data.detail);
    else toast.error(r.data.detail);
    await onRefresh();
  }

  async function copyInstall() {
    if (!provider.installHint) return;
    await navigator.clipboard.writeText(provider.installHint).catch(() => {});
    toast.success("Copied official install command.");
  }

  return (
    <Card className="flex flex-col">
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <AppBrandIcon id={provider.id} className="size-7 shrink-0" />
            <div className="min-w-0">
              <CardTitle className="truncate text-sm">{provider.name}</CardTitle>
              <CardDescription className="text-xs">{provider.tagline}</CardDescription>
            </div>
          </div>
          <Badge variant={provider.ready ? "default" : "outline"} className="shrink-0 text-[11px]">
            {provider.ready ? "Connected" : "Setup"}
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-3 text-xs">
        <p className="text-muted-foreground leading-relaxed">{provider.description}</p>
        <div className="flex flex-wrap gap-1">
          {provider.capabilities.map((c) => (
            <Badge key={c} variant="secondary" className="text-[10px]">
              {c}
            </Badge>
          ))}
        </div>

        <div className="bg-muted/40 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2">
          <div className="min-w-0">
            <div className="font-medium">{provider.statusText}</div>
            {provider.cliInstalled && (
              <div className="text-muted-foreground truncate text-[11px]">
                CLI {provider.cliVersion ? `v${provider.cliVersion}` : "installed"}
                {provider.cliAccountDetail ? ` · ${provider.cliAccountDetail}` : ""}
              </div>
            )}
          </div>
          <Button type="button" variant="outline" size="sm" className="h-7 text-xs" disabled={busy} onClick={() => void verifyAccount()}>
            Verify
          </Button>
        </div>

        {testNote && (
          <p role="status" className={cn("rounded-lg border px-2.5 py-1.5 text-[11px]", testNote.ok ? "border-emerald-500/40 text-emerald-600 dark:text-emerald-400" : "border-destructive/40 text-destructive")}>
            {testNote.text}
          </p>
        )}

        {/* Official Real Sign-In / Sign-Up Actions */}
        {provider.id !== "reo-ai" && provider.id !== "reo-tier0-suite" && (
          <div className="flex flex-wrap gap-1.5">
            {provider.supportsCliOAuth && (
              <Button type="button" size="sm" disabled={busy} onClick={() => void runAuth("cli-oauth")} className="h-8 gap-1.5 text-xs">
                <LogIn className="size-3.5" />
                {provider.cliAuthenticated ? "Switch account (OAuth)" : `Sign in with ${provider.name.split(" ")[0]}`}
              </Button>
            )}
            <Button type="button" variant={provider.supportsCliOAuth ? "outline" : "default"} size="sm" disabled={busy} onClick={() => void runAuth("web-signin")} className="h-8 gap-1.5 text-xs">
              <ExternalLink className="size-3.5" />
              Official Sign In
            </Button>
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void runAuth("web-signup")} className="h-8 gap-1.5 text-xs">
              <UserPlus className="size-3.5" />
              Sign Up
            </Button>
            {provider.envVar && (
              <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void runAuth("web-keys")} className="h-8 gap-1 text-xs">
                <KeyRound className="size-3.5" />
                Get API Key
              </Button>
            )}
          </div>
        )}

        {provider.cliCommand && !provider.cliInstalled && provider.installHint && (
          <div className="bg-muted/30 flex items-center justify-between gap-2 rounded-xl border border-dashed px-3 py-2">
            <div className="min-w-0">
              <div className="text-[11px] font-medium">Official CLI not detected</div>
              <code className="text-muted-foreground block truncate font-mono text-[11px]">{provider.installHint}</code>
            </div>
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Copy install command" onClick={() => void copyInstall()}>
              <Copy className="size-3.5" />
            </Button>
          </div>
        )}

        {/* API Key / Token Form (DPAPI / Keychain Encrypted) */}
        {provider.envVar && (
          <form onSubmit={(e) => void saveKey(e)} className="grid gap-1.5">
            <Label htmlFor={inputId} className="text-xs">
              {provider.keyLabel || "API Key"} {provider.keySource ? `(${provider.keySource === "env" ? `from ${provider.envVar}` : "saved encrypted"})` : ""}
            </Label>
            <div className="flex gap-1.5">
              <div className="relative min-w-0 flex-1">
                <Input
                  id={inputId}
                  name="apiKey"
                  type={showKey ? "text" : "password"}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={provider.keyPlaceholder || "Paste API key or token..."}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  className="h-8 pr-8 text-xs"
                />
                <button
                  type="button"
                  aria-pressed={showKey}
                  aria-label={showKey ? "Hide API key" : "Show API key"}
                  onClick={() => setShowKey((s) => !s)}
                  className="text-muted-foreground hover:text-foreground absolute top-1.5 right-2 rounded p-0.5"
                >
                  {showKey ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                </button>
              </div>
              <Button type="submit" size="sm" className="h-8 text-xs" disabled={busy || !apiKey.trim() || !provider.canStore}>
                Save
              </Button>
              {provider.keySource === "stored" && (
                <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove saved key for ${provider.name}`} onClick={() => void removeKey()} className="text-destructive h-8 w-8">
                  <Trash2 className="size-3.5" />
                </Button>
              )}
            </div>
          </form>
        )}

        {/* Optional Org / Project / Region metadata */}
        {(provider.supportsRegion || provider.supportsOrgProject || provider.supportsGitProvider) && (
          <div className="grid gap-2 border-t pt-2.5">
            <div className="grid gap-2 sm:grid-cols-2">
              {provider.supportsRegion && (
                <div className="grid gap-1">
                  <Label className="text-[11px]">Region</Label>
                  <Select value={region} onValueChange={(v) => setRegion(v as "us" | "eu")}>
                    <SelectTrigger className="h-8 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="us">US (api.coderabbit.ai)</SelectItem>
                      <SelectItem value="eu">EU (api.eu.coderabbit.ai)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              )}
              {provider.supportsGitProvider && (
                <div className="grid gap-1">
                  <Label className="text-[11px]">Git Host</Label>
                  <Select value={gitProvider} onValueChange={(v) => setGitProvider(v as "gh" | "gl" | "bb")}>
                    <SelectTrigger className="h-8 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="gh">GitHub</SelectItem>
                      <SelectItem value="gl">GitLab</SelectItem>
                      <SelectItem value="bb">Bitbucket</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              )}
              {provider.supportsOrgProject && provider.id !== "coderabbit" && (
                <>
                  <div className="grid gap-1">
                    <Label htmlFor={orgId} className="text-[11px]">Organization / Owner</Label>
                    <Input id={orgId} value={org} onChange={(e) => setOrg(e.target.value)} placeholder="org-slug" autoCorrect="off" autoCapitalize="none" spellCheck={false} className="h-8 text-xs" />
                  </div>
                  {provider.id === "sonarcloud" ? (
                    <div className="grid gap-1">
                      <Label htmlFor={projId} className="text-[11px]">Project Key</Label>
                      <Input id={projId} value={projectKey} onChange={(e) => setProjectKey(e.target.value)} placeholder="my-org_my-repo" autoCorrect="off" autoCapitalize="none" spellCheck={false} className="h-8 text-xs" />
                    </div>
                  ) : (
                    <div className="grid gap-1">
                      <Label htmlFor={repoSlugId} className="text-[11px]">Repository ({provider.id === "greptile" ? "owner/repo" : "name"})</Label>
                      <Input id={repoSlugId} value={repository} onChange={(e) => setRepository(e.target.value)} placeholder={provider.id === "greptile" ? "owner/repo" : "repo-name"} autoCorrect="off" autoCapitalize="none" spellCheck={false} className="h-8 text-xs" />
                    </div>
                  )}
                </>
              )}
            </div>
            <Button type="button" variant="outline" size="sm" className="h-7 justify-self-start text-xs" disabled={busy} onClick={() => void saveMeta()}>
              Save provider options
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function CodeReviewView({
  initialRepoId,
  initialBranch,
  onOpenSettings,
  onOpenWorkspace,
  embedded = false,
}: {
  initialRepoId?: string;
  initialBranch?: string;
  onOpenSettings: (tab?: string) => void;
  onOpenWorkspace: (prompt: string, notice?: string) => void;
  /** Shown as a tab of Code Quality: no page title, and the repository and target branch come from that screen's picker. */
  embedded?: boolean;
}) {
  const [repos, setRepos] = React.useState<Repo[]>([]);
  const [repoId, setRepoId] = React.useState<string>(initialRepoId || "");
  const [branches, setBranches] = React.useState<Branch[]>([]);
  const [currentBranch, setCurrentBranch] = React.useState<string | null>(null);
  const [branch, setBranch] = React.useState<string>(initialBranch || WORKTREE);
  const [baseBranch, setBaseBranch] = React.useState<string>("HEAD");
  const [folders, setFolders] = React.useState<string[]>([]);
  const [scopePath, setScopePath] = React.useState<string>("");
  const [mode, setMode] = React.useState<ReviewMode>("whole-branch");
  const [depth, setDepth] = React.useState<ReviewDepth>("standard");
  const [providers, setProviders] = React.useState<ReviewProvider[]>([]);
  const [aiProviders, setAiProviders] = React.useState<AiProviderRow[]>([]);
  const [aiBackend, setAiBackend] = React.useState<string>("auto");
  const [selectedEngines, setSelectedEngines] = React.useState<string[]>(["reo-ai", "reo-tier0-suite"]);
  const [runs, setRuns] = React.useState<ReviewRunSummary[]>([]);
  const [report, setReport] = React.useState<ReviewReport | null>(null);
  const [loadingInit, setLoadingInit] = React.useState(true);
  const [running, setRunning] = React.useState(false);
  const [progressPct, setProgressPct] = React.useState(0);
  const [progressDetail, setProgressDetail] = React.useState("");
  const [tab, setTab] = React.useState<string>("findings");
  const [sevFilter, setSevFilter] = React.useState<string>("all");
  const [engineFilter, setEngineFilter] = React.useState<string>("all");
  const [searchFilter, setSearchFilter] = React.useState<string>("");
  const [blob, setBlob] = React.useState<BlobView | null>(null);
  const [highlightLine, setHighlightLine] = React.useState<number | null>(null);
  const [loadingBlob, setLoadingBlob] = React.useState(false);
  const abortRef = React.useRef<AbortController | null>(null);

  const loadProviders = React.useCallback(async (refresh = false) => {
    const [revRes, aiRes] = await Promise.all([
      apiGet<{ providers: ReviewProvider[] }>(`/api/code-review/providers${refresh ? "?refresh=1" : ""}`),
      apiGet<{ providers: AiProviderRow[] }>(`/api/providers${refresh ? "?refresh=1" : ""}`),
    ]);
    if (revRes.ok && Array.isArray(revRes.data.providers)) setProviders(revRes.data.providers);
    if (aiRes.ok && Array.isArray(aiRes.data.providers)) setAiProviders(aiRes.data.providers);
  }, []);

  const loadRuns = React.useCallback(async (rid?: string) => {
    const r = await apiGet<{ runs: ReviewRunSummary[] }>(`/api/code-review/runs${rid ? `?repoId=${encodeURIComponent(rid)}` : ""}`);
    if (r.ok && Array.isArray(r.data.runs)) setRuns(r.data.runs);
  }, []);

  React.useEffect(() => {
    let stop = false;
    void (async () => {
      setLoadingInit(true);
      const [repoRes] = await Promise.all([
        apiGet<{ repos: Repo[] }>("/api/repos"),
        loadProviders(false),
        loadRuns(initialRepoId),
      ]);
      if (stop) return;
      if (repoRes.ok && Array.isArray(repoRes.data.repos)) {
        const valid = repoRes.data.repos.filter((r) => r.exists && r.isGit);
        setRepos(valid);
        const picked = (initialRepoId && valid.find((r) => r.id === initialRepoId)?.id) || valid[0]?.id || "";
        setRepoId(picked);
      }
      setLoadingInit(false);
    })();
    return () => { stop = true; };
  }, [initialRepoId, loadProviders, loadRuns]);

  React.useEffect(() => {
    if (initialRepoId) setRepoId(initialRepoId);
    if (initialBranch) setBranch(initialBranch);
  }, [initialRepoId, initialBranch]);

  React.useEffect(() => {
    if (!repoId) return;
    let stop = false;
    void (async () => {
      const [bRes] = await Promise.all([
        apiGet<{ current: string | null; branches: Branch[] }>(`/api/repos/${encodeURIComponent(repoId)}/branches`),
        loadRuns(repoId),
      ]);
      if (stop) return;
      if (bRes.ok && Array.isArray(bRes.data.branches)) {
        setBranches(bRes.data.branches);
        setCurrentBranch(bRes.data.current);
        if (!initialBranch) setBranch(bRes.data.current || WORKTREE);
        const defaultBase = bRes.data.branches.find((b) => /^(?:main|master|development|develop)$/.test(b.name))?.name || bRes.data.current || "HEAD";
        setBaseBranch(defaultBase);
      }
    })();
    return () => { stop = true; };
  }, [repoId, initialBranch, loadRuns]);

  React.useEffect(() => {
    if (!repoId || !branch) return;
    let stop = false;
    void apiGet<{ folders: string[] }>(`/api/code-review/repos/${encodeURIComponent(repoId)}/tree?branch=${encodeURIComponent(branch)}`).then((r) => {
      if (!stop && r.ok && Array.isArray(r.data.folders)) setFolders(r.data.folders);
    });
    return () => { stop = true; };
  }, [repoId, branch]);

  function toggleEngine(id: string) {
    const prov = providers.find((p) => p.id === id);
    if (prov && !prov.ready) {
      setTab("providers");
      toast.info(`Connect or sign in to ${prov.name} first.`);
      return;
    }
    setSelectedEngines((prev) =>
      prev.includes(id) ? (prev.length > 1 ? prev.filter((x) => x !== id) : prev) : [...prev, id],
    );
  }

  async function runReview() {
    if (!repoId) return;
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setRunning(true);
    setProgressPct(5);
    setProgressDetail(`Starting review on ${repoId}@${branch}...`);
    setTab("findings");
    let finalReport: ReviewReport | null = null;
    try {
      await confirmedStream(
        "/api/code-review/run",
        {
          repoId,
          branch,
          ...(mode === "branch-diff" ? { baseBranch } : {}),
          mode,
          depth,
          ...(mode === "focused-folder" && scopePath ? { scopePath } : {}),
          aiBackend,
          engines: selectedEngines,
        },
        (ev) => {
          if (ev["type"] === "step") {
            if (typeof ev["pct"] === "number") setProgressPct(ev["pct"]);
            if (typeof ev["detail"] === "string") setProgressDetail(ev["detail"]);
          } else if (ev["type"] === "result" && ev["report"]) {
            finalReport = ev["report"] as ReviewReport;
            setReport(finalReport);
            setProgressPct(100);
            setProgressDetail("Review complete.");
          } else if (ev["type"] === "error") {
            toast.error(String(ev["message"] || ev["error"] || "Code review failed."));
          }
        },
        ac.signal,
      );
      if (finalReport) {
        toast.success(`Review complete: ${(finalReport as ReviewReport).findings.length} finding(s)`);
        await loadRuns(repoId);
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") toast.error("Code review interrupted.");
    } finally {
      setRunning(false);
    }
  }

  async function inspectFile(file: string, line: number | null) {
    if (!repoId || !file) return;
    setLoadingBlob(true);
    setHighlightLine(line);
    const r = await apiGet<BlobView>(
      `/api/code-review/repos/${encodeURIComponent(repoId)}/blob?branch=${encodeURIComponent(report?.branch || branch)}&path=${encodeURIComponent(file)}`,
    );
    setLoadingBlob(false);
    if (!r.ok) {
      toast.error(r.error || "Could not open file from branch.");
      return;
    }
    setBlob(r.data);
  }

  async function fileDefect(f: UnifiedFinding) {
    const r = await apiPost<{ defect?: { id: string } }>("/api/defects", {
      appName: repoId,
      branch: report?.branch || branch,
      commitSha: report?.commitSha || "",
      agentSource: "review",
      severity: f.severity === "critical" || f.severity === "high" || f.severity === "medium" ? f.severity : "low",
      title: `[${f.sourceEngine}] ${f.title}`,
      actual: f.message,
      expected: f.why || "Clean, defect-free implementation.",
      codeSuggestion: f.suggestion || "",
      fileRef: f.file ? `${f.file}${f.line ? `:${f.line}` : ""}` : "",
    });
    if (r.ok) toast.success(`Filed defect ${r.data.defect?.id || ""}`.trim());
    else toast.error(r.error || "Could not file defect.");
  }

  async function openRun(runId: string) {
    const r = await apiGet<{ report: ReviewReport }>(`/api/code-review/runs/${encodeURIComponent(runId)}`);
    if (!r.ok) return void toast.error(r.error || "Could not load run.");
    setReport(r.data.report);
    setTab("findings");
  }

  async function deleteRun(runId: string) {
    await apiDelete(`/api/code-review/runs/${encodeURIComponent(runId)}`);
    await loadRuns(repoId);
  }

  async function signInAiCli(id: string) {
    await apiPut(`/api/providers/${id}`, { enabled: true });
    const r = await apiPost<{ ok: boolean; message?: string }>(`/api/providers/${id}/signin`, {});
    if (!r.ok) return void toast.error(r.error || "Could not launch official sign-in.");
    toast.success(r.data.message || "Official sign-in started.");
    window.setTimeout(() => void loadProviders(true), 4500);
  }

  const readyAiBackends = aiProviders.filter((p) => p.enabled && p.available);
  const filteredFindings = React.useMemo(() => {
    if (!report) return [];
    const q = searchFilter.trim().toLowerCase();
    return report.findings.filter((f) => {
      if (sevFilter !== "all" && f.severity !== sevFilter) return false;
      if (engineFilter !== "all" && f.sourceEngine !== engineFilter) return false;
      if (q && !`${f.file} ${f.title} ${f.message}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [report, sevFilter, engineFilter, searchFilter]);

  const distinctEngines = React.useMemo(() => {
    if (!report) return [];
    return [...new Set(report.findings.map((f) => f.sourceEngine))];
  }, [report]);

  if (loadingInit) {
    return (
      <Frame embedded={embedded}>
        <ViewHeader embedded={embedded} title="Code Review" description="Whole-branch AI, CodeRabbit, and static security code review." />
        <TableSkeleton rows={5} />
      </Frame>
    );
  }

  if (repos.length === 0) {
    return (
      <Frame embedded={embedded}>
        <ViewHeader embedded={embedded} title="Code Review" description="Whole-branch AI, CodeRabbit, and static security code review." />
        <EmptyState
          icon={FileCode2}
          title="No git repositories loaded"
          description="Add a repository in Repositories first so REO can inspect any branch read-only."
        />
      </Frame>
    );
  }

  return (
    <Frame embedded={embedded}>
      <ViewHeader
        embedded={embedded}
        title="Code Review Studio"
        description="Read whole repository branches or branch diffs using plugged AI APIs, subscriptions, CodeRabbit, and SAST engines — without switching your checkout."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => void loadProviders(true)}>
              <RefreshCw className="size-3.5" />
              Refresh Providers
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => onOpenSettings("providers")}>
              <Bot className="size-3.5" />
              AI Subscriptions
            </Button>
          </div>
        }
      />

      {/* Control Deck */}
      <Card>
        <CardContent className="grid gap-4 p-4">
          <div className="flex flex-wrap items-end gap-3">
            {/* Embedded, the repository and target branch come from the Code Quality picker above, so they are not repeated here. */}
            {!embedded && (
              <div className="grid min-w-44 gap-1">
                <span className="text-muted-foreground text-xs">Repository</span>
                <Select value={repoId} onValueChange={setRepoId}>
                  <SelectTrigger className="h-8 w-52 text-xs">
                    <SelectValue placeholder="Pick repository" />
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
            )}

            {!embedded && (
              <BranchCombobox
                label="Target branch"
                value={branch}
                currentBranch={currentBranch}
                branches={branches}
                withWorktree
                onPick={setBranch}
              />
            )}

            <div className="grid gap-1">
              <span className="text-muted-foreground text-xs">Review scope</span>
              <Select value={mode} onValueChange={(v) => setMode(v as ReviewMode)}>
                <SelectTrigger className="h-8 w-52 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="whole-branch">Whole codebase on branch</SelectItem>
                  <SelectItem value="branch-diff">Branch changes vs base</SelectItem>
                  <SelectItem value="focused-folder">Folder / module audit</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {mode === "branch-diff" && (
              <BranchCombobox
                label="Base branch"
                value={baseBranch}
                currentBranch={currentBranch}
                branches={branches}
                onPick={setBaseBranch}
              />
            )}

            {mode === "focused-folder" && (
              <div className="grid min-w-48 gap-1">
                <span className="text-muted-foreground text-xs">Folder path</span>
                <Select value={scopePath || "__all__"} onValueChange={(v) => setScopePath(v === "__all__" ? "" : v)}>
                  <SelectTrigger className="h-8 w-56 text-xs">
                    <FolderOpen className="size-3.5 shrink-0" />
                    <SelectValue placeholder="Pick folder" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__all__">Entire repository</SelectItem>
                    {folders.slice(0, 120).map((f) => (
                      <SelectItem key={f} value={f}>
                        {f}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div className="grid gap-1">
              <span className="text-muted-foreground text-xs">AI Brain / Subscription</span>
              <Select value={aiBackend} onValueChange={setAiBackend}>
                <SelectTrigger className="h-8 w-60 text-xs">
                  <Sparkles className="size-3.5 shrink-0" />
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">Auto (Active REO Brain)</SelectItem>
                  {readyAiBackends.map((b) => (
                    <SelectItem key={b.id} value={b.id}>
                      {b.displayName || b.label}{b.model ? ` · ${b.model}` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="grid gap-1">
              <span className="text-muted-foreground text-xs">Depth</span>
              <Select value={depth} onValueChange={(v) => setDepth(v as ReviewDepth)}>
                <SelectTrigger className="h-8 w-36 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="quick">Quick (1 pass)</SelectItem>
                  <SelectItem value="standard">Standard (2 passes)</SelectItem>
                  <SelectItem value="deep">Deep (4 passes)</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="ml-auto flex items-center gap-2">
              {running ? (
                <Button type="button" variant="destructive" size="sm" onClick={() => abortRef.current?.abort()}>
                  Stop
                </Button>
              ) : (
                <Button type="button" size="sm" onClick={() => void runReview()}>
                  <Play className="size-3.5" />
                  Run Code Review
                </Button>
              )}
            </div>
          </div>

          {/* Engine Selector Pills */}
          <div className="flex flex-wrap items-center gap-1.5 border-t pt-3">
            <span className="text-muted-foreground mr-1 text-xs">Engines:</span>
            {providers.map((p) => {
              const active = selectedEngines.includes(p.id);
              return (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => toggleEngine(p.id)}
                  className={cn(
                    "focus-visible:ring-ring/50 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors focus-visible:ring-[3px] focus-visible:outline-none",
                    active
                      ? "bg-primary/10 border-primary text-foreground font-medium"
                      : p.ready
                        ? "hover:bg-muted text-muted-foreground"
                        : "text-muted-foreground/70 border-dashed hover:bg-muted",
                  )}
                  title={p.statusText}
                >
                  <AppBrandIcon id={p.id} className="size-3.5" />
                  <span>{p.name.replace("SPIL REO ", "")}</span>
                  <span
                    className={cn(
                      "size-1.5 rounded-full",
                      p.ready ? "bg-emerald-500" : "bg-muted-foreground/40",
                    )}
                  />
                </button>
              );
            })}
          </div>

          {running && (
            <div className="space-y-1.5">
              <div className="text-muted-foreground flex items-center justify-between text-xs">
                <span>{progressDetail}</span>
                <span>{progressPct}%</span>
              </div>
              <progress max={100} value={progressPct} aria-label="Code review progress" className="h-1.5 w-full overflow-hidden rounded-full" />
            </div>
          )}
        </CardContent>
      </Card>

      <Tabs value={tab} onValueChange={setTab} className="min-w-0 gap-4">
        <TabsList className="max-w-full overflow-x-auto">
          <TabsTrigger value="findings">
            Review &amp; Findings {report ? `(${report.findings.length})` : ""}
          </TabsTrigger>
          <TabsTrigger value="providers">
            CodeRabbit &amp; Providers ({providers.filter((p) => p.ready).length}/{providers.length})
          </TabsTrigger>
          <TabsTrigger value="history">
            History ({runs.length})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="findings" className="grid min-w-0 gap-4">
          {!report ? (
            <EmptyState
              icon={Sparkles}
              title="Ready to review any branch"
              description="Select a repository, branch, and review engines above, then click Run Code Review. REO reads the full branch read-only via Git objects and masks all secrets."
              action={
                <Button type="button" size="sm" onClick={() => void runReview()} disabled={running}>
                  <Play className="size-3.5" />
                  Run Code Review on {refLabel(branch)}
                </Button>
              }
            />
          ) : (
            <>
              {/* Executive Summary */}
              <Card>
                <CardContent className="grid gap-4 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="grid gap-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-2xl font-bold tabular-nums">{report.healthScore === null ? "Not measured" : `${report.healthScore}/100`}</span>
                        {verdictBadge(report.verdict)}
                        <Badge variant="outline" className="font-mono text-xs">
                          {report.repoId}@{report.branch}
                        </Badge>
                        {report.aiBackendUsed && (
                          <Badge variant="secondary" className="text-xs">
                            AI: {report.aiBackendUsed}{report.aiModelUsed ? ` (${report.aiModelUsed})` : ""}
                          </Badge>
                        )}
                      </div>
                      <p className="text-sm leading-relaxed break-words">{report.summary}</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <ExportButtons
                        what="code review report"
                        formats={["pdf", "docx", "xlsx", "csv"]}
                        body={{ kind: "code-review", runId: report.runId }}
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          onOpenWorkspace(
                            `Review and propose concrete fixes for code review ${report.runId} on ${report.repoId}@${report.branch}. Top findings:\n` +
                              report.findings
                                .slice(0, 6)
                                .map((f) => `- [${f.severity}] ${f.file}${f.line ? `:${f.line}` : ""} — ${f.title}: ${f.message}`)
                                .join("\n"),
                            `Loaded ${report.repoId}@${report.branch} review findings`,
                          )
                        }
                      >
                        <MessageSquare className="size-3.5" />
                        Fix Plan in Chat
                      </Button>
                    </div>
                  </div>

                  <div className="grid gap-2 sm:grid-cols-5">
                    {(["critical", "high", "medium", "low", "info"] as const).map((sev) => (
                      <div key={sev} className="bg-muted/30 flex items-center justify-between rounded-xl border px-3 py-2 text-xs">
                        <span className="capitalize">{sev}</span>
                        <span className="font-semibold tabular-nums">{report.counts[sev]}</span>
                      </div>
                    ))}
                  </div>

                  <div className="flex flex-wrap gap-2 text-xs">
                    {report.engineStats.map((es) => (
                      <Badge key={es.engineId} variant="outline" className="gap-1.5">
                        <AppBrandIcon id={es.engineId} className="size-3" />
                        <span>{es.name}:</span>
                        <span className="font-semibold">{es.findingsCount}</span>
                        <span className="text-muted-foreground">({Math.round(es.durationMs / 100) / 10}s)</span>
                      </Badge>
                    ))}
                  </div>

                  {report.architectureNotes.length > 0 && (
                    <div className="bg-muted/30 rounded-xl border p-3 text-xs">
                      <div className="mb-1 flex items-center gap-1.5 font-medium">
                        <Layers className="size-3.5" />
                        Architecture Notes
                      </div>
                      <ul className="text-muted-foreground list-disc space-y-1 pl-4">
                        {report.architectureNotes.map((n, idx) => (
                          <li key={idx}>{n}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {report.notes.length > 0 && (
                    <div className="text-muted-foreground text-xs">
                      {report.notes.join(" · ")}
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Findings Filters */}
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-48 flex-1">
                  <Search className="text-muted-foreground pointer-events-none absolute top-2.5 left-2.5 size-3.5" />
                  <Input
                    value={searchFilter}
                    onChange={(e) => setSearchFilter(e.target.value)}
                    placeholder="Filter findings by file, title, or detail..."
                    className="h-8 pl-8 text-xs"
                    aria-label="Filter findings"
                  />
                </div>
                <Select value={sevFilter} onValueChange={setSevFilter}>
                  <SelectTrigger className="h-8 w-36 text-xs">
                    <SelectValue placeholder="Severity" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All severities</SelectItem>
                    <SelectItem value="critical">Critical</SelectItem>
                    <SelectItem value="high">High</SelectItem>
                    <SelectItem value="medium">Medium</SelectItem>
                    <SelectItem value="low">Low</SelectItem>
                    <SelectItem value="info">Info</SelectItem>
                  </SelectContent>
                </Select>
                <Select value={engineFilter} onValueChange={setEngineFilter}>
                  <SelectTrigger className="h-8 w-44 text-xs">
                    <SelectValue placeholder="Engine" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All engines</SelectItem>
                    {distinctEngines.map((e) => (
                      <SelectItem key={e} value={e}>
                        {e}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Findings + Read-Only Branch Code Inspector */}
              <div className={cn("grid min-w-0 gap-4", blob && "lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]")}>
                <div className="grid min-w-0 content-start gap-3">
                  {filteredFindings.length === 0 ? (
                    <Card>
                      <CardContent className="p-6 text-center text-sm">
                        <CheckCircle2 className="mx-auto mb-2 size-6 text-emerald-500" />
                        No findings match the current filter.
                      </CardContent>
                    </Card>
                  ) : (
                    filteredFindings.map((f) => (
                      <Card key={f.id}>
                        <CardContent className="grid gap-2 p-4 text-sm">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant={severityVariant(f.severity)} className="capitalize">
                              {f.severity}
                            </Badge>
                            <Badge variant="outline" className="capitalize">
                              {f.category}
                            </Badge>
                            <Badge variant="secondary">{f.sourceEngine}</Badge>
                            {f.ruleId && <code className="text-muted-foreground font-mono text-[11px]">{f.ruleId}</code>}
                          </div>
                          <div className="font-medium break-words">{f.title}</div>
                          <p className="text-muted-foreground text-xs leading-relaxed break-words whitespace-pre-wrap">{f.message}</p>
                          {f.why && (
                            <p className="text-xs break-words">
                              <span className="font-medium">Why: </span>
                              {f.why}
                            </p>
                          )}
                          {f.codeSnippet && (
                            <pre className="bg-muted max-h-40 overflow-x-auto rounded-lg p-2.5 font-mono text-[11px]">{f.codeSnippet}</pre>
                          )}
                          {f.suggestion && (
                            <div className="bg-muted/40 rounded-lg border p-2.5 text-xs">
                              <div className="mb-1 font-medium">Suggested fix</div>
                              <pre className="overflow-x-auto font-mono text-[11px] whitespace-pre-wrap">{f.suggestion}</pre>
                            </div>
                          )}
                          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                            {f.file ? (
                              <button
                                type="button"
                                onClick={() => void inspectFile(f.file, f.line)}
                                className="text-primary focus-visible:ring-ring/50 inline-flex items-center gap-1 rounded font-mono text-xs break-all underline outline-none focus-visible:ring-[3px]"
                              >
                                <FileCode2 className="size-3.5 shrink-0" />
                                {f.file}{f.line ? `:${f.line}` : ""}
                              </button>
                            ) : (
                              <span />
                            )}
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-7 text-xs"
                                onClick={async () => {
                                  const r = await apiPost("/api/rsi/outcomes", {
                                    kind: "accepted",
                                    repoId: report.repoId,
                                    branch: report.branch,
                                    sourceEngine: f.sourceEngine,
                                    ruleId: f.ruleId || f.category,
                                    category: f.category,
                                    file: f.file,
                                    line: f.line,
                                    title: f.title,
                                    detail: f.message,
                                    reason: "Marked useful in Code Review",
                                  });
                                  if (r.ok) toast.success("Recorded as useful (RSI R1).");
                                  else toast.error(r.error || "Could not record outcome.");
                                }}
                              >
                                <Check className="size-3" />
                                Useful
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-7 text-xs"
                                onClick={async () => {
                                  const r = await apiPost("/api/rsi/outcomes", {
                                    kind: "false_positive",
                                    repoId: report.repoId,
                                    branch: report.branch,
                                    sourceEngine: f.sourceEngine,
                                    ruleId: f.ruleId || f.category,
                                    category: f.category,
                                    file: f.file,
                                    line: f.line,
                                    title: f.title,
                                    detail: f.message,
                                    reason: "Marked false alarm in Code Review",
                                  });
                                  if (r.ok) toast.success("Recorded as false alarm (RSI R1).");
                                  else toast.error(r.error || "Could not record outcome.");
                                }}
                              >
                                <X className="size-3" />
                                False alarm
                              </Button>
                              <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={() => void fileDefect(f)}>
                                <Bug className="size-3" />
                                File defect
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-7 text-xs"
                                onClick={() =>
                                  onOpenWorkspace(
                                    `Explain and help fix this ${f.severity} finding from ${f.sourceEngine} in ${report.repoId}@${report.branch} (${f.file}${f.line ? `:${f.line}` : ""}):\n${f.title}\n${f.message}`,
                                  )
                                }
                              >
                                <MessageSquare className="size-3" />
                                Ask REO
                              </Button>
                            </div>
                          </div>
                        </CardContent>
                      </Card>
                    ))
                  )}
                </div>

                {blob && (
                  <Card className="sticky top-2 flex max-h-[72vh] min-w-0 flex-col overflow-hidden">
                    <CardHeader className="flex flex-row items-center justify-between gap-2 border-b py-3">
                      <div className="min-w-0">
                        <CardTitle className="truncate font-mono text-xs">{blob.path}</CardTitle>
                        <CardDescription className="text-[11px]">
                          Branch: {blob.branch} · {blob.totalLines} lines {blob.redacted ? "· Secrets redacted" : ""}
                        </CardDescription>
                      </div>
                      <Button type="button" variant="ghost" size="icon-sm" aria-label="Close code preview" onClick={() => setBlob(null)}>
                        <X className="size-4" />
                      </Button>
                    </CardHeader>
                    <ScrollArea className="min-h-0 flex-1 overscroll-contain">
                      {loadingBlob ? (
                        <div className="p-4 text-xs">Loading file from branch...</div>
                      ) : (
                        <pre className="p-3 font-mono text-[11px] leading-relaxed">
                          {blob.lines.map((lineText, idx) => {
                            const ln = idx + 1;
                            const active = highlightLine === ln;
                            return (
                              <div key={ln} className={cn("flex gap-3 px-1.5", active && "bg-amber-500/20 text-foreground font-semibold")}>
                                <span className="text-muted-foreground w-9 shrink-0 text-right select-none">{ln}</span>
                                <span className="min-w-0 break-all whitespace-pre-wrap">{lineText}</span>
                              </div>
                            );
                          })}
                        </pre>
                      )}
                    </ScrollArea>
                  </Card>
                )}
              </div>
            </>
          )}
        </TabsContent>

        <TabsContent value="providers" className="grid gap-4">
          {/* AI Subscriptions & API Keys Strip */}
          <Card>
            <CardHeader className="pb-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-sm">Plugged AI Subscriptions &amp; Model APIs</CardTitle>
                  <CardDescription className="text-xs">
                    REO reads your whole repository branch using whichever AI subscription CLI or API key you sign into.
                  </CardDescription>
                </div>
                <Button type="button" variant="outline" size="sm" onClick={() => onOpenSettings("providers")}>
                  Manage All AI Keys &amp; Models
                </Button>
              </div>
            </CardHeader>
            <CardContent className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {aiProviders
                .filter((p) => p.kind === "cli" || p.id === "anthropic-api" || p.available)
                .map((p) => (
                  <div key={p.id} className="flex items-center justify-between gap-2 rounded-xl border p-3 text-xs">
                    <div className="min-w-0">
                      <div className="truncate font-medium">{p.displayName || p.label}</div>
                      <div className="text-muted-foreground truncate text-[11px]">
                        {p.available ? (p.inUse ? "Active" : "Signed in / Ready") : p.detail}
                      </div>
                    </div>
                    {p.kind === "cli" && !p.available ? (
                      <Button type="button" size="sm" className="h-7 shrink-0 text-xs" onClick={() => void signInAiCli(p.id)}>
                        <LogIn className="size-3" />
                        Sign in
                      </Button>
                    ) : (
                      <Badge variant={p.available ? "default" : "outline"} className="shrink-0 text-[10px]">
                        {p.available ? "Ready" : "Setup"}
                      </Badge>
                    )}
                  </div>
                ))}
            </CardContent>
          </Card>

          {/* CodeRabbit & Specialized Review Providers */}
          <div className="grid gap-4 md:grid-cols-2">
            {providers
              .filter((p) => p.id !== "reo-ai" && p.id !== "reo-tier0-suite")
              .map((p) => (
                <ProviderConfigCard key={p.id} provider={p} onRefresh={() => loadProviders(true)} />
              ))}
          </div>
        </TabsContent>

        <TabsContent value="history" className="grid gap-3">
          {runs.length === 0 ? (
            <EmptyState
              icon={History}
              title="No saved branch reviews yet"
              description="Run a code review on any branch to keep its findings, score, and exportable reports here."
            />
          ) : (
            <ul className="divide-y rounded-2xl border">
              {runs.map((r) => (
                <li key={r.runId} className="flex flex-wrap items-center justify-between gap-3 p-3 text-sm">
                  <button
                    type="button"
                    onClick={() => void openRun(r.runId)}
                    className="hover:bg-muted focus-visible:ring-ring/50 flex min-w-0 flex-1 items-center gap-3 rounded-xl p-1.5 text-left outline-none focus-visible:ring-[3px]"
                  >
                    <ShieldCheck className={cn("size-5 shrink-0", r.verdict === "BLOCK" ? "text-destructive" : r.verdict === "WARN" || r.verdict === "INCOMPLETE" ? "text-amber-500" : "text-emerald-500")} />
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-2 font-medium">
                        <span className="truncate">{r.repoId}@{r.branch}</span>
                        <Badge variant="outline" className="text-[10px]">{r.mode}</Badge>
                        <Badge variant={r.verdict === "BLOCK" ? "destructive" : "secondary"} className="text-[10px]">
                          {r.healthScore === null ? "Not measured" : `${r.healthScore}/100`} · {r.verdict}
                        </Badge>
                      </span>
                      <span className="text-muted-foreground block text-xs">
                        {r.findingsCount} finding(s) ({r.criticalCount} critical, {r.highCount} high) · {ago(r.createdAt)} · {r.engines.join(", ")}
                      </span>
                    </span>
                  </button>
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={`Delete review ${r.runId}`} onClick={() => void deleteRun(r.runId)}>
                    <Trash2 className="size-4" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </TabsContent>
      </Tabs>
    </Frame>
  );
}
