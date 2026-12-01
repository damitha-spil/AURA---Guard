import * as React from "react";
import {
  Activity,
  AlertTriangle,
  Bot,
  Camera,
  CheckCircle2,
  Code2,
  Copy,
  FlaskConical,
  History,
  Loader2,
  Monitor,
  Play,
  Plug,
  Plus,
  Save,
  Server,
  ShieldAlert,
  ShieldCheck,
  Square,
  Trash2,
  Wand2,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { FullQaCard } from "@/components/app/full-qa-card";
import { QaLabPanel } from "@/components/app/qa-lab-panel";
import { Page, PageHeader, ResultView } from "@/components/app/page";
import { apiDelete, apiGet, apiPost, streamNdjson } from "@/lib/api";
import { confirmedPost, confirmedStream } from "@/lib/confirmed-post";
import { applyFullQaEvent, emptyView, viewFromResult } from "@/lib/full-qa";
import type { FqResult, FqView } from "@/lib/full-qa";
import { cn } from "@/lib/utils";

type CategoryId = "lab" | "app-mcp" | "ui" | "code-qe" | "security" | "api-load" | "backend";
type AppStepAction = "navigate" | "click" | "type" | "press" | "wait" | "assert_text" | "assert_visible" | "screenshot" | "snapshot";

interface McpServerLite {
  id: string;
  name: string;
  transport: "stdio" | "http" | "sse";
  url?: string;
  command?: string;
  discoveredTools: Array<{ name: string; description: string }>;
}

interface AppQaStepDraft {
  id: string;
  action: AppStepAction;
  label: string;
  target: string;
  value: string;
}

interface AppQaSuiteLite {
  id: string;
  name: string;
  description: string;
  serverId: string;
  selectors: Record<string, string>;
  steps: AppQaStepDraft[];
}

interface StepOutcome {
  stepId: string;
  action: string;
  label: string;
  toolUsed: string;
  target?: string;
  status: "passed" | "failed" | "skipped" | "flaky";
  healed?: { from: string; to: string };
  durationMs: number;
  detail: string;
  screenshotDataUrl?: string;
  diagnostics?: string[];
}

interface AutoRunSummary {
  suiteName: string;
  ok: boolean;
  passed: number;
  failed: number;
  flaky?: number;
  healed?: number;
  diagnosticsCount?: number;
  durationMs: number;
  defectIds: string[];
  discoveredSelectors?: Record<string, string>;
  generatedSteps?: AppQaStepDraft[];
}

interface FullQaRunListItem {
  runId: string;
  app: string;
  verdict: string;
  durationMs: number;
  totals?: { passed: number; failed: number };
}

const CATEGORIES: readonly {
  id: CategoryId;
  label: string;
  desc: string;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  { id: "lab", label: "Autonomous lab", desc: "Learn a repo, run it, test it safely", icon: Bot },
  { id: "app-mcp", label: "Target App MCP & Selenium", desc: "Connect dev app MCP & click/test UI", icon: Plug },
  { id: "ui", label: "UI, Visual & A11y", desc: "Desktop crawler, ARIA, WCAG, CWV", icon: Monitor },
  { id: "code-qe", label: "Code Quality & QE", desc: "AST, dead code, boundaries, drift", icon: Code2 },
  { id: "security", label: "Security & DevSecOps", desc: "SAST, secrets, CVEs, probes", icon: ShieldAlert },
  { id: "api-load", label: "API, Fuzz & Load", desc: "OpenAPI, Hurl, Schemathesis, k6", icon: Activity },
  { id: "backend", label: "Backend & Runs", desc: "MCP isolation & saved QA runs", icon: Server },
];

const DEFAULT_STEPS: AppQaStepDraft[] = [
  { id: "step-1", action: "snapshot", label: "Inspect live UI controls", target: "", value: "" },
  { id: "step-2", action: "click", label: "Click primary action button", target: "primaryBtn", value: "" },
  { id: "step-3", action: "assert_text", label: "Verify expected UI text", target: "", value: "Ready" },
  { id: "step-4", action: "screenshot", label: "Capture evidence screenshot", target: "", value: "" },
];

/** `onFullQa` opens the chat with a Full QA request; the run starts there, after the person sends it. */
export function QaLabView({ onFullQa }: { onFullQa?: (prompt: string) => void } = {}) {
  const [category, setCategory] = React.useState<CategoryId>("app-mcp");
  const [matchTitle, setMatchTitle] = React.useState("AURA");
  const [baseUrl, setBaseUrl] = React.useState("http://127.0.0.1:4310");
  const [specText, setSpecText] = React.useState("");
  const [astPattern, setAstPattern] = React.useState("");
  const [hurlText, setHurlText] = React.useState("GET /api/health\nHTTP 200\n[Asserts]\nstatus == 200");
  const [baselinePath, setBaselinePath] = React.useState("");
  const [currentPath, setCurrentPath] = React.useState("");
  const [output, setOutput] = React.useState<unknown>(null);
  const [outputTitle, setOutputTitle] = React.useState("Ready");
  const [busy, setBusy] = React.useState(false);

  // Target App MCP & Selenium state
  const [mcpServers, setMcpServers] = React.useState<McpServerLite[]>([]);
  const [suites, setSuites] = React.useState<AppQaSuiteLite[]>([]);
  const [selectedServerId, setSelectedServerId] = React.useState("");
  const [appName, setAppName] = React.useState("SPIL AURA Dev");
  const [appTransport, setAppTransport] = React.useState<"http" | "sse">("http");
  const [appMcpUrl, setAppMcpUrl] = React.useState("http://127.0.0.1:4321/mcp");
  const [connectingApp, setConnectingApp] = React.useState(false);

  const [suiteName, setSuiteName] = React.useState("Aura Smoke & Button Flow");
  const [selectorsJson, setSelectorsJson] = React.useState('{\n  "primaryBtn": "[data-testid=\'new-order-btn\']"\n}');
  const [steps, setSteps] = React.useState<AppQaStepDraft[]>(DEFAULT_STEPS);
  const [autoGoal, setAutoGoal] = React.useState("Explore visible buttons, verify forms/modals respond cleanly, and capture evidence");
  const [autoMaxSteps, setAutoMaxSteps] = React.useState("60");
  const [safeMode, setSafeMode] = React.useState(true);
  const [includeInputs, setIncludeInputs] = React.useState(true);
  const [checkDiagnostics, setCheckDiagnostics] = React.useState(true);
  const [captureScreenshots, setCaptureScreenshots] = React.useState(true);
  const [useAiAuto, setUseAiAuto] = React.useState(false);
  const [liveSteps, setLiveSteps] = React.useState<StepOutcome[]>([]);
  const [lastAutoRun, setLastAutoRun] = React.useState<AutoRunSummary | null>(null);
  const autoAbortRef = React.useRef<AbortController | null>(null);

  const [fullQaView, setFullQaView] = React.useState<FqView | null>(null);
  const [fullQaRunning, setFullQaRunning] = React.useState(false);
  const [fullQaRuns, setFullQaRuns] = React.useState<FullQaRunListItem[]>([]);
  const fullQaAbortRef = React.useRef<AbortController | null>(null);

  const loadAppMcpState = React.useCallback(async () => {
    const [r, fr] = await Promise.all([
      apiGet<{ suites: AppQaSuiteLite[]; servers: McpServerLite[] }>("/api/qa/app-mcp/suites"),
      apiGet<{ runs: FullQaRunListItem[] }>("/api/qa/full"),
    ]);
    if (r.ok) {
      setSuites(Array.isArray(r.data.suites) ? r.data.suites : []);
      const srvs = Array.isArray(r.data.servers) ? r.data.servers : [];
      setMcpServers(srvs);
      if (!selectedServerId && srvs[0]) setSelectedServerId(srvs[0].id);
    }
    if (fr.ok && Array.isArray(fr.data.runs)) {
      setFullQaRuns(fr.data.runs.slice(0, 8));
    }
  }, [selectedServerId]);

  React.useEffect(() => {
    void loadAppMcpState();
  }, [loadAppMcpState]);

  async function connectTargetAppMcp(e: React.FormEvent) {
    e.preventDefault();
    if (!appMcpUrl.trim()) return;
    setConnectingApp(true);
    const r = await apiPost<{ ok: boolean; server: McpServerLite }>("/api/qa/app-mcp/connect", {
      name: appName.trim() || "Target App MCP",
      transport: appTransport,
      url: appMcpUrl.trim(),
    });
    setConnectingApp(false);
    if (r.ok && r.data.server) {
      setSelectedServerId(r.data.server.id);
      toast.success(`Connected ${r.data.server.name} (${r.data.server.discoveredTools.length} UI tools)`);
      await loadAppMcpState();
    } else {
      toast.error(r.error || "Could not connect to target app MCP server.");
    }
  }

  function parseSelectors(): Record<string, string> | null {
    try {
      const parsed = JSON.parse(selectorsJson || "{}") as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, string>;
      }
    } catch {
      /* invalid */
    }
    toast.error("Selectors must be a valid JSON object.");
    return null;
  }

  async function saveSuite() {
    if (!selectedServerId) {
      toast.error("Connect or select a Target App MCP server first.");
      return;
    }
    const selectors = parseSelectors();
    if (!selectors) return;
    const r = await apiPost<{ ok: boolean; suite: AppQaSuiteLite }>("/api/qa/app-mcp/suites", {
      name: suiteName.trim() || "App QA Suite",
      serverId: selectedServerId,
      selectors,
      steps,
    });
    if (r.ok) {
      toast.success(`Saved QA suite "${r.data.suite.name}"`);
      await loadAppMcpState();
    } else {
      toast.error(r.error || "Could not save QA suite.");
    }
  }

  async function runSeleniumSuite(suiteId?: string) {
    if (!selectedServerId && !suiteId) {
      toast.error("Connect or select a Target App MCP server first.");
      return;
    }
    const selectors = parseSelectors();
    if (!selectors && !suiteId) return;

    setBusy(true);
    setLiveSteps([]);
    setOutputTitle(suiteId ? "Running Saved QA Suite" : `Running "${suiteName}"`);
    try {
      await confirmedStream(
        "/api/qa/app-mcp/run",
        suiteId
          ? { suiteId }
          : { suite: { name: suiteName.trim() || "Inline QA Suite", serverId: selectedServerId, selectors, steps } },
        (ev) => {
          if (ev["type"] === "waiting") {
            if (typeof ev["message"] === "string") toast.warning(ev["message"], { id: "qa-waiting", duration: Infinity });
            else toast.dismiss("qa-waiting");
          } else if (ev["type"] === "step" && ev["outcome"]) {
            setLiveSteps((prev) => [...prev, ev["outcome"] as StepOutcome]);
          } else if (ev["type"] === "done" && ev["result"]) {
            const res = ev["result"] as { ok: boolean; passed: number; failed: number };
            setOutput(res);
            if (res.ok) toast.success(`QA suite passed (${res.passed} steps)`);
            else toast.error(`QA suite failed (${res.failed} failed, ${res.passed} passed)`);
          } else if (ev["type"] === "error") {
            const msg = String(ev["error"] || ev["message"] || "QA run failed");
            setOutput({ error: msg });
            toast.error(msg);
          }
        },
      );
    } finally {
      setBusy(false);
    }
  }

  async function runAutonomousExplore() {
    if (!selectedServerId) {
      toast.error("Connect or select a Target App MCP server first.");
      return;
    }
    const ctrl = new AbortController();
    autoAbortRef.current = ctrl;
    setBusy(true);
    setLiveSteps([]);
    setLastAutoRun(null);
    setOutputTitle("Autonomous Human QA Exploration");
    try {
      await confirmedStream(
        "/api/qa/app-mcp/autonomous",
        {
          serverId: selectedServerId,
          goal: autoGoal.trim(),
          maxSteps: Number(autoMaxSteps) || 10,
          useModel: useAiAuto,
          safeMode,
          includeInputs,
          checkDiagnostics,
          captureScreenshots,
        },
        (ev) => {
          if (ev["type"] === "step" && ev["outcome"]) {
            setLiveSteps((prev) => [...prev, ev["outcome"] as StepOutcome]);
          } else if (ev["type"] === "done" && ev["result"]) {
            const res = ev["result"] as AutoRunSummary;
            setLastAutoRun(res);
            setOutput(res);
            if (res.ok) toast.success(`Autonomous QA passed (${res.passed} checks)`);
            else toast.error(`Autonomous QA found ${res.failed} failure(s)${res.flaky ? `, ${res.flaky} flaky` : ""}`);
          } else if (ev["type"] === "error") {
            const msg = String(ev["error"] || ev["message"] || "Autonomous QA failed");
            setOutput({ error: msg });
            toast.error(msg);
          }
        },
        ctrl.signal,
      );
    } catch (e) {
      if ((e as Error)?.name === "AbortError") toast.message("Autonomous QA stopped.");
    } finally {
      autoAbortRef.current = null;
      toast.dismiss("qa-waiting");
      setBusy(false);
    }
  }

  async function runFullMultiLayerQa() {
    const appLabel = mcpServers.find((x) => x.id === selectedServerId)?.name || matchTitle.trim() || "app";
    const ctrl = new AbortController();
    fullQaAbortRef.current = ctrl;
    setFullQaRunning(true);
    setFullQaView(emptyView());
    setOutputTitle(`Full Multi-Layer QA (${appLabel})`);
    try {
      await streamNdjson(
        "/api/qa/full/run",
        {
          app: appLabel,
          ...(selectedServerId ? { serverId: selectedServerId } : {}),
          ...(baseUrl.trim() ? { apiUrl: baseUrl.trim() } : {}),
        },
        (ev) => {
          if (ev["kind"]) {
            setFullQaView((prev) => applyFullQaEvent(prev ?? emptyView(), ev));
          }
          if (ev["kind"] === "done" && ev["result"]) {
            setOutput(ev["result"]);
            const r = ev["result"] as FqResult;
            if (r.verdict === "passed") toast.success(`Full QA passed (${r.totals.passed} checks)`);
            else toast.message(`Full QA finished: ${r.verdict}`);
          } else if (ev["kind"] === "error" || ev["type"] === "error") {
            const msg = String(ev["error"] || ev["message"] || "Full QA failed");
            setOutput({ error: msg });
            toast.error(msg);
          }
        },
        ctrl.signal,
      );
      await loadAppMcpState();
    } catch (e) {
      if ((e as Error)?.name === "AbortError") toast.message("Full QA stopped.");
    } finally {
      fullQaAbortRef.current = null;
      setFullQaRunning(false);
    }
  }

  async function openSavedFullQaRun(runId: string) {
    const r = await apiGet<{ run: FqResult }>(`/api/qa/full/${encodeURIComponent(runId)}`);
    if (r.ok && r.data.run) {
      setFullQaView(viewFromResult(r.data.run));
      setOutputTitle(`Full QA Run ${r.data.run.runId}`);
      setOutput(r.data.run);
    } else {
      toast.error(r.error || "Could not load Full QA run.");
    }
  }

  function applyHealedSelector(from: string, to: string) {
    try {
      const parsed = JSON.parse(selectorsJson || "{}") as Record<string, string>;
      let updated = false;
      for (const [k, v] of Object.entries(parsed)) {
        if (v === from) {
          parsed[k] = to;
          updated = true;
        }
      }
      if (updated) setSelectorsJson(JSON.stringify(parsed, null, 2));
    } catch { /* ignore */ }
    setSteps((prev) => prev.map((s) => (s.target === from ? { ...s, target: to } : s)));
    toast.success(`Applied healed selector ${to}`);
  }

  function loadAutonomousAsSuite() {
    if (!lastAutoRun?.generatedSteps?.length) return;
    const srvName = mcpServers.find((x) => x.id === selectedServerId)?.name || "App";
    setSuiteName(`${srvName} Auto-Generated Flow`);
    if (lastAutoRun.discoveredSelectors && Object.keys(lastAutoRun.discoveredSelectors).length > 0) {
      setSelectorsJson(JSON.stringify(lastAutoRun.discoveredSelectors, null, 2));
    }
    setSteps(
      lastAutoRun.generatedSteps.map((s, i) => ({
        id: s.id || `step-${i + 1}`,
        action: (s.action as AppStepAction) || "click",
        label: s.label || `Step ${i + 1}`,
        target: s.target || "",
        value: s.value || "",
      })),
    );
    toast.success("Loaded autonomous steps into the Suite Builder — click Save Suite to persist.");
  }

  async function run(title: string, fn: () => Promise<{ ok: boolean; data: unknown; error?: string }>) {
    setBusy(true);
    const r = await fn();
    setBusy(false);
    setOutputTitle(title);
    setOutput(r.ok ? r.data : { error: r.error || "Request failed", details: r.data });
    if (r.ok) toast.success(`${title} finished`);
    else toast.error(r.error || `${title} failed`);
  }

  function runTool(title: string, tool: string, args: Record<string, unknown> = {}) {
    return run(title, () => confirmedPost("/api/reo/tools/run", { tool, args }));
  }

  const RunBtn = ({
    label,
    onClick,
    variant = "default",
    disabled,
  }: {
    label: string;
    onClick: () => void;
    variant?: "default" | "outline";
    disabled?: boolean;
  }) => (
    <Button type="button" size="sm" variant={variant} disabled={busy || disabled} onClick={onClick}>
      {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
      {label}
    </Button>
  );

  const activeServer = mcpServers.find((s) => s.id === selectedServerId);

  return (
    <Page>
      <PageHeader
        title="QA Lab"
        description="Connect running apps over MCP for Selenium-style & autonomous human-like QA, plus Playwright A11y, DevSecOps, and API checks."
        actions={
          <Badge variant={busy ? "secondary" : "outline"} className="gap-1.5 font-mono text-xs">
            {busy ? <Loader2 className="size-3 animate-spin" /> : <FlaskConical className="size-3" />}
            {busy ? "Running check…" : "Localhost & Read-Only Safe"}
          </Badge>
        }
      />

      {/* Shared Target Context */}
      <Card>
        <CardContent className="grid gap-3 p-4 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label htmlFor="qalab-base-url" className="text-xs">
              Localhost Target URL (Web, Security, API &amp; Load checks)
            </Label>
            <Input
              id="qalab-base-url"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="http://127.0.0.1:4310"
              className="h-8 font-mono text-xs"
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="qalab-window-title" className="text-xs">
              Desktop Window Title Filter (UIA Crawler)
            </Label>
            <Input
              id="qalab-window-title"
              value={matchTitle}
              onChange={(e) => setMatchTitle(e.target.value)}
              placeholder="e.g. AURA"
              className="h-8 text-xs"
            />
          </div>
        </CardContent>
      </Card>

      {/* 2-Pane Studio */}
      <div className="grid gap-4 lg:grid-cols-[250px_minmax(0,1fr)]">
        {/* Left Category Rail */}
        <nav aria-label="QA Lab categories" className="flex flex-col gap-1.5">
          {CATEGORIES.map((c) => {
            const active = category === c.id;
            const Icon = c.icon;
            return (
              <button
                key={c.id}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => setCategory(c.id)}
                className={cn(
                  "flex items-start gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-colors",
                  active
                    ? "border-primary/40 bg-primary/10 text-foreground"
                    : "border-transparent hover:bg-muted/60 text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon className={cn("mt-0.5 size-4 shrink-0", active && "text-primary")} />
                <span className="min-w-0">
                  <span className="block truncate text-xs font-medium">{c.label}</span>
                  <span className="text-muted-foreground block truncate text-[11px]">{c.desc}</span>
                </span>
              </button>
            );
          })}
        </nav>

        {/* Right Runner Workspace + Output */}
        <div className="min-w-0 space-y-4">
          {category === "app-mcp" && (
            <div className="space-y-4">
              {/* Connect Target App MCP */}
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="flex items-center gap-2 text-sm">
                    <Plug className="size-4 text-primary" />
                    Connect Target App MCP Server (e.g. Tauri Dev App Port or Selenium / Playwright MCP)
                  </CardTitle>
                  <CardDescription className="text-xs">
                    Start your target app (e.g. SPIL AURA in Tauri dev mode with its MCP port), connect it here, and discover its interactive UI tools (`ui_snapshot`, `ui_click`, `ui_type`, `ui_assert_text`, `ui_screenshot`).
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  <form onSubmit={connectTargetAppMcp} className="grid gap-2 sm:grid-cols-[170px_110px_1fr_auto] sm:items-end">
                    <div className="grid gap-1">
                      <Label htmlFor="app-mcp-name" className="text-xs">App Name</Label>
                      <Input id="app-mcp-name" value={appName} onChange={(e) => setAppName(e.target.value)} className="h-8 text-xs" />
                    </div>
                    <div className="grid gap-1">
                      <Label htmlFor="app-mcp-transport" className="text-xs">Transport</Label>
                      <Select value={appTransport} onValueChange={(v) => setAppTransport(v as "http" | "sse")}>
                        <SelectTrigger id="app-mcp-transport" className="h-8 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="http">HTTP</SelectItem>
                          <SelectItem value="sse">SSE</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="grid gap-1">
                      <Label htmlFor="app-mcp-url" className="text-xs">App MCP Endpoint</Label>
                      <Input
                        id="app-mcp-url"
                        value={appMcpUrl}
                        onChange={(e) => setAppMcpUrl(e.target.value)}
                        placeholder="http://127.0.0.1:4321/mcp"
                        className="h-8 font-mono text-xs"
                      />
                    </div>
                    <Button type="submit" size="sm" disabled={connectingApp}>
                      {connectingApp ? <Loader2 className="size-3.5 animate-spin" /> : <Plug className="size-3.5" />}
                      Connect &amp; Discover
                    </Button>
                  </form>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2.5 text-xs">
                    <div className="flex items-center gap-2">
                      <Label htmlFor="active-app-mcp" className="text-xs">Active Target MCP:</Label>
                      <Select value={selectedServerId} onValueChange={setSelectedServerId} disabled={mcpServers.length === 0}>
                        <SelectTrigger id="active-app-mcp" className="h-7 w-56 text-xs">
                          <SelectValue placeholder="No MCP servers connected yet" />
                        </SelectTrigger>
                        <SelectContent>
                          {mcpServers.map((s) => (
                            <SelectItem key={s.id} value={s.id}>
                              {s.name} ({s.discoveredTools.length} tools)
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    {activeServer && (
                      <div className="flex flex-wrap gap-1">
                        {activeServer.discoveredTools.slice(0, 8).map((t) => (
                          <Badge key={t.name} variant="secondary" className="font-mono text-[10px]">
                            {t.name}
                          </Badge>
                        ))}
                        {activeServer.discoveredTools.length === 0 && (
                          <span className="text-muted-foreground">0 tools discovered (click Connect &amp; Discover when app is running)</span>
                        )}
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>

              {/* Autonomous Human-Like Exploration & Full 11-Layer QA */}
              <Card>
                <CardHeader className="pb-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <CardTitle className="flex items-center gap-2 text-sm">
                        <Bot className="size-4 text-primary" />
                        Autonomous Human-Like App QA
                      </CardTitle>
                      <CardDescription className="text-xs">
                        Multi-turn live UI explorer: re-snapshots after clicks to discover dialogs &amp; routes, safely tests inputs, monitors console/network errors, captures evidence, and exports reusable suites.
                      </CardDescription>
                    </div>
                    <Badge variant="outline" className="gap-1 text-[11px]">
                      <ShieldCheck className="size-3 text-emerald-500" />
                      {safeMode ? "Safe Mode" : "Unrestricted"}
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="grid gap-2 sm:grid-cols-[1fr_130px]">
                    <div className="grid gap-1">
                      <Label htmlFor="auto-qa-goal" className="text-xs">QA Goal / Scenario</Label>
                      <Input id="auto-qa-goal" value={autoGoal} onChange={(e) => setAutoGoal(e.target.value)} className="h-8 text-xs" />
                    </div>
                    <div className="grid gap-1">
                      <Label htmlFor="auto-qa-steps" className="text-xs">Max Steps</Label>
                      <Select value={autoMaxSteps} onValueChange={setAutoMaxSteps}>
                        <SelectTrigger id="auto-qa-steps" className="h-8 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="5">5 steps</SelectItem>
                          <SelectItem value="10">10 steps</SelectItem>
                          <SelectItem value="15">15 steps</SelectItem>
                          <SelectItem value="25">25 steps</SelectItem>
                          <SelectItem value="60">60 steps (visits more pages)</SelectItem>
                          <SelectItem value="150">150 steps (all pages)</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  <div className="grid gap-2 rounded-lg border bg-muted/30 p-2.5 sm:grid-cols-2 lg:grid-cols-3">
                    <div className="flex items-center gap-2">
                      <Switch id="auto-qa-safe" checked={safeMode} onCheckedChange={setSafeMode} />
                      <Label htmlFor="auto-qa-safe" className="text-xs font-normal">Safe Mode (skip delete/logout)</Label>
                    </div>
                    <div className="flex items-center gap-2">
                      <Switch id="auto-qa-inputs" checked={includeInputs} onCheckedChange={setIncludeInputs} />
                      <Label htmlFor="auto-qa-inputs" className="text-xs font-normal">Test form inputs safely</Label>
                    </div>
                    <div className="flex items-center gap-2">
                      <Switch id="auto-qa-diag" checked={checkDiagnostics} onCheckedChange={setCheckDiagnostics} />
                      <Label htmlFor="auto-qa-diag" className="text-xs font-normal">Monitor console/JS errors</Label>
                    </div>
                    <div className="flex items-center gap-2">
                      <Switch id="auto-qa-shot" checked={captureScreenshots} onCheckedChange={setCaptureScreenshots} />
                      <Label htmlFor="auto-qa-shot" className="text-xs font-normal">Capture screenshots</Label>
                    </div>
                    <div className="flex items-center gap-2 sm:col-span-2">
                      <Switch id="auto-qa-ai" checked={useAiAuto} onCheckedChange={setUseAiAuto} />
                      <Label htmlFor="auto-qa-ai" className="text-xs font-normal">Use AI model to plan adaptive next steps</Label>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      {fullQaRuns.length > 0 && (
                        <Select onValueChange={(id) => void openSavedFullQaRun(id)}>
                          <SelectTrigger className="h-8 w-52 text-xs" aria-label="Inspect past Full QA run">
                            <History className="mr-1.5 size-3.5 text-muted-foreground" />
                            <SelectValue placeholder={`Past Full QA runs (${fullQaRuns.length})`} />
                          </SelectTrigger>
                          <SelectContent>
                            {fullQaRuns.map((fr) => (
                              <SelectItem key={fr.runId} value={fr.runId}>
                                {fr.app} · {fr.verdict} ({fr.runId})
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                      {onFullQa && (
                        <Button type="button" size="sm" variant="ghost" disabled={busy || fullQaRunning || !selectedServerId} onClick={() => {
                          const name = mcpServers.find((x) => x.id === selectedServerId)?.name ?? "";
                          const app = name.toLowerCase().split(/[^a-z0-9]+/).reverse().find((w) => w.length > 1 && !["the", "app", "dev", "mcp", "local"].includes(w));
                          onFullQa(`do full QA test on ${app || name || "app"}`);
                        }}>
                          Open in Chat
                        </Button>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy || fullQaRunning || (!selectedServerId && !matchTitle.trim())}
                        onClick={() => void runFullMultiLayerQa()}
                      >
                        {fullQaRunning ? <Loader2 className="size-3.5 animate-spin" /> : <FlaskConical className="size-3.5" />}
                        Run Full 11-Layer QA
                      </Button>
                      {busy && autoAbortRef.current ? (
                        <Button type="button" size="sm" variant="destructive" onClick={() => autoAbortRef.current?.abort()}>
                          <Square className="size-3.5" />
                          Stop Explore
                        </Button>
                      ) : (
                        <Button type="button" size="sm" disabled={busy || fullQaRunning || !selectedServerId} onClick={() => void runAutonomousExplore()}>
                          {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Bot className="size-3.5" />}
                          Run Autonomous QA
                        </Button>
                      )}
                    </div>
                  </div>
                </CardContent>
              </Card>

              {fullQaView && (
                <FullQaCard
                  view={fullQaView}
                  running={fullQaRunning}
                  onStop={() => fullQaAbortRef.current?.abort()}
                  onRerun={() => void runFullMultiLayerQa()}
                />
              )}

              {/* Selenium-Style Test Case Builder & Saved Suites */}
              <Card>
                <CardHeader className="pb-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <CardTitle className="text-sm">Selenium-Style Test Cases &amp; Element Selectors</CardTitle>
                      <CardDescription className="text-xs">
                        Define button/input selectors (`data-testid`, `aria-label`) and human steps (`click`, `type`, `assert_text`, `screenshot`).
                      </CardDescription>
                    </div>
                    {suites.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {suites.map((su) => (
                          <div key={su.id} className="flex items-center gap-1 rounded-lg border px-2 py-1 text-xs">
                            <button
                              type="button"
                              className="font-medium hover:underline"
                              onClick={() => {
                                setSuiteName(su.name);
                                setSelectedServerId(su.serverId);
                                setSelectorsJson(JSON.stringify(su.selectors, null, 2));
                                setSteps(su.steps);
                              }}
                            >
                              {su.name}
                            </button>
                            <Button type="button" size="icon-sm" variant="ghost" aria-label={`Run ${su.name}`} onClick={() => void runSeleniumSuite(su.id)}>
                              <Play className="size-3" />
                            </Button>
                            <Button
                              type="button"
                              size="icon-sm"
                              variant="ghost"
                              aria-label={`Delete ${su.name}`}
                              onClick={async () => {
                                await apiDelete(`/api/qa/app-mcp/suites/${encodeURIComponent(su.id)}`);
                                await loadAppMcpState();
                              }}
                            >
                              <Trash2 className="size-3" />
                            </Button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="grid gap-1">
                      <Label htmlFor="qa-suite-name" className="text-xs">Test Suite Name</Label>
                      <Input id="qa-suite-name" value={suiteName} onChange={(e) => setSuiteName(e.target.value)} className="h-8 text-xs" />
                    </div>
                    <div className="grid gap-1">
                      <Label htmlFor="qa-selectors-json" className="text-xs">Element Selector Map (JSON alias -&gt; selector)</Label>
                      <Textarea
                        id="qa-selectors-json"
                        rows={2}
                        value={selectorsJson}
                        onChange={(e) => setSelectorsJson(e.target.value)}
                        className="font-mono text-[11px]"
                      />
                    </div>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium">Steps ({steps.length})</span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs"
                        onClick={() =>
                          setSteps((prev) => [
                            ...prev,
                            { id: `step-${prev.length + 1}`, action: "click", label: "New UI step", target: "", value: "" },
                          ])
                        }
                      >
                        <Plus className="size-3" />
                        Add Step
                      </Button>
                    </div>
                    {steps.map((st, idx) => (
                      <div key={st.id} className="grid gap-1.5 rounded-lg border p-2 sm:grid-cols-[120px_1fr_1fr_1fr_auto]">
                        <Select
                          value={st.action}
                          onValueChange={(v) =>
                            setSteps((prev) => prev.map((x, i) => (i === idx ? { ...x, action: v as AppStepAction } : x)))
                          }
                        >
                          <SelectTrigger aria-label={`Step ${idx + 1} action`} className="h-7 text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="snapshot">snapshot</SelectItem>
                            <SelectItem value="navigate">navigate</SelectItem>
                            <SelectItem value="click">click</SelectItem>
                            <SelectItem value="type">type</SelectItem>
                            <SelectItem value="press">press</SelectItem>
                            <SelectItem value="assert_text">assert_text</SelectItem>
                            <SelectItem value="assert_visible">assert_visible</SelectItem>
                            <SelectItem value="wait">wait</SelectItem>
                            <SelectItem value="screenshot">screenshot</SelectItem>
                          </SelectContent>
                        </Select>
                        <Input
                          aria-label={`Step ${idx + 1} label`}
                          value={st.label}
                          onChange={(e) => setSteps((prev) => prev.map((x, i) => (i === idx ? { ...x, label: e.target.value } : x)))}
                          placeholder="Step description"
                          className="h-7 text-xs"
                        />
                        <Input
                          aria-label={`Step ${idx + 1} target selector`}
                          value={st.target}
                          onChange={(e) => setSteps((prev) => prev.map((x, i) => (i === idx ? { ...x, target: e.target.value } : x)))}
                          placeholder="alias or [data-testid='...']"
                          className="h-7 font-mono text-[11px]"
                        />
                        <Input
                          aria-label={`Step ${idx + 1} value or expected text`}
                          value={st.value}
                          onChange={(e) => setSteps((prev) => prev.map((x, i) => (i === idx ? { ...x, value: e.target.value } : x)))}
                          placeholder="value / expected text"
                          className="h-7 text-xs"
                        />
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="ghost"
                          aria-label={`Remove step ${idx + 1}`}
                          onClick={() => setSteps((prev) => prev.filter((_, i) => i !== idx))}
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      </div>
                    ))}
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <Button type="button" size="sm" variant="outline" onClick={() => void saveSuite()} disabled={!selectedServerId}>
                      <Save className="size-3.5" />
                      Save Suite
                    </Button>
                    <Button type="button" size="sm" disabled={busy || !selectedServerId || steps.length === 0} onClick={() => void runSeleniumSuite()}>
                      {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
                      Run Test Suite
                    </Button>
                  </div>
                </CardContent>
              </Card>

              {/* Live Step Execution Trace */}
              {liveSteps.length > 0 && (
                <Card>
                  <CardHeader className="pb-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <CardTitle className="text-sm">Live Step Execution Trace ({liveSteps.length})</CardTitle>
                        {lastAutoRun && (
                          <div className="flex flex-wrap gap-1.5 text-[11px]">
                            <Badge variant="secondary" className="text-emerald-600 dark:text-emerald-400">{lastAutoRun.passed} passed</Badge>
                            {lastAutoRun.failed > 0 && <Badge variant="destructive">{lastAutoRun.failed} failed</Badge>}
                            {(lastAutoRun.flaky ?? 0) > 0 && <Badge variant="outline" className="text-amber-600 dark:text-amber-400">{lastAutoRun.flaky} flaky</Badge>}
                            {(lastAutoRun.healed ?? 0) > 0 && <Badge variant="outline">{lastAutoRun.healed} healed</Badge>}
                            {lastAutoRun.defectIds.length > 0 && <Badge variant="destructive">{lastAutoRun.defectIds.length} defect(s)</Badge>}
                            <Badge variant="outline" className="font-mono">{(lastAutoRun.durationMs / 1000).toFixed(1)}s</Badge>
                          </div>
                        )}
                      </div>
                      {lastAutoRun?.generatedSteps && lastAutoRun.generatedSteps.length > 0 && (
                        <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={loadAutonomousAsSuite}>
                          <Wand2 className="size-3" />
                          Load as Regression Suite
                        </Button>
                      )}
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-2">
                    {liveSteps.map((ls, i) => (
                      <div key={i} className="space-y-1.5 rounded-lg border px-3 py-2 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 flex-wrap items-center gap-2">
                            {ls.status === "passed" ? (
                              <CheckCircle2 className="size-3.5 shrink-0 text-emerald-500" />
                            ) : ls.status === "flaky" ? (
                              <AlertTriangle className="size-3.5 shrink-0 text-amber-500" />
                            ) : (
                              <XCircle className="size-3.5 shrink-0 text-destructive" />
                            )}
                            <span className="font-medium">{ls.label}</span>
                            <code className="text-muted-foreground font-mono text-[11px]">{ls.toolUsed}</code>
                            {ls.target && <code className="bg-muted rounded px-1 font-mono text-[11px]">{ls.target}</code>}
                            {ls.status === "flaky" && <Badge variant="outline" className="text-[10px] text-amber-600 dark:text-amber-400">flaky</Badge>}
                            {ls.healed && (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="h-5 gap-1 px-1.5 text-[10px]"
                                onClick={() => applyHealedSelector(ls.healed!.from, ls.healed!.to)}
                              >
                                <Wand2 className="size-2.5" />
                                Apply healed: {ls.healed.to}
                              </Button>
                            )}
                          </div>
                          <span className="text-muted-foreground font-mono text-[11px]">{ls.durationMs}ms</span>
                        </div>
                        {ls.detail && (
                          <p className="text-muted-foreground break-words pl-5 text-[11px]">{ls.detail}</p>
                        )}
                        {ls.diagnostics && ls.diagnostics.length > 0 && (
                          <div className="ml-5 rounded border border-destructive/30 bg-destructive/5 px-2 py-1 text-[11px] text-destructive">
                            {ls.diagnostics.map((d, di) => <div key={di}>{d}</div>)}
                          </div>
                        )}
                        {ls.screenshotDataUrl?.startsWith("data:image/") && (
                          <div className="pl-5 pt-1">
                            <div className="text-muted-foreground mb-1 flex items-center gap-1 text-[10px]">
                              <Camera className="size-3" />
                              Captured evidence
                            </div>
                            <img src={ls.screenshotDataUrl} alt={`Evidence for ${ls.label}`} className="max-h-48 rounded-md border object-contain" />
                          </div>
                        )}
                      </div>
                    ))}
                  </CardContent>
                </Card>
              )}
            </div>
          )}

          {category === "ui" && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">Desktop UIA Crawler</CardTitle>
                  <CardDescription className="text-xs">Inspects allowed desktop windows before interaction.</CardDescription>
                </CardHeader>
                <CardContent className="flex flex-wrap gap-2 pt-2">
                  <RunBtn label="Probe Backends" variant="outline" onClick={() => run("Crawler backends", () => apiGet("/api/qa/crawlers"))} />
                  <RunBtn label="Run Dry Crawl" onClick={() => run("Dry crawl", () => apiPost("/api/qa/crawl", { matchTitle, dryRun: true, maxActions: 5 }))} />
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">Accessibility &amp; Core Web Vitals</CardTitle>
                  <CardDescription className="text-xs">Playwright ARIA tree, Axe WCAG 2.1/2.2, and Lighthouse budgets.</CardDescription>
                </CardHeader>
                <CardContent className="flex flex-wrap gap-2 pt-2">
                  <RunBtn label="ARIA Tree" onClick={() => runTool("A11y Tree Snapshot", "qa_a11y_tree_snapshot", { url: baseUrl })} />
                  <RunBtn label="Axe WCAG Audit" onClick={() => runTool("Axe WCAG Audit", "qa_axe_audit", { url: baseUrl })} />
                  <RunBtn label="Lighthouse CWV" variant="outline" onClick={() => runTool("Lighthouse CWV Budget", "qa_lighthouse_budget", { url: baseUrl })} />
                </CardContent>
              </Card>

              <Card className="sm:col-span-2">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">Visual Regression Diff</CardTitle>
                  <CardDescription className="text-xs">Compare baseline and current screenshots pixel-by-pixel.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="grid gap-2 sm:grid-cols-2">
                    <div className="grid gap-1">
                      <Label htmlFor="vis-base" className="text-xs">Baseline Screenshot</Label>
                      <Input id="vis-base" value={baselinePath} onChange={(e) => setBaselinePath(e.target.value)} placeholder="path/to/baseline.png" className="h-8 text-xs" />
                    </div>
                    <div className="grid gap-1">
                      <Label htmlFor="vis-curr" className="text-xs">Current Screenshot</Label>
                      <Input id="vis-curr" value={currentPath} onChange={(e) => setCurrentPath(e.target.value)} placeholder="path/to/current.png" className="h-8 text-xs" />
                    </div>
                  </div>
                  <RunBtn
                    label="Compare Visual Diff"
                    variant="outline"
                    disabled={!baselinePath.trim() || !currentPath.trim()}
                    onClick={() => runTool("Visual Diff", "qa_visual_diff", { baselinePath, currentPath })}
                  />
                </CardContent>
              </Card>
            </div>
          )}

          {category === "code-qe" && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">Tier 0 AST &amp; Structural Audits</CardTitle>
                  <CardDescription className="text-xs">Zero-token deterministic checks across configured repositories.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="grid gap-1">
                    <Label htmlFor="ast-pattern" className="text-xs">Optional AST Pattern</Label>
                    <Input id="ast-pattern" value={astPattern} onChange={(e) => setAstPattern(e.target.value)} placeholder="e.g. console.log" className="h-8 text-xs" />
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <RunBtn label="ast-grep Rules" onClick={() => runTool("ast-grep Tier 0", "review_ast_grep", { pattern: astPattern })} />
                    <RunBtn label="Dead Code" onClick={() => runTool("Dead Code", "qe_dead_code_scan", {})} />
                    <RunBtn label="Arch Boundaries" variant="outline" onClick={() => runTool("Arch Boundaries", "qe_arch_boundaries", {})} />
                    <RunBtn label="Mutation Estimate (no mutants run)" variant="outline" onClick={() => runTool("Mutation Estimate", "qe_mutation_score", {})} />
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">Quality Engineering &amp; Drift</CardTitle>
                  <CardDescription className="text-xs">Fixup churn hotspots, commit trajectory, and KB drift.</CardDescription>
                </CardHeader>
                <CardContent className="flex flex-wrap gap-2 pt-2">
                  <RunBtn label="7-Day Commit Trajectory" onClick={() => run("Commit trajectory", () => apiPost("/api/qe/trajectory", { lookbackDays: 7 }))} />
                  <RunBtn label="Code Refine &amp; KB Drift" variant="outline" onClick={() => run("Refine & drift", () => apiPost("/api/qe/refine", {}))} />
                </CardContent>
              </Card>
            </div>
          )}

          {category === "security" && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">DevSecOps SAST, Secrets &amp; CVEs</CardTitle>
                  <CardDescription className="text-xs">Semgrep OWASP rules, Gitleaks history, and OSV/Trivy dependency gates.</CardDescription>
                </CardHeader>
                <CardContent className="flex flex-wrap gap-2 pt-2">
                  <RunBtn label="Semgrep SAST" onClick={() => runTool("Semgrep SAST", "sec_semgrep_scan", {})} />
                  <RunBtn label="Gitleaks Secrets" onClick={() => runTool("Gitleaks History", "sec_gitleaks_history", { maxCommits: 25 })} />
                  <RunBtn label="Dependency CVE Gate" variant="outline" onClick={() => runTool("Dependency CVE Gate", "sec_dependency_cves", {})} />
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">Localhost Probes &amp; Nuclei</CardTitle>
                  <CardDescription className="text-xs">Locked strictly to localhost / 127.0.0.1 targets (SQLi, XSS, headers, traversal).</CardDescription>
                </CardHeader>
                <CardContent className="flex flex-wrap gap-2 pt-2">
                  <RunBtn label="Run Security Probes" onClick={() => run("Security probes", () => apiPost("/api/qa/security-probes", { baseUrl }))} />
                  <RunBtn label="Nuclei Localhost Scan" variant="outline" onClick={() => runTool("Nuclei Localhost", "sec_nuclei_local", { baseUrl })} />
                </CardContent>
              </Card>
            </div>
          )}

          {category === "api-load" && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">Hurl Contracts &amp; k6 Smoke Load</CardTitle>
                  <CardDescription className="text-xs">Bounded localhost checks (&lt;=10 VUs, &lt;=10s duration).</CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="grid gap-1">
                    <Label htmlFor="hurl-suite" className="text-xs">Hurl Contract Script</Label>
                    <Textarea id="hurl-suite" rows={5} className="font-mono text-xs" value={hurlText} onChange={(e) => setHurlText(e.target.value)} />
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <RunBtn label="Run Hurl Contracts" onClick={() => runTool("Hurl Contracts", "api_hurl_runner", { baseUrl, hurlText })} />
                    <RunBtn label="k6 Smoke Load (2s)" variant="outline" onClick={() => runTool("k6 Smoke Load", "qa_k6_smoke_load", { url: baseUrl, vus: 3, durationSeconds: 2 })} />
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">OpenAPI Contracts &amp; Fuzzing</CardTitle>
                  <CardDescription className="text-xs">Paste an OpenAPI JSON spec for read-only validation or Schemathesis fuzzing.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="grid gap-1">
                    <Label htmlFor="oa-spec" className="text-xs">OpenAPI Spec (JSON)</Label>
                    <Textarea
                      id="oa-spec"
                      rows={5}
                      className="font-mono text-xs"
                      value={specText}
                      onChange={(e) => setSpecText(e.target.value)}
                      placeholder='{"openapi":"3.0.0","paths":{"/health":{"get":{"responses":{"200":{"description":"ok"}}}}}}'
                    />
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <RunBtn label="Contract Checks" disabled={!specText.trim()} onClick={() => run("Contract checks", () => apiPost("/api/qa/openapi", { specText, baseUrl }))} />
                    <RunBtn label="Schemathesis Fuzz" variant="outline" disabled={!specText.trim()} onClick={() => runTool("Schemathesis Fuzz", "api_schemathesis_fuzz", { baseUrl, specText })} />
                  </div>
                </CardContent>
              </Card>
            </div>
          )}

          {category === "lab" && <QaLabPanel />}

          {category === "backend" && (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">Backend QA &amp; Saved Runs</CardTitle>
                <CardDescription className="text-xs">Verify MCP scope isolation, vault secret safety, and inspect recent QA runs.</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-2 pt-2">
                <RunBtn label="Run Backend QA Suite" onClick={() => run("Backend QA suite", () => apiPost("/api/qa/backend-check", {}))} />
                <RunBtn label="List Saved QA Runs" variant="outline" onClick={() => run("QA runs", () => apiGet("/api/qa/runs"))} />
              </CardContent>
            </Card>
          )}

          {/* Persistent Result Output Panel */}
          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-2 pb-2">
              <div>
                <CardTitle className="text-sm">{outputTitle}</CardTitle>
                <CardDescription className="text-xs">
                  {output === null ? "Run any check above to inspect structured results here." : "Latest execution output"}
                </CardDescription>
              </div>
              {output !== null && (
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs"
                    onClick={() => {
                      navigator.clipboard.writeText(JSON.stringify(output, null, 2)).catch(() => {});
                      toast.success("Copied JSON output");
                    }}
                  >
                    <Copy className="size-3" />
                    Copy
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 text-xs"
                    onClick={() => {
                      setOutput(null);
                      setOutputTitle("Ready");
                    }}
                  >
                    <Trash2 className="size-3" />
                    Clear
                  </Button>
                </div>
              )}
            </CardHeader>
            {output !== null && (
              <CardContent>
                <ResultView data={output} title={outputTitle} />
              </CardContent>
            )}
          </Card>
        </div>
      </div>
    </Page>
  );
}
